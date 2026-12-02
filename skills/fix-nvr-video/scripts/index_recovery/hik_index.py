#!/usr/bin/env python3
"""Read-only parser for Hikvision NVR/DVR video index files (index00.bin).

Layout verified against the 5.24-6.2 export:
  header          : 1280 bytes, '<QIIII' = mod_count, idx_ver, av_files, next_file, last_file
  AV file table   : av_files records x 32 bytes at 1280
  segment tables  : av_files blocks x 20480 bytes, block k = file k, 256 slots x 80 bytes
Segment record fields used (little endian):
  +8  start_time_raw   +16 end_time_raw   (low 32 bits = Unix epoch seconds, UTC)
  +40 start_offset     +44 end_offset     (byte range inside the source hivNNNNN.mp4)
Nothing here writes to the source directory.
"""
import argparse
import hashlib
import json
import os
import struct
import sys
from datetime import datetime, timezone

HDR = 1280
AV_REC = 32
SLOT_REC = 80
SLOTS_PER_FILE = 256
BLOCK = SLOT_REC * SLOTS_PER_FILE  # 20480


def u32(b, o):
    return struct.unpack_from('<I', b, o)[0]


def utc(ts):
    return datetime.fromtimestamp(ts, timezone.utc)


def parse(path):
    with open(path, 'rb') as f:
        d = f.read()
    mod, ver, av_files, next_file, last_file = struct.unpack_from('<QIIII', d, 0)
    seg_start = HDR + av_files * AV_REC
    expect = seg_start + av_files * BLOCK
    warnings = []
    if expect != len(d):
        warnings.append(
            f'size mismatch: header implies {expect}, actual {len(d)} '
            f'(diff {len(d) - expect})')
    av = []
    for i in range(av_files):
        r = d[HDR + i * AV_REC: HDR + (i + 1) * AV_REC]
        av.append({
            'file_no': u32(r, 0),
            'kind': u32(r, 4),
            'start_epoch': u32(r, 8),
            'end_epoch': u32(r, 12),
            'f16': u32(r, 16),
            'f20': u32(r, 20),
            'f24': u32(r, 24),
            'f28': u32(r, 28),
        })
    slots = []
    for i in range(av_files):
        base = seg_start + i * BLOCK
        for s in range(SLOTS_PER_FILE):
            r = d[base + s * SLOT_REC: base + (s + 1) * SLOT_REC]
            if len(r) < SLOT_REC:
                break
            st = u32(r, 8)
            et = u32(r, 16)
            so = u32(r, 40)
            eo = u32(r, 44)
            if st == 0 and et == 0 and so == 0 and eo == 0:
                continue
            slots.append({
                'file_no': i, 'slot': s,
                'start_epoch': st, 'end_epoch': et,
                'start_offset': so, 'end_offset': eo,
                'f12': u32(r, 12), 'f20b': u32(r, 20),
                'f24': u32(r, 24), 'f28': u32(r, 28),
                'f32': u32(r, 32), 'f36': u32(r, 36),
                'f48': u32(r, 48), 'f52': u32(r, 52),
                'raw_head': r[:8].hex(),
            })
    return {
        'path': os.path.abspath(path),
        'size': len(d),
        'sha256': hashlib.sha256(d).hexdigest(),
        'header': {'mod_count': mod, 'idx_ver': ver, 'av_files': av_files,
                   'next_file': next_file, 'last_file': last_file},
        'seg_start': seg_start,
        'warnings': warnings,
        'av': av,
        'slots': slots,
    }


