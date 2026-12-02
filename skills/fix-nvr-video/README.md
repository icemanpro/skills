# fix-nvr-video

<img src="icon.png" width="96" align="right" alt="icon">

修复监控录像"能播放但拖不动进度条"的 Qoder 技能。

海康/大华等 NVR、DVR、摄像机导出的录像，文件名常是 `.mp4`，实际却是 **MPEG-PS / MPEG-TS / 裸 H.264/H.265** 封装。这类容器没有随机访问索引，播放器只能顺序解读，所以能放、不能拖。本技能先诊断真实容器，再无损重封装成带 `faststart` 和完整关键帧索引的标准 MP4，最后自动验证，确保"拖得动、拖得准、内容没变"。

## 快速开始

```bash
# 1. 诊断：看清真实容器、关键帧、音轨、是否截断
python scripts/probe_recording.py "D:/录像/hiv00001.mp4"

# 2. 修复：流拷贝（无损），输出到 hiv00001_fixed/hiv00001.mp4
python scripts/fix_recording.py "D:/录像/hiv00001.mp4"

# 3. 可选：播放器不支持 HEVC 时转 H.264（输出到 hiv00001_h264/）
python scripts/fix_recording.py "D:/录像/hiv00001.mp4" --h264

# 4. 整个文件夹批量修复（默认只处理第一层，输出到 D:/录像_fixed）
python scripts/fix_recording.py "D:/录像"

# 5. 含子目录，输出到指定目录（保留目录结构和原文件名）
python scripts/fix_recording.py "D:/录像" --recursive -o "D:/录像_修复"
```

输出不会改名、不会写回源目录：单文件进入 `<主名>_fixed/`，批量进入 `<目录名>_fixed/`，文件名与原文件一致（伪装扩展名如 `.hiv/.ts` 只改成 `.mp4`）。

诊断输出示例（真实案例）：

```text
真实容器  : MPEG-PS 程序流  [mpeg-ps]
            关键帧(IDR)=533  PTS增量分布={0.04: 8880, 0.08: 17545}
结论      : 无随机访问索引（MPEG-PS），多数播放器无法拖动 → 建议重封装为 MP4
```

修复脚本会自动跑 7 项验证，全部 PASS 才算完成。

## 参数

| 参数 | 说明 |
|---|---|
| `-o <path>` | 输出目录（单文件也可给 `.mp4` 结尾的完整文件名）；默认在源目录旁新建 `<名>_fixed`（`--h264` 为 `<名>_h264`） |
| `--recursive` | 批量模式递归子目录 |
| `--h264` | 转码为 H.264（crf23，5 秒一个关键帧），用于兼容性 |
| `--fps <n>` | 裸 `.264/.265` 输入必须指定帧率 |
| `--audio keep/drop/aac` | 默认 keep：G.711/PCM 转 AAC，MP4 原生编码直拷；ffprobe 误报的 0xBD 伪音轨（sample_rate=0）自动跳过并提示 |
| `--force` | 覆盖已存在的同名输出；对已是 MP4 的源强制重封装 |
| `--no-verify` | 跳验证（大文件先出成品） |
| `--dry-run` | 只打印待处理清单与 ffmpeg 命令 |
| `--ffmpeg <path>` | 指定 ffmpeg；不填则自动搜索 PATH、`C:\tools`/`D:\tools` 下的 `ffmpeg*/bin`、WinGet、EVCapture、choco、scoop 等（probe/fix/recover 顺序一致） |

## 批量修复

传入目录即进入批量模式：

```text
[批量] D:\录像
       模式: 仅当前目录  文件: 30 个  7560.0 MiB
       输出目录: D:\录像_fixed（文件名保持不变）

[1/30] hiv00001.mp4
[诊断] ...
[重封装]（流拷贝，无损）
       完成: D:\录像_fixed\hiv00001.mp4  (252.0 MiB, 8.2s)
[验证]
[verify] 输出可解析          PASS ...
...
[2/30] hiv00002.mp4
...

================================================================
批量结果: 共 30 个，通过 28，跳过 1，失败 1，用时 12m03s
失败清单:
  - hiv00017.mp4: TS 流被加扰（加密），ffmpeg 无法修复；需要设备端导出密钥或明文录像
```

