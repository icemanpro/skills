#!/usr/bin/env python3
"""Recover Hikvision indexed NVR storage into seekable, per-day MP4 files.

Read-only with respect to the source tree.  All outputs go to a sibling
recovery directory.  Each day is staged, fully verified, then atomically
published; failed days keep their work files for diagnosis.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import math
import os
import re
import shutil
import struct
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

from hik_index import parse as parse_index, utc

CHUNK = 8 * 1024 * 1024
# Resolved by find_tool() in main(); --ffmpeg/--ffprobe override, otherwise PATH
# and the usual install locations are searched.  Never download ffmpeg silently.
FFMPEG: Path | None = None
FFPROBE: Path | None = None

# 与 scripts/probe_recording.py、scripts/fix_recording.py 保持同一顺序：
# 较新的独立安装优先，EVCapture 自带的老版本只作最后回退。
TOOL_ROOTS = [r"C:\tools", r"D:\tools"]  # glob <root>/ffmpeg*/bin, newest name wins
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


def find_tool(name: str, explicit: str | None = None) -> Path | None:
    if explicit:
        p = Path(explicit)
        return p if p.is_file() else None
    p = shutil.which(name)
    if p:
        return Path(p)
    exe = name + (".exe" if os.name == "nt" else "")
    cands = []
    # 先找较新的独立安装（C:\tools|D:\tools），再回退到 EVCapture 等自带的老版本
    for root in TOOL_ROOTS:
        try:
            cands += sorted(Path(root).glob(f"ffmpeg*/bin/{exe}"), reverse=True)
        except OSError:
            pass
    for d in TOOL_DIRS:
        cands.append(Path(d) / exe)
    return next((c for c in cands if c.is_file()), None)
SAFE_CODECS_COPY = {"aac", "mp3", "ac3", "eac3", "alac"}
AUDIO_REENCODE = {"pcm_s16le", "pcm_s16be", "pcm_alaw", "pcm_mulaw",
                  "g711", "g722", "adpcm_g726", "adpcm_g721"}


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for b in iter(lambda: f.read(CHUNK), b""):
            h.update(b)
    return h.hexdigest()


def md5_file(path: Path) -> str:
    h = hashlib.md5()
    with path.open("rb") as f:
        for b in iter(lambda: f.read(CHUNK), b""):
            h.update(b)
    return h.hexdigest()


def backup_stamp() -> str:
    return datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S.%fZ")


def move_to_backup(path: Path, backup_dir: Path) -> Path | None:
    """Move an existing artifact aside without deleting the previous good copy."""
    if not path.exists():
        return None
    backup_dir.mkdir(parents=True, exist_ok=True)
    target = backup_dir / path.name
    if target.exists():
        target = backup_dir / f"{path.name}.{backup_stamp()}"
    shutil.move(str(path), str(target))
    return target


def backup_segment_artifacts(out: Path, day: str, key: str,
                             mp4: Path, ps: Path) -> Path:
    backup_dir = out / ".backups" / day / backup_stamp() / key
    move_to_backup(mp4, backup_dir)
    move_to_backup(ps, backup_dir)
    return backup_dir


def backup_day_artifacts(out: Path, day: str, final: Path,
                         staging: Path, work: Path,
                         evidence: Path, report: Path) -> Path:
    backup_dir = out / ".backups" / day / backup_stamp() / "day"
    for path in (final, staging, work, evidence, report):
        move_to_backup(path, backup_dir)
    return backup_dir


def run(cmd: list[str], timeout: int | None = None) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, capture_output=True, text=True, errors="replace",
                          timeout=timeout)


def probe(path: Path, count_frames: bool = False) -> dict:
    cmd = [str(FFPROBE), "-v", "error"]
    if count_frames:
        cmd += ["-count_frames"]
    cmd += ["-show_streams", "-show_format", "-of", "json", str(path)]
    p = run(cmd, timeout=1800)
    if p.returncode != 0:
        raise RuntimeError(f"ffprobe failed for {path}: {p.stderr[:800]}")
    return json.loads(p.stdout)


def stream_summary(info: dict) -> dict:
    out = {"format": {}, "streams": []}
    fmt = info.get("format", {})
    for k in ("format_name", "duration", "size", "start_time"):
        if k in fmt:
            out["format"][k] = fmt[k]
    for s in info.get("streams", []):
        d = {k: s.get(k) for k in (
            "index", "codec_type", "codec_name", "codec_tag_string", "profile",
            "width", "height", "pix_fmt", "r_frame_rate", "avg_frame_rate",
            "nb_frames", "nb_read_frames", "start_time", "duration",
            "sample_rate", "channels", "channel_layout") if k in s}
        out["streams"].append(d)
    return out


def stream_signature(stream: dict) -> tuple:
    """Fields that must remain identical when independently remuxed segments join."""
    base = tuple(stream.get(k) for k in (
        "codec_type", "codec_name", "codec_tag_string", "profile"))
    if stream.get("codec_type") == "video":
        # Frame-rate metadata is VFR-specific and varies per segment; the
        # concat demuxer preserves each segment's timestamps.
        return base + tuple(stream.get(k) for k in ("width", "height", "pix_fmt"))
    return base + tuple(stream.get(k) for k in (
        "sample_rate", "channels", "channel_layout"))


BENIGN_DECODE_LINES = (
    "Application provided invalid, non monotonically increasing dts to muxer",
)


def real_decode_errors(text: str) -> list[str]:
    return [line for line in text.splitlines()
            if line.strip() and not any(b in line for b in BENIGN_DECODE_LINES)]


def full_decode(path: Path, log_path: Path | None = None) -> tuple[bool, str, int]:
    cmd = [str(FFMPEG), "-v", "error", "-xerror", "-i", str(path),
           "-map", "0", "-f", "null", "-", "-progress", "pipe:1"]
    try:
        p = run(cmd, timeout=7200)
    except subprocess.TimeoutExpired:
        return False, "TIMEOUT", 0
    text = p.stderr.strip()
    frames = 0
    for line in p.stdout.splitlines():
        if line.startswith("frame="):
            try:
                frames = int(line.split("=", 1)[1])
            except ValueError:
                pass
    if log_path is not None:
        log_path.parent.mkdir(parents=True, exist_ok=True)
        log_path.write_text(text, encoding="utf-8", errors="replace")
    ok = p.returncode == 0 and not real_decode_errors(text) and frames > 0
    return ok, text[:4000], frames


def decode_framemd5(path: Path, timeout: int = 7200) -> tuple[bool, str, list[str]]:
    """Decode video frames and return per-frame MD5 hashes."""
    cmd = [str(FFMPEG), "-v", "error", "-xerror", "-i", str(path),
           "-map", "0:v:0", "-fps_mode", "passthrough", "-f", "framemd5", "-"]
    try:
        p = run(cmd, timeout=timeout)
    except subprocess.TimeoutExpired:
        return False, "TIMEOUT", []
    hashes = []
    for line in p.stdout.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        parts = [x.strip() for x in line.split(",")]
        if len(parts) >= 6 and parts[-1]:
            hashes.append(parts[-1])
    text = p.stderr.strip()
    ok = p.returncode == 0 and not real_decode_errors(text) and bool(hashes)
    return ok, text[:4000], hashes


def frame_hash_digest(hashes: list[str]) -> str:
    h = hashlib.sha256()
    for value in hashes:
        h.update(value.encode("ascii", errors="replace"))
        h.update(b"\n")
    return h.hexdigest()


def compare_frame_hashes(src: list[str], out: list[str], max_shift: int = 60) -> dict:
    if not src or not out:
        return {"ok": False, "offset": None, "matches": 0, "compared": 0, "ratio": 0.0}
    best = None
    for shift in range(-max_shift, max_shift + 1):
        src_start = max(0, -shift)
        out_start = max(0, shift)
        count = min(len(src) - src_start, len(out) - out_start)
        if count <= 0:
            continue
        matches = sum(1 for i in range(count) if src[src_start + i] == out[out_start + i])
        ratio = matches / count
        candidate = (matches, ratio, -abs(shift), shift, count)
        if best is None or candidate > best:
            best = candidate
    if best is None:
        return {"ok": False, "offset": None, "matches": 0, "compared": 0, "ratio": 0.0}
    matches, ratio, _, shift, count = best
    coverage = count / min(len(src), len(out))
    return {"ok": ratio == 1.0 and coverage == 1.0,
            "offset": shift, "matches": matches, "compared": count,
            "ratio": round(ratio, 6), "coverage": round(coverage, 6)}


def extract_range(src: Path, dst: Path, start: int, end: int) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    with src.open("rb") as fi, dst.open("wb") as fo:
        fi.seek(start)
        left = end - start
        while left > 0:
            b = fi.read(min(CHUNK, left))
            if not b:
                raise EOFError(f"unexpected EOF reading {src} at {start + (end-start-left)}")
            fo.write(b)
            left -= len(b)


def is_ps_pack_boundary(path: Path, offset: int, allow_eof: bool = False) -> bool:
    """Validate an exclusive range boundary against a complete MPEG-PS pack header."""
    size = path.stat().st_size
    if offset < 0 or offset > size:
        return False
    if offset == size:
        return allow_eof
    with path.open("rb") as f:
        f.seek(offset)
        data = f.read(14 + 7 + 4)
    if len(data) < 14 or data[:4] != b"\x00\x00\x01\xba":
        return False
    # MPEG-2 pack header starts with '01'; byte 13 carries the stuffing length.
    if data[4] & 0xC0 != 0x40:
        return False
    stuffing = data[13] & 0x07
    header_len = 14 + stuffing
    if len(data) < header_len + 4:
        return False
    # A real pack header is immediately followed by another PS start code.
    # Hikvision fills the declared stuffing area with non-0xFF bytes, so the
    # length and following start code are the reliable structural checks.
    if data[header_len:header_len + 3] != b"\x00\x00\x01":
        return False
    stream_id = data[header_len + 3]
    return (stream_id in {0xBA, 0xBB, 0xBC, 0xBD, 0xBE, 0xBF}
            or 0xC0 <= stream_id <= 0xEF
            or 0xF0 <= stream_id <= 0xFD)


def set_safe_range(seg: dict, start: int, end: int) -> None:
    """Update a segment range and invalidate verification tied to the old range."""
    if (seg.get("safe_start_offset") == start
            and seg.get("safe_end_offset") == end):
        return
    seg["safe_start_offset"] = start
    seg["safe_end_offset"] = end
    seg["status"] = "pending"
    seg.pop("verification", None)
    seg.pop("verified_start_offset", None)
    seg.pop("verified_end_offset", None)
    seg.pop("error", None)


TAIL_WINDOW = 4 * 1024 * 1024
FILLER_MIN_RUN = 64 * 1024
PACK_LOOKBACK = 1024 * 1024
MAX_TAIL_TRIM = 8 * 1024 * 1024


def trailing_filler_start(src: Path, lower: int, end: int,
                          window: int = TAIL_WINDOW,
                          min_run: int = FILLER_MIN_RUN) -> int | None:
    """Absolute offset where the repeated-byte padding run reaching `end` starts.

    Fixed-capacity Hikvision files pad the end of a write block with one repeated
    byte (0xFF, sometimes 0xF2).  When an index record's end offset points past
    the real stream data, that padding is what makes a full decode fail.
    """
    if end - lower < min_run:
        return None
    start = max(lower, end - window)
    with src.open("rb") as f:
        f.seek(start)
        buf = f.read(end - start)
    if len(buf) < min_run:
        return None
    value = buf[-1]
    i = len(buf) - 1
    while i >= 0 and buf[i] == value:
        i -= 1
    run = len(buf) - 1 - i
    if run < min_run or run >= len(buf):
        return None
    return start + i + 1


def last_pack_boundary_at_or_before(src: Path, pos: int, lower: int,
                                    window: int = PACK_LOOKBACK) -> int | None:
    """Largest validated PS pack-header offset <= pos and > lower."""
    start = max(lower, pos - window)
    with src.open("rb") as f:
        f.seek(start)
        buf = f.read(pos - start + 1)
    for m in reversed(list(re.finditer(b"\x00\x00\x01\xba", buf))):
        cand = start + m.start()
        if cand <= lower:
            break
        if is_ps_pack_boundary(src, cand, allow_eof=True):
            return cand
    return None


def count_video_packets(path: Path) -> int | None:
    """Demux-only packet count; used to tell tail damage from head damage."""
    cmd = [str(FFPROBE), "-v", "error", "-select_streams", "v:0", "-count_packets",
           "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", str(path)]
    try:
        p = run(cmd, timeout=1800)
    except Exception:
        return None
    text = p.stdout.strip()
    try:
        return int(text.split(",")[0])
    except (ValueError, IndexError):
        return None


def tail_trim_candidate(src: Path, seg: dict) -> tuple[int | None, dict]:
    """Where to cut a segment whose decode only fails at the very end."""
    info: dict = {}
    end = int(seg["safe_end_offset"])
    lower = int(seg["safe_start_offset"])
    filler = trailing_filler_start(src, lower, end)
    if filler is not None:
        cand = last_pack_boundary_at_or_before(src, filler, lower)
        if cand is not None and end - cand <= MAX_TAIL_TRIM:
            info = {"filler_start": filler, "padding_bytes": end - filler,
                    "dropped_data_bytes": filler - cand, "rule": "trailing_padding_pack_boundary"}
            return cand, info
    idrs = find_safe_idrs(src, max(lower, end - TAIL_WINDOW * 8), end)
    cands = [x for x in idrs if lower < x < end]
    if cands and end - cands[-1] <= MAX_TAIL_TRIM:
        info = {"filler_start": None, "padding_bytes": None,
                "dropped_data_bytes": end - cands[-1], "rule": "last_closed_gop"}
        return cands[-1], info
    return None, info


def reset_failed_speculation(seg: dict) -> None:
    """Drop prefix/end trims a previous failed run guessed at.

    Only an explicitly verified or override-approved range may survive; otherwise
    a failed tail experiment would permanently discard good frames at the head.
    """
    if seg.get("status") != "failed":
        return
    if (seg.get("safe_start_offset") != seg["index_start_offset"]
            or seg.get("safe_end_offset") != seg["index_end_offset"]):
        seg["safe_start_offset"] = seg["index_start_offset"]
        seg["safe_end_offset"] = seg["index_end_offset"]
        seg["removed_prefix_bytes"] = 0
    seg["status"] = "pending"
    seg.pop("verification", None)
    seg.pop("verified_start_offset", None)
    seg.pop("verified_end_offset", None)
    seg.pop("error", None)
    for k in ("salvaged", "salvage_kind", "salvage_reason", "salvage_notes",
              "tail_padding_bytes", "tail_trim_rule",
              "dropped_data_bytes", "dropped_frames_estimate", "removed_suffix_bytes"):
        seg.pop(k, None)


def find_safe_idrs(src: Path, start: int, end: int,
                   max_scan: int = 32 * 1024 * 1024) -> list[int]:
    """Return absolute pack-header offsets for closed-GOP IDRs with VPS/SPS/PPS."""
    with src.open("rb") as f:
        f.seek(start)
        d = f.read(min(max_scan, end - start))
    ba = [m.start() for m in re.finditer(b"\x00\x00\x01\xba", d)]
    if not ba:
        return []
    nals = []
    for m in re.finditer(b"\x00\x00\x01(.)", d, re.DOTALL):
        b = m.group(1)[0]
        if b in (0x40, 0x42, 0x44, 0x26, 0x28):
            nals.append((m.start(), b))
    seen = set()
    out = []
    for pos, b in nals:
        if b == 0x40:
            seen.add("vps")
        elif b == 0x42:
            seen.add("sps")
        elif b == 0x44:
            seen.add("pps")
        elif b in (0x26, 0x28):
            if seen >= {"vps", "sps", "pps"}:
                # Pack header that contains this parameter-set/IDR group.
                prev = [x for x in ba if x <= pos]
                if prev:
                    out.append(start + prev[-1])
            seen.clear()
    # De-duplicate while preserving order.
    return sorted(set(out))


def mp4_boxes_stss(path: Path) -> dict:
    top = []
    stss = 0
    with path.open("rb") as f:
        size = path.stat().st_size
        while f.tell() + 8 <= size:
            pos = f.tell()
            h = f.read(8)
            if len(h) < 8:
                break
            sz, typ = struct.unpack(">I4s", h)
            head = 8
            if sz == 1:
                b = f.read(8)
                if len(b) < 8:
                    break
                sz = struct.unpack(">Q", b)[0]
                head = 16
            if sz == 0:
                sz = size - pos
            if sz < head:
                break
            top.append({"type": typ.decode("latin1"), "offset": pos, "size": sz})
            if typ == b"moov":
                f.seek(pos + head)
                moov = f.read(sz - head)
                stss = _find_stss(moov)
            f.seek(pos + sz)
    return {"top": top, "stss": stss,
            "moov_before_mdat": _moov_before_mdat(top)}


def _find_stss(data: bytes) -> int:
    containers = {b"moov", b"trak", b"mdia", b"minf", b"stbl", b"edts", b"dinf"}

    def walk(start: int, end: int) -> int:
        i = start
        while i + 8 <= end:
            sz, typ = struct.unpack_from(">I4s", data, i)
            head = 8
            if sz == 1:
                if i + 16 > end:
                    break
                sz = struct.unpack_from(">Q", data, i + 8)[0]
                head = 16
            if sz == 0:
                sz = end - i
            if sz < head or i + sz > end:
                break
            if typ == b"stss" and sz >= head + 8:
                return struct.unpack_from(">I", data, i + head + 4)[0]
            if typ in containers:
                found = walk(i + head, i + sz)
                if found:
                    return found
            i += sz
        return 0

    return walk(0, len(data))


def _moov_before_mdat(top: list[dict]) -> bool:
    types = [x["type"] for x in top]
    return "moov" in types and "mdat" in types and types.index("moov") < types.index("mdat")


def timestamp_check(path: Path, mode: str, select: str = "v:0") -> dict:
    """Stream ffprobe output and verify strict monotonicity."""
    if mode == "packets":
        entries = "packet=dts_time"
    else:
        entries = "frame=best_effort_timestamp_time"
    cmd = [str(FFPROBE), "-v", "error", "-select_streams", select,
           "-show_" + mode, "-show_entries", entries, "-of", "csv=p=0", str(path)]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            text=True, errors="replace")
    prev = None
    count = 0
    invalid = 0
    bad = []
    assert proc.stdout is not None
    for line in proc.stdout:
        line = line.strip().strip(",")
        if not line:
            continue
        try:
            v = float(line)
        except ValueError:
            invalid += 1
            if len(bad) < 10:
                bad.append({"index": count, "invalid": line})
            continue
        if not math.isfinite(v):
            invalid += 1
            if len(bad) < 10:
                bad.append({"index": count, "invalid": line})
            continue
        count += 1
        if prev is not None and v <= prev:
            if len(bad) < 10:
                bad.append({"index": count - 1, "previous": prev, "current": v})
        prev = v
    err = proc.stderr.read() if proc.stderr is not None else ""
    rc = proc.wait()
    return {"ok": rc == 0 and not bad and invalid == 0 and count > 0,
            "count": count, "invalid": invalid,
            "nonmonotonic": bad, "returncode": rc, "stderr": err[:500]}


def random_seek_checks(path: Path, evidence_dir: Path, duration: float) -> list[dict]:
    evidence_dir.mkdir(parents=True, exist_ok=True)
    checks = []
    for pct in (2, 35, 70, 97):
        t = duration * pct / 100.0
        out = evidence_dir / f"seek_{pct:02d}.png"
        cmd = [str(FFMPEG), "-y", "-v", "error", "-ss", f"{t:.3f}",
               "-i", str(path), "-frames:v", "1", str(out)]
        p = run(cmd, timeout=300)
        ok = p.returncode == 0 and out.exists() and out.stat().st_size > 512
        checks.append({"percent": pct, "seconds": round(t, 3), "ok": ok,
                       "png_size": out.stat().st_size if out.exists() else 0,
                       "stderr": p.stderr[:300]})
    return checks


def source_snapshot(src: Path) -> dict:
    files = []
    total = 0
    for p in sorted(src.iterdir(), key=lambda x: x.name.lower()):
        if not p.is_file():
            continue
        st = p.stat()
        files.append({"name": p.name, "size": st.st_size, "mtime_ns": st.st_mtime_ns})
        total += st.st_size
    return {"root": str(src), "file_count": len(files), "total_bytes": total,
            "files": files,
            "index_sha256": {n: sha256_file(src / n)
                             for n in ("index00.bin", "index01.bin")
                             if (src / n).exists()}}


def build_segments(src: Path, idx: dict) -> list[dict]:
    raw = sorted(idx["slots"], key=lambda s: (s["start_epoch"], s["file_no"], s["slot"]))
    segs = []
    handles = {}
    try:
        for s in raw:
            fn = f"hiv{s['file_no']:05d}.mp4"
            path = src / fn
            if fn not in handles:
                handles[fn] = path.open("rb")
            fh = handles[fn]
            fh.seek(s["start_offset"])
            aligned = fh.read(4) == b"\x00\x00\x01\xba"
            seg = {
                "key": f"hiv{s['file_no']:05d}_slot{s['slot']}",
                "file_no": s["file_no"], "slot": s["slot"], "source_file": fn,
                "index_start_epoch": s["start_epoch"],
                "index_end_epoch": s["end_epoch"],
                "index_start_utc": utc(s["start_epoch"]).isoformat(),
                "index_end_utc": utc(s["end_epoch"]).isoformat(),
                "index_start_offset": s["start_offset"],
                "index_end_offset": s["end_offset"],
                "index_seconds": s["end_epoch"] - s["start_epoch"],
                "raw_head": s["raw_head"],
                "day": utc(s["start_epoch"]).strftime("%Y-%m-%d"),
                "live": aligned,
                "drop_reason": None if aligned else "start_offset is not a PS pack header (stale/overwritten ring record)",
                "status": "pending" if aligned else "dropped",
                "safe_start_offset": s["start_offset"],
                "safe_end_offset": s["end_offset"],
                "removed_prefix_bytes": 0,
                "attempts": [],
            }
            segs.append(seg)
    finally:
        for fh in handles.values():
            fh.close()
    return segs


def write_manifest(out: Path, segs: list[dict], baseline: dict, idx: dict) -> None:
    reports = out / "reports"
    reports.mkdir(parents=True, exist_ok=True)
    manifest = {"created": now_iso(), "source_baseline": baseline,
                "index_header": idx["header"], "index_sha256": idx["sha256"],
                "segments": segs}
    (reports / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=1), encoding="utf-8")
    with (reports / "segments.csv").open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["key", "day", "source_file", "slot", "start", "end", "seconds",
                    "start_offset", "end_offset", "bytes", "live", "status"])
        for s in segs:
            w.writerow([s["key"], s["day"], s["source_file"], s["slot"],
                        s["index_start_utc"], s["index_end_utc"], s["index_seconds"],
                        s["index_start_offset"], s["index_end_offset"],
                        s["index_end_offset"] - s["index_start_offset"],
                        s["live"], s["status"]])


def load_manifest(out: Path) -> dict:
    return json.loads((out / "reports" / "manifest.json").read_text(encoding="utf-8"))


def save_manifest(out: Path, manifest: dict) -> None:
    (out / "reports" / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=1), encoding="utf-8")


def remux_segment(src: Path, seg: dict, ps: Path, mp4: Path) -> dict:
    inp = probe(ps)
    streams = inp.get("streams", [])
    vstreams = [s for s in streams if s.get("codec_type") == "video"]
    astreams = [s for s in streams if s.get("codec_type") == "audio"]
    if not vstreams:
        raise RuntimeError("no video stream in extracted slice")
    v = vstreams[0]
    cmd = [str(FFMPEG), "-y", "-v", "warning", "-fflags", "+genpts",
           "-i", str(ps), "-map", "0"]
    audio_reencoded = False
    audio_codes = []
    for a in astreams:
        c = a.get("codec_name", "")
        audio_codes.append(c)
        if c in AUDIO_REENCODE or c.startswith("pcm_"):
            audio_reencoded = True
    if astreams:
        if audio_reencoded:
            cmd += ["-c:v", "copy", "-c:a", "aac", "-b:a", "64k"]
        else:
            cmd += ["-c", "copy"]
    else:
        cmd += ["-c", "copy"]
    if v.get("codec_name") == "hevc":
        cmd += ["-tag:v", "hvc1"]
    cmd += ["-video_track_timescale", "90000", "-fps_mode", "passthrough",
            "-movflags", "+faststart", str(mp4)]
    p = run(cmd, timeout=1800)
    if p.returncode != 0 or not mp4.exists():
        raise RuntimeError(f"remux failed rc={p.returncode}: {p.stderr[:1500]}")
    return {"input_summary": stream_summary(inp), "audio_codecs": audio_codes,
            "audio_reencoded": audio_reencoded,
            "remux_stderr": p.stderr[:1500]}


def verify_segment_output(mp4: Path, ps: Path | None,
                          expected_source_frames: int | None = None,
                          expected_source_hash: str | None = None,
                          input_summary: dict | None = None) -> dict:
    info = probe(mp4)
    summ = stream_summary(info)
    vs = [s for s in info.get("streams", []) if s.get("codec_type") == "video"]
    astreams = [s for s in info.get("streams", []) if s.get("codec_type") == "audio"]
    if not vs:
        raise RuntimeError("output has no video stream")
    if input_summary is None and ps is not None and ps.exists():
        input_summary = stream_summary(probe(ps))
    input_streams = (input_summary or {}).get("streams", [])
    input_vs = [s for s in input_streams if s.get("codec_type") == "video"]
    input_as = [s for s in input_streams if s.get("codec_type") == "audio"]
    input_layout_checked = bool(input_streams)
    video_count_match = input_layout_checked and len(input_vs) == len(vs)
    audio_count_match = input_layout_checked and len(input_as) == len(astreams)
    video_codec_match = input_layout_checked and len(input_vs) == len(vs) and all(
        a.get("codec_name") == b.get("codec_name") for a, b in zip(input_vs, vs))
    audio_params_match = input_layout_checked and len(input_as) == len(astreams) and all(
        a.get("sample_rate") == b.get("sample_rate")
        and a.get("channels") == b.get("channels")
        for a, b in zip(input_as, astreams))
    audio_codec_mapping_ok = input_layout_checked and len(input_as) == len(astreams) and all(
        a.get("codec_name") == b.get("codec_name")
        or (a.get("codec_name") in AUDIO_REENCODE
            or str(a.get("codec_name", "")).startswith("pcm_"))
        and b.get("codec_name") == "aac"
        for a, b in zip(input_as, astreams))
    v = vs[0]
    duration = float(info.get("format", {}).get("duration", 0) or 0)
    start = float(v.get("start_time", info.get("format", {}).get("start_time", 0)) or 0)
    boxes = mp4_boxes_stss(mp4)

    if ps is not None and ps.exists():
        src_ok, src_err, src_hashes = decode_framemd5(ps)
        src_frames = len(src_hashes)
        src_digest = frame_hash_digest(src_hashes)
    else:
        src_ok, src_err, src_hashes = True, "", []
        src_frames = expected_source_frames
        src_digest = expected_source_hash

    out_ok, out_err, out_hashes = decode_framemd5(mp4)
    out_frames = len(out_hashes)
    out_digest = frame_hash_digest(out_hashes)
    if out_frames == 0:
        fallback_ok, fallback_err, decoded_frames = full_decode(mp4)
        out_frames = decoded_frames
        out_ok = out_ok and fallback_ok
        out_err = (out_err + "\n" + fallback_err).strip()

    if src_hashes:
        hash_cmp = compare_frame_hashes(src_hashes, out_hashes)
    else:
        hash_cmp = {"ok": bool(src_digest and out_digest and src_digest == out_digest),
                    "offset": 0, "matches": out_frames if src_digest == out_digest else 0,
                    "compared": out_frames, "ratio": 1.0 if src_digest == out_digest else 0.0,
                    "method": "stored_source_digest"}

    audio_ok, audio_err = True, ""
    if astreams:
        audio_ok, audio_err, _ = full_decode(mp4)

    out_frames_header = int(v.get("nb_frames") or 0)
    checks = {
        "parseable": True,
        "duration_positive": duration > 0,
        "start_zero": abs(start) < 0.001,
        "hevc_hvc1": v.get("codec_name") == "hevc" and v.get("codec_tag_string") == "hvc1",
        "input_layout_checked": input_layout_checked,
        "video_stream_count_match": video_count_match,
        "audio_stream_count_match": audio_count_match,
        "video_codec_match": video_codec_match,
        "audio_params_match": audio_params_match,
        "audio_codec_mapping_ok": audio_codec_mapping_ok,
        "frame_count_match": src_frames is not None and src_frames == out_frames,
        "frame_hash_match": hash_cmp["ok"],
        "source_decode_ok": src_ok,
        "output_decode_ok": out_ok,
        "audio_decode_ok": audio_ok,
        "faststart": boxes["moov_before_mdat"],
        "stss_positive": boxes["stss"] > 0,
    }
    return {"summary": summ, "duration": duration, "start_time": start,
            "source_frames": src_frames, "output_frames": out_frames,
            "mp4_header_frames": out_frames_header,
            "source_frame_hash": src_digest, "output_frame_hash": out_digest,
            "output_size": mp4.stat().st_size, "output_md5": md5_file(mp4),
            "frame_hash_comparison": hash_cmp,
            "keyframes": boxes["stss"], "checks": checks,
            "all_pass": all(checks.values()),
            "decode_stderr": "\n".join(x for x in (src_err, out_err, audio_err) if x)[:2000]}


def segment_artifact_matches(mp4: Path, verification: dict) -> bool:
    """Fast resume gate: reuse only an artifact whose verified MD5 still matches."""
    if not mp4.exists() or verification.get("all_pass") is not True:
        return False
    checks = verification.get("checks", {})
    if not checks or not all(v is True for v in checks.values()):
        return False
    expected_md5 = verification.get("output_md5")
    expected_size = verification.get("output_size")
    if expected_size is None:
        expected_size = verification.get("summary", {}).get("format", {}).get("size")
    if not expected_md5 or expected_size is None:
        return False
    try:
        return (mp4.stat().st_size == int(expected_size)
                and md5_file(mp4) == expected_md5)
    except OSError:
        return False


def apply_gop_scan(src: Path, out: Path, manifest: dict) -> None:
    """Apply validated clean-start offsets from the incremental GOP scan."""
    path = out / "reports" / "gop_scan.json"
    if not path.exists():
        return
    try:
        rows = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return
    by_key = {s["key"]: s for s in manifest.get("segments", [])}
    for row in rows:
        seg = by_key.get(row.get("key"))
        if not seg or not row.get("chosen_start"):
            continue
        chosen = int(row["chosen_start"])
        if seg["index_start_offset"] <= chosen < seg["index_end_offset"]:
            source = src / seg["source_file"]
            if not is_ps_pack_boundary(source, chosen):
                raise ValueError(f"GOP scan offset is not a PS pack header: {seg['key']} {chosen}")
            set_safe_range(seg, chosen, seg["index_end_offset"])
            seg["removed_prefix_bytes"] = chosen - seg["index_start_offset"]
            seg["gop_scan"] = row
            if chosen > seg["index_start_offset"]:
                seg["salvaged"] = True
                seg["salvage_kind"] = "gop_prefix"
                seg["salvage_reason"] = "Skipped damaged/open-GOP prefix until the first clean closed-GOP IDR."


def apply_salvage_overrides(src: Path, out: Path, manifest: dict) -> None:
    """Apply explicitly validated clean-prefix cuts for damaged tails."""
    path = out / "reports" / "salvage_overrides.json"
    if not path.exists():
        return
    try:
        rows = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return
    by_key = {s["key"]: s for s in manifest.get("segments", [])}
    for row in rows:
        seg = by_key.get(row.get("key"))
        if not seg:
            continue
        start = int(row.get("safe_start_offset", seg["index_start_offset"]))
        end = int(row.get("safe_end_offset", seg["index_end_offset"]))
        if not (seg["index_start_offset"] <= start < end <= seg["index_end_offset"]):
            raise ValueError(f"invalid salvage range: {seg['key']} {start}-{end}")
        source = src / seg["source_file"]
        if not is_ps_pack_boundary(source, start):
            raise ValueError(f"salvage start is not a PS pack header: {seg['key']} {start}")
        if not is_ps_pack_boundary(source, end, allow_eof=True):
            raise ValueError(f"salvage end is not a PS pack boundary: {seg['key']} {end}")
        set_safe_range(seg, start, end)
        seg["removed_prefix_bytes"] = start - seg["index_start_offset"]
        seg["removed_suffix_bytes"] = seg["index_end_offset"] - end
        seg["salvaged"] = True
        seg["salvage_kind"] = row.get("salvage_kind", "clean_prefix")
        seg["salvage_reason"] = row.get("reason")
        for k in ("original_decoded_frames", "kept_frames", "bad_frames",
                  "full_container_duration_seconds", "kept_container_duration_seconds",
                  "removed_seconds"):
            if k in row:
                seg[k] = row[k]


def process_segment(src: Path, out: Path, seg: dict, manifest: dict,
                    force: bool = False) -> dict:
    reset_failed_speculation(seg)
    apply_gop_scan(src, out, manifest)
    apply_salvage_overrides(src, out, manifest)
    day_dir = out / "staging" / seg["day"]
    work_dir = out / ".work" / seg["day"]
    day_dir.mkdir(parents=True, exist_ok=True)
    work_dir.mkdir(parents=True, exist_ok=True)
    name = f"{seg['key']}_{utc(seg['index_start_epoch']).strftime('%H%M%S')}-{utc(seg['index_end_epoch']).strftime('%H%M%S')}.mp4"
    mp4 = day_dir / name
    ps = work_dir / (name + ".ps")
    seg["output_rel"] = str(mp4.relative_to(out))
    seg["output_name"] = name

    if mp4.exists() and not force:
        prior = seg.get("verification", {})
        if (seg.get("status") == "verified"
                and seg.get("verified_start_offset") == seg.get("safe_start_offset")
                and seg.get("verified_end_offset") == seg.get("safe_end_offset")
                and segment_artifact_matches(mp4, prior)):
            return seg
        try:
            expected = (seg.get("verification", {}).get("source_frames")
                        if seg.get("status") == "verified"
                        and seg.get("verified_start_offset") == seg.get("safe_start_offset")
                        and seg.get("verified_end_offset") == seg.get("safe_end_offset")
                        else None)
            expected_hash = (seg.get("verification", {}).get("source_frame_hash")
                             if expected is not None else None)
            ver = verify_segment_output(
                mp4, ps if ps.exists() else None, expected, expected_hash,
                input_summary=seg.get("remux", {}).get("input_summary"))
            if ver["all_pass"]:
                seg["status"] = "verified"
                seg["verification"] = ver
                return seg
        except Exception:
            pass

    # Never overwrite a previous segment artifact in place.  Keep it until the
    # replacement has passed verification and its day has been published.
    if mp4.exists() or ps.exists():
        backup_segment_artifacts(out, seg["day"], seg["key"], mp4, ps)

    last_err = None
    for attempt in range(16):
        start = seg["safe_start_offset"]
        end = seg["safe_end_offset"]
        try:
            extract_range(src / seg["source_file"], ps, start, end)
            rm = remux_segment(src / seg["source_file"], seg, ps, mp4)
            ver = verify_segment_output(mp4, ps, input_summary=rm["input_summary"])
            seg["attempts"].append({"attempt": attempt + 1, "start_offset": start,
                                    "end_offset": end, "all_pass": ver["all_pass"],
                                    "checks": ver["checks"]})
            if ver["all_pass"]:
                seg["status"] = "verified"
                seg["verification"] = ver
                seg["remux"] = rm
                seg["verified_start_offset"] = start
                seg["verified_end_offset"] = end
                seg["removed_prefix_bytes"] = start - seg["index_start_offset"]
                seg["removed_suffix_bytes"] = seg["index_end_offset"] - end
                if seg["removed_prefix_bytes"] or seg["removed_suffix_bytes"]:
                    seg["salvaged"] = True
                    if seg["removed_prefix_bytes"] and seg["removed_suffix_bytes"]:
                        seg["salvage_kind"] = "gop_prefix_and_damaged_tail"
                    else:
                        seg.setdefault("salvage_kind",
                                       "gop_prefix" if seg["removed_prefix_bytes"]
                                       else "damaged_tail")
                    dropped = seg.get("dropped_data_bytes") or 0
                    frames = int(ver.get("output_frames") or 0)
                    size = int(ver.get("output_size") or 0)
                    if dropped and frames and size:
                        seg["dropped_frames_estimate"] = round(dropped * frames / size)
                    if seg["removed_suffix_bytes"] and dropped and size:
                        seg["removed_seconds"] = round(
                            dropped * float(ver["duration"]) / size, 3)
                        seg["removed_seconds_basis"] = "dropped_data_bytes at mean frame bitrate"
                seg.pop("error", None)
                ps.unlink(missing_ok=True)
                return seg
            last_err = json.dumps(ver["checks"])
            # Only act when the source itself fails to decode.  Verification-only
            # failures must not silently discard good frames.
            if ver["checks"].get("source_decode_ok", False):
                break
            # Tail damage: the source decode stopped only after almost every
            # packet was read, so trimming the head cannot help.  Cut the end at
            # the last clean PS pack boundary instead.
            total_packets = count_video_packets(ps)
            if (total_packets and ver["source_frames"]
                    >= total_packets - max(50, int(total_packets * 0.02))):
                new_end, tail_info = tail_trim_candidate(src / seg["source_file"], seg)
                if new_end is None or new_end >= seg["safe_end_offset"]:
                    break
                old_end = seg["safe_end_offset"]
                set_safe_range(seg, seg["safe_start_offset"], new_end)
                seg["attempts"][-1]["classification"] = "damaged_tail"
                seg["attempts"][-1]["total_packets"] = total_packets
                seg["attempts"][-1]["tail_trim_to"] = new_end
                seg["tail_padding_bytes"] = tail_info.get("padding_bytes")
                seg["tail_trim_rule"] = tail_info.get("rule")
                seg["dropped_data_bytes"] = (seg.get("dropped_data_bytes", 0)
                                             + (tail_info.get("dropped_data_bytes") or 0))
                seg.setdefault("salvage_notes", []).append(
                    f"index end {old_end} falls inside padding; source decode aborted at "
                    f"frame {ver['source_frames']}/{total_packets}; extract trimmed to PS pack "
                    f"header {new_end} via {tail_info.get('rule')} "
                    f"(padding {tail_info.get('padding_bytes')} B, real data dropped "
                    f"{tail_info.get('dropped_data_bytes')} B).")
                seg["salvage_reason"] = " | ".join(seg["salvage_notes"])
                continue
            # Advance to the next closed GOP.  If the current start was already
            # a safe IDR, skip it too: the first IDR after a gap can be open GOP.
            cands = find_safe_idrs(src / seg["source_file"], start, end)
            nxt = [x for x in cands if x > start]
            if not nxt:
                break
            seg["safe_start_offset"] = nxt[0]
        except Exception as e:
            last_err = f"{type(e).__name__}: {e}"
            seg["attempts"].append({"attempt": attempt + 1, "start_offset": start,
                                    "end_offset": end, "error": last_err})
            break
    seg["status"] = "failed"
    seg["error"] = last_err
    return seg


def day_gaps(segs: list[dict]) -> list[dict]:
    ordered = sorted(segs, key=lambda s: (s["index_start_epoch"], s["file_no"], s["slot"]))
    gaps = []
    for prev, cur in zip(ordered, ordered[1:]):
        seconds = int(cur["index_start_epoch"] - prev["index_end_epoch"])
        if seconds > 1:
            gaps.append({"after": prev["key"], "before": cur["key"],
                         "from": utc(prev["index_end_epoch"]).isoformat(),
                         "to": utc(cur["index_start_epoch"]).isoformat(),
                         "seconds": seconds})
    return gaps


def concat_day(segments: list[dict], staging: Path, candidate: Path) -> dict:
    layouts = []
    for s in segments:
        streams = s.get("verification", {}).get("summary", {}).get("streams", [])
        layouts.append(tuple(stream_signature(x) for x in streams))
    if len(set(layouts)) != 1:
        return {"ok": False, "returncode": None,
                "stderr": "stream layout mismatch; refusing to silently drop audio/video streams",
                "layouts": layouts}
    listing = staging / "concat.txt"
    lines = ["ffconcat version 1.0"]
    for s in segments:
        p = staging / Path(s["output_rel"]).name
        lines.append("file '" + str(p).replace("\\", "/").replace("'", "'\\''") + "'")
    listing.write_text("\n".join(lines) + "\n", encoding="utf-8")
    cmd = [str(FFMPEG), "-y", "-v", "warning", "-f", "concat", "-safe", "0",
           "-i", str(listing), "-map", "0", "-c", "copy", "-fps_mode", "passthrough",
           "-movflags", "+faststart", str(candidate)]
    p = run(cmd, timeout=3600)
    return {"returncode": p.returncode, "stderr": p.stderr[:2000],
            "ok": p.returncode == 0 and candidate.exists()}


def verify_day(candidate: Path, segments: list[dict], evidence: Path) -> dict:
    info = probe(candidate)
    summ = stream_summary(info)
    vs = [s for s in info.get("streams", []) if s.get("codec_type") == "video"]
    astreams = [s for s in info.get("streams", []) if s.get("codec_type") == "audio"]
    if not vs:
        return {"all_pass": False, "error": "no video stream"}
    v = vs[0]
    duration = float(info.get("format", {}).get("duration", 0) or 0)
    start = float(v.get("start_time", info.get("format", {}).get("start_time", 0)) or 0)
    frames_header = int(v.get("nb_frames") or 0)
    expected_frames = sum(int(s["verification"]["output_frames"]) for s in segments)
    expected_duration = sum(float(s["verification"]["duration"]) for s in segments)
    expected_audio = any(any(x.get("codec_type") == "audio"
                             for x in s.get("verification", {}).get("summary", {}).get("streams", []))
                         for s in segments)
    expected_layout = tuple(stream_signature(x) for x in
                            segments[0].get("verification", {}).get("summary", {}).get("streams", []))
    actual_layout = tuple(stream_signature(x) for x in summ.get("streams", []))
    stream_layout_match = actual_layout == expected_layout
    boxes = mp4_boxes_stss(candidate)
    day_ok, day_err, day_hashes = decode_framemd5(candidate)
    frames = len(day_hashes)
    segment_hash_checks = []
    cursor = 0
    for s in segments:
        count = int(s["verification"]["output_frames"])
        part = day_hashes[cursor:cursor + count]
        digest = frame_hash_digest(part)
        expected = s["verification"].get("output_frame_hash")
        segment_hash_checks.append({"key": s["key"], "frames": len(part),
                                    "expected_frames": count,
                                    "hash_match": bool(expected and digest == expected)})
        cursor += count
    all_segment_hashes = (cursor == frames and bool(segment_hash_checks)
                          and all(x["hash_match"] for x in segment_hash_checks))
    audio_ok, audio_err = True, ""
    if astreams:
        audio_ok, audio_err, _ = full_decode(candidate)
    evidence.mkdir(parents=True, exist_ok=True)
    (evidence / "decode.log").write_text(
        "\n".join(x for x in (day_err, audio_err) if x), encoding="utf-8", errors="replace")
    dts = timestamp_check(candidate, "packets")
    pts = timestamp_check(candidate, "frames")
    audio_dts_checks = [timestamp_check(candidate, "packets", f"a:{i}")
                        for i in range(len(astreams))]
    seeks = random_seek_checks(candidate, evidence / "seek", duration)
    checks = {
        "parseable": True,
        "duration_positive": duration > 0,
        "start_zero": abs(start) < 0.001,
        "frame_total_match": frames == expected_frames,
        "segment_frame_hashes_match": all_segment_hashes,
        "duration_total_close": abs(duration - expected_duration) <= 1.0,
        "decode_ok": day_ok and audio_ok,
        "audio_presence_match": bool(astreams) == expected_audio,
        "stream_layout_match": stream_layout_match,
        "audio_packets_positive": all(x["count"] > 0 for x in audio_dts_checks),
        "audio_dts_monotonic": all(x["ok"] for x in audio_dts_checks),
        "video_dts_monotonic": dts["ok"],
        "video_pts_monotonic": pts["ok"],
        "random_seek": all(x["ok"] for x in seeks),
        "faststart": boxes["moov_before_mdat"],
        "stss_positive": boxes["stss"] > 0,
    }
    return {"summary": summ, "duration": duration, "start_time": start,
            "frames": frames, "mp4_header_frames": frames_header,
            "expected_frames": expected_frames,
            "expected_duration": expected_duration, "keyframes": boxes["stss"],
            "checks": checks, "all_pass": all(checks.values()),
            "decode_stderr": "\n".join(x for x in (day_err, audio_err) if x)[:2000],
            "dts_check": dts, "audio_dts_checks": audio_dts_checks,
            "segment_frame_hash_checks": segment_hash_checks,
            "pts_check": pts, "seek_checks": seeks}


def cmd_manifest(a) -> int:
    src, out = Path(a.src), Path(a.out)
    idx = parse_index(str(src / "index00.bin"))
    baseline = source_snapshot(src)
    segs = build_segments(src, idx)
    write_manifest(out, segs, baseline, idx)
    live = [s for s in segs if s["live"]]
    print(f"segments total={len(segs)} live={len(live)} dropped={len(segs)-len(live)}")
    print(f"media bytes={sum(s['index_end_offset']-s['index_start_offset'] for s in live):,}")
    print(f"days={sorted({s['day'] for s in live})}")
    print(f"index sha256={idx['sha256']}")
    print(f"manifest: {out / 'reports' / 'manifest.json'}")
    return 0


def cmd_segment(a) -> int:
    src, out = Path(a.src), Path(a.out)
    man = load_manifest(out)
    seg = next((s for s in man["segments"] if s["key"] == a.key), None)
    if not seg or not seg["live"]:
        print("segment not found or not live", file=sys.stderr)
        return 2
    seg = process_segment(src, out, seg, man, force=a.force)
    save_manifest(out, man)
    print(json.dumps({"key": seg["key"], "status": seg["status"],
                      "error": seg.get("error"),
                      "verification": seg.get("verification", {}).get("checks")},
                     ensure_ascii=False, indent=1))
    return 0 if seg["status"] == "verified" else 1


def published_day_is_valid(final: Path, report_path: Path,
                           evidence_path: Path) -> bool:
    """A published day is skippable only when report, evidence and file agree."""
    if not final.exists() or not report_path.exists() or not evidence_path.exists():
        return False
    try:
        report = json.loads(report_path.read_text(encoding="utf-8"))
        evidence = json.loads(evidence_path.read_text(encoding="utf-8"))
        verification = report.get("verification", {})
        checks = evidence.get("checks", {})
        report_checks = verification.get("checks", {})
        return bool(
            report.get("day") == final.stem
            and report.get("status") == "verified"
            and report.get("partial") is False
            and report.get("segments_total", 0) > 0
            and report.get("segments_total") == report.get("segments_verified")
            and not report.get("failed")
            and verification.get("all_pass") is True
            and report_checks
            and all(v is True for v in report_checks.values())
            and report.get("publish") == evidence
            and evidence.get("verified") is True
            and checks
            and checks == report_checks
            and all(v is True for v in checks.values())
            and evidence.get("path") == str(final)
            and evidence.get("size") == final.stat().st_size
            and evidence.get("md5") == md5_file(final)
            and evidence.get("frames") == verification.get("frames")
            and evidence.get("duration") == verification.get("duration")
            and evidence.get("keyframes") == verification.get("keyframes")
        )
    except (OSError, json.JSONDecodeError, TypeError):
        return False


def cmd_day(a) -> int:
    src, out = Path(a.src), Path(a.out)
    man = load_manifest(out)
    day = a.date
    segs = sorted([s for s in man["segments"] if s["live"] and s["day"] == day],
                  key=lambda s: (s["index_start_epoch"], s["file_no"], s["slot"]))
    if not segs:
        print(f"no live segments for {day}", file=sys.stderr)
        return 2
    final = out / f"{day}.mp4"
    evidence = out / "evidence" / day
    reports = out / "reports" / "days"
    report_path = reports / f"{day}.json"
    evidence_path = evidence / "publish.json"
    staging = out / "staging" / day
    work = out / ".work" / day
    if a.limit and final.exists():
        print(f"{day}: refusing --limit rebuild because a published file exists", file=sys.stderr)
        return 2
    if final.exists() and not a.force and published_day_is_valid(
            final, report_path, evidence_path):
        print(f"{day}: already published; report, evidence and MD5 verified; skipping")
        return 0
    # Preserve any previous published/forced work before rebuilding.  Interrupted
    # unpublished runs are left in place so verified segments can resume.
    if a.force or final.exists():
        backup_day_artifacts(out, day, final, staging, work, evidence, report_path)
    evidence.mkdir(parents=True, exist_ok=True)
    reports.mkdir(parents=True, exist_ok=True)
    staging.mkdir(parents=True, exist_ok=True)
    if a.limit:
        segs = segs[:a.limit]
    print(f"{day}: processing {len(segs)} segment(s)", flush=True)
    for i, seg in enumerate(segs, 1):
        t0 = time.monotonic()
        process_segment(src, out, seg, man, force=a.force)
        save_manifest(out, man)
        v = seg.get("verification", {})
        print(f"{day} [{i}/{len(segs)}] {seg['key']} {seg['status']} "
              f"frames={v.get('output_frames')} dur={v.get('duration')} "
              f"elapsed={time.monotonic()-t0:.1f}s"
              + (f" error={seg.get('error')}" if seg.get("error") else ""), flush=True)
    failed = [s for s in segs if s["status"] != "verified"]
    gaps = day_gaps(segs)
    salvaged = [{"key": s["key"], "kind": s.get("salvage_kind"),
                 "removed_prefix_bytes": s.get("removed_prefix_bytes", 0),
                 "removed_suffix_bytes": s.get("removed_suffix_bytes", 0),
                 "tail_padding_bytes": s.get("tail_padding_bytes"),
                 "dropped_data_bytes": s.get("dropped_data_bytes"),
                 "dropped_frames_estimate": s.get("dropped_frames_estimate"),
                 "removed_seconds": s.get("removed_seconds"),
                 "removed_seconds_basis": s.get("removed_seconds_basis"),
                 "bad_frames": s.get("bad_frames"),
                 "reason": s.get("salvage_reason")}
                for s in segs if s.get("salvaged")]
    day_report = {"day": day, "time_basis": "index device calendar",
                  "segments_total": len(segs),
                  "segments_verified": len(segs) - len(failed),
                  "failed": [s["key"] for s in failed],
                  "index_span_seconds": max(s["index_end_epoch"] for s in segs)
                                       - min(s["index_start_epoch"] for s in segs),
                  "gaps": gaps,
                  "collapsed_gap_seconds": sum(g["seconds"] for g in gaps),
                  "salvaged_segments": salvaged,
                  "partial": bool(a.limit), "updated": now_iso()}
    if failed or a.limit:
        day_report["status"] = "partial" if a.limit and not failed else "failed"
        (reports / f"{day}.json").write_text(
            json.dumps(day_report, ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"{day}: not published ({day_report['status']})", flush=True)
        return 1
    candidate = staging / f"{day}.candidate.mp4"
    print(f"{day}: concatenating", flush=True)
    cat = concat_day(segs, staging, candidate)
    if not cat["ok"]:
        day_report.update({"status": "failed", "concat": cat})
        (reports / f"{day}.json").write_text(
            json.dumps(day_report, ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"{day}: concat failed: {cat['stderr'][:500]}", flush=True)
        return 1
    print(f"{day}: verifying merged file", flush=True)
    ver = verify_day(candidate, segs, evidence)
    day_report.update({"status": "verified" if ver["all_pass"] else "failed",
                       "verification": ver, "concat": cat})
    if not ver["all_pass"]:
        (reports / f"{day}.json").write_text(
            json.dumps(day_report, ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"{day}: verification failed: {ver['checks']}", flush=True)
        return 1
    # Publish atomically, then independently hash the published file.
    os.replace(candidate, final)
    evidence_data = {"day": day, "path": str(final), "size": final.stat().st_size,
                     "md5": md5_file(final), "verified": True,
                     "published_at": now_iso(), "frames": ver["frames"],
                     "duration": ver["duration"], "keyframes": ver["keyframes"],
                     "checks": ver["checks"]}
    (evidence / "publish.json").write_text(
        json.dumps(evidence_data, ensure_ascii=False, indent=1), encoding="utf-8")
    day_report["publish"] = evidence_data
    (reports / f"{day}.json").write_text(
        json.dumps(day_report, ensure_ascii=False, indent=1), encoding="utf-8")
    # Success gate passed: clean this day's staging and work files.
    shutil.rmtree(staging, ignore_errors=True)
    shutil.rmtree(out / ".work" / day, ignore_errors=True)
    print(f"{day}: PUBLISHED {final} size={final.stat().st_size:,} "
          f"md5={evidence_data['md5']}", flush=True)
    return 0


def cmd_summary(a) -> int:
    out = Path(a.out)
    man = load_manifest(out)
    live = [s for s in man["segments"] if s["live"]]
    days = sorted({s["day"] for s in live})
    rows = []
    for d in days:
        p = out / "reports" / "days" / f"{d}.json"
        r = json.loads(p.read_text(encoding="utf-8")) if p.exists() else {"status": "pending"}
        ev = out / "evidence" / d / "publish.json"
        e = json.loads(ev.read_text(encoding="utf-8")) if ev.exists() else {}
        rows.append({"day": d, "status": r.get("status", "pending"),
                     "segments": r.get("segments_total"),
                     "verified": r.get("segments_verified"),
                     "failed": r.get("failed"),
                     "output": e.get("path"), "size": e.get("size"),
                     "md5": e.get("md5"), "frames": e.get("frames"),
                     "duration": e.get("duration"),
                     "keyframes": e.get("keyframes"),
                     "gaps": r.get("gaps", []),
                     "collapsed_gap_seconds": r.get("collapsed_gap_seconds", 0),
                     "salvaged_segments": r.get("salvaged_segments", [])})
    summary = {"updated": now_iso(), "live_segments": len(live),
               "dropped_segments": len(man["segments"]) - len(live),
               "salvaged_segments": sum(1 for s in live if s.get("salvaged")),
               "removed_prefix_bytes": sum(s.get("removed_prefix_bytes", 0) for s in live),
               "removed_suffix_bytes": sum(s.get("removed_suffix_bytes", 0) for s in live),
               "tail_padding_bytes": sum(s.get("tail_padding_bytes") or 0 for s in live),
               "dropped_data_bytes": sum(s.get("dropped_data_bytes") or 0 for s in live),
               "dropped_frames_estimate": sum(s.get("dropped_frames_estimate") or 0 for s in live),
               "removed_seconds_reported": round(sum(s.get("removed_seconds", 0) or 0 for s in live), 3),
               "bad_frames_reported": sum(s.get("bad_frames", 0) or 0 for s in live),
               "days": rows}
    (out / "reports" / "summary.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=1))
    return 0


def main() -> int:
    global FFMPEG, FFPROBE
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--ffmpeg", help="ffmpeg.exe 路径（默认自动搜索 PATH 与常见安装目录）")
    ap.add_argument("--ffprobe", help="ffprobe.exe 路径（默认自动搜索）")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("manifest")
    p = sub.add_parser("segment")
    p.add_argument("--key", required=True)
    p.add_argument("--force", action="store_true")
    p = sub.add_parser("day")
    p.add_argument("--date", required=True)
    p.add_argument("--limit", type=int)
    p.add_argument("--force", action="store_true")
    sub.add_parser("summary")
    a = ap.parse_args()
    ff = find_tool("ffmpeg", a.ffmpeg)
    fp = find_tool("ffprobe", a.ffprobe)
    if not ff or not fp:
        print("找不到 ffmpeg/ffprobe：用 --ffmpeg/--ffprobe 指定路径，"
              "或把两者加入 PATH。不要擅自下载安装，先告知用户。", file=sys.stderr)
        return 2
    FFMPEG, FFPROBE = ff, fp
    src, out = Path(a.src).resolve(), Path(a.out).resolve()
    # Safety: output must not equal, contain, or be inside the source tree.
    if out == src or src in out.parents or out in src.parents:
        print("unsafe output directory", file=sys.stderr)
        return 2
    return {"manifest": cmd_manifest, "segment": cmd_segment,
            "day": cmd_day, "summary": cmd_summary}[a.cmd](a)


if __name__ == "__main__":
    sys.exit(main())
