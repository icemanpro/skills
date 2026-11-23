# 运行手册：无人值守连续跑 与 失败恢复

SKILL.md 正文只留铁律摘要；这里是完整模板与恢复步骤。跑无人值守批量、或从故障中恢复时读本文件。

## 无人值守连续跑（多任务自动衔接）

用户要求「自己自动跑、中间不要断」时，按下面的 cell 循环模式执行。**每个 cell 对每个任务只调一次 processTree**，返回 `paused` 就立即结束本 cell，由 agent 在同一 turn 里紧接着发下一个 cell（kernel 未回收时无需重新 boot/load）：

```js
var H = globalThis.__H, L = globalThis.__LED;
var cellDeadline = Date.now() + 565000;          // cell timeout_ms 设 600000
// 每个任务独立台账；切任务时改 CFG.ledger 并重新 load，绝不让两个任务写同一个文件
var plan = [
  { id:'414', path:'影像资料-2026年', ledger:'<台账目录>/ledger-2026.json' },
  { id:'412', path:'影像资料-2025年', ledger:'<台账目录>/ledger-2025.json' }
];
var results = [];
for (var i = 0; i < plan.length; i++) {
  var t = plan[i];
  var prevLedger = String(globalThis.__CFG.ledger).replace(/\\/g,'/');
  if (prevLedger !== t.ledger) {
    globalThis.__CFG.ledger = t.ledger;
    var ld = await H.load();
    results.push({ task: t.id, switched: ld });
    if (!ld.loaded) { L.treeStack = []; L.vDone = {}; }   // 该任务首次跑：全新状态
  }
  var stackActive = !!(L.treeStack && L.treeStack.length > 0);
  var stackIsThis = stackActive && String(L.treeStack[0].path || '').indexOf(t.path) === 0;
  if (L.vDone[t.id] && L.vDone[t.id].done && !stackIsThis) { results.push({task:t.id, skipped:'already-done'}); continue; }
  if (stackActive && !stackIsThis) { results.push({task:t.id, skipped:'stack-other-task'}); continue; }
  var r = await H.processTree(t.id, { path: t.path, deadline: cellDeadline - 15000, fresh: !stackActive });
  results.push({ task: t.id, r: r, totSent: L.totSent });
  if (r.paused) break;   // 关键：paused 说明 cell 时间已耗尽，立即收尾，绝不原地重试
}
nodeRepl.write(JSON.stringify(results));
```

五条铁律（都曾造成整 cell 空转或整批白烧）：

1. **deadline 对齐**：processTree 内部在 `deadline - 60000` 暂停。给它 `cellDeadline - 15000`，暂停点落在 cellDeadline-75000，留足收尾时间。**不要**在外层再套 `while (Date.now() < cellDeadline - X)` 循环重试——第一次 paused 后 deadline 已过，后续每次调用都立即 paused，会空转几百次只刷台账不干活。
2. **完成标记**：根节点 exit 阶段完成时会写 `L.vDone[rootId] = {done:true}`。跨 cell 判断任务是否已完成看这个标记；栈空且没有完成标记时才用 `fresh: true` 开新树。**栈空后不要用 `fresh: false` 调已完成任务的 rootId**，否则会重新初始化整棵树重跑。
3. **栈归属**：续跑前确认 `L.treeStack[0].path`（栈底是根）属于当前任务；属于别的任务就跳过，让归属任务先跑完。
4. **前台闸**：每格开头、每个根开头都过 `H.foregroundGate`（见下节）。`tab-hidden` 就收尾回报，**绝不后台提交**。
5. **wait 时机**：`node_repl_wait` 只能在格子**已跑完**时调（见下节）。运行中调会打断 cell。

进度观测：cell 运行期间台账只在每个目录提交/排空后落盘，长泵（pumpX2 预算最长 420s）期间台账数分钟不更新是正常的，不要误判为卡死。用 `node -e "require('<台账>')"` 读 `tag/totSent/treeStack.length` 看实时进度；补跑轮用 `node scripts/gap_progress.cjs <run.jsonl> <ledger.json> <plan.json>` 一次看全（格数、增量、根剩余、停机原因）。

## 前台闸：扩展只在可见页面转换（遮挡是隐形停机）

判据是页面里的 `document.visibilityState`，**不是「标签被选中」也不是 `hasFocus`**：

```js
let v = await H.visibility();                       // 'visible' | 'hidden' | 'err'
let g = await H.foregroundGate({ waitMs: 240000 });  // 每 10s 探一次，最多等 240s
if (!g.ok) { /* g.reason === 'tab-hidden'：收尾回报，绝不提交 */ }
```

- **实测代价（2026-11-11 10:20）**：用户切去看别的网站，`visibilityState=hidden`，之后 4 个目录全 `stalled`（`loaded 0/7`、`0/19`、`0/12`），**每目录白烧 115–180s 还挤占空间级配额**。所以后台时立即收尾、等人把 Photos 页放回前台（或拖成独立可见窗口），别硬跑。
- **更隐蔽的一种（11:21 实测）**：Photos 是选中页、`hasFocus=true`，`visibilityState` 仍 `hidden` —— Chrome 的原生窗口遮挡计算 `CalculateNativeWinOcclusion` 把被完全盖住的窗口判成隐藏，扩展就停止转换。
- **一次性解决（15:3x 实测有效）：重启 Chrome 关掉遮挡计算 —— 这是人工动作，agent 不得自行重启。** 命令行重启会关掉用户**所有标签页与窗口**（别的网站、没提交的表单都在里面），所以只把命令和代价告诉用户、等他做完再继续，别自行杀进程或关窗口代跑，也别自行最小化/挪开用户的其它窗口来解遮挡（那是他的工作现场）。给用户执行：

  ```
  chrome.exe --disable-features=CalculateNativeWinOcclusion --restore-last-session "https://<host>:<端口>/?launchApp=SYNO.Foto.AppInstance"
  ```

  复测（窗口 `state=maximized`、`focused=false`，即被别的窗口完全遮挡）：`visibilityState=visible, hasFocus=false` ⇒ 遮挡不再触发 hidden。**但窗口最小化、或切到别的标签页仍然会 hidden，闸要留着。**
  用户重启回来后按顺序做：`H.ready()`（load 先于 boot）→ 关掉多开的门户标签 → `H.visibility()` 确认 `visible` → 才继续发格。游标在台账里，重启不会丢进度。
- **别再试的无效手段**（都实测过，详见 dom-notes 陷阱 18）：SDK `visibility.set(true)` 只恢复最小化、`Page.bringToFront` 被 CDP allowlist 拒绝、`management` 只开放 `getVersion/getWindows/getSessionName`、注册表策略 `CalculateNativeWinOcclusion=0` 不生效。**2026-11-13 又实测两条同样无效**：`viewport.set` 改窗口尺寸想触发遮挡重算（改完仍 `hidden`）、`visibility.set(false)` → `set(true)` 最小化再恢复（连采 3 次全 `hidden`）。同一轮 `management.getWindows` 报 `state:'maximized', focused:true` 而页面 `visibilityState:'hidden'`、稍后 `hasFocus:false` —— 就是**另一个最大化窗口（Qoder 本体）完全盖住 Chrome**，浏览器侧没有任何手段能解，只能重启带 flag 或让用户把两个窗口错开。
- **「以前没这问题」先查当前实例带没带 flag（只读，2026-11-13 实测）**：带 flag 的重启只对**那一个 Chrome 进程**有效；用户后来自己重开 Chrome（或重启机器、点任务栏图标）就回到默认遮挡计算，症状随之复发。别靠回忆判断，读进程命令行：

  ```
  powershell -NoProfile -Command "$p = Get-CimInstance Win32_Process -Filter 'name=\"chrome.exe\"'; \"procs=\" + ($p|Measure-Object).Count + \" with_flag=\" + (($p|Where-Object { $_.CommandLine -match 'CalculateNativeWinOcclusion' })|Measure-Object).Count + \" oldest=\" + ($p|Sort-Object CreationDate|Select-Object -First 1).CreationDate"
  ```

  **只输出计数与启动时间，别把 `CommandLine` 整条打出来**（可能带会话 URL / 令牌）。实测 `procs=18 with_flag=0 oldest=2026-11-13 08:35:38` ⇒ 当前实例是当天新开的、没有 flag，与 11-11 那次带 flag 的实例不是同一个。
  **Git Bash 坑（2026-11-14 实测）**：上面这条 inline `-Command` 在 **Git Bash** 里跑会报 `EmptyPipeElement` —— 双引号里的 `$p`/`$_` 先被 bash 展开成空串，PowerShell 收到的是残句。两条出路：① 把脚本存成 `.ps1`（纯 ASCII，BOM 坑见下），用 `powershell -NoProfile -ExecutionPolicy Bypass -File query.ps1` 跑（`-File` 不经 bash 解析 `$`）；② 仍要 inline 就把每个 `$` 转义成 `\$`。cmd / PowerShell 宿主里原 inline 写法才正常。
  另一层原因是**引擎现在每目录过前台闸**：隐藏时立刻 `paused:'tab-hidden'` 收尾回报；旧版是闷头提交再 `drain stalled`（第 1 格 5007 提交 100 张后 `loaded 0/100` 持续 48s），看着像「转换慢」。所以「以前没这问题」有一部分是以前问题被藏在 stalled 里，现在被显式停机暴露出来。
