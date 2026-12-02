#!/usr/bin/env python3
"""诊断监控录像文件：真实容器、索引、关键帧、音轨、尾部填充/私有索引表。

用法:
    python probe_recording.py <file> [--json]

只读，不修改文件。输出面向人或 --json 的机器可读摘要。
"""
import collections
import glob
import json
import os
import shutil
import struct
import subprocess
import sys

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

CHUNK = 1 << 22
TS_SYNC = 188

KNOWN_SINGLE = {0xB9: "end", 0xBA: "pack", 0xBB: "system", 0xBC: "psm",
                0xBD: "private1", 0xBE: "padding", 0xBF: "private2"}


def read_at(f, pos, n):
    f.seek(pos)
    return f.read(n)


def classify(head):
    """返回 (kind, container_name, codec_hint)。"""
    if head[:4] == b"\x00\x00\x01\xba":
        return "mpeg-ps", "MPEG-PS 程序流", None
    if head[:4] == b"DHAV":
        return "dahua-dav", "大华 DAV 私有格式", None
    if len(head) >= 12 and head[4:8] == b"ftyp":
        brand = head[8:12].decode("latin1", "replace")
        return "mp4", f"ISO MP4/MOV (brand={brand})", None
    if len(head) > 3 * TS_SYNC + 1 and head[0] == 0x47 and head[TS_SYNC] == 0x47 \
            and head[2 * TS_SYNC] == 0x47:
        return "mpeg-ts", "MPEG-TS 传输流", None
    # 裸 NAL 流
    off = None
    if head[:4] == b"\x00\x00\x00\x01":
        off = 4
    elif head[:3] == b"\x00\x00\x01":
        off = 3
    if off is not None and len(head) > off + 2:
        t = head[off]
        if t == 0x40:  # HEVC VPS
            return "raw-es", "裸 H.265/HEVC 基本流", "hevc"
        if t == 0x67:  # H.264 SPS
            return "raw-es", "裸 H.264 基本流", "h264"
        if (t >> 1) in (19, 20, 1, 32, 33, 34):
            return "raw-es", "裸 H.265/HEVC 基本流", "hevc"
        if (t & 0x1F) in (1, 5, 7, 8):
            return "raw-es", "裸 H.264 基本流", "h264"
        return "raw-es", "裸 NAL 基本流（编码待定）", None
    return "unknown", f"未知 (head={head[:12].hex(' ')})", None


def scan_start_codes(path):
    """扫描 00 00 01 XX，返回 [(abs_pos, code)]。流式读取，内存安全。"""
    codes = []
    with open(path, "rb") as f:
        prev = b""
        pos = 0
        while True:
            b = f.read(CHUNK)
            if not b:
                break
            data = prev + b
            base = pos - len(prev)
            i = 0
            while True:
                j = data.find(b"\x00\x00\x01", i)
                if j < 0:
                    break
                if j + 3 < len(data):
                    codes.append((base + j, data[j + 3]))
                i = j + 1
            prev = data[-2:]
            pos += len(b)
    return codes


def pes_pts(f, pos):
    b = read_at(f, pos, 14)
    if len(b) < 10:
        return None
    if (b[7] & 0x80) == 0:  # PTS_DTS_flags: 无 PTS
        return None
    p = b[9:14]
    if len(p) < 5:
        return None
    return (((p[0] >> 1) & 7) << 30) | (p[1] << 22) | (((p[2] >> 1) & 0x7F) << 15) \
        | (p[3] << 7) | ((p[4] >> 1) & 0x7F)