- 自动扫描 `.mp4/.hiv/.dav/.mpg/.mpeg/.ts/.m2ts/.264/.265/.h264/.h265/.hevc/.es` 等，跳过隐藏文件、0 字节文件和已生成的输出目录（`_fixed`/`_h264`）
- 输出统一写入新建目录，文件名保持不变（伪装扩展名如 `.hiv/.ts` 只改成 `.mp4`）；子目录结构原样保留
- 每个文件独立诊断、重封装、验证；单个失败不中断，继续下一个
- 默认跳过已存在的同名输出，方便断点续跑；要重做加 `--force`
- 顺序执行，不会把 CPU 和磁盘打满；Ctrl+C 中断后已完成文件保留
- 同名不同扩展名（如 `a.hiv` 与 `a.mp4`）会报"输出文件名冲突"，不会互相覆盖
- 有失败时退出码为 1，便于脚本判断；`--dry-run` 只列清单不写文件
- 已是标准 MP4 的文件会自动跳过，不计为失败

## 整盘恢复（海康原始存储目录）

从 NVR 硬盘直接拷出来的目录通常长这样：`index00.bin` + 大量固定容量（常见 256 MiB）的 `hivNNNNN.mp4`，外加 `.pic` 缩略图。这类目录不能用上面的单文件批量脚本硬扫——真正有效的录像只是每个文件里被索引记录的那几段，其余是空白预分配区、旧覆盖数据和 `0xFF` 填充。

用 `scripts/index_recovery/` 工具链，按索引恢复：

```bash
cd scripts/index_recovery

# 1. 只读解析索引，打印按日统计（不改动源）
python hik_index.py "D:/nvr_volume/index00.bin" "D:/nvr_volume"

# 2. 建清单，再逐个 key 提取 + 重封装（视频流拷贝，HEVC 打 hvc1、faststart）
python recover_hik.py --src "D:/nvr_volume" --out "D:/nvr_recovered" manifest
python recover_hik.py --src "D:/nvr_volume" --out "D:/nvr_recovered" segment --key hiv00438_slot0

# 3. 按设备日合并、验证、发布；最后汇总
python recover_hik.py --src "D:/nvr_volume" --out "D:/nvr_recovered" day --date 2024-05-25
python recover_hik.py --src "D:/nvr_volume" --out "D:/nvr_recovered" summary

# 4. 独立审计：重解析索引、重算 MD5、核对源基线
python audit_recovery.py --src "D:/nvr_volume" --out "D:/nvr_recovered"
```

要点：

- 片段边界只来自索引记录（`start_offset/end_offset` + UTC 时间），不按文件名、大小或填充比例猜。
- 逐日处理：当天片段全部验证通过、合并日文件验证通过、证据落盘后才发布；失败保留 `.work` 片段，重跑先备份旧目录。
- 索引结束偏移落进尾部填充区时按三条规则裁尾（`trailing_padding_pack_boundary` → `last_closed_gop` → `clean_prefix`），只动结束偏移，不裁头。
- 这套工具在 471 个源文件 / 124 GB / 457 个有效片段 / 10 个设备日的真实整盘上验证通过；细节见 `references/indexed-recovery.md`。

## 支持的输入

| 容器 | 识别特征 | 处理 |
|---|---|---|
| MPEG-PS | 文件头 `00 00 01 BA` | 支持（海康伪 mp4 的主力） |
| MPEG-TS | 188 字节包，`0x47` 同步 | 支持；加扰（加密）则无法修复 |
| 裸 H.264 / H.265 | `00 00 00 01 67 / 40` | 支持，需 `--fps` |
| 标准 MP4 | `ftyp` + moov 索引 | 已可拖则不动；缺 faststart 会补 |
| 大华 DAV | `DHAV` 魔数 | 先尝试；失败需大华官方工具 |

## 验证项

