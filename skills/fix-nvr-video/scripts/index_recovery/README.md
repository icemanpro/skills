# 海康索引存储恢复工具链

处理 `index00.bin` + 固定容量 `hivxxxxx.mp4/.pic` 的整目录恢复：解析索引 → 按有效片段提取 → 逐段无损重封装并验证 → 按设备日合并验证 → 原子发布 → 最终审计。

这三个脚本是本技能唯一经过整盘实测的索引恢复实现（2024-05-25 至 2024-06-03，471 个源文件、124 GB、458 条索引记录、457 段全部验证通过、10 个日文件发布后被独立审计复核）。改动验证逻辑前先读 [../../references/indexed-recovery.md](../../references/indexed-recovery.md)。

## 文件

| 文件 | 作用 |
|---|---|
| `hik_index.py` | 只读：解析 `index00.bin`，交叉校验槽位与源文件，打印按日统计；`--json/--csv` 导出 |
| `recover_hik.py` | 恢复：`manifest` 建清单 → `segment` 逐段 → `day` 按日合并发布 → `summary` 汇总 |
| `audit_recovery.py` | 审计：重解析索引、重算发布文件 MD5、对比源基线、汇总缺口与救回 |

## 用法

```bash
# 0. 只读预检（不改任何东西）
python hik_index.py "<源目录>\index00.bin" "<源目录>" --csv reports/segments.csv

# 1. 建清单：记录源基线（文件数/字节/mtime/index SHA-256）与 458 条片段
python recover_hik.py --src "<源目录>" --out "<恢复目录>" manifest

# 2. 逐段处理（可断点续跑：已验证且 MD5 未变的片段秒级跳过）
python recover_hik.py --src "<源目录>" --out "<恢复目录>" segment --key hiv00001_slot0

# 3. 按日合并、验证、发布（重复执行安全；已发布且证据完整的日子直接跳过）
python recover_hik.py --src "<源目录>" --out "<恢复目录>" day --date 2024-05-25
python recover_hik.py --src "<源目录>" --out "<恢复目录>" day --date 2024-05-26
#    ... 逐日串行；--limit N 只做前 N 段，--force 重做

# 4. 汇总与最终审计
python recover_hik.py --src "<源目录>" --out "<恢复目录>" summary
python audit_recovery.py --src "<源目录>" --out "<恢复目录>"
```

ffmpeg/ffprobe 默认自动搜索（PATH → `C:\tools|D:\tools\ffmpeg*/bin`（较新版本优先）→ WinGet、choco、scoop、EVCapture → Unix 目录），与 `probe_recording.py` / `fix_recording.py` 顺序一致；也可用 `--ffmpeg/--ffprobe` 指定。找不到会明确报错，不会下载安装。

## 输出布局

```text
<恢复目录>/
├── 2024-05-25.mp4 …            # 发布的日文件（faststart + stss）
├── staging/<日>/               # 已验证片段（合并输入），发布后清理
├── .work/<日>/                 # 提取的 .ps 切片，成功即删，失败保留
├── evidence/<日>/publish.json  # 发布证据：路径/size/MD5/帧数/时长/关键帧/checks
└── reports/
    ├── manifest.json           # 片段台账：索引值、安全范围、裁切、attempts、验证
    ├── segments.csv            # 每片段一行
    ├── days/<日>.json          # 日级 16 项验证 + concat/publish 记录
    ├── summary.json            # 总量汇总
    ├── final_audit.json        # 30 项一致性审计
    └── run_logs/               # 各日执行日志
```

## 硬性规则（脚本已内置，改动时不要破坏）

- 源目录只读；输出目录等于/包含/位于源目录内一律拒绝。
- 片段失败只标记该段，不覆盖已有产物；替换前先备份到 `.backups/<日>/<时间戳>/`。
- 日文件先写候选、验证、再原子替换；日验证失败保留 `.work` 与 staging。
- 尾端越界（索引结束偏移落在 0xFF 填充区）自动按填充前最后一个合法 PS pack 头裁尾；包数 98% 判定保证是裁尾而不是裁头。
- 失败片段重试前，把上一次推测出的安全范围复位到索引原值，避免连续重试吞掉好画面。
- 无音轨时日级 `audio_packets_positive`/`audio_dts_monotonic` 会空真为 true；报告音轨有无只看流数量。
- 审计覆盖 `final_audit.json` 前，内容有变化会自动存档为 `final_audit_<时间戳>.json`。

## 性能参考

- 单段 25 分钟 720p：提取 + 重封装 + 双路逐帧解码验证约 1.5–2 分钟（受磁盘制约）。
- 24 小时日文件：合并 + 日级验证（整片解码 + 逐段帧哈希 + 4 处跳转）约 30–60 分钟。
- 整个 10 天、124 GB 的盘：串行约 30 小时（含两次全量 MD5 审计）。

Windows 上跑长任务用后台 persistent 监视器，不要依赖 shell 的后台超时（可能 2 小时被杀）。