def ps_facts(path, size, f, codes):
    counts = collections.Counter(c for _, c in codes)
    res = {"packs": counts.get(0xBA, 0), "counts": {}, "streams": {}}

    ids = collections.Counter(c for _, c in codes if 0xB9 <= c <= 0xEF)
    for cid, n in sorted(ids.items()):
        kind = KNOWN_SINGLE.get(cid)
        if kind is None:
            if 0xE0 <= cid <= 0xEF:
                kind = "video"
            elif 0xC0 <= cid <= 0xDF:
                kind = "audio"
            else:
                kind = "other"
        res["counts"][f"0x{cid:02x}"] = {"n": n, "kind": kind}

    video_ids = [c for c in ids if 0xE0 <= c <= 0xEF]
    # 音频流过滤：码流数据里偶发的 00 00 01 Cx/Dx 不是真 PES 流，
    # 要求出现次数 >= 5 且能解析出 PTS 才认。
    audio_ids = []
    for c in ids:
        if 0xC0 <= c <= 0xDF and ids[c] >= 5:
            ok = 0
            for pos, cc in codes:
                if cc == c:
                    if pes_pts(f, pos) is not None:
                        ok += 1
                        if ok >= 2:
                            break
            if ok:
                audio_ids.append(c)
    priv_ids = [c for c in ids if c == 0xBD]

    pts_video = collections.deque(maxlen=400000)
    for pos, c in codes:
        if c in video_ids:
            v = pes_pts(f, pos)
            if v is not None:
                pts_video.append(v)

    uniq = sorted(set(pts_video))
    if len(uniq) >= 2:
        span = uniq[-1] - uniq[0]
        res["pts_span_s"] = round(span / 90000.0, 3)
        res["frames_est"] = len(uniq)
        res["fps_est"] = round((len(uniq) - 1) / (span / 90000.0), 2) if span else None
        res["pts_start_s"] = round(uniq[0] / 90000.0, 3)
        deltas = collections.Counter(round((b - a) / 90000.0, 3)
                                     for a, b in zip(uniq, uniq[1:]))
        res["pts_delta_hist"] = dict(sorted(deltas.items())[:8])

    # 编码与 IDR 数（NAL 起始码启发式）
    hevc_score = counts.get(0x40, 0) + counts.get(0x42, 0) + counts.get(0x44, 0)
    h264_score = counts.get(0x67, 0) + counts.get(0x68, 0)
    if hevc_score and hevc_score >= h264_score:
        res["codec_hint"] = "hevc"
        res["idr_count"] = sum(counts.get(c, 0) for c in (0x26, 0x27, 0x28, 0x29))
    elif h264_score:
        res["codec_hint"] = "h264"
        res["idr_count"] = sum(n for c, n in counts.items() if (c & 0x1F) == 5)

    # 私有流 0xBD 抽样：判断是音频还是每 GOP 元数据
    if priv_ids:
        payloads = []
        for pos, c in codes:
            if c == 0xBD:
                b = read_at(f, pos, 32)
                if len(b) >= 12:
                    payloads.append(b)
                if len(payloads) >= 3:
                    break
        res["private1"] = {
            "n": ids[0xBD],
            "first_payload_hex": payloads[0][9:25].hex(" ") if payloads else None,
        }
        if res.get("idr_count"):
            res["private1"]["per_gop"] = res["private1"]["n"] <= res["idr_count"] * 1.1
    if audio_ids:
        res["audio_ids"] = [f"0x{c:02x}" for c in audio_ids]
    return res


def ts_facts(path, size, f):
    head = read_at(f, 0, 64 * 1024)
    res = {"sync_ok": all(head[i * TS_SYNC] == 0x47 for i in range(4)) if len(head) >= 4 * TS_SYNC + 1 else False}
    if not res["sync_ok"]:
        return res
    pids = collections.Counter()
    scrambled = 0
    n = min(len(head), size) // TS_SYNC
    for i in range(n):
        pkt = head[i * TS_SYNC:(i + 1) * TS_SYNC]
        if len(pkt) < 4 or pkt[0] != 0x47:
            continue
        pid = ((pkt[1] & 0x1F) << 8) | pkt[2]
        pids[pid] += 1
        if (pkt[3] >> 6) & 0x3:
            scrambled += 1
    res["pids_sample"] = {hex(p): c for p, c in pids.most_common(8)}
    res["scrambled_packets_in_sample"] = scrambled
    res["scrambled"] = scrambled > 0
    return res


