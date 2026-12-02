#!/usr/bin/env python3
"""把不能拖动的监控录像重封装为标准 MP4（faststart + 完整关键帧索引），并自动验证。

单文件:
    python fix_recording.py <file> [-o out.mp4] [--ffmpeg PATH]
                             [--fps 15] [--h264] [--audio keep|drop|aac]
                             [--force] [--no-verify] [--dry-run]

文件夹批量:
    python fix_recording.py <dir> [--recursive] [-o OUTDIR] [--force]
                             [--h264] [--audio ...] [--no-verify] [--dry-run]
    逐个处理，单个失败不中断；默认跳过已存在的输出（断点续跑），
    最后汇总 通过/跳过/失败，有失败时退出码为 1。

默认在源目录旁新建输出目录（<目录名>_fixed / <文件名>_fixed），
文件保持原主名（扩展名统一为 .mp4），绝不覆盖源文件。
验证项：完整解码、帧内容一致性(帧哈希)、随机跳转、MP4 索引结构。
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import probe_recording as P  # noqa: E402

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

def runtime_tool_dirs():
    """打包成 exe 后，ffmpeg/ffprobe 可能就在 exe 旁或 PyInstaller 解包目录里。"""
    dirs = []
    if getattr(sys, "frozen", False):
        dirs.append(os.path.dirname(os.path.abspath(sys.executable)))
        meipass = getattr(sys, "_MEIPASS", None)
        if meipass:
            dirs += [meipass, os.path.join(meipass, "tools")]
    return dirs

MP4_AUDIO_OK = {"aac", "mp3", "ac3", "eac3", "alac"}
BFRAME_NULL_MUXER_DTS = "non monotonically increasing dts to muxer"

# 批量模式扫描的扩展名（监控导出的常见命名，实际格式由 probe 诊断决定）
VIDEO_EXTS = {
    ".mp4", ".hiv", ".dav", ".mpg", ".mpeg", ".ps", ".vob", ".dat",
    ".ts", ".m2ts", ".mts", ".m2t",
    ".264", ".265", ".h264", ".h265", ".hevc", ".avc", ".es", ".bin",
}
OUTPUT_SUFFIXES = ("_fixed.mp4", "_h264.mp4")


class FatalError(Exception):
    """可预期错误：单文件模式退出，批量模式记为单个文件失败后继续。"""

    def __init__(self, msg, code=1):
        super().__init__(msg)
        self.msg = msg
        self.code = code


def fail(msg, code=1):
    raise FatalError(msg, code)


def output_name(src):
    """输出保持原主文件名，扩展名统一为 .mp4（.hiv/.ts 等伪装扩展名不改会打不开）。"""
    return os.path.splitext(os.path.basename(src))[0] + ".mp4"


def default_outdir(src, is_dir, h264):
    """单文件: <同目录>/<主名>_fixed；目录: <目录名>_fixed。--h264 用 _h264 后缀。"""
    suffix = "_h264" if h264 else "_fixed"
    if is_dir:
        return os.path.normpath(src) + suffix
    parent, name = os.path.split(os.path.normpath(src))
    return os.path.join(parent, os.path.splitext(name)[0] + suffix)


def is_under(path, directory):
    try:
        return os.path.normcase(os.path.commonpath(
            [os.path.abspath(path), os.path.abspath(directory)])) == \
            os.path.normcase(os.path.abspath(directory))
    except ValueError:
        return False


def is_explicit_file(path):
    return os.path.splitext(path)[1].lower() in {".mp4", ".mov", ".m4v", ".mkv"}


def collect_files(root, recursive):
    """目录下待处理的录像文件，排除已生成的修复产物和隐藏文件。"""
    paths = []
    if recursive:
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = sorted(
                d for d in dirnames
                if not d.startswith(".") and not d.lower().endswith(("_fixed", "_h264")))
            for name in filenames:
                paths.append(os.path.join(dirpath, name))
    else:
        for name in os.listdir(root):
            p = os.path.join(root, name)
            if os.path.isfile(p):
                paths.append(p)
    picked = []
    for p in paths:
        name = os.path.basename(p)
        if name.startswith("."):
            continue
        if name.lower().endswith(OUTPUT_SUFFIXES):
            continue
        if os.path.splitext(name)[1].lower() not in VIDEO_EXTS:
            continue
        picked.append(p)
    return sorted(picked, key=lambda p: p.lower())


def find_tool(name, explicit=None):
    if explicit:
        if os.path.isfile(explicit):
            return explicit
        fail(f"--ffmpeg 指定的路径不存在: {explicit}", 2)
    p = shutil.which(name)
    if p:
        return p
    exe = name + (".exe" if os.name == "nt" else "")
    for d in runtime_tool_dirs():
        cand = os.path.join(d, exe)
        if os.path.isfile(cand):
            return cand
    cand = P.find_tool(name)  # 与 probe 共用同一顺序，保证两阶段版本一致
    if cand:
        return cand
    fail(f"找不到 {name}。请安装 ffmpeg（含 ffprobe），或用 --ffmpeg 指定路径。", 2)


def run(cmd, timeout=7200):
    # 打包成窗口型 exe 后没有控制台；给子进程 CREATE_NO_WINDOW，
    # 避免系统给它分配隐藏控制台——否则偶发 CTRL_C/CTRL_CLOSE 事件
    # 会把 ffmpeg 杀掉（退出码 0xC000013A），表现为随机验证失败。
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
    try:
        r = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True,
                           text=True, errors="replace", timeout=timeout,
                           creationflags=flags)
        return r.returncode, r.stdout, r.stderr
    except FileNotFoundError:
        fail(f"无法执行: {cmd[0]}")


def supports_fps_mode(ffmpeg):
    rc, out, err = run([ffmpeg, "-hide_banner", "-h", "full"], timeout=60)
    return "fps_mode" in (out or "") + (err or "")


def ffprobe_json(ffprobe, path, extra=(), diag=False):
    cmd = [ffprobe, "-v", "error", "-print_format", "json",
           "-show_format", "-show_streams", *extra, path]
    rc, out, err = run(cmd, timeout=300)
    if rc != 0:
        if diag:
            tail = (err.strip().splitlines() or [""])[-1][:200]
            print(f"[ffprobe] rc={rc} {path}: {tail}")
        return None
    try:
        return json.loads(out)
    except Exception as e:
        if diag:
            print(f"[ffprobe] JSON 解析失败（rc=0, {len(out)} 字节）: {e}; 开头: {out[:120]!r}")
        return None


def frame_hashes(ffmpeg, path, select_expr, fps_mode_args, input_extra):
    cmd = [ffmpeg, "-hide_banner", "-nostdin", "-v", "error", *input_extra, "-i", path,
           "-map", "0:v:0", "-vf", f"select='{select_expr}'", *fps_mode_args,
           "-f", "framemd5", "-"]
    rc, out, err = run(cmd)
    if rc != 0:
        return None, err
    hashes = [ln.split(",")[-1].strip() for ln in out.splitlines()
              if ln and not ln.startswith("#")]
    return hashes, err


def audio_params_ok(stream):
    """ffprobe 报出的音轨是否有可编码的采样参数。

    海康等 PS 录像中每 GOP 一条的 0xBD 私有流会被 ffprobe 误报成 mp2 音轨，
    sample_rate/channels 均为 0；这种流不是音频，不能进入 AAC 编码。
    """
    try:
        return int(stream.get("sample_rate") or 0) > 0 and int(stream.get("channels") or 0) > 0
    except (TypeError, ValueError):
        return False


def detect_info(ffprobe, path, probe_res):
    j = ffprobe_json(ffprobe, path)
    if j is None and probe_res.get("kind") == "raw-es":
        f = "hevc" if probe_res.get("codec_hint") == "hevc" else "h264"
        j = ffprobe_json(ffprobe, path, ("-f", f))
    video = None
    audios = []
    fake_audios = []
    duration = None
    if j:
        for s in j.get("streams", []):
            if s.get("codec_type") == "video" and video is None:
                video = s
            elif s.get("codec_type") == "audio":
                audios.append(s)
        try:
            duration = float(j.get("format", {}).get("duration"))
        except (TypeError, ValueError):
            duration = None
    fake_audios = [a for a in audios if not audio_params_ok(a)]
    audios = [a for a in audios if audio_params_ok(a)]
    vcodec = (video or {}).get("codec_name") or probe_res.get("codec_hint")
    if duration is None:
        ps = probe_res.get("ps") or {}
        duration = ps.get("pts_span_s")
    nb_frames = (video or {}).get("nb_frames")
    try:
        nb_frames = int(nb_frames)
    except (TypeError, ValueError):
        nb_frames = (probe_res.get("ps") or {}).get("frames_est")
    return {"video": video, "audios": audios, "fake_audios": fake_audios,
            "duration": duration, "vcodec": vcodec, "nb_frames": nb_frames}


def build_command(args, src, out, kind, info, ffmpeg, fps_mode_args):
    cmd = [ffmpeg, "-hide_banner", "-nostdin", "-y", "-fflags", "+genpts+discardcorrupt"]
    if kind == "raw-es":
        if not args.fps:
            fail("裸 H.264/H.265 流没有时间戳，请用 --fps 指定帧率（如 --fps 15）", 2)
        cmd += ["-f", "hevc" if info["vcodec"] == "hevc" else "h264", "-r", str(args.fps)]
    elif args.fps:
        cmd += ["-r", str(args.fps)]
    cmd += ["-i", src, "-map", "0:v:0"]

    keep_audio = args.audio != "drop" and info["audios"]
    if keep_audio:
        cmd += ["-map", "0:a?"]

    if args.h264:
        gop = 75
        try:
            num, den = str((info["video"] or {}).get("avg_frame_rate", "")).split("/")
            fps = float(num) / float(den)
            if 1 <= fps <= 120:
                gop = max(25, round(fps * 5))  # 5 秒一个关键帧，拖动更细
        except Exception:
            pass
        cmd += ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
                "-pix_fmt", "yuv420p", "-tag:v", "avc1", "-g", str(gop)]
    else:
        cmd += ["-c:v", "copy"]
        if info["vcodec"] == "hevc":
            cmd += ["-tag:v", "hvc1"]  # Windows/Apple/浏览器 HEVC 兼容性更好

    if keep_audio:
        need_aac = args.audio == "aac" or any(
            a.get("codec_name") not in MP4_AUDIO_OK for a in info["audios"])
        cmd += ["-c:a", "aac", "-b:a", "128k"] if need_aac else ["-c:a", "copy"]

    cmd += ["-video_track_timescale", "90000", "-movflags", "+faststart",
            "-map_metadata", "-1", *fps_mode_args]
    # 不显式加 -avoid_negative_ts make_zero：mp4 muxer 会用 edit list 把时间轴归零；
    # make_zero 在含 B 帧的 H.264 流上会把起点抬到首帧 DTS 偏移（如 0.133s），
    # 导致 start_time != 0、验证失败。
    cmd += [out]
    return cmd


def psnr_windows(ffmpeg, out, src, select_expr, input_extra):
    """转码输出与原片的平均 PSNR（按帧号窗口对齐）。"""
    fc = (f"[0:v]select='{select_expr}',setpts=N[a];"
          f"[1:v]select='{select_expr}',setpts=N[b];[a][b]psnr")
    cmd = [ffmpeg, "-hide_banner", "-nostdin", "-v", "info",
           "-i", out, *input_extra, "-i", src, "-filter_complex", fc, "-f", "null", "-"]
    rc, so, se = run(cmd, timeout=5400)
    for line in reversed(se.splitlines()):
        if "average:" in line:
            try:
                return float(line.split("average:")[1].split()[0])
            except Exception:
                return None
    return None


def best_shift(a, b, max_shift=60):
    """在 ±max_shift 帧内找 a 与 b 的最佳对齐，返回 (shift, 匹配数, 重叠数)。"""
    best_s, best_n, best_ov = 0, -1, 0
    for s in range(-max_shift, max_shift + 1):
        idx = [i for i in range(len(a)) if 0 <= i + s < len(b)]
        n = sum(1 for i in idx if a[i] == b[i + s])
        if n > best_n or (n == best_n and len(idx) > best_ov):
            best_s, best_n, best_ov = s, n, len(idx)
    return best_s, best_n, best_ov


def verify(ffmpeg, ffprobe, src, out, kind, info, fps_mode_args, input_extra, transcoded=False):
    checks = []

    def add(name, ok, detail=""):
        checks.append((name, ok, detail))
        print(f"[verify] {name:<28} {'PASS' if ok else 'FAIL'}  {detail}")

    # 1) 输出流信息
    j = ffprobe_json(ffprobe, out, diag=True)
    oinfo = j["streams"][0] if j and j.get("streams") else {}
    try:
        dur = float(j["format"]["duration"]) if j else 0
    except Exception:
        dur = 0
    start = (j or {}).get("format", {}).get("start_time")
    add("输出可解析", bool(j), f"duration={dur:.2f}s start={start} tag={oinfo.get('codec_tag_string')}")
    add("时长 > 0", dur > 0, "")
    try:
        add("时间轴从 0 开始", start is not None and abs(float(start)) < 0.1, f"start_time={start}")
    except ValueError:
        add("时间轴从 0 开始", False, f"start_time={start}")

    # 2) 完整解码。含 B 帧的流解码后按显示顺序交给 null muxer 时，dts 会短暂
    # 回退并打印 "non monotonically increasing dts to muxer"；这是 null 输出端
    # 的时序提示，不是解码错误（-xerror 遇真正的解码错误仍会非 0 退出）。
    rc, sout, serr = run([ffmpeg, "-hide_banner", "-nostdin", "-v", "error", "-xerror",
                          "-i", out, "-f", "null", "-"], timeout=5400)
    raw_lines = [l for l in serr.splitlines() if l.strip()]
    benign = [l for l in raw_lines if BFRAME_NULL_MUXER_DTS in l]
    err_lines = [l for l in raw_lines if l not in benign]
    detail = ""
    if err_lines:
        detail = f"{len(err_lines)} 行错误，首行: {err_lines[0][:120]}"
    elif benign:
        detail = f"已忽略 {len(benign)} 行 null muxer DTS 时序提示（B 帧流正常）"
    add("完整解码无错误", rc == 0 and not err_lines, detail)

    # 3) 帧内容一致性：按帧号取窗口比较哈希（不能用 -ss 对比，落点会不同）
    nf = None
    try:
        nf = int(oinfo.get("nb_frames"))
    except (TypeError, ValueError):
        nf = info.get("nb_frames")
    if nf and nf > 20:
        n0 = max(0, nf // 2 - 30)
        expr = f"between(n,{n0},{n0 + 59})"
        if transcoded:
            psnr = psnr_windows(ffmpeg, out, src, expr, input_extra)
            add("帧内容一致性(PSNR)", psnr is not None and psnr >= 30.0,
                f"平均 PSNR={psnr if psnr is not None else 'N/A'} dB（转码有损，>=30 视为合格）")
        else:
            hs_new, err1 = frame_hashes(ffmpeg, out, expr, fps_mode_args, [])
            hs_src, err2 = frame_hashes(ffmpeg, src, expr, fps_mode_args, input_extra)
            if hs_new is None or hs_src is None:
                add("帧内容一致性", False, (err1 or err2 or "")[:160])
            else:
                shift, matched, overlap = best_shift(hs_new, hs_src)
                detail = f"{matched}/{overlap} 帧哈希一致" + (
                    f"，整体偏移 {shift} 帧（源文件 edit list 裁剪差异）" if shift else "")
                add("帧内容一致性", overlap >= 30 and matched >= 0.95 * overlap, detail)
    else:
        add("帧内容一致性", True, "跳过（帧数未知）")

    # 4) 随机跳转
    ok_seek = 0
    details = []
    if dur > 0:
        for frac in (0.02, 0.35, 0.70, 0.97):
            t = dur * frac
            rc, so, se = run([ffmpeg, "-hide_banner", "-nostdin", "-v", "error",
                              "-ss", f"{t:.2f}", "-i", out, "-frames:v", "1",
                              "-vf", "signalstats,metadata=print:file=-", "-f", "null", "-"],
                             timeout=300)
            yavg = [l.split("=")[1] for l in so.splitlines() if "YAVG" in l]
            if yavg:
                ok_seek += 1
                details.append(f"{t:.0f}s:YAVG={yavg[0]}")
            else:
                tail = (se.strip().splitlines() or [""])[-1][:80]
                details.append(f"{t:.0f}s:失败 rc={rc} {tail}".rstrip())
    add("随机跳转", ok_seek == 4, ",".join(details))

    # 5) MP4 索引结构
    mp = P.probe(out).get("mp4") or {}
    add("索引结构 faststart+stss", bool(mp.get("faststart")) and (mp.get("keyframes") or 0) > 0,
        f"moov@{mp.get('moov')} mdat@{mp.get('mdat')} 关键帧={mp.get('keyframes')}")

    return all(c[1] for c in checks), checks


def resolve_tools(args):
    ffmpeg = find_tool("ffmpeg", args.ffmpeg)
    probe_path = None
    if args.ffmpeg:
        cand = os.path.join(os.path.dirname(ffmpeg),
                            os.path.basename(ffmpeg).replace("ffmpeg", "ffprobe"))
        probe_path = cand if os.path.isfile(cand) else None
    ffprobe = find_tool("ffprobe", probe_path)
    fps_mode_args = ["-fps_mode", "passthrough"] if supports_fps_mode(ffmpeg) else ["-vsync", "0"]
    return {"ffmpeg": ffmpeg, "ffprobe": ffprobe, "fps_mode_args": fps_mode_args}


def process_one(src, out, args, tools):
    """诊断 + 重封装 + 验证。返回 {status: ok|skipped|failed|dry, reason, out}。

    可预期错误抛 FatalError；单文件模式据此退出，批量模式记为单个失败。
    """
    t0 = time.time()
    print(f"[诊断] {src}")
    pres = P.probe(src)
    print(f"       容器: {pres['container']} [{pres['kind']}]  编码: {pres.get('codec_hint') or '?'}")
    for w in pres.get("warnings", []):
        print(f"       注意: {w}")
    kind = pres["kind"]

    if kind == "mpeg-ts" and (pres.get("ts") or {}).get("scrambled"):
        fail("TS 流被加扰（加密），ffmpeg 无法修复；需要设备端导出密钥或明文录像", 3)

    if kind == "mp4" and not args.force and not args.h264:
        mp = pres.get("mp4") or {}
        if mp.get("faststart") and (mp.get("keyframes") or 0) > 0:
            print("       已经是带索引的标准 MP4，无需重封装。")
            return {"status": "skipped", "reason": "已是带索引的标准 MP4", "out": out}

    ffmpeg = tools["ffmpeg"]
    ffprobe = tools["ffprobe"]
    fps_mode_args = tools["fps_mode_args"]

    print("[读取] 流信息")
    info = detect_info(ffprobe, src, pres)
    if not info["video"] and not info["vcodec"]:
        fail("未识别到视频流：文件可能不是录像（或已损坏/为纯音频）。先用 probe_recording.py 诊断。", 3)
    dur_txt = f"{info['duration']:.2f}s" if isinstance(info["duration"], (int, float)) else "?"
    print(f"       编码={info['vcodec']} 时长={dur_txt} 帧数={info['nb_frames'] or '?'} "
          f"音频={[a.get('codec_name') for a in info['audios']] or '无'}")
    if info["fake_audios"]:
        names = "/".join(str(a.get("codec_name")) for a in info["fake_audios"])
        keep = "其余有效音轨照常保留" if info["audios"] else "输出将无音轨"
        print(f"       注意: ffprobe 报出 {names} 音轨但 sample_rate/channels 为 0"
              f"（海康常见的 0xBD 每 GOP 元数据被误报），非真实音轨，已跳过；{keep}。")

    input_extra = []
    if kind == "raw-es":
        input_extra = ["-f", "hevc" if info["vcodec"] == "hevc" else "h264"]
        if args.fps:
            input_extra += ["-r", str(args.fps)]

    cmd = build_command(args, src, out, kind, info, ffmpeg, fps_mode_args)
    print("[重封装]" + ("（H.264 转码，耗时较长）" if args.h264 else "（流拷贝，无损）"))
    if args.dry_run:
        print("       " + " ".join(f'"{c}"' if " " in c else c for c in cmd))
        return {"status": "dry", "reason": "dry-run 未写入", "out": out}
    try:
        os.makedirs(os.path.dirname(out), exist_ok=True)
    except OSError as e:
        fail(f"无法创建输出目录 {os.path.dirname(out)}: {e}")
    rc, sout, serr = run(cmd, timeout=14400)
    if rc != 0 or not os.path.exists(out):
        tail = "\n".join(serr.strip().splitlines()[-8:])
        fail(f"ffmpeg 失败 (exit={rc})\n{tail}")
    size_mb = os.path.getsize(out) / 1048576
    print(f"       完成: {out}  ({size_mb:.1f} MiB, {time.time()-t0:.1f}s)")

    if args.no_verify:
        print("[验证] 跳过 (--no-verify)")
        return {"status": "ok", "reason": "未验证", "out": out}

    print("[验证]")
    ok, checks = verify(ffmpeg, ffprobe, src, out, kind, info, fps_mode_args, input_extra,
                        transcoded=args.h264)
    if not ok:
        bad = [c[0] for c in checks if not c[1]]
        return {"status": "failed", "reason": "验证失败: " + "、".join(bad), "out": out}
    return {"status": "ok", "reason": "", "out": out}


def run_single(src, args):
    if not os.path.isfile(src):
        fail(f"文件不存在: {src}", 2)
    if os.path.getsize(src) == 0:
        fail("文件为空（0 字节）", 2)
    if args.output:
        if os.path.isdir(args.output) or not is_explicit_file(args.output):
            out = os.path.join(os.path.abspath(args.output), output_name(src))
        else:
            out = os.path.abspath(args.output)  # 兼容旧用法：-o 直接给文件名
    else:
        out = os.path.join(default_outdir(src, False, args.h264), output_name(src))
    out = os.path.abspath(out)
    if os.path.normcase(out) == os.path.normcase(src):
        fail("输出路径不能与源文件相同", 2)
    if os.path.exists(out) and not args.force:
        fail(f"输出已存在: {out}（用 --force 覆盖，或换一个输出目录）", 2)
    tools = resolve_tools(args)
    res = process_one(src, out, args, tools)
    print("-" * 60)
    if res["status"] == "skipped":
        print("      若仍不能拖动：换播放器（VLC/PotPlayer）或检查 HEVC 解码器；")
        print("      如果播放器不支持 HEVC，加 --h264 转成 H.264。")
        return 0
    if res["status"] == "dry":
        return 0
    print(f"结果: {'全部通过' if res['status'] == 'ok' else '存在失败项，请查看上面的 FAIL 行'}")
    print(f"输出: {res['out']}")
    return 0 if res["status"] == "ok" else 1


def fmt_secs(s):
    s = int(s)
    if s >= 3600:
        return f"{s // 3600}h{(s % 3600) // 60:02d}m"
    if s >= 60:
        return f"{s // 60}m{s % 60:02d}s"
    return f"{s}s"


def run_batch(root, args, cancel=None, stats=None):
    """批量修复。cancel 为 threading.Event 时，每个文件开始前检查；
    stats 为 dict 时回填结果供 GUI 使用。"""
    outdir = os.path.abspath(args.output) if args.output else default_outdir(root, True, args.h264)
    if os.path.normcase(outdir) == os.path.normcase(root):
        fail("输出目录不能与源目录相同（输出文件会与源文件同名）", 2)
    if is_under(outdir, root):
        fail(f"输出目录不能位于源目录内部: {outdir}"
             f"（请输出到源目录之外，如源目录旁的 <目录名>_fixed）", 2)
    if is_under(root, outdir):
        fail(f"输出目录不能包含源目录: {outdir}（源目录位于输出目录内部）", 2)
    if os.path.exists(outdir) and not os.path.isdir(outdir):
        fail(f"批量模式下 -o 必须是目录: {outdir}", 2)
    files = [p for p in collect_files(root, args.recursive) if not is_under(p, outdir)]
    total_bytes = sum(os.path.getsize(p) for p in files)
    print(f"[批量] {root}")
    print(f"       模式: {'递归子目录' if args.recursive else '仅当前目录'}"
          f"  文件: {len(files)} 个  {total_bytes / 1048576:.1f} MiB")
    print(f"       输出目录: {outdir}（文件名保持不变）")
    if not files:
        print("       没有找到可处理的录像文件（支持 .mp4/.hiv/.dav/.ts/.264/.265 等）")
        if stats is not None:
            stats.update(total=0, completed=0, ok=0, skipped=0, dry=0,
                         failed=[], outdir=outdir, elapsed=0, interrupted=False)
        return 0

    tools = resolve_tools(args)
    results = []
    seen = {}
    t0 = time.time()
    interrupted = False
    try:
        for i, src in enumerate(files, 1):
            if cancel is not None and cancel.is_set():
                interrupted = True
                print("[批量] 收到停止请求，结束后续文件处理")
                break
            rel = os.path.relpath(src, root)
            print(f"\n[{i}/{len(files)}] {rel}")
            out = os.path.abspath(os.path.join(
                outdir, os.path.dirname(rel), output_name(src)))

            if os.path.getsize(src) == 0:
                results.append((src, "failed", "文件为空（0 字节）"))
                print("       ERROR: 文件为空（0 字节）")
                continue
            key = os.path.normcase(out)
            if key in seen:
                reason = f"输出文件名冲突: {os.path.basename(out)} 已被 {os.path.basename(seen[key])} 占用"
                results.append((src, "failed", reason))
                print(f"       ERROR: {reason}")
                continue
            seen[key] = src
            if os.path.exists(out) and not args.force:
                results.append((src, "skipped", "输出已存在（断点续跑，--force 覆盖）"))
                print(f"       跳过: 输出已存在 {out}")
                continue
            try:
                res = process_one(src, out, args, tools)
                results.append((src, res["status"], res["reason"]))
            except FatalError as e:
                results.append((src, "failed", e.msg))
                print(f"       ERROR: {e.msg}")
    except KeyboardInterrupt:
        interrupted = True
        print("\n[批量] 已中断（已完成的文件保留），下面汇总已完成部分")

    ok = sum(1 for _, s, _ in results if s == "ok")
    skipped = sum(1 for _, s, _ in results if s == "skipped")
    dry = sum(1 for _, s, _ in results if s == "dry")
    failed = [(p, r) for p, s, r in results if s == "failed"]
    print()
    print("=" * 64)
    print(f"批量结果: 共 {len(files)} 个，通过 {ok}，跳过 {skipped}，失败 {len(failed)}"
          + (f"，dry-run {dry}" if dry else "")
          + f"，用时 {fmt_secs(time.time() - t0)}")
    if failed:
        print("失败清单:")
        for p, r in failed:
            print(f"  - {os.path.relpath(p, root)}: {r.splitlines()[0]}")
    if stats is not None:
        stats.update(total=len(files), completed=len(results), ok=ok, skipped=skipped,
                     dry=dry, failed=failed, outdir=outdir,
                     elapsed=time.time() - t0, interrupted=interrupted)
    if interrupted or failed:
        return 130 if interrupted else 1
    return 0


def main():
    ap = argparse.ArgumentParser(
        description="重封装监控录像为可拖动的标准 MP4（文件或目录批量）")
    ap.add_argument("input", help="录像文件；或目录（批量模式）")
    ap.add_argument("-o", "--output",
                    help="输出目录（单文件也可给 .mp4 结尾的完整文件名）；"
                         "默认在源目录旁新建 <名>_fixed")
    ap.add_argument("--recursive", action="store_true", help="批量模式递归子目录")
    ap.add_argument("--ffmpeg")
    ap.add_argument("--fps", type=float, help="裸流输入时的帧率")
    ap.add_argument("--h264", action="store_true", help="转码为 H.264（播放器不支持 HEVC 时）")
    ap.add_argument("--audio", choices=["keep", "drop", "aac"], default="keep")
    ap.add_argument("--force", action="store_true",
                    help="已是标准 MP4 也强制重封装；覆盖已存在的输出")
    ap.add_argument("--no-verify", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    src = os.path.abspath(args.input)
    try:
        if os.path.isdir(src):
            sys.exit(run_batch(src, args))
        if not os.path.exists(src):
            fail(f"路径不存在: {src}", 2)
        sys.exit(run_single(src, args))
    except FatalError as e:
        print(f"ERROR: {e.msg}")
        sys.exit(e.code)



if __name__ == "__main__":
    main()