- **flag 在却仍 hidden：用 OS 层分清「最小化」还是「被盖住」（2026-11-14 实测）**：`with_flag>0` 只保证「被完全盖住不再 hidden」，**最小化窗无论 flag 一律 hidden**（见上）。extension `management.getWindows` 报的是扩展看到的窗口状态；要确认是不是最小化，用只读 OS 查询直接复核：`EnumWindows` 列出该 Chrome 进程的所有顶层窗，逐个 `IsIconic`（最小化）/`IsWindowVisible`，并对比 `GetForegroundWindow` 读前景窗进程名（实测前景是 Qoder IDE、Chrome 有一个 `iconic=True` 的最小化窗）。最小化 ⇒ 让用户还原并置前那个窗口（agent 不代挪、不代重启）；被盖住且 flag 确在主进程上 ⇒ 应 `visible`，若仍 hidden 再回头查 flag 是否真在主进程。脚本写纯 ASCII、走 `.ps1`/`-File`（BOM 坑见下），**不打印整条 CommandLine / 窗口标题**（卫生）。
- **让 flag 长期生效（2026-11-13 在 Chrome 157.0.8103.51 上取证）**：`chrome://flags` 那条路已经没了 —— 全文件扫 `Application\<版本>\chrome.dll`（297MB）：feature 名 `CalculateNativeWinOcclusion` **在**，flag 条目名 `calculate-native-win-occlusion` **不在**；`User Data\Local State` 的 `browser.enabled_labs_experiments` 为空。注册表策略那条也实测不生效（见上）。所以持久做法只剩**给每个启动入口追加命令行参数**：
  - 要改的入口（本机实测三处 `.lnk` 的 Arguments 只有 `--source-shortcut-location=…`，都没带 flag）：任务栏固定项 `%APPDATA%\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\Google Chrome.lnk`、公共桌面 `%PUBLIC%\Desktop\Google Chrome.lnk`、开始菜单 `%ProgramData%\Microsoft\Windows\Start Menu\Programs\Google Chrome.lnk`；另有开机自启 Run 键 `HKCU\…\CurrentVersion\Run\GoogleChromeAutoLaunch_*`（本机值只带 `--startup-foreground-launch`）。
  - 追加的参数：`--disable-features=CalculateNativeWinOcclusion`（目标形如 `"C:\Program Files\Google\Chrome\Application\chrome.exe" --disable-features=CalculateNativeWinOcclusion`）。
  - **flag 只在浏览器进程启动时生效**：Chrome 已在跑时点快捷方式只是开新标签，必须先完全退出再启动；反过来，只要带 flag 的进程还活着，从别的程序点链接也只是往它里面加标签 ⇒ 想让「点链接启动」也免疫，就别彻底退出 Chrome。
  - 改完复验两步：只读进程查询 `with_flag>0`（命令见上一条）；再在**被别的窗口完全盖住**的状态下读 `H.visibility()`，应为 `visible`。**最小化 / 切到别的标签页仍会 hidden，前台闸要留着。**
  - 查启动入口用只读方式：`WScript.Shell.CreateShortcut($lnk)` 读 `TargetPath/Arguments`，Run 键读 `Get-ItemProperty`。**改快捷方式与 Run 键属于用户的系统配置，agent 不得擅自改**：先给出确切路径与新参数、征得同意再动，或让用户自己在「属性 → 目标」里加。
  - **2026-11-14 已实施并复验（Chrome 157.0.8103.51）**：四处入口全部带上 flag，保存后 `AppUserModelID` 仍是 `Chrome`（任务栏固定不会掉）、目标与工作目录未变；原始 `.lnk` 与键值备份在 `Documents\chrome-occlusion-backup-<stamp>\`（`manifest.json` + `SHA256.txt` + `restore.ps1` + 备份/应用/提权/复验四个脚本）。三条实测坑：
    ① **公共桌面 `%PUBLIC%\Desktop` 与 `%ProgramData%\…\Start Menu\Programs` 普通权限写不进去**（`UnauthorizedAccessException`），需要一次 UAC 提权；提权那一趟**只改快捷方式、别动 HKCU**（提权可能落到另一个管理员账户的 hive）。
    ② **Windows PowerShell 5.1 把无 BOM 的 `.ps1` 按 ANSI 解析**，脚本里的中文字面量会被拆坏成 ParserError —— 这类脚本一律写纯 ASCII，或存成 UTF-8 with BOM（改完用 `[Language.Parser]::ParseFile` 数错误确认为 0）。
    ③ 改完 `with_flag` 仍是 **0 是正常的**：参数只在浏览器进程启动时读，要用户**完全退出 Chrome 再启动**才生效，agent 不得自行杀进程。复验用只读脚本 `chrome-occlusion-verify.ps1`（Chrome 升级后可重跑；Run 键由 Chrome 自己维护，日后可能被它重写 —— 这一点未实测）。
- 重启后会多开一个 `https://<host>/` **门户标签**：两个同 host 标签让 `boot()` 报 ambiguous。**SDK（`@qoder-space/browser-use`）路径下关不掉它**：claimed 用户标签只释放不关闭，`goto('about:blank')` 被拒（`Unsupported URL scheme: about`，只支持 http(s)/back/forward），`tab.capabilities` 只有 `cdp/botDetection/pageAssets/webmcp`（CDP 的 Target 类方法在 allowlist 外）。2026-11-14 实测：门户标签留着当非活动页不影响转换，**每回合改用显式认领**——`browser.user.openTabs()` → 过滤同 host 且 URL 命中 `launchApp=SYNO.Foto.AppInstance` 或 `#/shared_space/folder/` → `browser.user.claimTab(pick[0])` 赋给 `globalThis.__tab`（必须用 openTabs 返回的原对象，token 一次性）。此时 `ready().ok=false` 只是 ambiguous，**实际可用**（能读 `visibilityState`、能拍快照），别为它反复重启。放行判据见 SKILL.md「台账隔离与安全闸」。
- **用户没回应就收尾回报、结束本回合**，别原地轮询 `visibility` 等他回来：cell 在回合结束时会被杀，轮询只是白烧时间。游标在台账里，他说「继续」时重新 `H.ready()`（load 先于 boot）接着发格即可。

## cell 节奏：`node_repl_wait` 只能在收尾后调

2026-11-11 实测（两格就这么死的：无日志行、内存与盘一致、欠账留在 `needDrain`）：

- 格子**已跑完**时调 `node_repl_wait` → 正常取回结果。
- 格子**运行中**调 → 报 `CAPABILITY_NOT_NEGOTIATED`，并把 cell **打断**。
- 格子正常跑完后**必须先 wait 取回结果**，否则下一格报 `has finished … before starting another cell`。

所以节奏是：**发格 → 用 `Bash` sleep 到 jsonl 出现含 `stop` 的新行 → `node_repl_wait` 取结果 → 同一 turn 立刻发下一格**。
**收尾信号是「含 `stop` 字段的那一行」，不是「任何新行」**：`gap_runner.mjs` 一格可以推进多个根，每根一行 `{root,…}` 是**格子中途**写的（`log(rec)` 在循环里，写完继续跑下一根），把 root 行当收尾去 wait 会**打断正在跑的 cell**。runner 的每个出口都写恰好一行 `stop`（含 `all-done` / `cell-budget` / `loop-cap` 与两道前置闸），所以盯住 `stop` 行就不必等到 `cellMs` 上限再猜。手贴循环的旧日志只在异常出口写 stop，那种日志要看 `lines` 与 `last` 有没有推进（见下节）。
**外部中断不会有 stop 行**：回合结束被杀、运行中调 wait 被打断、kernel 回收、CDP 整格卡死都属于这类。等到 `cellMs` + 60s 仍没有 stop 行就按中断处置：**先 wait 收掉上一格**（下一格若报 `has finished … before starting another cell` 就是没收），离线读台账核对游标（`at/tag/treeStack/needDrain`），按「失败恢复」重新 `H.ready()` 再发格，别原地重发同一格。
**盯 stop 行的 Bash 循环要分段**：Bash 单次上限 600s（`timeout_ms` 最大 600000），所以每段轮询 ≤ 540s，到点没等到就再发一段，别把 `cellMs` + 60s 写成一段（会被工具超时截断）。先记基线 `grep -c '"stop":' <log>`，再轮询到计数变大。
返回里 `logErr` 非 null = 日志写不进去，收尾信号失效：**先停机回报，别续发格**。常见原因是盘满或权限，那时台账 `persist` 很可能同样写不进（同一块盘），进度只在内存里，继续跑等于白跑；让人清盘/换路径后再 `H.ready()` 续跑。
没有 jsonl 日志时就看台账 `at/tag` 是否更新（长泵期间数分钟不更新是正常的）。`cell` 在**回合结束时也会被杀**，所以「自动跑、中间不要断」= 在同一回合里一格接一格发，别指望后台等待。
`yield_time_ms` 每格换一个值（48000–60000 之间轮换），别连发同一个等待值。

## 多根缺口补跑：用 `gap_runner.mjs`，别手贴循环

`references/recheck-recipe.md` Cell 4 算出 `globalThis.__plan`（最小根集 + 真实路径）并**落一份独立 JSON**（kernel 回收后能重建）之后，每格只发一行：

```js
// 前置（新 turn / kernel 回收后跑一次）：__CFG → __bua → 装库 → H.ready() → 从 plan JSON 读回 __plan
await import('file:///<skill 目录>/scripts/gap_runner.mjs?v=' + Date.now());
nodeRepl.write(JSON.stringify(await globalThis.__gapRun({
  plan: globalThis.__plan, log: '<台账目录>/run-gap.jsonl', cellMs: 565000, waitVis: 240000
})));
```

它内部就是上面五条铁律：`LEDGER_NOT_LOADED` / `NO_PLAN` 闸 → 开格前台闸（等不到 `visible` 就 `{stop:'tab-hidden'}`）→ `H.gapNextRoot(plan, L)` 选根（栈非空续栈底 `fresh:false`，栈空取下一个未完成根 `fresh:true`，栈底不在本 plan 则 `{stop:'stack-other-root'}`）→ 每个根前再探一次前台 → `processTree(root, {deadline: cellDeadline-15000})` → 逐根写 jsonl → `paused` 立即 `{stop:'paused'}` 收尾。
返回 `{results, folders, totSent, rootsLeft, needDrain, ms, stop, logErr}`。**判完成看 `stop:'all-done'` 且 `rootsLeft === 0`**，接着重跑 Cell 1 对账（差集应归零）+ Cell 2 逐项 HEAD。

