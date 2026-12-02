# 监控录像容器参考

## 1. 文件头魔数识别

| 开头字节 | 判定 | 典型来源 |
|---|---|---|
| `00 00 01 BA` | MPEG-PS 程序流 | 海康网页/插件导出、部分 .hiv、老 NVR |
| `47 ...`（0/188/376 处都是 0x47） | MPEG-TS 传输流 | 海康/大华 RTSP 录像、部分导出 |
| `xx xx xx xx 66 74 79 70`（4:8 = `ftyp`） | ISO MP4/MOV | 转码后的标准文件 |
| `00 00 00 01 40` | 裸 H.265（VPS 起始） | .265/.hevc 导出 |
| `00 00 00 01 67` | 裸 H.264（SPS 起始） | .264/.h264 导出 |
| `44 48 41 56`（"DHAV"） | 大华 DAV 私有封装 | 大华 DVR/NVR |
| 其他 | 未知/损坏 | — |

## 2. MPEG-PS 语法速查

起始码 `00 00 01 XX`，常见 XX：

| 码 | 含义 |
|---|---|
| `BA` | pack header（每个 pack 一个，含 SCR） |
| `BB` | system header |
| `BC` | program stream map（含 stream_type：0x24=HEVC，0x1B=H.264，0x02=MPEG-2 视频，0x0F=ADTS AAC） |
| `BD` | private_stream_1（海康常用作每 GOP 元数据，或 G.711 音频） |
| `BE` | padding |
| `B9` | end |
| `E0–EF` | video PES |
| `C0–DF` | audio PES |

PES 头：`00 00 01 id len(2)` 之后是 `flags1(+6) flags2(+7) hdr_len(+8)`；`flags2 & 0x80` 表示带 PTS，PTS 5 字节位于 +9。

PTS 解码：

```python
(((p[0] >> 1) & 7) << 30) | (p[1] << 22) | (((p[2] >> 1) & 0x7f) << 15) | (p[3] << 7) | ((p[4] >> 1) & 0x7f)
```

HEVC 在 PS 里的 NAL 头（2 字节，首字节 = type<<1 | layer）：
`40`=VPS(32) `42`=SPS(33) `44`=PPS(34) `26`=IDR_W_RADL(19) `28`=IDR_N_LP(20) `02`=TRAIL_R(1)。

H.264：`(byte & 0x1F) == 5` 为 IDR（常见 0x65/0x25/0x45）。

## 3. 为什么"能放不能拖"

PS/TS 里没有面向随机访问的全局索引（moov/stss 之类）。播放器能顺序解码输出画面，但用户拖动时只能从头扫描找关键帧，或者干脆忽略拖动。转成 MP4 后 muxer 会写 `stss`（关键帧表）、`stts`（时间戳表）、`stco`（块偏移表），任意位置都能直接定位。

## 4. 海康实测样本（hiv00438.mp4，可作为对照）

| 项 | 值 |
|---|---|
| 大小 | 268435456 = 2^28（正好 256 MiB，按容量导出） |
| 容器 | MPEG-PS，视频 stream_type 0x24 = HEVC Main，1280x720 |
| 时间戳 | 15.0 fps 平均，PTS 量化在 25 fps 时钟（增量 40/80 ms 交替） |
| PTS 起点 | 5133.594 s（设备开机计时，非 0） |
| 帧数 / 关键帧 | 26601 帧 / 533 个 IDR，GOP=50 帧（≈3.3 s） |
| 尾部 | 3.33 MB 的 0xFF 填充 + `OFNI` 索引表 533 条 × 56 字节 |
| 音频 | 无。0xBD 每 GOP 一条 106 字节，是元数据不是音频 |
| 末尾切点 | 落在 IDR 上，无损坏；但后面很可能还有录像未导出 |

`OFNI` 记录结构（56 字节，magic 实为 "INFO" 的字节序反转）：`OFNI | 0x38(56) | type=1 | ... | 疑似 unix 时间戳 | ...`，每条对应一个 GOP，按时间倒序排列。

## 5. 修复映射关系

- 每个 MP4 sample ← 一个 PES 视频包（保持载荷原样，`-c copy`）
- `stss` ← IDR 位置
- `stts` ← PTS 差值（需 `-video_track_timescale 90000` 保留精度）
- `start_time` ← 0（subtract 首个 PTS；转码路径交给 muxer 的 edit list 处理）
- `hvc1` ← HEVC 四字符编码，兼容 Apple/浏览器

## 6. 排障

| 现象 | 解释 / 处理 |
|---|---|
| `pes_ext 20 is invalid`（海康 PS） | 无关紧要，改包头字段不规范，可忽略 |
| `Could not find ref with POC 0` | 源文件从非 IDR 处开始或中间丢帧，解码报错，通常仍可修 |
| 转码后 start_time=0.12 | 加了 `-avoid_negative_ts make_zero` 且 x264 有 B 帧；去掉该参数 |
| 帧哈希 0/25 一致 | 源有 edit list 裁剪（如 MOV），用偏移对齐；不是内容损坏 |
| `ffprobe r_frame_rate=25` 但实际 15 fps | VFR + PTS 量化，看 avg_frame_rate 与 stts |
| TS 加扰 | `transport_scrambling_control != 0`，加密，ffmpeg 无法处理 |
| 输出无法播放 HEVC | 用户机器缺 HEVC 解码器，加 `--h264` 转码 |
| 找不到 ffmpeg | 脚本搜 PATH/EVCapture/WinGet/choco/scoop；仍没有就问用户 |

## 7. 常用命令

```bash
# 诊断
python scripts/probe_recording.py "D:/x/hiv00001.mp4"

# 无损修复
python scripts/fix_recording.py "D:/x/hiv00001.mp4"

# 兼容性转码
python scripts/fix_recording.py "D:/x/hiv00001.mp4" --h264

# 单独抽帧核对 OSD 时间
ffmpeg -ss 600 -i fixed.mp4 -frames:v 1 -y /tmp/t600.png
```
