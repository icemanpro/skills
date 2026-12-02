#!/usr/bin/env python3
"""Audit published Hikvision recovery outputs and source integrity.

用法：python audit_recovery.py --src <源目录> --out <恢复目录>
审计只读源目录；会重新计算发布文件的 MD5、重解析索引、对比源基线。
覆盖 final_audit.json 前，若内容有变化，自动把上一份存档为
final_audit_<上一份时间戳>.json，避免证据被静默替换。
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import recover_hik as rh
from hik_index import parse as parse_index

CHUNK = 8 * 1024 * 1024


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for b in iter(lambda: f.read(CHUNK), b""):
            h.update(b)
    return h.hexdigest()


def md5(path: Path) -> str:
    h = hashlib.md5()
    with path.open("rb") as f:
        for b in iter(lambda: f.read(CHUNK), b""):
            h.update(b)
    return h.hexdigest()


def independent_probe(path: Path) -> dict:
    """Inspect the published file directly instead of trusting saved evidence."""
    if not path.exists():
        return {"exists": False, "parseable": False}
    try:
        info = rh.probe(path)
        videos = [s for s in info.get("streams", []) if s.get("codec_type") == "video"]
        audios = [s for s in info.get("streams", []) if s.get("codec_type") == "audio"]
        video = videos[0] if videos else {}
        duration = float(info.get("format", {}).get("duration", 0) or 0)
        start = float(video.get("start_time", info.get("format", {}).get("start_time", 0)) or 0)
        boxes = rh.mp4_boxes_stss(path)
        size = path.stat().st_size
        return {
            "exists": True,
            "parseable": bool(videos),
            "video_streams": len(videos),
            "audio_streams": len(audios),
            "codec_name": video.get("codec_name"),
            "codec_tag_string": video.get("codec_tag_string"),
            "hevc_hvc1": video.get("codec_name") == "hevc" and video.get("codec_tag_string") == "hvc1",
            "duration": duration,
            "duration_positive": duration > 0,
            "start_time": start,
            "start_zero": abs(start) < 0.001,
            "size": size,
            "format_size": int(info.get("format", {}).get("size", 0) or 0),
            "format_size_match": int(info.get("format", {}).get("size", 0) or 0) == size,
            "faststart": boxes["moov_before_mdat"],
            "stss": boxes["stss"],
            "stss_positive": boxes["stss"] > 0,
        }
    except Exception as exc:
        return {"exists": True, "parseable": False, "error": f"{type(exc).__name__}: {exc}"}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="审计海康索引恢复的发布产物与源完整性")
    ap.add_argument("--src", required=True, help="源备份盘目录（只读）")
    ap.add_argument("--out", required=True, help="恢复输出目录")
    ap.add_argument("--ffmpeg", help="ffmpeg.exe 路径（默认自动搜索）")
    ap.add_argument("--ffprobe", help="ffprobe.exe 路径（默认自动搜索）")
    a = ap.parse_args(argv)
    SRC, OUT = Path(a.src).resolve(), Path(a.out).resolve()
    if SRC == OUT or SRC in OUT.parents or OUT in SRC.parents:
        print("unsafe source/output pair", file=sys.stderr)
        return 2
    rh.FFMPEG = rh.find_tool("ffmpeg", a.ffmpeg)
    rh.FFPROBE = rh.find_tool("ffprobe", a.ffprobe)
    if not rh.FFMPEG or not rh.FFPROBE:
        print("找不到 ffmpeg/ffprobe：用 --ffmpeg/--ffprobe 指定路径。", file=sys.stderr)
        return 2
    man = rh.load_manifest(OUT)
    baseline = man["source_baseline"]
    segments = man["segments"]
    live = [s for s in segments if s.get("live")]
    days = sorted({s["day"] for s in live})

    # Recompute the index-derived segment set instead of trusting the manifest.
    idx = parse_index(str(SRC / "index00.bin"))
    recomputed = rh.build_segments(SRC, idx)
    recomputed_live = [s for s in recomputed if s["live"]]

    current_files = {}
    total_bytes = 0
    for p in sorted(SRC.iterdir(), key=lambda x: x.name.lower()):
        if not p.is_file():
            continue
        st = p.stat()
        current_files[p.name] = {"size": st.st_size, "mtime_ns": st.st_mtime_ns}
        total_bytes += st.st_size
    baseline_files = {x["name"]: {"size": x["size"], "mtime_ns": x["mtime_ns"]}
                      for x in baseline["files"]}
    index_hashes = {n: sha256(SRC / n) for n in ("index00.bin", "index01.bin")
                    if (SRC / n).exists()}

    day_rows = []
    for day in days:
        report_path = OUT / "reports" / "days" / f"{day}.json"
        evidence_path = OUT / "evidence" / day / "publish.json"
        report = json.loads(report_path.read_text(encoding="utf-8")) if report_path.exists() else {}
        evidence = json.loads(evidence_path.read_text(encoding="utf-8")) if evidence_path.exists() else {}
        final = OUT / f"{day}.mp4"
        size = final.stat().st_size if final.exists() else None
        actual_md5 = md5(final) if final.exists() else None
        checks = evidence.get("checks", {})
        report_streams = report.get("verification", {}).get("summary", {}).get("streams", [])
        direct = independent_probe(final)
        day_rows.append({
            "day": day,
            "report_status": report.get("status"),
            "audio_streams": sum(1 for x in report_streams if x.get("codec_type") == "audio"),
            "segments_total": report.get("segments_total"),
            "segments_verified": report.get("segments_verified"),
            "failed": report.get("failed", []),
            "output_exists": final.exists(),
            "size": size,
            "evidence_size": evidence.get("size"),
            "size_match": size is not None and size == evidence.get("size"),
            "md5": actual_md5,
            "evidence_md5": evidence.get("md5"),
            "md5_match": actual_md5 is not None and actual_md5 == evidence.get("md5"),
            "evidence_verified": evidence.get("verified") is True,
            "all_evidence_checks_true": bool(checks) and all(v is True for v in checks.values()),
            "independent_probe": direct,
            "independent_audio_count_match": (
                direct.get("audio_streams") == sum(1 for x in report_streams if x.get("codec_type") == "audio")
            ),
            "frames": evidence.get("frames"),
            "duration": evidence.get("duration"),
            "keyframes": evidence.get("keyframes"),
            "gaps": report.get("gaps", []),
            "collapsed_gap_seconds": report.get("collapsed_gap_seconds", 0),
            "salvaged_segments": report.get("salvaged_segments", []),
        })

    ordered_live = sorted(live, key=lambda s: (s["index_start_epoch"], s["file_no"], s["slot"]))
    timeline_gaps = []
    for prev, cur in zip(ordered_live, ordered_live[1:]):
        seconds = int(cur["index_start_epoch"] - prev["index_end_epoch"])
        if seconds > 1:
            timeline_gaps.append({
                "after": prev["key"], "before": cur["key"],
                "from_day": prev["day"], "to_day": cur["day"],
                "cross_day": prev["day"] != cur["day"],
                "from": rh.utc(prev["index_end_epoch"]).isoformat(),
                "to": rh.utc(cur["index_start_epoch"]).isoformat(),
                "seconds": seconds,
            })
    cross_day_gaps = [g for g in timeline_gaps if g["cross_day"]]
    largest_gap = max(timeline_gaps, key=lambda g: g["seconds"], default=None)

    csv_path = OUT / "reports" / "segments.csv"
    with csv_path.open(newline="", encoding="utf-8") as f:
        csv_rows = list(csv.reader(f))

    summary_path = OUT / "reports" / "summary.json"
    summary = json.loads(summary_path.read_text(encoding="utf-8")) if summary_path.exists() else {}
    summary_days = summary.get("days", [])
    summary_match = (
        [r.get("day") for r in summary_days] == days
        and all(r.get("status") == "verified" for r in summary_days)
        and all(r.get("output") == str(OUT / f"{r.get('day')}.mp4") for r in summary_days)
    )

    consistency = {
        "segment_keys_unique": len({s["key"] for s in segments}) == len(segments),
        "day_keys_unique": len(days) == len(set(days)),
        "recomputed_live_segments_match": (
            [s["key"] for s in recomputed_live] == [s["key"] for s in live]
            and all(a["index_start_offset"] == b["index_start_offset"]
                    and a["index_end_offset"] == b["index_end_offset"]
                    for a, b in zip(recomputed_live, live))
        ),
        "manifest_live_count_matches": len(live) == len(recomputed_live),
        "all_live_segments_verified": all(s.get("status") == "verified" for s in live),
        "all_segment_checks_true": all(
            bool(s.get("verification", {}).get("checks"))
            and all(v is True for v in s["verification"]["checks"].values())
            for s in live),
        "all_segment_frame_hashes_match": all(
            s.get("verification", {}).get("checks", {}).get("frame_hash_match") is True
            for s in live),
        "all_expected_days_present": len(day_rows) == len(days) and all(r["output_exists"] for r in day_rows),
        "all_day_reports_verified": all(r["report_status"] == "verified" for r in day_rows),
        "all_publish_evidence_verified": all(r["evidence_verified"] for r in day_rows),
        "all_publish_checks_true": all(r["all_evidence_checks_true"] for r in day_rows),
        "all_output_sizes_match": all(r["size_match"] for r in day_rows),
        "all_output_md5_match": all(r["md5_match"] for r in day_rows),
        "all_outputs_independently_parseable": all(
            r["independent_probe"].get("parseable") is True for r in day_rows),
        "all_outputs_hevc_hvc1": all(
            r["independent_probe"].get("hevc_hvc1") is True for r in day_rows),
        "all_outputs_duration_positive": all(
            r["independent_probe"].get("duration_positive") is True for r in day_rows),
        "all_outputs_start_zero": all(
            r["independent_probe"].get("start_zero") is True for r in day_rows),
        "all_outputs_format_size_match": all(
            r["independent_probe"].get("format_size_match") is True for r in day_rows),
        "all_outputs_faststart": all(
            r["independent_probe"].get("faststart") is True for r in day_rows),
        "all_outputs_stss_positive": all(
            r["independent_probe"].get("stss_positive") is True for r in day_rows),
        "all_output_audio_counts_match": all(r["independent_audio_count_match"] for r in day_rows),
        "csv_row_count_matches": len(csv_rows) == len(segments) + 1,
        "summary_matches": summary_match,
        "within_day_gap_totals_match": (
            sum(g["seconds"] for g in timeline_gaps if not g["cross_day"])
            == sum(r["collapsed_gap_seconds"] for r in day_rows)
        ),
        "source_file_count_unchanged": len(current_files) == baseline["file_count"],
        "source_total_bytes_unchanged": total_bytes == baseline["total_bytes"],
        "source_file_stats_unchanged": current_files == baseline_files,
        "source_index_sha256_unchanged": index_hashes == baseline.get("index_sha256", {}),
        "staging_clean": all(not (OUT / "staging" / d).exists() for d in days),
        "work_clean": all(not (OUT / ".work" / d).exists() for d in days),
    }
    verified = bool(consistency) and all(consistency.values())

    totals = {
        "raw_segments": len(segments),
        "live_segments": len(live),
        "dropped_segments": len(segments) - len(live),
        "days": len(days),
        "output_bytes": sum(r["size"] or 0 for r in day_rows),
        "frames": sum(r["frames"] or 0 for r in day_rows),
        "duration_seconds": round(sum(r["duration"] or 0 for r in day_rows), 3),
        "keyframes": sum(r["keyframes"] or 0 for r in day_rows),
        "audio_streams": sum(r["audio_streams"] for r in day_rows),
        "salvaged_segments": sum(len(r["salvaged_segments"]) for r in day_rows),
        "removed_prefix_bytes": sum(s.get("removed_prefix_bytes", 0) for s in live),
        "removed_suffix_bytes": sum(s.get("removed_suffix_bytes", 0) for s in live),
        "tail_padding_bytes": sum(s.get("tail_padding_bytes") or 0 for s in live),
        "dropped_data_bytes": sum(s.get("dropped_data_bytes") or 0 for s in live),
        "dropped_frames_estimate": sum(s.get("dropped_frames_estimate") or 0 for s in live),
        "removed_seconds_reported": round(sum(s.get("removed_seconds", 0) or 0 for s in live), 3),
        "removed_seconds_index_estimate": round(sum(
            max(0.0, float(s.get("index_seconds", 0))
                - float(s.get("verification", {}).get("duration", 0)))
            for s in live if s.get("salvaged")), 3),
        "bad_frames_reported": sum(s.get("bad_frames", 0) or 0 for s in live),
        "gap_count": len(timeline_gaps),
        "cross_day_gap_count": len(cross_day_gaps),
        "collapsed_gap_seconds": sum(g["seconds"] for g in timeline_gaps),
        "largest_gap": largest_gap,
        "coverage_start": rh.utc(min(s["index_start_epoch"] for s in live)).isoformat() if live else None,
        "coverage_end": rh.utc(max(s["index_end_epoch"] for s in live)).isoformat() if live else None,
    }
    audit = {
        "verified": verified,
        "updated": rh.now_iso(),
        "source": str(SRC),
        "output": str(OUT),
        "time_basis": "index device calendar; not independently verified as UTC",
        "consistency": consistency,
        "totals": totals,
        "timeline_gaps": timeline_gaps,
        "cross_day_gaps": cross_day_gaps,
        "days": day_rows,
        "dropped": [{"key": s["key"], "reason": s.get("drop_reason")}
                    for s in segments if not s.get("live")],
    }
    audit_path = OUT / "reports" / "final_audit.json"
    if audit_path.exists():
        try:
            prev = json.loads(audit_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            prev = None
        if prev is not None and {k: v for k, v in prev.items() if k != "updated"} != {
                k: v for k, v in audit.items() if k != "updated"}:
            stamp = str(prev.get("updated") or rh.backup_stamp())
            stamp = stamp.split(".")[0].replace(":", "").replace("+0000", "Z")
            archived = OUT / "reports" / f"final_audit_{stamp}.json"
            archived.write_text(json.dumps(prev, ensure_ascii=False, indent=1),
                                encoding="utf-8")
            print(f"archived previous audit -> {archived}")
    audit_path.write_text(
        json.dumps(audit, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({"verified": verified, "consistency": consistency,
                      "totals": totals}, ensure_ascii=False, indent=1))
    return 0 if verified else 1


if __name__ == "__main__":
    sys.exit(main())