**收尾唯一出口：任何 return 都先写恰好一行 `stop` 日志**（`fin()` 统一落盘），所以每格的日志形状固定 = 每根一行 `{root,…}` + 收尾一行 `{stop,…}`。九种停机原因与处置：

| stop | 含义 | 下一步 |
| --- | --- | --- |
| `LEDGER_NOT_LOADED` / `NO_PLAN` | 前置闸没过，一次 `processTree` 都没调 | 先 `H.ready()` 确认 loaded、把计划读进 `__plan`，再发格 |
| `tab-hidden` | 开格或某根开跑前页面不可见 | 让人把 Photos 放回前台可见，**别提交**，再发格 |
| `stack-other-root` | 栈底不在本 plan（是别的任务的根） | 先跑完归属任务，别碰游标 |
| `cell-budget` | 剩余预算不够再开一根（< 120s） | 同一 turn 紧接着发下一格续跑 |
| `paused` | `processTree` 主动暂停（本格只调一次） | 同上，续栈 `fresh:false` |
| `err` | 连接层抛错：不标 done、不吞异常、不继续下一根 | 按「失败恢复」处置，游标未动 |
| `all-done` | 计划里的根全部 `vDone.done` | 走全树复查对账 |
| `loop-cap` | 循环上限兜底（`plan.length + 1` 轮） | 看 `rootsLeft`，非 0 就续发一格 |

离线汇总：`node scripts/gap_progress.cjs <run.jsonl> <ledger.json> <plan.json>`（或用 `SYNOPHOTOS_GAP_LOG` / `SYNOPHOTOS_GAP_LEDGER` / `SYNOPHOTOS_GAP_PLAN` 环境变量，缺参数报用法退出码 2）。字段口径别读错：

- `cells` = **已收尾格数**（数 stop 行），`stops` 同值；`lines` = 日志行数（每根一行 + 每格一行）。
- `perRoot[].cells` = 该根被几格碰过，**不是**总格数；`dirsAdded` / `sentAdded` 是这批日志的新增量，不是台账累计。
- 手贴循环的旧日志只在异常出口写 stop ⇒ `cells` 会偏少，这时看 `lines` 与 `last` 判断有没有在推进。
- 长泵期间台账数分钟不更新是正常的，判「卡死 vs 在跑」看日志有没有新行（任何新行都说明还在跑）；判「格子收尾了没」只看新的 **stop 行**，两者别混。

## 删除/未知弹窗挡住时（`dialog-blocking`）：停机回报，不点任何按钮

2026-11-12 实测：补跑期间用户页面弹出「**在删除之前启用回收站**」。库当时的两处缺陷（全表扫「确定」并直接点、右键菜单失败后不关）都可能造成它，修复见 dom-notes 陷阱 20 与 `test_dialog_guard.mjs`。**现场处置顺序**：

1. **别再发格，也别点弹窗里任何东西**（「确定」「取消」的语义都可能就是确认删除）。先把文案原样抄给用户。
2. **只读取证有没有真丢东西**（别用「页面看着还在」当证据）：用 `references/recheck-recipe.md` Cell 1 的页内递归枚举重跑一次整树，与审计基线求差集 —— 关注 `shrunk`（变小的目录）与 `errs`。实测这次 `shrunk=[] grew=0 errs=0`，即 **0 目录 / 0 条目丢失**；`grew` 非空只是新上传，与删除无关。
3. **确认游标没被污染**：`node -e` 离线读台账，看被拦目录的 `res2[id]` —— `blocked:'dialog-blocking'` 必然 `sent:0`、`done:false`（零提交经 `submitAndDrain` 变 `SUBMIT_BLOCKED` 暂停，不标完成），`vDone` 不该有它。若发现 `sent:0` 却 `vDone.done=true` 就是假完成，按 Cell 5 用 `H.revokeFalseMarks` 撤（先 dryRun + 留副本）。
4. 用户处理完弹窗（或明确说可以忽略）之后再 `H.ready()`（load 先于 boot）续发格。**不要自行点掉弹窗来「让跑批继续」**。
5. 想知道这一格被拦了几次：`grep -c 'dialog-blocking' <台账目录>/run-*.jsonl` 与离线读 `res2` 里 `blocked==='dialog-blocking'` 的 id；同一目录反复被拦 ⇒ 页面上那个弹窗一直没走，回到第 1 步。

## 配额弹窗「说关了却还开着」：以 DOM 为准，用 `dismissDialog` 关（2026-11-13）

1. **别信口头回报，也别只信截屏**：`H.visibleDialog()` 加逐层 dump（content → overlay → 门户的 rect / position / overflow / display / opacity）一起看。实测开着的配额弹窗 = overlay **fixed 全屏** + 零宽 `synofoto-modal-with-mask` 门户；旧 `ancHidden` 把这种开着的弹窗滤成 `none`（dom-notes 陷阱 29，已修，`test_dialog_guard.mjs` 21 例）。
2. 确认 `kind==='quota'` 后**用 `H.dismissDialog()` 关**（它只点 quota 弹窗内部的确定），回读 `visibleDialog().kind==='none'` 才算关掉。实测本轮用户两次说「已关」而 DOM 仍开着，最后由它一次关掉（`{kind:'quota',clicked:true}` → `none`）。`danger`/`other` 一个按钮都不点，按上一节停机回报。
3. **关掉弹窗 ≠ 配额释放**：120 条待处理上限是空间级队列，弹窗只是「整批驳回」的回执。队列满时继续提交只会再撞；先让页面可见把队列消化（见「前台闸」一节）。
4. **「看着有画面」≠「页面可见」**：Qoder 会话里的画中画只是预览帧，它显示画面不代表真实窗口在前台。本轮多次「用户说可见 / 探针 hidden」并存，实测真实 Chrome 窗口 `state:'maximized'` 而 `visibilityState:'hidden'` —— 被另一个最大化窗口完全盖住。判可见只认页内 `document.visibilityState`；解法仍是重启 Chrome 带 `--disable-features=CalculateNativeWinOcclusion`（人工）或把两个窗口错开摆放。

## 排空反复停在 `stalled`、`needDrain` 只增不减：先怀疑漏提交，而不是「转换慢」

2026-11-12 实测：`gap_runner` 连发几格后 `nd` 从 3 单调涨到 24（每格 +9，正好等于那格处理的目录数），台账里 24 条全是 `drain:stalled {all:3, loaded:1, bad:2, waited:48s}`。**别把这种形状当成扩展排队慢**：`loaded` 恰好等于「每批提交 1 张」是漏提交的指纹，不是排空预算不够。

1. 先按形状分流：`stalled` 且 `loaded` 长期等于 `batches`（1 批 1 张）、`bad` 恰好是 `all - batches` ⇒ 走本节；`loaded` 推进但到点没完 ⇒ 是预算/配额问题，走「前台闸」与 `spaceDrain`。
2. 只读复核一个样本目录（别在 node 侧猜）：`await import('…/scripts/head_audit.mjs')` 后 `await globalThis.__headAudit('<id>')`，再看 `additional.thumbnail.cache_key` 的时间戳 —— **只有真转换过的条目 cache_key 会换新值**，没提交上去的那些仍是旧值（实测同目录 1 新 2 旧）。
3. 现场验证选择路径：`H.goto(id)` → `H.st()` → `H.selSpan3(0, all-1)` 看返回值。返回 1 而候选 3 张 ⇒ 区间没吃满（坏图卡片上 Shift 扩不进去，dom-notes 陷阱 21）。对照做一遍逐张 `H.selTap(i)` → `H.selCount2()` → `H.genToolbar()`，15s 内两条 cache_key 都换、`bad=0` 就确认是这个缺陷。
4. 引擎侧的修法（已落地，回归 `test_sel_integrity.mjs`）：`got < cand.length` 先 `H.selFill(cand, got)` 补齐，再用 `H.checkedIdx(cand)` 回读页面承认选中的下标来记 `sent`/`subm`/`runDone`；点不动的进 `stuckIds`（`why:'unselectable'`），目录 `done:false`。**判据一句话：只提交真正选中的那几张，只把真正提交的那些记成已提交。**
5. 修完要回头补账：这批被虚报的目录 `res2.sent` 比实际转换数大、`p2.done` 可能是 1/3，`needDrain` 里的欠账要靠重进该目录补排空才能销（`H.debtPaid` 要求证据盖住整目录）。补跑走 `gap_runner` 或 `H.p2Pass({ids: 欠账目录})`，跑完再逐项 HEAD 复验，别读台账标记当结论。
6. 想统计还有多少这种目录：离线读台账 `res2` 里 `drain.reason==='stalled'` 且 `loaded < all` 的 id，与 `needDrain` 求并集；`grep ' fill ' / ' off '` 看引擎补齐与点不动的计数（`L.tr` 是内存日志，kernel 回收就没，别当账本）。
7. 补完账的口径核对（2026-11-13 实测）：`H.p2Pass({ids: 那批目录, cleanMark:3, skip: ()=>false, deadline: Date.now()+420000, tag:'p2-needdrain-fix'})` 跑 23 支报 `falseClean:21 repaired:19 wasClean:2 stillBad:0 errs:0`，`needDrain` 从 **24 降到 2**（剩下的是吃了尾巴闸门的大目录，另开一格按 id 单补）。跑完 `res2[id].drain` 与 `p2.done` 才对得上逐项 HEAD。