def box_facts(path, size, f):
    res = {"faststart": None, "keyframes": None, "moov": None, "mdat": None}
    pos = 0
    moov = mdat = None
    while pos + 8 <= size:
        hdr = read_at(f, pos, 8)
        if len(hdr) < 8:
            break
        n, t = struct.unpack(">I4s", hdr)
        name = t.decode("latin1", "replace")
        hs = 8
        if n == 1:
            ext = read_at(f, pos + 8, 8)
            if len(ext) < 8:
                break
            n = struct.unpack(">Q", ext)[0]
            hs = 16
        elif n == 0:
            n = size - pos
        if n < 8:
            break
        if name == "moov":
            moov = pos
            moov_size = n
        elif name == "mdat":
            mdat = pos
        pos += n
    if moov is not None:
        res["moov"] = moov
        blob = read_at(f, moov, min(moov_size, 32 << 20))
        i = blob.find(b"stss")
        if i >= 0 and i + 12 <= len(blob):
            res["keyframes"] = struct.unpack(">I", blob[i + 8:i + 12])[0]
        i = blob.find(b"stts")
        if i >= 0 and i + 12 <= len(blob):
            res["stts_entries"] = struct.unpack(">I", blob[i + 8:i + 12])[0]
        i = blob.find(b"mdhd")
        if i >= 0 and i + 24 <= len(blob):
            ver = blob[i + 4]
            if ver == 0:
                res["timescale"] = struct.unpack(">I", blob[i + 16:i + 20])[0]
    if mdat is not None:
        res["mdat"] = mdat
    if moov is not None and mdat is not None:
        res["faststart"] = moov < mdat
    return res


def tail_facts(path, size, f):
    res = {"trailing_ff_bytes": 0, "footer_magics": {}, "last_data_end": size}
    # 末尾 0xFF 填充长度（分块回退）
    ff = 0
    block = 1 << 20
    pos = size
    while pos > 0:
        start = max(0, pos - block)
        chunk = read_at(f, start, pos - start)
        i = len(chunk)
        while i > 0 and chunk[i - 1] == 0xFF:
            i -= 1
        ff += len(chunk) - i
        if i > 0:
            break
        pos = start
    res["trailing_ff_bytes"] = ff
    res["last_data_end"] = size - ff

    tail_len = min(size, 1 << 20)
    tail = read_at(f, size - tail_len, tail_len)
    for magic in (b"OFNI", b"INFO", b"HIKV", b"DHAV", b"DAHUA"):
        positions = []
        s = 0
        while True:
            i = tail.find(magic, s)
            if i < 0:
                break
            positions.append(size - tail_len + i)
            s = i + 1
            if len(positions) > 2000:
                break
        if positions:
            gaps = collections.Counter(b - a for a, b in zip(positions, positions[1:]))
            res["footer_magics"][magic.decode("latin1")] = {
                "first": positions[0], "count": len(positions),
                "record_size": gaps.most_common(1)[0][0] if gaps else None,
            }
    return res


# ffmpeg/ffprobe 自动发现：三个脚本（probe/fix/recover）共用同一顺序，
# 避免诊断与修复落到不同版本。较新的独立安装（C:\tools|D:\tools 下的
# ffmpeg*/bin）优先，EVCapture 自带的 2019 版只作最后回退。
TOOL_ROOTS = [r"C:\tools", r"D:\tools"]
TOOL_DIRS = [
    os.path.join(os.environ.get("LOCALAPPDATA", ""), r"Microsoft\WinGet\Links"),
    r"C:\Program Files\ffmpeg\bin",
    r"C:\ffmpeg\bin",
    os.path.join(os.environ.get("LOCALAPPDATA", ""), r"Programs\ffmpeg\bin"),
    r"C:\ProgramData\chocolatey\bin",
    os.path.expanduser(r"~\scoop\shims"),
    r"C:\Program Files\EVCapture",
    "/usr/bin", "/usr/local/bin", "/opt/homebrew/bin", "/snap/bin",
]


def tool_candidates(name):
    exe = name + (".exe" if os.name == "nt" else "")
    cands = []
    for root in TOOL_ROOTS:
        try:
            cands += sorted(glob.glob(os.path.join(root, "ffmpeg*", "bin", exe)), reverse=True)
        except OSError:
            pass
    cands += [os.path.join(d, exe) for d in TOOL_DIRS]
    return cands


def find_tool(name):
    p = shutil.which(name)
    if p:
        return p
    return next((c for c in tool_candidates(name) if os.path.isfile(c)), None)


def find_ffprobe():
    return find_tool("ffprobe")