def check(idx, srcdir):
    """Cross-validate slots against file lengths and the AV time ranges."""
    problems = []
    stats = {
        'slots': len(idx['slots']),
        'files_with_slots': len({s['file_no'] for s in idx['slots']}),
        'zero_len': 0, 'out_of_range': 0, 'time_disorder': 0,
        'epoch_out_of_av': 0, 'implausible_time': 0,
    }
    av_by_no = {a['file_no']: a for a in idx['av']}
    sizes = {}
    for s in idx['slots']:
        fn = f"hiv{s['file_no']:05d}.mp4"
        if fn not in sizes:
            p = os.path.join(srcdir, fn)
            sizes[fn] = os.path.getsize(p) if os.path.exists(p) else None
        sz = sizes[fn]
        if not os.path.exists(os.path.join(srcdir, fn)):
            problems.append(f"{fn} referenced by slot {s['slot']} is missing")
        if s['end_offset'] <= s['start_offset']:
            stats['zero_len'] += 1
        if sz is not None and s['end_offset'] > sz:
            stats['out_of_range'] += 1
            if stats['out_of_range'] <= 5:
                problems.append(
                    f"{fn} slot{s['slot']}: end_offset {s['end_offset']} > size {sz}")
        if s['end_epoch'] < s['start_epoch']:
            stats['time_disorder'] += 1
        if not (2020 < utc(s['start_epoch']).year < 2035):
            stats['implausible_time'] += 1
        a = av_by_no.get(s['file_no'])
        if a and not (a['start_epoch'] - 5 <= s['start_epoch'] <= a['end_epoch'] + 5):
            stats['epoch_out_of_av'] += 1
    return problems, stats, sizes


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('index')
    ap.add_argument('srcdir')
    ap.add_argument('--json', help='write full manifest json')
    ap.add_argument('--csv', help='write segment csv')
    ap.add_argument('--show', type=int, default=12)
    a = ap.parse_args()

    idx = parse(a.index)
    print('index      :', idx['path'])
    print('size       :', idx['size'])
    print('sha256     :', idx['sha256'])
    print('header     :', idx['header'])
    print('seg_start  :', idx['seg_start'],
          'blocks', idx['header']['av_files'], 'x', BLOCK)
    for w in idx['warnings']:
        print('WARN       :', w)

    problems, stats, sizes = check(idx, a.srcdir)
    print('\n-- slot cross-validation --')
    for k, v in stats.items():
        print(f'  {k:18} {v}')
    for p in problems[:20]:
        print('  PROBLEM:', p)
    if len(problems) > 20:
        print(f'  ... {len(problems) - 20} more problems')

    sl = sorted(idx['slots'], key=lambda s: (s['start_epoch'], s['file_no'], s['slot']))
    if sl:
        print('\n-- time range --')
        print('  first', sl[0]['start_epoch'], utc(sl[0]['start_epoch']).isoformat())
        print('  last ', sl[-1]['end_epoch'], utc(sl[-1]['end_epoch']).isoformat())
        days = {}
        for s in sl:
            k = utc(s['start_epoch']).strftime('%Y-%m-%d')
            e = utc(s['end_epoch']).strftime('%Y-%m-%d')
            days.setdefault(k, [0, 0])
            days[k][0] += 1
            days[k][1] += max(0, s['end_offset'] - s['start_offset'])
        print('\n-- per UTC day --')
        tot_b = tot_s = 0
        for k in sorted(days):
            print(f'  {k}  slots={days[k][0]:4d}  bytes={days[k][1]:>13,}')
            tot_b += days[k][1]
        tot_s = sum(max(0, s['end_epoch'] - s['start_epoch']) for s in sl)
        print(f'  TOTAL    slots={len(sl):4d}  bytes={tot_b:>13,} '
              f'({tot_b / 2**30:.2f} GiB)  span={tot_s:,}s = {tot_s / 3600:.1f}h')

    print('\n-- first slots --')
    for s in sl[:a.show]:
        print(f"  hiv{s['file_no']:05d}.mp4 slot{s['slot']:3d} "
              f"{utc(s['start_epoch']).isoformat()} .. {utc(s['end_epoch']).isoformat()} "
              f"({s['end_epoch'] - s['start_epoch']:5d}s) "
              f"off {s['start_offset']:>10,} .. {s['end_offset']:>10,} "
              f"= {s['end_offset'] - s['start_offset']:>10,}B  f12={s['f12']:,} f48={s['f48']:#x}")

    if a.json:
        with open(a.json, 'w', encoding='utf-8') as f:
            json.dump(idx, f, ensure_ascii=False, indent=1)
        print('\nwrote', a.json)
    if a.csv:
        import csv as _csv
        with open(a.csv, 'w', newline='', encoding='utf-8') as f:
            w = _csv.writer(f)
            w.writerow(['file_no', 'source_file', 'slot', 'start_epoch', 'end_epoch',
                        'start_utc', 'end_utc', 'seconds', 'start_offset', 'end_offset',
                        'bytes'])
            for s in sl:
                w.writerow([s['file_no'], f"hiv{s['file_no']:05d}.mp4", s['slot'],
                            s['start_epoch'], s['end_epoch'],
                            utc(s['start_epoch']).isoformat(),
                            utc(s['end_epoch']).isoformat(),
                            s['end_epoch'] - s['start_epoch'],
                            s['start_offset'], s['end_offset'],
                            s['end_offset'] - s['start_offset']])
        print('wrote', a.csv)
    return 0


if __name__ == '__main__':
    sys.exit(main())