## 工具条提交「失败」（`gp-no-menu` / `SUBMIT_BLOCKED`）但 HEAD 全绿：是确认太早，不是没提交

2026-11-13 实测：一格只跑 280s 就 `SUBMIT_BLOCKED` 收工，`res2[node]={blocked:'gp-no-menu', sent:0, done:false, clean:false}`。日志形状 `sel 1 bad=N win=1 → fill N/N → gp {"ok":false,"reason":"no-menu"}`（选中是齐的，`fill` 补齐到 N/N）。

1. **先只读复验，别急着重跑**：`await globalThis.__headAudit('<id>')`。报 `smBad=0 xlBad=0 nock=0 ok=true` ⇒ 提交其实成功了（确认判据失败有两条路：`broken` class 消失晚于提交，**或判据本身混了口径**），下一格进该目录会读到 `bad=0` 自己走掉，**不要手工标 done**。
2. 判据里能排除的巧合：这支目录是不是**第一次**被访问（缺口审计里全缺 ⇒ 不可能是早前批次的功劳）。已经跑过一遍的目录出现同样形状要另找原因（可能真的没提交）。
3. **分清「迟到」与「混口径」**：在同一目录做一次只读探针 —— `H.goto(id)` → 选中一批 → 记 `H.selBroken()` 与 `H.brokenCount()` 两个数。若 `brokenCount` 远大于选中张数（实测 6863：全页 139 vs 选中 30，DOM 卡片 187），而提交后 `brokenCount` 只降了本批那 30 张（139→109），旧判据 `after < 候选数` 就**永远**不成立 —— 这不是等待时间问题，v1（多等 2.6s）与 v2（轮询但仍比候选数）都因此没修对（4796 / 4835 依旧 `gp-no-menu`）。
4. 引擎侧的修法（已落地，回归 `test_toolbar_gen.mjs` 19 例）：确认的尺子换成 `H.selBroken()`（一次遍历只数「**当前选中的卡片**里还剩几张坏图」），判据集中到纯函数 `H.genConfirmed(prev, cur)`：选中仍坏的张数**降了**、或连续两次都是「选中 > 0 且一张都不坏」才算成功；`checked === 0`（选中丢了）与探针 `null` 一律不确认。没降就在确认预算内复读 —— `H.GEN_CONFIRM_MS`（6000ms）÷ `H.GEN_POLL_MS`（1500ms）最多 4 次，命中记 `via:'toolbar'`、`confirmed:'poll-N'`；预算用尽先 `dialogOpen()` 看一眼（配额拒绝会晚一拍），再退回右键慢路。**别退回「只多等一次」**：实测 broken 在 ~4.2s 才消失（6868 曲线：3313ms 仍 56、4163ms 归 0）。**也不许退化成「按钮点过了就算成功」** —— 配额整批驳回时 `genToolbar()` 同样返回 `clicked`（弹窗晚一拍），判据必须仍看页面证据。**更一般的一条：任何判据都要「同一把尺子量两头」** —— snapshot `bad`（渲染窗口口径）、DOM `brokenCount`（全页，混目录封面）、页项数 `total`（含子目录卡片）三者两两不可比。
5. **另一种「点了却没证据」：提交把选中清空了（`confirmed:'selection-cleared'`，2026-11-13 实测 4848/4849/4850/4851）**。上面那条修的是「坏图数晚降」，这一条修的是「**选中没了，坏图数这根尺子当场读不到东西**」：现场只读探针（`H.genToolbar`/`H.selBroken` 挂日志，不改判据）打到的形状是 `gp-in brk=15 → tb:'clicked' → sb{checked:0,checkedBroken:0} ×5 → gp-out reason:'no-menu'`，也就是**按钮点到了、页面承认的选中随即被清空**，而 6s 确认预算里没有任何一次读数能证明提交（`checked===0` 按设计永远不算证据），预算烧完退右键 ⇒ 没选中 ⇒ 菜单打不开 ⇒ `gp-no-menu` + `sent:0` + `SUBMIT_BLOCKED`。19 秒后 4848 的 21 项 `cache_key` 全部换新、HEAD 四零 —— 提交其实生效了。判据（`test_toolbar_gen.mjs` 21 例）：本批候选非空（来自 `checkedIdx` 过滤）且**点击后每一次读数都是 `checked:0`** ⇒ 记 `via:'toolbar'`、`confirmed:'selection-cleared'` 算已提交，上层照常排空复检；有一次读到 `checked>0` 就不算；**配额弹窗检查排在这条之前**，弹窗出现过仍按整批驳回。代价：零额外往返（用的就是原本那五回读数）；不修的代价是每个这类目录白多一格（~29s）、排空欠账不标、`totSent` 少计。
    - **现场验证（同日，根 2752）**：只在 kernel 里给 `H.genPreview2` 挂一层只写日志的包装（不改判据，`gp2-trace.jsonl` 17 行），**17/17 次调用都是 `via:'toolbar'` + `confirmed:'selection-cleared'` + `sel:{checked:0,checkedBroken:0}` + `dialog:false`**，一次右键慢路都没走。同一格 `processed:17 / submitted:202`（修之前连续几格都是 `processed:1 / submitted:0 / err:'SUBMIT_BLOCKED'`），游标从 `remaining:40` 推到 `23`。判「这条到底生效没有」就用这个口径：**一格推进的目录数**，别看 `res2` 里有没有 `blocked:'gp-no-menu'`（那是上一次跑的记录，`sent>0` 的成功目录一条都不会留在这个值上）。
6. 代价与收益：每次确认多 1–2 趟 `selBroken` 往返（各 2–8s）；不修的代价是每出现一次白丢半格（实测 285s）＋目录退回未处理，收益明显。

## 同一目录每格都 `SUBMIT_BLOCKED`、HEAD 却四零：陈旧 `broken` 把游标卡死（引擎已自动逃生）

2026-11-13 实测：补跑根 2752 连续每格 24s 就收工，`res2['4902']={sent:0, blocked:'gp-no-menu', clean:false, stillBadWindow:1}`，16 个缺口根全排在它后面。只读取回：基线审计里 4902 确实缺过（`smBad:["82859"]`），事后 `__headAudit('4902')` 报 `n=1 nock=0 smBad=[] xlBad=[] other=[] errs=[] ok=true`，卡片自身 `src` 的 HEAD 实测 **200**、`broken:false`、`cache_key` 已换新 —— 早前那批提交生效了，DOM 读到的是转换完成前的**陈旧读数**。

1. **判据（已落地，回归 `test_head_clean.mjs` 21 例）**：`H.submitAndDrain` 只在「零提交且不干净」这一支花一次 `H.headAudit(id)`（库内原语；`scripts/head_audit.mjs` 的 `__headAudit` 只委托它，两处共用同一份分页/去重/HEAD 判据）。四零 ⇒ `res2[id].headClean=true`、`L.headAudit[id]` 留证据、销 `needDrain`、`vDone[id].via='head-clean'`、游标继续。
2. **绝不放水的四种**：仍有一档 404；`nock>0`（没有 `cache_key` = 测不了）；`n===0`（条目为空 ⇒ 那是**目录封面坏图**，另一类缺陷，HEAD 证不了它）；探针抛错（`ITEMS_API`/803/`HEAD_NO_RESULT`）。这四种照旧 `SUBMIT_BLOCKED`。
3. **两种不跑逃生**：`blocked==='dialog-blocking'`（人工停机点不许自动化绕过）；`sent>0` 或页面已 `clean` 的路径（别给正常目录加一趟审计往返）。
4. **没放行也要说得出原因**（同一天实测 4845）：那格 `res2` 只有 `blocked:'gp-no-menu'`、没有 `headClean`，几分钟后同一把尺子复测却是四零 + `st.bad=0` —— 台账里没痕迹，「HEAD 当时真缺数（转换还没排完）」「桥返回非 JSON」「kernel 里还是旧库」三种解释分不开。现在审计不绿会写 `res2[id].headDecline={at, why, …}`（`head-not-green` 带六个计数 / `probe-<err>` 带接口错误码 / `probe-throw` 带报错原文）并落一次 `head-decline-<id>` 标记；**判据与语义完全没变**，加的只是证据。
5. 现场怎么确认引擎确实走了这条路：离线读 `res2`，`headClean===true` 是放行、`headDecline.why` 是被拦的原因；`grep '"blocked":"gp-no-menu"' <台账>` 对照两者。报告口径把 `head-clean` 那批**单列**为「页面仍显示坏图、逐项 HEAD 四零」，既不算失败也不算「已提交」；`headDecline.why==='head-not-green'` 的才按缺口重跑，`probe-*` 先修桥/登录态再谈重跑（「测不了」不等于「没修好」）。旧台账里两者都没有的记录出自没装逃生的旧库（4845 就是），别当成逃生放水。

## `stuckIds` 一轮暴涨（一次区间点空就把整窗写成 unselectable）

2026-11-13 实测：修完提交确认的尺子后现场验证 `H.pumpX2('6863')`，7.5s 返回 `blocked:'sel-fail'`，`stuckIds` 从 139 涨到 **248** —— 新进去的 109 条是**能选中、也能提交**的好卡片。只读复核同一目录：`H.selTap(1)` 返回 `true`、`selCount2()` 跟着涨，卡片根本不是点不动的；那两次读数之间 `bad` 从 **197 掉到 66**（扩展正在消化上一批 324 条提交），DOM 正在重挂，`selSpan3` 一次点空是**瞬时**的。