def ffprobe_summary(path, probe):
    if not probe:
        return None
    try:
        out = subprocess.run(
            [probe, "-v", "error", "-print_format", "json", "-show_format", "-show_streams", path],
            capture_output=True, text=True, errors="replace", timeout=120).stdout
        j = json.loads(out)
    except Exception:
        return None
    streams = []
    for s in j.get("streams", []):
        streams.append({
            "index": s.get("index"), "type": s.get("codec_type"),
            "codec": s.get("codec_name"), "profile": s.get("profile"),
            "size": f'{s.get("width")}x{s.get("height")}' if s.get("width") else None,
            "avg_fps": s.get("avg_frame_rate"), "nb_frames": s.get("nb_frames"),
            "tag": s.get("codec_tag_string"),
        })
    fmt = j.get("format", {})
    return {
        "format_name": fmt.get("format_name"),
        "duration": fmt.get("duration"),
        "start_time": fmt.get("start_time"),
        "bit_rate": fmt.get("bit_rate"),
        "streams": streams,
    }


def probe(path):
    size = os.path.getsize(path)
    f = open(path, "rb")
    try:
        head = f.read(4096)
        kind, container, codec_hint = classify(head)
        res = {"path": path, "size": size, "kind": kind, "container": container}
        warnings = []
        if size == 0:
            warnings.append("空文件（0 字节）")
        elif kind == "unknown":
            warnings.append("无法识别的容器格式，可能不是录像文件或已损坏")
        if size and size >= (1 << 26) and (size & (size - 1)) == 0:
            warnings.append(f"文件大小正好 {size} 字节（2 的幂），像是按容量截取的导出，后面可能还有录像")

        if kind == "mpeg-ps":
            codes = scan_start_codes(path)
            ps = ps_facts(path, size, f, codes)
            res["ps"] = ps
            if codec_hint is None:
                res["codec_hint"] = ps.get("codec_hint")
            if not ps.get("audio_ids") and ps.get("private1", {}).get("per_gop"):
                warnings.append("没有音轨：0xBD 私有流只是每 GOP 一条元数据，不是音频")
            elif not ps.get("audio_ids"):
                warnings.append("未发现音频 PES 流（可能无音轨）")
        elif kind == "mpeg-ts":
            res["ts"] = ts_facts(path, size, f)
            if res["ts"].get("scrambled"):
                warnings.append("TS 包被加扰（加密），ffmpeg 无法直接修复，需设备/平台导出密钥或明文")
        elif kind == "mp4":
            res["mp4"] = box_facts(path, size, f)
        elif kind == "raw-es":
            res["codec_hint"] = codec_hint
            warnings.append("裸基本流没有时间戳，重封装时必须指定帧率（--fps）")
        elif kind == "dahua-dav":
            warnings.append("大华 DAV 为私有封装，先尝试 ffmpeg；失败需用大华 SmartPlayer/工具转码")

        if kind in ("mpeg-ps", "mpeg-ts", "raw-es"):
            tf = tail_facts(path, size, f)
            if tf["trailing_ff_bytes"]:
                res["tail"] = tf
                if tf["trailing_ff_bytes"] > (1 << 20):
                    warnings.append(f"尾部有 {tf['trailing_ff_bytes']/1048576:.1f} MB 的 0xFF 填充（导出工具按固定容量写盘）")
                if tf["footer_magics"]:
                    for m, info in tf["footer_magics"].items():
                        warnings.append(f"尾部发现私有索引表 {m} × {info['count']} 条，每条 {info['record_size']} 字节")

        if kind == "mpeg-ps":
            res["verdict"] = "无随机访问索引（MPEG-PS），多数播放器无法拖动 → 建议重封装为 MP4"
        elif kind == "mpeg-ts":
            res["verdict"] = "TS 无全局索引，拖动依赖播放器缓存 → 建议重封装为 MP4"
        elif kind == "raw-es":
            res["verdict"] = "裸流无容器 → 必须重封装为 MP4（需 --fps）"
        elif kind == "mp4":
            mp = res.get("mp4", {})
            if mp.get("faststart") and (mp.get("keyframes") or 0) > 0:
                res["verdict"] = "已是带索引的 MP4，理论上可拖动；若仍不能拖，查播放器/HEVC 解码器或文件损坏"
            elif mp.get("faststart") is False:
                res["verdict"] = "MP4 的 moov 在文件尾部（非 faststart），网络播放/拖动会受影响 → 建议 remux 加 faststart"
            else:
                res["verdict"] = "MP4 结构异常（缺 moov 索引？）→ 需要重封装"
        else:
            res["verdict"] = "空文件，无法修复" if size == 0 else \
                "未知容器，无法判断；可先尝试 ffmpeg 强制解析或确认文件来源"

        res["warnings"] = warnings
        res["ffprobe"] = ffprobe_summary(path, find_ffprobe())
        if not res.get("codec_hint") and res["ffprobe"]:
            for s in res["ffprobe"].get("streams", []):
                if s.get("type") == "video" and s.get("codec"):
                    res["codec_hint"] = s["codec"]
                    break
        return res
    finally:
        f.close()


