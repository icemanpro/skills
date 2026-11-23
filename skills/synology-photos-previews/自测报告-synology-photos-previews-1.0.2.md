# 自测报告：synology-photos-previews

按 [Qoder 自测报告要求](https://docs.qoder.com/zh/developers/publishing/self-test-report) 编写。报告对应本次提交版本，全部结果为真实执行记录；证据文件随报告存放于 `evidence/` 目录，日志已脱敏（不含密码、API Key、令牌；内网地址与业务名称打码）。

## 1. 扩展信息

| 项 | 值 |
|---|---|
| 名称 | synology-photos-previews |
| 类型 | 技能（Skill） |
| 版本 | **1.0.2**（与 SKILL.md frontmatter 一致） |
| 功能 | 群晖 Synology Photos 共享空间坏缩略图/预览的批量重建：选中坏图 → 工具条「生成预览」→ 等浏览器端扩展转换排空 → 逐项 HEAD 复检，逐目录结果持久化为台账；支持全树复查、缺口补跑、假完成标记撤销 |
| 包内容 | SKILL.md、README.md、scripts/（引擎库 1 + 工具脚本 4 + 回归测试 36）、references/（dom-notes / recheck-recipe / runbooks）、assets/icon.png |

## 2. 测试环境

| 项 | 值 |
|---|---|
| 客户端 | Qoder Desktop 0.5.14（Windows 独立应用） |
| 操作系统 | Windows 11（build 26200，x64） |
| 脚本运行时 | Node.js v24.22.1（fnm 管理），Git Bash |
| 浏览器 | Chrome 157.0.8103.79，装有 **Synology Image Assistant** 扩展，已登录目标 NAS 的 Synology Photos |
| 外部服务 | 群晖 DSM NAS，Synology Photos 共享空间（内网 HTTPS，地址脱敏为 `192.168.10.***:5754`） |
| 浏览器驱动 | Qoder Browser Connector（browser-use）+ node-repl MCP，接管用户已登录的 Chrome 标签页 |
| 测试数据 | 真实照片库：2023 年度树 1,631 个目录 / 38,930 个条目（照片、视频、live 照片）；2025/2026 年度树用于历史批次 |

## 3. 前置条件

1. **同一台机器**上的 Chrome 已登录该 NAS 的 Synology Photos，且装有 Synology Image Assistant 扩展。预览/缩略图由**这台浏览器**的扩展在客户端生成后回传，服务端不会自行修复；换浏览器、关页面、未装扩展时提交不生效。
2. 转换期间 Photos 标签页必须**前台可见**（`document.visibilityState === 'visible'`）。窗口被完全遮挡、最小化、切到别的标签页都会停止转换；技能内置前台闸，hidden 时拒绝提交并收尾回报。
3. 共享空间配额：每空间最多 **120 条**待处理预览任务，超限整批拒绝（技能自动做空间级排空等待）。
4. 必须显式配置 NAS 地址（`globalThis.__CFG.host` 或环境变量 `SYNOPHOTOS_HOST`），**无默认值**；未配置时引擎返回 `NO_HOST`，不会静默指向任何机器。
5. 回归测试与离线脚本只需 Node.js，不需要浏览器/NAS。
6. 账号权限：能浏览共享空间并触发「生成预览」的 DSM 账号即可；不需要 SSH/管理员权限。

## 4. 测试记录

### T1 技能触发与引用资源读取

| 字段 | 内容 |
|---|---|
| 测试目标 | 技能能被正确触发，SKILL.md 与 references/scripts 资源可读取并按指引执行 |
| 前置条件 | 已安装本版本技能（本机以目录链接方式装载，内容与提交包一致） |
| 输入 | 斜杠命令 `/synology-photos-previews` + 「生成自测报告」任务 |
| 步骤 | 触发技能 → 确认 SKILL.md 全文注入 → 按文中相对路径读取 references/runbooks、scripts 清单 → 按工作流执行后续用例 |
| 预期结果 | 触发词命中；SKILL.md frontmatter（name/version/description）完整；引用资源路径全部可解析 |
| 实际结果 | 触发成功；frontmatter 读到 `version: 1.0.2`；scripts/ 41 个文件、references/ 3 个文件全部存在且可读；后续 T2–T6 均按 SKILL.md 指引完成 |
| 测试结论 | **通过** |
| 附件 | 本报告第 5 节证据清单 |

### T2 回归测试（36 个测试文件，446 例）

| 字段 | 内容 |
|---|---|
| 测试目标 | 引擎全部判据（选择完整性、提交确认、排空、覆盖闸、弹窗护栏、台账安全闸、HEAD 审计、修复轮、装载上限/方向感知解钉等）在提交版上全绿 |
| 前置条件 | Node.js v24.22.1；无需浏览器 |
| 输入 | `cd scripts && for f in test_*.mjs; do node $f; done` |
| 步骤 | 在提交目录逐文件执行 36 个测试，记录每文件退出码与通过/失败数 |
| 预期结果 | 446 例全部通过，0 失败（与 SKILL.md 声明一致） |
| 实际结果 | **446 passed, 0 failed**，36 个文件退出码全 0。逐文件计数与 SKILL.md 声明逐一吻合（如 dialog_guard 21、doc_coverage 57、revoke_marks 33、head_clean 21、toolbar_gen 21、repair_pass 18、unstick_list 16、mount_cap 9 等） |
| 测试结论 | **通过** |
| 附件 | `evidence/regression-20261120.txt`（逐文件结果 + 总计行） |

### T3 换路径可跑性（发布前要求）

| 字段 | 内容 |
|---|---|
| 测试目标 | 包不依赖原始绝对路径，复制到别处仍可运行（换机可跑的代理验证） |
| 前置条件 | T2 通过 |
| 输入 | 整目录复制到临时路径后重跑全部测试 |
| 步骤 | `cp -r` 整个技能目录到临时路径 → 在新路径 `scripts/` 下重跑 36 个测试文件 |
| 预期结果 | 全部文件仍通过（测试用相对 import，无个人路径硬编码） |
| 实际结果 | **36 files passed, 0 failed** |
| 测试结论 | **通过** |
| 附件 | `evidence/portability-20261120.txt` |

### T4 配置必填闸（负向用例）

| 字段 | 内容 |
|---|---|
| 测试目标 | 未配置 host 时引擎拒绝启动，不静默指向任何机器 |
| 前置条件 | Node.js；清空 `__CFG` |
| 输入 | `globalThis.__CFG={}` 后装载库并调用 `H.boot()` |
| 步骤 | 装载 → boot → 检查返回 |
| 预期结果 | 返回 `{err:'NO_HOST', hint:…}`，不发起任何浏览器/网络动作 |
| 实际结果 | 返回 `{"err":"NO_HOST","hint":"设 globalThis.__CFG.host=\"<NAS>:<端口>\"（或环境变量 SYNOPHOTOS_HOST）后重试"}`，与预期一致 |
| 测试结论 | **通过** |
| 附件 | `evidence/live-smoke-20261120.json` 中 `no_host_gate` 字段 |

### T5 Live 只读冒烟（对提交版引擎实跑，零提交）

| 字段 | 内容 |
|---|---|
| 测试目标 | 提交版引擎能接管已登录标签页、选择器仍匹配站点、逐项 HEAD 审计原语可用 |
| 前置条件 | Chrome 已登录 NAS Photos、扩展在装、页面可见；配置 host 与**独立冒烟台账**（不触碰生产台账） |
| 输入 | node-repl cell：设 `__CFG` → 注入 browser-use → 装载 `synophotos_lib.mjs` → `H.ready()` → `H.probe()` → `H.headAudit('4902')` |
| 步骤 | ① ready（load 先于 boot）接管标签；② probe 校验网格/坏图/选中节点与 data-testid；③ 对已知小目录 4902 做 API 分页 + 逐项 HEAD（只读） |
| 预期结果 | ready `ok:true`（三种归属之一）；probe 计数非零、testid 采样含 `item-image-status`/`select-button` 等关键判据；headAudit 四零（smBad/xlBad/other/errs 全空、nock=0） |
| 实际结果 | ready `{load:{loaded:false,reason:'no-ledger'}（新台账，预期）, boot:{claimed:<已登录标签>}, ok:true}`；probe `{tiles:90, broken:0, totalShown:109, st:{all:90,loaded:90,bad:0}}`，testid 采样齐全；headAudit 4902 `{n:1, nock:0, smBad:[], xlBad:[], other:[], errs:[], ok:true}`。全程零提交、零生产台账写入 |
| 测试结论 | **通过** |
| 附件 | `evidence/live-smoke-20261120.json`（脱敏原始返回） |

### T6 离线工具脚本（真实数据）

| 字段 | 内容 |
|---|---|
| 测试目标 | `summarize_ledger.cjs` 与 `gap_progress.cjs` 在真实台账/日志上正确输出 |
| 前置条件 | 存在历史战役台账（2023 年度，1,609 个已映射目录）与补跑 jsonl 日志 |
| 输入 | `node scripts/summarize_ledger.cjs <台账.json>`；`node scripts/gap_progress.cjs <run.jsonl> <台账.json> <plan.json>` |
| 步骤 | 分别执行，核对统计口径（目录数、totSent、needDrain、stuckIds、根完成/剩余、stop 行计数） |
| 预期结果 | 正常输出统计，不依赖浏览器；台账损坏/半截行不报错 |
| 实际结果 | summarize 输出目录数 1,609、totSent 38,543（与 subm 去重合计一致）、needDrain 0、stuckIds 0；gap_progress 输出 cells=92 / stops=92 / roots done 20/21，与日志 stop 行口径一致。注：summarize 里的 `window-cap` 等状态是**修复前**的历史台账标记，最终真值以 T7 的逐项 HEAD 终验为准（技能口径：台账标记不压过实测） |
| 测试结论 | **通过** |
| 附件 | 执行输出摘录见本报告附录 A（脱敏） |

### T7 完整真实任务：2023 年度全树修复 + 终验（历史执行记录）

| 字段 | 内容 |
|---|---|
| 测试目标 | 端到端真实任务：把一整年共享空间的缺失预览全部修复，并以逐项 HEAD 证明「一条不缺」 |
| 前置条件 | 同第 3 节；2023 年度树（根 id 427）存在真实缺口 |
| 输入 | 用户任务「修复 2023 年影像资料的坏预览并确认全部生成」；基线：11-18 全树逐项 HEAD 测得 **12,371 条缺图 / 534 个目录** |
| 步骤 | ① 页内递归枚举整树（Folder API）对账台账；② 按缺口大小排队，`H.repairPass` 逐目录「pumpX2 提交一轮 + headAudit 整目录真值」，HEAD 四零才登记；③ 无人值守 cell 循环（前台闸、deadline 对齐、stop 行收尾）；④ 补完重跑全树逐项 HEAD 终验 |
| 预期结果 | 修复队列 534/534 完成；终验 sm/xl/nock/other/errs 全零，且审计目录数 = 枚举目录数 |
| 实际结果 | **534/534 目录修复完成**，战役净增提交 12,034 条（台账 26,509→38,543），约 6.0 小时有效转换时间（50 格）。终验（2026-11-20 03:08 本地）：**1,631 目录 / 38,930 条目 / 77,860 次 HEAD 探测，smBad=0、xlBad=0、nock=0、other=0、errs=0，审计目录数 1,631 = 枚举目录数 1,631**；84 个纯容器目录判 empty 登记；needDrain/stuckIds 清零；全程 0 次接口故障、0 次弹窗拦截、0 次遮挡中断 |
| 测试结论 | **通过** |
| 附件 | 本地报告 `REPORT-2023-repair-20261120.md`、终验原始 JSON `recheck-2023-final-20261120.json`（agg 字段即上述数字；含业务地名，不随包提交，审核如需可按审核测试资料渠道提供） |

**版本对应说明（如实）**：T7 终验完成于 2026-11-20 03:08，引擎最后一次修改（装载上限 100 条的方向感知解钉修复）落盘于同日 08:37。该最后修改的覆盖证据为：① mount_cap 9 例 + unstick_list 16 例回归（T2 全绿）；② SKILL.md 记载的修后 live 复验（目录 27242/27235/28507：升→降换窗 `{ok:true,grew:false,changed:true}`、尾部 9 条一轮提交完、覆盖不足时如实 `stuck-window`）；③ T5 对**提交版文件本身**的 live 只读冒烟。终验后未再重跑整年写路径战役——2023 树已全绿，无剩余可修复对象；写路径判据由回归 + 上述定向 live 复验覆盖。

### T8 未测试项（如实列出）

| 场景 | 状态 | 说明 |
|---|---|---|
| 个人空间模式（`space:''`，SYNO.Foto.* 接口） | 未测试 | 技能面向共享空间；个人空间分支代码存在但本轮未实跑 |
| macOS / Linux 上的 live 运行 | 未测试 | live 验证仅在 Windows + Chrome 完成；回归测试为纯 Node、平台无关，且 T3 验证了换路径可跑 |
| 新机器 .zip 安装流程 | 未测试 | 以 T3 整目录复制重跑作为代理验证；Qoder「技能」安装 .zip 的 UI 流程未单独走一遍 |
| 终验后整年写路径重跑 | 未测试 | 见 T7 版本对应说明；无剩余缺口可修 |

## 5. 结果证据清单

| 文件 | 内容 |
|---|---|
| `evidence/regression-20261120.txt` | T2：36 个测试文件逐文件退出码与通过数，末行 `TOTAL: 446 passed, 0 failed` |
| `evidence/portability-20261120.txt` | T3：换路径重跑，`TOTAL: 36 files passed, 0 failed` |
| `evidence/live-smoke-20261120.json` | T4/T5：NO_HOST 闸返回、ready/probe/headAudit 脱敏原始返回 |
| 附录 A（本文件内） | T6：两个离线脚本的真实数据输出摘录（脱敏） |
| 本地历史档案（不随包提交） | T7：`REPORT-2023-repair-20261120.md`、`recheck-2023-final-20261120.json`、`repair-2023-1119.jsonl`、`ledger-2023.json` |

## 6. 已知问题与限制

1. **目录封面坏图修不了**：`synofoto-small-item-folder-item` 类卡片（目录内无照片、封面自身坏）对「生成预览」不生效，实测 4 例；技能单列 `folder-cover-broken`，不算失败也不算完成。
2. **前台可见是硬前提**：窗口被完全遮挡时 Chrome 原生遮挡计算会把页面判 hidden，扩展停止转换。一次性解法是人工用 `--disable-features=CalculateNativeWinOcclusion` 重启 Chrome（技能不代跑重启）；最小化/切标签页仍会 hidden，前台闸保留并在 hidden 时零提交收尾。
3. **人工停机点不自动化**：danger/未知弹窗（如删除确认）、掉登录（803）、CDP 整格卡死、整页导航后仍不渲染，都停下来回报等人处理，绝不自动点按钮或重试。
4. **吞吐受限于客户端转换**：约 0.5 张/秒硬下限；每空间 120 条待处理配额，超限整批拒绝。大目录修复是小时级任务，技能按 cell 断点续跑。
5. **DOM 判据有天然盲区**：虚拟列表一次只装载约 100 条（与预览尺寸无关），`bad=0`/`loaded>=all` 只覆盖渲染窗口；全目录结论必须走 API 逐项 HEAD。窗口外缺口靠切换排序方向进窗修复；极端卡死态（small + 新鲜初始化钉死）由 sizeMedium/解钉流程处理，解不开如实记 `stuck-window`，不假报完成。
6. **台账是本机进度**：与页面 DOM 状态绑定，不能拿别机台账续跑；一任务一台账，persist 有原子落盘 + 回归保护。
7. **历史台账标记可能滞后于真值**：如 T6 所示，修复前的 `window-cap` 等状态会留在台账里；技能口径以逐项 HEAD 实测为准，并提供 `falseMarks/revokeFalseMarks` 撤销假完成标记。

## 7. 提交前检查

- [x] 报告对应上传版本 1.0.2（frontmatter 与包内容一致，T2/T3/T5 均对提交版文件实跑）
- [x] 证据文件可正常打开（3 个 evidence 文件 + 附录 A）
- [x] 已知问题无遗漏（第 6 节 7 条 + T8 未测试项）
- [x] 不含密码、API Key、完整令牌；内网地址、业务名称、人名已脱敏
- [x] 修复后重新验证：装载上限缺陷按 TDD 修复后跑回归（mount_cap/unstick_list）并 live 复验，结果已更新到 T2/T7 说明

---

## 附录 A：离线脚本输出摘录（脱敏）

`summarize_ledger.cjs`（真实 2023 台账，目录名/人名略）：

```
台账时间戳          : 2026-11-19T18:46:22.278Z host 192.168.10.***:5754
目录数(已映射)      : 1609
累计提交条目 totSent : 38543 | subm 去重合计: 38543 | res2.sent 合计: 34266
已判定目录          : 1545 | done: 1520 | clean(无需提交): 3
待补排空 needDrain  : 0
不可选中条目 stuckIds: 0 项 / 0 个目录
```

`gap_progress.cjs`（真实补跑日志 + 台账 + 计划）：

```json
{ "cells": 92, "lines": 201, "stops": 92,
  "dirsAdded": 1075, "sentAdded": 25490,
  "roots": { "total": 21, "done": 20, "left": 1 } }
```

（注：以上为修复战役中途的历史台账快照；最终真值见 T7 终验四零。）