1. 先分流「真的点不动」与「页面正在重挂」：对同一批候选只读试一次逐张 `H.selTap(i)` + `H.checkedIdx(cand)`。逐张能选中 ⇒ 是重挂，不是 stuck。
2. 引擎侧的修法（已落地，回归 `test_sel_integrity.mjs` 12 例）：`selSpan3` 返回 **0** 先 `H.sleep(1600)` 重试一次（日志 `sel-retry`）；仍没吃满 ⇒ `H.selFill(cand, got)` **逐张定论**；只有逐张也点不动的那些下标进 `stuckIds`，而且**口径是本批候选 `cand`，不是整窗坏图 `bi`**；`got < 1` 才 `blocked:'sel-fail'` 收工。判据一句话：**stuck 的最低门槛是「这一张逐张试过、页面还不承认选中」**。
3. 已经写脏的账要手工纠正：离线读台账把该目录的 `stuckIds`（`why:'unselectable'` 且 id 属于那一批窗口）删掉再 `persist`；**别删别的目录的 stuck**，也别把真选不中的（灯箱/封面/权限）一起删。判据：删完后 `stuckIds` 里每条都能用 `H.selTap` 现场复现点不动，否则就是又混了口径。
4. 与「漏提交」的区别：那节（排空停在 `stalled`）的形状是 `sent` 虚高、`needDrain` 只增不减；这节的形状是 `sent:0` + `stuckIds` 暴涨 + `blocked:'sel-fail'`，而目录里 `bad` 正在自己往下掉。

## 修复轮：照 HEAD 清单补转换走 `H.repairPass`，别用 `p2Pass`（`gp-no-cand` 与假 `p2.done=2` 都在这条路上）

2026-11-13 实测：全树复查给出 194 支目录 / 7002 条 `sm` + 15 条 `xl` 的缺口清单后，先用 `H.p2Pass({ids})` 啃 9 支大目录 —— 一格 433s 只提交 124 张（0.29 张/秒，不到转换硬下限的六成），11 次 DOM 深度扫占掉大头，6867 被打满 strike 写成 `p2.done=2`「六次仍坏」，而它其实**一次都没提交出去**（`res2` 里是 `blocked:'gp-no-cand'` + `sent:0`）。

1. `gp-no-cand` 是**瞬时**读数不是结论：`H.genPreview2` 的第一行 `if (!idxs.length) return {ok:false, reason:'no-cand'}` —— 递给它的候选来自 `H.checkedIdx`（页面承认选中的下标），而**上一次提交会清空选中**、转换落地时 DOM 还会整体重挂（`fill 1/10` 刚点完，下一步读到 0 张很正常）。引擎现在在同一窗口重拍快照重试（最多 2 次、须在预算内，日志 `no-cand retry N`），真耗尽才记 `blocked:'gp-no-cand'`，且**不标 done、不造 stuck**。
2. 现场怎么判「这条生效了」：`L.tr`（内存日志）里看有没有 `no-cand retry` 行；没有 retry 行说明 kernel 里还是旧库，重装库再跑。**别去 `res2` 找 `blocked==='gp-no-cand'`** —— 那是上一次跑的记录，成功目录一条都不留这个值。
3. 修复轮的判据必须只来自逐项 HEAD：`await H.repairPass({ ids, deadline: Date.now()+520000, pumpMs: 150000, headReserve: 45000, tag:'repair-<年>' })`。四零 ⇒ `p2.done=1` + 销 `needDrain`；仍缺 ⇒ 只推进 `L.repairStat[id]`（`got` = 这一格少了几张）并清掉旧的假 `2`；`paused` ∈ `tab-hidden`（页面被挡，一张都没提交；**每个目录开跑前都重过前台闸**，一格 6 分钟里中途被盖住也会当场收尾，实测 5007 提交 100 张后窗口被挡 48s 零转换）/ `budget`（本格不够「提交+HEAD」，一个目录都没碰）/ `head-err`（HEAD 报错或没回话，**人工停机点**：先查登录态与桥，别把「测不了」当「已修好」）。**needDrain 护栏（2026-11-14）**：整目录已提交（跨轮累计、随台账落盘的 `L.subm[id]` 条目数 ≥ `needDrain[id].total`，即 HEAD 直属条目数）只等转换的目录，只 `headAudit` 复验、不再空跑 `pumpX2`（`rep.headOnly` 计数）——队首一堆这种目录每格空跑 pump（窗口里已无 broken 卡片、选不到东西）会烧光预算、挡住后面从没提交的目录（实测 2025 队列 6 支已提交目录压住 120 支未提交，几支小目录 `tries:0` 一直排着没轮到）。转好标 done 销债、没转好留着等；**部分提交（subm < total）或无提交记录仍照常 pump，绝不漏修**。**headOnly 目录不受 pumpMs 预算闸**（2026-11-14 修复）：它不 pump，预算闸只看 `room>=0`（`room = deadline − now − headReserve`，HEAD 预留排得下）就放行，所以拿短 deadline 做纯 HEAD 复验/登记（如 `deadline+60s`）不会再误停 `budget`/`seen:0`；`room<0` 连 HEAD 都排不下才收尾。要 pump 的目录判据不变（`room<pumpMs` 即 budget）。
4. **跨格续跑不用另设游标**：默认 `skip` 就是「已按 HEAD 登记 `p2.done===1`」，下一格原样重发同一份 `ids`；`rep.left` 是还没收口的目录数，跑到 `left===0` 才算修完。清单落在独立 JSON（本项目是 `repair-<年>-<日期>.json` 的 `badIds` + `counts`），kernel 回收后读回再排 big-first。
5. 修完的收口仍是**全树复查**，不是 repairPass 自己的回报：`left===0` 后重跑枚举对账 + 逐项 HEAD，四个 0 且审计目录数 == 枚举目录数才写「都生成好了」。`empty`（`n===0` 的纯容器）与 `green` 分开报；目录封面坏图（`synofoto-small-item-folder-item`）HEAD 证不了，单列。

## 大目录尾部坏图「永远修不到」：hash 导航卡死虚拟列表 + 覆盖不足却报干净（2026-11-14）

实测 6867/6291/6854（905 项目录 HEAD 证明缺 497 张），`repairPass` 连续 5 轮 `sent:0` 零推进。三个叠加缺陷（**第 1 条只对 6867 那一支成立**；103–120 项那种目录另有一层装载上限，见第 5 条与 dom-notes 陷阱 39）：