1. 输出可解析（时长、start_time、编码标签 hvc1）
2. 时长 > 0
3. 时间轴从 0 开始
4. 完整解码无错误（`-xerror` 全片；B 帧流的 null muxer dts 提示不算解码错误）
5. 帧内容一致性：流拷贝逐帧哈希比对（允许源 edit list 造成的整体偏移）；转码按 PSNR ≥ 30 dB
6. 随机跳转：2%/35%/70%/97% 处抽帧成功
7. 索引结构：moov 在 mdat 前、stss 关键帧表非空

## 实测参考

| 项目 | 海康样本 `hiv00438.mp4` |
|---|---|
| 原始容器 | MPEG-PS，HEVC Main，1280×720，15 fps，29 分 31.8 秒 |
| 特征 | 256 MiB 定长导出，尾部 3.3 MB `0xFF` 填充 + 533 条 `OFNI` 索引表，无音轨 |
| 修复结果 | 无损，26601 帧、533 关键帧，逐帧哈希一致 |
| 拖动精度 | 600 s 处画面时间 14:22:56，1200 s 处 14:32:56，精确对应 |

## 目录结构

```text
fix-nvr-video/
├── SKILL.md              # 技能工作流（给 AI 读）
├── README.md             # 本文件（给人读）
├── icon.ico              # 图标，7 种尺寸 16–256（BMP 条目，含 ALPHA）
├── icon.png              # 图标源图 256×256
├── scripts/
│   ├── probe_recording.py   # 只读诊断，支持 --json
│   ├── fix_recording.py     # 重封装 + 自动验证（单文件 / 文件夹批量）
│   └── index_recovery/      # 海康原始存储整盘恢复工具链
│       ├── hik_index.py         # 只读解析 index00.bin、交叉校验
│       ├── recover_hik.py       # manifest → segment → day → summary
│       ├── audit_recovery.py    # 独立审计：重解析索引、重算 MD5、对比源基线
│       └── README.md            # 工具链用法与输出布局
└── references/
    ├── formats.md           # 容器魔数、PS 语法、排障速查
    └── indexed-recovery.md  # 索引存储布局、按片段/按日恢复、裁尾规则、发布门禁
```

## 安装与调用

已安装到用户级目录：`C:\Users\deng\.qoder\skills\fix-nvr-video`。

- 在 Qoder 里执行 `/skills reload` 后可用 `/fix-nvr-video` 调用；
- 或直接描述问题（"这个海康录像拖不动"）自动触发；
- 换机器时把整个目录拷到 `~/.qoder/skills/` 即可（Windows 为 `C:\Users\<用户>\.qoder\skills\`）。

## 环境要求

- Python 3.8+，无需第三方库；
- ffmpeg + ffprobe（脚本自动搜索常见安装位置，找不到会明确报错，不会擅自安装）。

## 常见问题

**修完还是拖不动？** 先用 `probe_recording.py` 确认输出是 `faststart=True` 且关键帧数 > 0；若已是标准 MP4，大概率是播放器缺 HEVC 解码器，换 VLC/PotPlayer 或加 `--h264`。

**能拖但很粗？** 拖动粒度由关键帧间隔（GOP）决定。原片 GOP 大就需要粗定位；`--h264` 输出固定 5 秒一个关键帧。

**文件大小是整数 256MB？** 按容量截断的导出，最后一条是 IDR 时文件完好，但后面通常还有录像，需要从设备继续导出。

**加密文件能修吗？** 不能。TS 加扰或私有加密内容，ffmpeg 无法解密，需要设备/平台导出明文。

**能整个文件夹一起修吗？** 可以。把目录作为参数传入即可，加 `--recursive` 处理子目录；批量默认跳过已有输出，适合分批挂机跑。大批量建议先 `--dry-run` 看清单，确认无误再正式执行。如果目录里有 `index00.bin`（NVR 硬盘直拷），不要用这个批量脚本，改用上面的整盘恢复工具链。

**输出文件会改名吗？** 不会。默认在源目录旁新建 `<目录名>_fixed`（单文件为 `<主名>_fixed`），输出文件名与原文件一致；只有 `.hiv/.ts` 这类伪装扩展名会把扩展名改成 `.mp4`，否则播放器打不开。
