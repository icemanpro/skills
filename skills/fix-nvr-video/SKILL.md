---
name: fix-nvr-video
description: 修复监控录像（海康/大华等 NVR、DVR、录像机导出）"能播放但拖不动进度条、快进卡死、跳转花屏/黑屏"的问题。适用于扩展名是 .mp4/.hiv/.dav 但实际为 MPEG-PS（文件头 00 00 01 BA）、MPEG-TS 或裸 H.264/H.265 的录像：无损重封装为带 faststart 和关键帧索引的标准 MP4，使其可任意拖动；同时诊断是否被截断、缺音轨、加密加扰。也适用于海康原始存储目录含 index00.bin、固定容量 hivxxxxx.mp4/.pic 的整目录恢复：按有效索引片段提取、验证后按 UTC 日合并，处理空白预分配文件、多片段容器、损坏 GOP 和音轨时间轴。触发词：不能拖动、拖不动进度条、快进不了、seek 不了、海康录像、NVR 导出、监控视频修复、hiv、dav、index00.bin、海康原始存储、预分配录像、按日合并。
---

# 修复监控录像不能拖动

## 何时使用

用户拿一个监控录像说"播放时不能拖 / 快进不了 / 一拖就卡"，且文件来自 NVR/DVR/摄像机（海康、大华、宇视等），常见扩展名 `.mp4`、`.hiv`、`.dav`、`.ts`、`.264`。这类"伪 mp4"绝大多数是 **MPEG-PS 容器**，没有随机访问索引，播放器只能顺序解读，所以拖不动。一次从 NVR 导出整个文件夹时，直接把目录传给修复脚本即可批量处理。

## 索引存储恢复（整目录）

若源目录含 `index00.bin`、固定容量 `hivxxxxx.mp4/.pic`，不要用单文件批量脚本扫描全部预分配文件。先读 [references/indexed-recovery.md](references/indexed-recovery.md)，按视频索引解析有效片段、校验偏移与 UTC 日期，逐段重封装并验证后按日合并。

通用 `scripts/fix_recording.py` 不解析 `index00.bin`。索引恢复直接用 [scripts/index_recovery/](scripts/index_recovery/README.md)：`hik_index.py <index00.bin> <源目录>`（只读解析与交叉校验）→ `recover_hik.py --src <源> --out <恢复> manifest|segment|day|summary`（建清单、逐段、按日发布、汇总）→ `audit_recovery.py --src <源> --out <恢复>`（重解析索引、重算 MD5、对比源基线）。这套工具在 471 文件 / 124 GB / 457 片段 / 10 天的整盘上验证通过；用法与目录布局见其 README。仍是那两条底线：不要按文件名、大小或填充比例猜片段边界；逐日处理，验证、发布、证据落盘后才清理。

## 铁律

1. 源文件只读：输出到新建目录（默认源目录旁 `<名>_fixed`），绝不覆盖原片，输出文件保持原名。
2. 先跑诊断脚本，按诊断结论处置，不靠猜。
3. 只有验证全过才能说"修好了"；每项结论都要能给出证据。
4. 不擅自下载/安装 ffmpeg。脚本会自动搜索常见安装路径；确实找不到时再询问用户。
5. 诊断出截断、缺音轨、加密等旁证时，一并如实告知。
6. 拒绝输出目录等于源目录、位于源目录内部或包含源目录；检测输出文件名冲突，绝不覆盖源文件。
7. 日文件验证失败时保留工作片段；强制重跑先备份旧目录，只有新文件验证、发布、证据落盘后才清理旧备份。
8. 未经用户明确同意，不得在音轨合并失败后擅自用 `-an` 丢音轨；最终报告未通过时不得清理恢复中间产物。

## 第 1 步：诊断

```bash
# 在技能目录内执行；或把 scripts/ 换成绝对路径
python scripts/probe_recording.py "<文件路径>"
```

整个文件夹时不必逐个手动诊断：批量修复会为每个文件打印同样的诊断结论；想先看清单用 `fix_recording.py "<目录>" --dry-run`。

读三行：`真实容器`、`注意`、`结论`。按结论分流：

| 诊断结论 | 处置 |
|---|---|
| MPEG-PS / MPEG-TS / 裸流 → "建议重封装" | 进入第 2 步 |
| "已是带索引的 MP4" | 不重封装。让用户换 VLC/PotPlayer；播放器不支持 HEVC 时加 `--h264` |
| "MP4 的 moov 在文件尾部" | 进入第 2 步（会顺便加 faststart） |
| "加扰（加密）" | 停止，说明 ffmpeg 无法解密，需设备/平台导出明文录像 |
| 大华 DAV 私有格式 | 先试第 2 步；ffmpeg 读不出再用大华 SmartPlayer/工具转换 |
| 空文件 / 未知容器 | 停止并如实报告 |

诊断输出里的关键数字先记下来，交付时要用：关键帧数、帧数、时长、PTS 起点、尾部填充、音轨情况。

## 第 2 步：修复