1. **6867 那一支的根因：预览尺寸 small 把「新鲜初始化」的虚拟列表钉死**（dom-notes 陷阱 34，2026-11-14 只读对照零提交、同日两次复现；**口径已于 2026-11-20 收窄**，别拿它解释 109 项目录的 `window-cap`）：reload 后列表只挂首 ~100 项，`small` 下 `sh` 恒 **1508**、写 `scrollTop` 到 725（=1508−783）就被夹回、`sh` 不增长 ⇒ 尾部永远加载不出来；`medium` 下同样只初始化首屏（`{n:81, sh:2526}`）但写 `scrollTop` 会**分页加载**（→`{n:135, sh:6970, st:1743}`）⇒ 尾部可达；在钉死态直接切 medium（不重载）也能当场解钉（`{n:117, sh:4748}`）。**旧引擎自伤**：`pumpX2` 与 `H.audit` 在 `tot>120 && win<120`（正是需要逐窗扫的大目录）时主动 `await H.sizeSmall()`。现在两处都改 `await H.sizeMedium()`，且 `pumpX2` 在「推不动 + 覆盖不足」时**先切一次 medium 再翻一次页**（`resized` 防重复，`L.tr` 留 `size-medium {win,changed}` 行）：切尺寸本身不改当前窗口首尾卡片，**推进发生在下一次滚动**，所以必须再 `pageDown` 一次才判解钉成功；成功继续逐窗扫，失败才退回排序重建 / `stuck-window`。**反例**：在**已分页**的列表上切 small 不会钉死（`{n:135, sh:11585}` 仍能滚到底），钉死只在「新鲜初始化 + small」出现 —— 第一次 A/B 就是在已分页态切尺寸而看错的。回归 `test_size_trap.mjs` 9 例。
2. **hash 导航复用卡死的虚拟列表**：`H.goto` 走 `tab.goto(base#/folder/id)`，**不重载文档**。SPA 复用已挂载的旧目录视图，虚拟列表只 fetch 首 100 张就卡住：`list-root` 高度钉在 1508px、`scrollHeight` 不增长、`scrollTop` 到 717 就被夹住。PageDown / 写 scrollTop / wheel / scrollIntoView / resize 全都加载不出尾部，坏图全在窗外 ⇒ 首窗 100 张全干净。**「整页 reload 也救不回」的真因是尺寸而不是 reload**：reload 后仍 `{n:100, sh:1508, st:717}` 是因为当时尺寸是 small（第 1 条）；reload 本身对半初始化的 SPA 有用（见「失败恢复」）。`H.unstickList()` 开 `button[aria-label="排序方式"]` 菜单、用 `H.sortDir()` 读当前方向后点**相反**那一项（升序↔降序；读不出退回点降序）只是 **best-effort** —— 一次诊断曾见 `{n:100,sh:1508} → {n:143,sh:4010} → {n:231,sh:6512}` 增长，但 live `repairPass` 在 6867 上 `unstick {ok:false,grew:false}`、5 次只读复测都救不回（虚拟列表内部 item model 钉死 100），**在 6867 那种卡死态下排序重建实测不可靠、别当解药**（dom-notes 陷阱 32）；**但它对「换窗」有效**：2026-11-20 实测 27242（109 项）`{n:90, sh:2456, first:'473964'}` → `{n:81, sh:2456, first:'474072'}`，`sh`/`n` 都没长、**窗口内容整批换了**，所以成功判据现在是 `ok = grew || changed`（第 5 条）；**列表重新初始化 + medium 后程序化滚动可用、尾部并非不可达**，见下节「程序化滚动逐窗扫」。引擎现在 `H.goto` 里 Escape×2 → `__tab.reload()` → Escape（收菜单 + 重初始化半初始化视图），`pumpX2` 在首窗推不动且 `tot>win` 时先试切 medium 解钉、再**自动调一次 `H.unstickList()`**，重建成功（`scrollHeight`/卡片数增长 **或** 窗口首尾卡片 id 换了；`L.tr` 的 `unstick` 行现在带 `changed`/`dir`/`want` 字段）就重读窗口继续提交，仍不行才记 `stuck-window`。
3. **覆盖不足却报 clean/done**：`pumpX2` 旧代码首窗推不动（`key(p2)===key(ps)`）且 `bad=0` 就 break、`blocked=null` ⇒ 905 项目录被判 `clean:true/done:true`、`sent:0`。现在加**覆盖闸**：只有「整目录就在这一窗」(`tot<=ps.length`) 或「跨窗去重后已扫满页项数」(`seenHere>=tot`，差数能被子目录解释掉也算满：`tot - seenHere <= foldersOnce()`) 才允许 break 报干净；否则先试切 medium 解钉、再试 unstick 重建，仍不行才如实记 `blocked:'stuck-window'`，交上层/HEAD 定论，绝不标 done。**旧判据「已翻过多窗扫到尾部」(`w>1`) 已于 2026-11-20 删掉**：27242（109 项）翻了 4 窗、`swept` 只有 100，`w>1` 照样放行报干净（dom-notes 陷阱 39）。
   **这道闸只守 `key(p2)===key(ps)` 那条分支；「翻窗上限用尽」是另一个出口**（2026-11-15 实测 6298/6863，dom-notes 陷阱 36）：旧 `maxWin = min(16, ceil(tot / max(60, win*0.7)) + 1)` 假设一步推进 ~57 张，而 `pageDown` 改写有界 `scrollTop` 后实测只推进 **~27 张** ⇒ 6298（314 项 / 窗口 80）算出 **7** 窗、实需 **11**，尾部 72 张没进入视野；`if (w === maxWin) break;` 又留 `blocked=null`、末尾 `clean` 只看最后一窗 ⇒ 假 `clean:true/done:true`。现在跨窗按条目 id 去重记 `seen`（并写 `swept` 进台账），`maxWin = min(64, ceil(tot/20)+2)` 按保守 20 张/步重标，「上限用尽」与「窗口读空」两条出口都过覆盖闸：`seen < tot` 就记 **`blocked:'window-cap'`、`clean:false`、`done:false`**。**混合容器不许假拦**：`total` 含子目录卡片而 `H.parse` 只切 `file-clickable-area`，差数能被子目录解释掉（`tot - seenN <= st.folders`）就仍算覆盖。**现场判读**：`sent:0 + clean:true` 而逐项 HEAD 有缺 ⇒ 先对 `res2[id].swept` 与 `folders[id].total`，别急着归因渲染或时序（「dwell 太短」这个假设已被同页双臂 A/B 证伪：1200ms 与 4200ms 结果完全相同）。回归 `test_window_cap.mjs` 8 例。
   **覆盖闸修好后仍 `sent:0` ⇒ 查下标错位，不是页面拒绝**（2026-11-15 实测 6298，dom-notes 陷阱 37）：`repair-2025-1115d-windowcap` 不再假干净、改成如实 `{sent:0, blocked:'window-cap', swept:260}`，但一张也没提交。`L.tr` 签名 `sel 72 bad=22` → **7ms 后** `gp {"ok":false,"reason":"no-cand"}`。`genPreview2` 的 `no-cand` 是**纯数组检查、零桥往返**（单次 DOM 往返 2–8s），所以 7ms 只可能是本地判断：`on = H.checkedIdx(cand)` 返回 `[]` ⇒ `gps` 把每张写成 `broken:false`。只读测量定根因：`H.selSpan3` 内部两次 `scrollIntoViewIfNeeded()` 把 `scrollTop` **2109→3940**、快照**首卡片 id 都换了**，页面承认选中的 **63** 张落在**新窗口**下标 **4..66**，而 `checkedIdx` 被问的是**选择前**的 **76..102**。**选中没丢，丢的是下标对应关系**（`selCount2=63`、活 DOM `wrapper.checked=63`；「`clearSel` 的 Escape 重置窗口」被只读探针否掉：`st/bad/首id/n` 全不变）。现在选择（含 `selFill`）之后**重拍快照**、按首尾卡片 id 判窗口动没动：没动口径不变，动了就在**新窗口全扫**认选中，`gps`/`subm`/`runDone` 用新快照 id；探针读不到退回**空集**（宁可 `no-cand` 重试也不拿失效下标假装选中）；**滚出窗外的原候选不算「点不动」**，`stuckIds` 只记「原候选 id 仍在新窗口、页面却不承认选中」的；`L.tr` 留 `sel-shift <旧窗>-><新窗>` 行。代价是每批多一次快照往返。**现场判读**：`sel N`（N>0）紧跟几毫秒后的 `gp no-cand` ⇒ 先看有没有 `sel-shift` 行、`checkedIdx` 被问的下标是否覆盖整个新窗口，别归因「扩展没装/按钮点不动」。回归 `test_sel_shift.mjs` 2 例。**后续（dom-notes 陷阱 38）**：`selSpan3` 的 Shift 区间还会「过选」连带好图（同一签名 `sel 72 bad=22`，22 张坏图选成 72 张），且它内部的 `scrollIntoViewIfNeeded` 正是滚走窗口的元凶；现已改用 `H.selBrokenIds` 按 id 直选（一次 evaluate、不滚动、不过选），重拍快照认选中**保留作防御**（直选虽不滚动，转换中 DOM 重挂仍可能滚走窗口），回归 `test_sel_broken_ids.mjs` 3 例。
4. **现场怎么判**：`L.tr` 里 `H.goto` 之后若有 `size-medium` / `unstick` 行就说明新库已装；大目录 `unstick {ok:false,grew:false,changed:false}` 说明**连窗口内容都没换**（看同一行的 `dir`/`want`：`dir:null` = 方向读不出来、退回了点降序；`dir`/`want` 有值却仍 false = 点了相反方向也没换窗，见第 5 条），按 `stuck-window` 收尾交 HEAD 定论、别原地循环；`ok:true`（`grew:true` 列表增长 **或** `changed:true` 窗口换了一批卡片）才 `windowsSeen>1`。完全没有这两类行才是旧库，重装库再跑。**先判尺寸再判态**：`H.listProbe().sh` 钉在 1508 = 卡死态，**第一手处置是切 medium**（`await H.sizeMedium()`，实测当场解钉），不是 reload/升降序/改高度（那些在 small 下均实测失败）；`sh` 已增长则**程序化滚动可用**（下节「程序化滚动逐窗扫」），别把卡死态的失败外推成「页内不可达」而让用户动手。手工兜底：把预览尺寸切成 medium，或 `chrome_devtools.navigate_page {type:'url', url:'https://<host>/…#/shared_space/folder/<id>'}` 做整页导航，或手工把「排序方式」切到**另一个方向**（升序↔降序）重建列表。回归 `test_goto_reload.mjs` 3 例 + `test_pump_coverage.mjs` 3 例 + `test_unstick_list.mjs` 16 例 + `test_size_trap.mjs` 9 例 + `test_scroll_step.mjs` 8 例 + `test_window_cap.mjs` 8 例 + `test_sel_shift.mjs` 2 例 + `test_sel_broken_ids.mjs` 3 例 + `test_mount_cap.mjs` 9 例（dom-notes 陷阱 30/31/32/33/34/35/36/37/38/39）。
5. **另一层根因：列表一次只装载 100 条，与预览尺寸无关**（2026-11-20 实测 27242，dom-notes 陷阱 39；只读对照 + 零提交复现，台账 `totSent`/`subm` 前后未变）。页面报 `shown:109`，但 `medium` 下 `sh 2456`、`scrollTop` 写到 1673 就被夹回，`small` 下 `sh 1438`、夹在 655 —— **两种尺寸都只装 100 条**，滚动只在这 100 条里走，最后 9 条永远进不了窗。**排序方向决定装哪 100 条**：升序装最旧 100（`473964…474063`）、降序装最新 100（`473973…474072`），缺的正是 `474064…474072`。台账对账同签名：11 支 `window-cap` 目录的缺口恰等于 `total − 100`；而 `L.subm` 里 21 支目录提交数 >100，说明这是**本轮窗口的限制**，不是历史累积上限。所以第 1 条的「small 钉死」解释不了这一类：`tot<=120` 根本不进尺寸分支，强制 medium 也照样零提交（实测两格 `sent 202/0`）。引擎已修三处：覆盖闸不再认「翻过几窗」（第 3 条），`unstickList` 的成功判据加上「窗口换了一批卡片」（第 2 条），解钉改成**方向感知**（下一条）。
   **方向盲已修（同日第二轮，先红后绿）**：旧版解钉只点「**降序**」，而**排序方向跨 reload 保留** —— `H.goto` 之后页面若本来就是降序（实测 `listProbe.first=474072`），再点降序是**空操作** ⇒ `unstickList` 返回 `{ok:false,grew:false,changed:false}`、`pumpX2` 如实 `stuck-window`/`swept:100`/`sent:0`（复现签名 `windowsSeen:4 / win:73`，`tr` 留 `size-medium {"win":73,"changed":false}` → `unstick {"ok":false,…}`）。现在 `H.sortDir()` 先读当前方向：菜单里**选中项**的图标是 `button-icon upload-on-btn-icon`、另一项是 `button-icon empty-icon`，点降序后两个 class 正好互换（只读 A/B 取证，零提交），两项都没有 `aria-checked`/`aria-selected`/`role` 可依赖；`unstickList` 再点**相反**那一项（`want = dir==='desc' ? 'asc' : 'desc'`），读不出（`null`/抛错）退回点降序、不拖垮整次解钉。返回值与 `tr` 的 `unstick` 行都带 `dir`/`want`，`ok` 仍只认 `grew || changed` —— **「点过了」不算成功**。
   **人工处置（退路，别原地循环）**：`tr` 里 `dir:null`（菜单方向读不出来）或 `dir`/`want` 都有值却仍 `ok:false`（点了相反方向也没换窗）时，手工把「排序方式」切到**另一个**方向再跑一格 pump —— 升序覆盖最旧 100 条、降序覆盖最新 100 条，两个方向各跑一次 109 项就齐了；收尾把页面留在用户原来的方向并回报。**判读口径**：`swept === 100` 且 `total` 落在 101–120 ⇒ 先怀疑装载上限，不是预览尺寸、不是 dwell 时序、不是扩展没装。回归 `test_mount_cap.mjs` 9 例（含「窗口干净但没扫满 ⇒ 必须走解钉」「解钉换窗成功 ⇒ 尾部坏图全部提交」「一屏装得下 ⇒ 一次都不许调 sizeMedium/unstick/st」「混合容器差数能被子目录解释掉 ⇒ 不许假拦」「进目录已降序 ⇒ 必须点升序且一次都不点降序」「方向读不出 ⇒ 退回降序仍如实 stuck-window」「点了也不换窗 ⇒ 不许假成功」）+ `test_unstick_list.mjs` 16 例。