def print_human(r):
    print(f"文件      : {r['path']}")
    print(f"大小      : {r['size']} 字节 ({r['size']/1048576:.1f} MiB)")
    print(f"真实容器  : {r['container']}  [{r['kind']}]")
    if r.get("codec_hint"):
        print(f"视频编码  : {r['codec_hint']}")
    fp = r.get("ffprobe")
    if fp:
        print(f"ffprobe   : {fp.get('format_name')}  duration={fp.get('duration')}s  start={fp.get('start_time')}s  bitrate={fp.get('bit_rate')}")
        for s in fp.get("streams", []):
            print(f"  流#{s['index']} {s['type']}/{s['codec']} {s.get('size') or ''} "
                  f"fps={s.get('avg_fps')} frames={s.get('nb_frames')} tag={s.get('tag')}")
    ps = r.get("ps")
    if ps:
        print(f"PS        : packs={ps['packs']} frames≈{ps.get('frames_est')} "
              f"fps≈{ps.get('fps_est')} 时长≈{ps.get('pts_span_s')}s PTS起点={ps.get('pts_start_s')}s")
        print(f"            关键帧(IDR)={ps.get('idr_count')}  PTS增量分布={ps.get('pts_delta_hist')}")
        p1 = ps.get("private1")
        if p1:
            print(f"            0xBD私有流: {p1['n']} 条 per_gop={p1.get('per_gop')} 首包={p1.get('first_payload_hex')}")
        print(f"            音频流: {ps.get('audio_ids') or '无'}")
    ts = r.get("ts")
    if ts:
        print(f"TS        : sync_ok={ts.get('sync_ok')} 加扰={ts.get('scrambled')} PID样本={ts.get('pids_sample')}")
    mp = r.get("mp4")
    if mp:
        print(f"MP4       : moov@{mp.get('moov')} mdat@{mp.get('mdat')} faststart={mp.get('faststart')} "
              f"关键帧={mp.get('keyframes')} stts条目={mp.get('stts_entries')} timescale={mp.get('timescale')}")
    tail = r.get("tail")
    if tail:
        print(f"尾部      : 0xFF填充={tail['trailing_ff_bytes']} 字节, 数据结束于 {tail['last_data_end']}")
        for m, info in tail["footer_magics"].items():
            print(f"            索引表 {m}: {info['count']} 条 × {info['record_size']} 字节, 起始 {info['first']}")
    if r.get("warnings"):
        print("注意      :")
        for w in r["warnings"]:
            print(f"  - {w}")
    print(f"结论      : {r['verdict']}")


def main():
    args = [a for a in sys.argv[1:]]
    as_json = "--json" in args
    args = [a for a in args if a != "--json"]
    if len(args) != 1:
        print(__doc__.strip())
        sys.exit(2)
    path = args[0]
    if not os.path.isfile(path):
        print(f"ERROR: 文件不存在: {path}")
        sys.exit(2)
    try:
        r = probe(path)
    except Exception as e:
        print(f"ERROR: 诊断失败: {type(e).__name__}: {e}")
        sys.exit(1)
    if as_json:
        print(json.dumps(r, ensure_ascii=False, indent=2))
    else:
        print_human(r)


if __name__ == "__main__":
    main()