```bash
python scripts/fix_recording.py "<文件路径>"                  # 单文件：输出到 <同目录>/<主名>_fixed/<原名>.mp4
python scripts/fix_recording.py "<目录>"                      # 批量：输出到 <目录名>_fixed，保留结构与原文件名
python scripts/fix_recording.py "<目录>" --recursive -o "D:/out"   # 批量：含子目录，输出到指定目录
python scripts/fix_recording.py "<文件路径>" --h264           # 播放器不支持 HEVC 时转 H.264（目录后缀 _h264）
python scripts/fix_recording.py "<文件>" --fps 15             # 裸 .264/.265 输入必须给帧率
python scripts/fix_recording.py "<文件>" -o "D:/out" --force  # 指定输出目录并覆盖已存在的同名输出
```

| 参数 | 用途 |
|---|---|
| `-o` | 输出目录（单文件也可给 `.mp4` 结尾的完整文件名）。默认在源目录旁新建 `<名>_fixed`（`--h264` 为 `<名>_h264`） |
| `--recursive` | 批量模式递归子目录 |
| `--h264` | libx264 转码（有损，crf23，5 秒一个关键帧），用于兼容性 |
| `--fps` | 裸流没有时间戳，必填 |
| `--audio keep/drop/aac` | 默认 keep：PCM/G.711 等转 AAC，MP4 原生编码直接拷贝；ffprobe 误报的 0xBD 伪音轨（sample_rate=0）会自动跳过并提示 |
| `--force` | 覆盖已存在的同名输出；对已是 MP4 的源也强制重封装 |
| `--no-verify` | 跳过验证（大文件先出结果时用） |
| `--dry-run` | 只打印待处理清单与 ffmpeg 命令 |
| `--ffmpeg` | 指定 ffmpeg 路径（不填则自动搜 PATH、`C:\tools`/`D:\tools` 下的 `ffmpeg*/bin`、WinGet、`C:\Program Files\EVCapture` 等；probe/fix/recover 顺序一致） |

**输出规则**：所有输出写入新建目录，文件名保持不变（`.hiv/.ts/.265` 等只把扩展名统一为 `.mp4`，否则播放器打不开）。默认目录：单文件 `<主名>_fixed/`，批量 `<目录名>_fixed/`，`--h264` 用 `_h264` 后缀；目录内保留相对路径结构。输出目录与源目录相同、位于源目录内部或包含源目录时脚本会拒绝执行；不同扩展名的同名文件（如 `a.hiv` 与 `a.mp4`）会报"输出文件名冲突"而不是互相覆盖。

**批量模式行为**：扫描 `.mp4/.hiv/.dav/.mpg/.mpeg/.ts/.m2ts/.264/.265/.h264/.h265/.hevc/.es` 等扩展名，跳过隐藏文件、0 字节文件和已生成的输出目录。每个文件独立走"诊断 → 重封装 → 验证"，单个失败不中断；默认跳过已存在的同名输出（支持断点续跑，`--force` 才覆盖）；顺序执行，最后汇总"总数 / 通过 / 跳过 / 失败"及失败原因，有失败时退出码为 1。长任务可 Ctrl+C 中断，已完成的文件保留。处理目录前可先 `--dry-run` 看清单。

脚本自动完成：`-fflags +genpts+discardcorrupt`、视频 `copy`、HEVC 打 `hvc1` 标签、90k timescale、`+faststart`、时间轴归零（mp4 muxer 自动处理）、按 ffmpeg 版本选 `-vsync 0` 或 `-fps_mode passthrough`。

## 第 3 步：验证

脚本会自动跑 7 项并输出 PASS/FAIL：

1. 输出可解析（时长、start_time、codec tag）
2. 时长 > 0
3. 时间轴从 0 开始
4. 完整解码无错误（`-xerror` 全片解码；含 B 帧的流会触发 null muxer 的 dts 时序提示，已识别为非解码错误）
5. 帧内容一致性（流拷贝：帧哈希逐帧比对，允许 ±60 帧整体偏移；转码：PSNR ≥ 30 dB）
6. 随机跳转（2%、35%、70%、97% 处抽帧，YAVG 正常）
7. 索引结构（moov 在 mdat 前，stss 关键帧数 > 0）

任何 FAIL 都要查清楚再交付，不许带病交付。

**最强的人工验证（有画面时间戳时必做）**：

```bash
ffmpeg -ss 600  -i "<输出>" -frames:v 1 -y a.png
ffmpeg -ss 1200 -i "<输出>" -frames:v 1 -y b.png
```

查看图片里烧录的时间戳，两者应相差约 600 秒，且第一张 = 录像起始时间 + 10 分钟。这能证明 seek 落点精确，不只是"能拖"。

## 常见坑（都是从真实案例踩出来的）