## 程序化滚动逐窗扫（大目录尾部/中段缺口，2026-11-14 实测 6867）

**先定尺寸，再判态**：大目录一律 **medium**（`await H.sizeMedium()`，或手工 `aria-label="更改预览大小"` → `medium thumbnail size`）—— `small` 会让**新鲜初始化**的列表钉死在 `{n:100, sh:1508}`、写 `scrollTop` 被夹回，尾部永远加载不出来（dom-notes 陷阱 34）。尺寸要在 `H.goto` **之前**设好：它跨 reload 保留，medium 下新鲜初始化虽然也只有首屏（`{n:81, sh:2526}`），但一写 `scrollTop` 就分页加载（→`{n:135, sh:6970}`）。然后 `await H.listProbe()` → `{n, sh, st}`：`sh` 钉在 **1508** 是卡死态（先切 medium 解钉，别急着走上一节的排序重建）；`sh` 明显更大（实测 2526 / 4010 / 6970）说明列表能分页，**程序化滚动可用**。

- 写 `scrollTop` 立刻推进并加载：`.synofoto-list-scroll.scrollTop = scrollHeight` ⇒ 实测 `st 0→3227`、`n 143→231`、`sh 4010→6512`，42 张坏图进窗。**这条只用于「先确认列表能不能分页」的一次性判态**，逐窗扫不要这么写（见下）。
- **逐窗扫的步长必须有界**：`H.pageDown()` 现在写 `scrollTop += Math.max(400, clientHeight - 80)`（约**一个视口**，实测 `clientHeight 783` ⇒ 步长 703，与键盘 `PageDown` 的 685 同量级）。**不许 `scrollTop = scrollHeight`**：最尾部那一窗可能全好（实测 `{all:135, bad:0, loaded:135}`），缺口在**中段**，一口气拖到底会把它整段跳过，停在底部空窗只会让 `pumpX2` 记 `stuck-window`。
- **为什么不再靠键盘**（2026-11-15 实测 6863，dom-notes 陷阱 35）：`body.press('PageDown')` **只在焦点恰好落在滚动容器里时**才推进。`sizeMedium → goto → pageDown` 能推进（`st 0→685`），但 `goto → sizeMedium → pageDown` 三次探针完全相同 `{n:81,sh:2526,st:0}`、一步都不动 —— `thumbSize` 末尾那次 `Escape` 把焦点挪走了。写 `scrollTop` 与焦点无关，两种状态下都有效，所以引擎一律用它，键盘只作容器缺失/桥抛错时的退化路径。**合成 `wheel` 事件不推进**，别用它推断「滚动无效」。
- 提交仍走引擎：`H.pumpX2(id, ms, {atReady:true})`（`atReady` 不导航、保留滚动位置），它自己 `pageDown` 逐窗选坏图提交。实测 `windowsSeen:5 / sent:110 / batches:7 / quota:5 / drained:3`。
- 此时瓶颈是**空间配额 120 待处理 + 约 0.4 张/秒的消化速率**：撞配额就等消化（`H.spaceDrain`，或不导航地轮 `H.st()` 看 `bad` 下降），别硬提。

可跑 cell（先过前台闸，`vis!=='visible'` 一律收尾不提交）：

```js
var H = globalThis.__H;
var g = await H.foregroundGate({ waitMs: 120000 });
if (!g.ok) { nodeRepl.write(JSON.stringify(g)); } else {
  await H.sizeMedium();                                        // 大目录必须 medium：small 会把新鲜初始化的列表钉死
  await H.goto('<id>');                                        // Escape×2 + 整页 reload，重新初始化列表
  var lp = await H.listProbe();                                // 判态：sh≈1508 才是卡死态（那就再切一次 medium）
  var r = await H.pumpX2('<id>', 200000, { atReady: true });    // 逐窗扫 + 提交
  nodeRepl.write(JSON.stringify({ lp: lp, sent: r.sent, windowsSeen: r.windowsSeen, win: r.win, quota: r.quota, blocked: r.blocked }));
}
```

要手动定位某一段（例如只看中段）：写 `scrollTop` → `H.sleep(3000)` 等 broken class 挂上 → `pumpX2{atReady}`。收口一律 `H.headAudit(id)` 的四零判据，别拿 `bad=0` 当结论（dom-notes 陷阱 33）。

## `nosrc` 目录（`bad=0` 却逐项 HEAD 全缺）与出不了预览的文件（2026-11-23）

签名：`H.st()` 读到 `{all:81, bad:0, loaded:0, nosrc:81}`，而 `H.headAudit(id)` 报 `smBad` 满额；旧台账反复 `blocked:'stuck-window'` + `sent:0`（小目录还会假 `clean/done`），`repairPass` 每轮零推进。**判据已进引擎（2026-11-23）**：`H.nosrcWindow`（整窗无 broken + 无 loaded + 全 nosrc）+ `H.nosrcConfirm`（等 `NOSRC_SETTLE_MS` 2200ms 复读同一窗口）⇒ `pumpX2` 现在如实记 **`blocked:'nosrc-window'`、`clean:false`、`done:false`、`nosrc:true`**，`L.tr` 留 `nosrc`/`nosrc-window` 两行，且不再去切尺寸/换排序。看到 `nosrc-window` 就按本节处置，**别当成列表钉死（`stuck-window`/`window-cap`）去解钉**。**不是装载上限、不是页面拒绝提交、不是卡片点不动** —— `H.selBrokenIds` 仍只点 `broken` 卡片（主扫描的选择原语未改），nosrc 卡片它一张都看不到，所以**修复轮改用 `H.selNeedIds` + `H.forceSubmit` 按条目 id 自动强选**（第 3 步）；`pumpX2`/`processTree` 口径不变，仍如实暂停。别据此记 `stuckIds`。上层 `submitAndDrain` 对 `nosrc-window` 照常走一次逐项 HEAD：四零才 head-clean 放行，仍缺就 `SUBMIT_BLOCKED`（绝不标 done）。

按顺序做：

1. **先定性，别急着强选**：`H.headAudit(id)` 拿缺失 id 全集；用 `H.apiPost('SYNO.FotoTeam.Browse.Item', {...})` 读 `filename/filesize/type`。若文件名是 `hiv00000.mp4` 这类序号模式且每段大小完全相同（实测 268435456 字节 = 256 MiB），基本就是 NVR 定长分段的非标准容器 —— 这类**提交被受理也零转换**，直接走第 4 步问用户，别烧几小时去强选。`filesize=0` 的原片同理（预览重建修不了）。
2. **确认是 nosrc 态而非元数据没准备好**：等 30–60s 重读一次 `H.st()`。`bad` 挂上来了就回常规泵；仍 `bad:0 nosrc:>0` 才走强选。（引擎的 `H.nosrcConfirm` 只等 2.2s 复读一次，够区分「刚进目录卡片还没挂 broken」的瞬时态；定性这一态仍建议人工等 30–60s 再看一眼。）
3. **强选提交（修复轮已自动做，2026-11-23）**：`H.repairPass` 见到 `pumpX2` 报 `blocked:'nosrc-window'` 就调 `H.forceSubmit(id)`，内部按顺序做：前台闸（`waitMs:0`）→ `L.skipped[id]` 直接退 → `H.headAudit` 拿缺失 id 全集（报错/没回话 ⇒ `head-err` 停机）→ 剔掉 `L.subm[id]` 已提交过的（剩空 ⇒ `already-submitted`，只等转换不重提）→ 进目录重试 5 次（`{all:0,total:null}` 实测第 3 次才渲染；仍读不到 ⇒ `not-rendered`）→ `H.dialogGate()`（danger/other ⇒ `dialog-blocking`，一个按钮都不点）→ 逐窗 `H.selNeedIds(need, cap-已选)` **本窗贪心**选满 `H.FORCE_CAP` 90（最多 14 窗，窗口 key 不变就停）→ `H.genToolbar()` → **先查配额弹窗**（`quota` ⇒ 整批驳回不重提）→ 复读 `H.selCount2()`，**选中清零才算受理**（仍 `checked>0` ⇒ `force-unconfirmed`，`sent:0` 不记账）→ 记 `subm`/`totSent`/`needDrain`/`forceStat` + `L.tr` 的 `force` 行 + `H.persist('force-'+id)`。**不许按 API `takentime` 顺序切前 N 条**（页面排序不同源，实测 80 条只命中 10 张、反复提交同样 10 条）。强选那次 HEAD 被 `repairPass` 复用当本轮前态（不重复审计），**判定仍只认逐项 HEAD**：四零才 `p2.done=1`，仍缺不 strike。
   - **强选路上的停机原因**（`rep.paused`，与前台闸/HEAD 同级，立即收尾不碰下一个目录）：`tab-hidden`（把页面放回前台再续跑）、`head-err`（掉登录/桥超时，先修探针）、`dialog-blocking`（**人工停机点**：把弹窗文案回报用户，一个按钮都不点）、`not-rendered`（整站卡死 ⇒ 请人刷新标签页）。`force-no-sel`/`force-unconfirmed`/`force-budget`/`quota` 只记在该目录的 `repairStat.blocked` 上，不停整格。
   - **`force-zero` = 零转换保护，停机问用户**：整目录已提交（`headOnly`）且缺口相对上轮**零下降**连续两轮 ⇒ `paused:'force-zero'`，`rep.zero = [id, smBad, xlBad, 已提交数]`。这时按第 4 步定性（横幅空闲 + 多次 HEAD 采样恒 0），然后**问用户**跳过还是先重封装；引擎**绝不自动写 `skipped`、绝不写 `p2.done`**。首轮零下降不停机（转换本来就要等）。
   - **人工兜底**：引擎停机后要单目录补提，仍可跑 dom-notes 陷阱 40 的手工配方（同一套判据：本窗贪心、cap 90、`dialogGate`、选中清零算受理、逐项 HEAD 收口）。