1. **不要用 `-ss` 对比源和输出的帧**。PS 与 MP4 的 seek 落点不同，会误判"内容不一致"（PSNR 只有 10 dB 却其实是同一段）。正确做法：按帧号 `select='between(n,a,b)'` 取同一段，再比哈希；有整体偏移时用 ±60 帧对齐。
2. **PTS 从设备开机时间起算**（例如起点 5133.59 s）。输出必须从 0 开始：mp4 muxer 会自动用 edit list 归零，**不要**加 `-avoid_negative_ts make_zero`——含 B 帧的流（x264 转码或有 B 帧的 H.264 拷贝）初始 DTS 为负，make_zero 会把时间轴抬高（常见 0.12–0.13 s），导致 start_time ≠ 0、验证失败。
3. **HEVC 要打 `hvc1` 标签**。默认 `hev1` 在 Apple/浏览器上兼容差；Windows 电影和电视、PotPlayer 都没问题。
4. **尾部 0xFF 填充 + `OFNI` 私有索引表**：海康按固定容量（常见 256 MiB）写盘，流结束后补 0xFF 和每 GOP 一条的索引记录。截断点落在 IDR 上时文件没坏，但**后面可能还有录像**没导出——要提醒用户。
5. **0xBD 私有流不一定是音频**。每 GOP 只有一条（数量 ≈ 关键帧数）时是元数据；真音频是连续的 PES（0xC0–0xDF 或高频 0xBD）。
6. `yuvj420p`（全范围）保持原样，不要自作主张 scale/改 range，否则颜色会变。
7. 老 ffmpeg（如 4.x/EVCapture 自带 2019 版）没有 `-fps_mode`，用 `-vsync 0`；脚本已自动判断。
8. 1 小时 720p 录像验证约 1–2 分钟（要解码 3 遍）。更大的文件先 `--no-verify` 出成品，再抽验。
9. VFR 是正常的：监控常是 15 fps 但 PTS 量化在 25 fps 时钟上（40/80 ms 交替）。ffprobe 显示 `r_frame_rate=25` 不要慌，看 `avg_frame_rate` 和 stts。
10. 输出永远写到新建目录且保持原文件名，源目录不会被写入；`--force` 只覆盖输出目录里的同名文件，不碰源。
11. **索引结束偏移落进尾部 0xFF 填充区 → 裁尾，不裁头**。症状是整片解码在最后几十帧报 `CABAC_MAX_BIN`。判据：解码中止帧数 ≥ 视频包数 − max(50, 2%)。切点必须是填充前最后一个合法 PS pack 头（切裸 IDR 报 `missing picture`，切填充起点报 `corrupt input packet`）。失败后把推测范围复位再重试，否则连续重试会吞掉开头好画面。详见 [references/indexed-recovery.md](references/indexed-recovery.md) 的「索引结束偏移越界」。
12. **无音轨时音频检查会空真**：`audio_packets_positive`/`audio_dts_monotonic` 对空列表 `all()` 得 true。音轨有无只看流数量，报告里别把这两项当有声证据。

## 交付话术

先给结论文件链接，再说明：① 为什么拖不动（伪 mp4/无索引）；② 做了什么（无损重封装、关键帧数、时长）；③ 验证证据（帧哈希一致、seek 落点）；④ 旁证（截断风险、无音轨、加密）。

整盘索引恢复还要披露：有效片段数、逐日文件与总时长、缺口清单（起止设备时间、秒数、是否跨日）、救回片段及移除的字节/秒数、无音轨时哪两项音频检查是空真通过，以及最终审计的 `verified` 与一致性项、证据文件路径。

## 资源

- `scripts/probe_recording.py` — 只读诊断：容器识别、PES/PTS 统计、关键帧、音轨、尾部填充/索引表、MP4 结构、ffprobe 摘要。`--json` 输出机器可读结果。
- `scripts/fix_recording.py` — 单文件 / 文件夹批量重封装 + 自动验证，支持 PS/TS/裸流/DAV、HEVC 拷贝与 H.264 转码、音频处理；批量模式支持 `--recursive`、断点续跑与汇总报告。
- `scripts/index_recovery/` — 海康原始存储整盘恢复工具链（已在 471 文件 / 124 GB / 457 片段 / 10 天实测通过）：
  - `hik_index.py` — 只读解析 `index00.bin`，建片段清单并做交叉校验；
  - `recover_hik.py` — `manifest` / `segment` / `day` / `summary` 四步：建清单、逐段提取重封装、按日合并发布、汇总；自动找 ffmpeg（PATH、`C:\tools`、`D:\tools` 等），也可 `--ffmpeg/--ffprobe` 指定；
  - `audit_recovery.py --src <源> --out <恢复目录>` — 重解析索引、重算 MD5、核对源基线；重写 `final_audit.json` 前把旧版归档为 `final_audit_<时间戳>.json`；
  - `README.md` — 用法、输出目录布局、硬规则与耗时参考。
- `references/formats.md` — 容器魔数表、MPEG-PS 语法要点、海康实测样本、排障速查。
- `references/indexed-recovery.md` — 海康 `index00.bin` 索引布局、按片段/按日恢复、损坏 GOP 救回、音轨样本校验、失败备份、最终报告与清理门禁。
- `README.md` — 面向人的说明：安装、参数表、支持格式、FAQ（技能列表/分享时用）。
- `icon.ico`（7 尺寸 16–256）/ `icon.png`（256）— 技能图标。