4. **判「零转换」而不是「转换慢」**：提交后看页面顶部横幅 —— 「Synology Image Assistant 正在生成预览图/压缩视频…」**消失 = 队列空闲、扩展没在处理它们**。再对前 30 条做 3–4 次逐项 HEAD 采样（跨 4–5 分钟），转绿数恒 0 且横幅空闲 ⇒ 这类文件出不了预览。**停机问用户**（跳过 / 先重封装），别继续提交挤占 120 配额。对照反例：153.7 MB 的单视频目录能正常转绿，所以「文件大」不是理由。
5. **用户决定跳过后记账（四步都要做，且核对落盘）**：
   ```js
   var LED = globalThis.__LED;
   LED.skipped = LED.skipped || {};
   LED.skipped[id] = { reason: 'nvr-nonstandard-video', rule: 'hiv*.mp4 定长分段（非标准容器）',
     n: 439, by: 'user', decidedAt: new Date().toISOString() };      // 0 字节原片用 'zero-byte-original' + items:[itemId]
   LED.res2[id] = LED.res2[id] || {}; LED.res2[id].skipped = LED.skipped[id].reason;
   delete LED.needDrain[id];
   nodeRepl.write(JSON.stringify({ persist: await H.persist('skip-' + id) }));   // 必须是 true，被拒时返回字符串
   ```
   **绝不写 `p2.done=1`**（谎报 HEAD 转绿）也不写 `2`；决定与证据另落一份 `skip-*.json`。后续 `repairPass`/`p2Pass` 的 `ids` 要自己 `filter(id => !LED.skipped[id])`（这两个循环不按它跳目录；`H.forceSubmit` 认它，漏进清单也会零动作退出）。
6. **报告单列**：与 `folder-cover-broken` 并列，既不算失败也不算完成；缺失数写成「sm 36268 → 1321，其中 1320 是跳过的分段录像 + 1 是 0 字节原片」。若日后要出预览，先按 `fix-nvr-video` 无损重封装成带 faststart 与关键帧索引的标准 MP4（用户侧动作，不自动跑）。

**整站网格卡死是人工停机点**：中途所有目录都 `{all:0}` + 转圈（扩展横幅还挂着），自动 goto / reload 都无效 —— 请人刷新该标签页，刷新后 `H.ready()` 从游标继续。别误诊成选择器改版或目录空。

## 失败恢复

- **Chrome 被整个重启**（cell 连报「没有可用的外部浏览器」、`list_pages` 只剩 `about:blank`）：按顺序做，别跳步——
  1. `chrome_devtools.list_pages` 确认标签没了 → `chrome_devtools.navigate_page { type:'url', url:'https://<host>/?launchApp=SYNO.Foto.AppInstance', timeout:45000 }`（多标签时带 `pageId`）。**第一次读到 `#/signin/password` 不等于会话过期**：等它走完 `external_login` 重定向再读一次 URL（`list_pages`，或 `chrome_devtools.evaluate_script` 读 `location.href` —— 这条通道的 evaluate 有返回值，browser-use shim 的 `page.evaluate` 恒 null）。实测重读就回到 `#/shared_space/folder/1`、侧栏共享文件夹都在，说明会话还活着。只有重读仍停在登录表单（`#account`/`#password` 字段在）才是真过期 → 停下来让人登录，**不要自动重试**。
  2. 会话活着也可能 `H.st()` 全 0、`emptyView:true`（SPA **半初始化**），这时反复 `H.goto(id)` 没用。改用 **`navigate_page { type:'url', url:'https://<host>/?launchApp=SYNO.Foto.AppInstance#/shared_space/folder/<id>', timeout:60000 }`** 做整页导航到目标文件夹（真文档导航，不是只改 hash）。
  3. 这一步会自动多开一个 `https://<host>/` 门户标签：`list_pages` 找到它的 `pageId`，`close_page { pageId }` 关掉，只留一个 Photos 标签，否则 boot 认领歧义、扩展也不在正确的活动页转换。
  4. 恢复后重新 `H.ready()`（load 先于 boot）认领标签，再 `H.probe()` 确认渲染出卡片才跑批量。**`emptyView:true` 与台账 `total>0` 矛盾时绝不判干净**：`H.waitRender`/`H.stSettled` 只看页面（`total===0 || emptyView` 就放行 empty），半初始化页面会把有项目的目录判成空，`p2Pass` 随即写 cleanMark。整页导航后仍全 0 就是人工停机点：让人手动刷新/重开该标签页，别原地循环 goto。
  报错目录的游标不会丢：连接层错误只进 `rep.errs`，不标 done、不提交，收尾仍 persist。续跑前离线核对这些 id 未被标记即可（2026-11-11 实测 8 个报错目录零游标损失）。
- **只剩门户标签 / boot 报 ambiguous**：DSM `launchApp` 会自己多开一个 `https://<host>/` 门户标签，两个同 host 标签让认领歧义。`list_pages` 找到门户标签的 `pageId` → `close_page` 关掉，只留 Photos 标签，再 `H.ready()`。此时 boot 走 **adopted** 分支（复用活动标签），`ready().ok` 同样是 `true` —— 判据认三种归属 `claimed || created || adopted`（`boot_adopt` 回归钉住）。**历史上曾漏认 adopted** 而假报 `ok:false`（`__tab` 其实已绑好），现已修；若仍遇到 `ok:false` 但 `boot.adopted` 为真、`load.loaded===true`、`H.probe()` 能读到卡片、`H.visibility()` 返回 `visible`，就可以跑批量，别为 `ok:false` 反复重启浏览器。
- **CDP 整格卡死（人工停机点，重试无效）**：实测 2026-11-10 ~15:40，一个目录完成后，接下来 3 个目录连续报 `Tool command waited too long in queue`，随后 `tab.url()` / `tabs.selected()` / `tabs.new()` **全部超时** —— 那个 Photos 标签页的 CDP 会话卡死了，**新建浏览器会话也无效**。处置：请人工把该 Photos 标签页刷新或关掉重开（有弹窗先点掉），之后 `H.ready()` 从游标继续；报错目录未标 done，会自动重跑。别原地循环重试，也别把它当成登录过期。
- `TAB_NOT_OWNED` / `userTabs: []`：新 turn 需要重新 `browser.user.openTabs()` + `claimTab()`，找不到就 `browser.tabs.new()` 后 `goto` 到共享空间路由；页面渲染出 `main-grid` 就说明仍在登录态。
- kernel 被回收（`globalThis.__H` 为 undefined）：重装库后**先 `await H.ready()`**（load 在 boot 之前），确认台账 loaded 且目录数正常再跑；`var` 声明的 cell 内变量会丢，只有 `globalThis.__*` 能活过 turn。
- 台账被误覆盖：`H.persist` 会拒绝「内存落后于盘」的写入并留下 `.conflict-<ts>`；上一版在 `<台账>.bak`。若已被覆盖，先 `cp` 一份现场，再按任务重走——已生成好的预览在 NAS 上，重走只会补提仍坏的条目，同时兼作复检。
- **台账读不出来（`load` 返回 `reason:'corrupt'`）**：`persist` 是原子替换（先写 `<台账>.tmp` 再 `renameSync`），所以主文件半截只会出现在旧版本或外力打断时；`load` 会先尝试**用 `.bak` 修好主文件并恢复游标**，两个都坏才报 `corrupt` 并把内存游标清零。此时**先手工救**：按修改时间挑最新的 `ledger-*.bak` / `ledger-*.conflict-*`，`node -e "JSON.parse(require('fs').readFileSync('<候选>','utf8'))"` 逐个验能解析、`folders/vDone/p2.done/totSent` 数量对得上，`cp` 成主文件后再 `H.load()`。**别直接重跑整轮**（白烧几小时浏览器时间），也别带着 `corrupt` 的空内存跑批量（会把真台账洗成空）。
- cell 被中断 / processTree 返回 `paused: true`：treeStack 已写盘，新 cell 里 `H.ready()`（load 先于 boot）后再调 `H.processTree(rootId, { deadline: ... })` 自动从断点继续。不要加 `fresh: true`，否则重置进度。
- 旧的 workerX2 中断：只要引擎按批 `rec()` + `persist()`，进度仍在磁盘和全局里，读 `__LED.res2` / `__LED.tr` 恢复，不要重放整批写操作。