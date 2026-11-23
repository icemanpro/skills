# Synology Photos 预览重建工具

## 📝 项目简介

这是一个用于批量修复群晖 Synology Photos 共享空间中损坏的缩略图和预览图的自动化工具。当遇到「图片预览不出来」、需要「重新生成预览」或者需要全树复查某个年份目录的预览状态时使用。

**重要说明**：此工具仅适用于已登录 NAS 并安装了 **Synology Image Assistant** 扩展的 Chrome 浏览器。预览转换在浏览器端完成，服务端不会自动修复。

## ✨ 主要功能

- **批量识别坏图**：自动检测网格中显示为损坏状态的图片/视频
- **批量生成预览**：通过工具栏批量提交预览生成任务
- **深度优先递归处理**：自动遍历目录树，处理所有子目录
- **进度持久化**：台账记录处理进度，原子落盘 + 坏文件自愈，支持断点续跑
- **配额管理**：自动处理每个共享空间最多 120 条任务的配额限制
- **前台闸**：页面不可见（切走 / 最小化 / 被完全遮挡）时不提交，避免白烧时间
- **弹窗护栏**：只关闭「配额」弹窗（按可见性 + 文案分类识别），删除/回收站等危险或未知弹窗一律不点按钮并停机回报；残留右键菜单必须关掉，避免误点「删除」
- **选中完整性**：区间选择没吃满（坏图卡片上 Shift 只选中首张）时逐张补齐；提交与记账只按「页面承认选中」的卡片，点不动的进 `stuckIds` 而不是算已提交
- **按 id 直选坏图**：首选 `H.selBrokenIds`，一次 evaluate 只点「目标里仍坏且未选中」的卡片，不滚动、不连带好图（Shift 区间会把首末之间的好图一起选上，挤占 120 配额）
- **尾部可达性**：列表一次只装 100 条（与预览尺寸无关），装哪一头由排序方向决定；覆盖不足时自动解钉（切 medium → 逐窗翻页 → `H.unstickList` 读当前方向后点**相反**那一项），仍扫不满就如实记 `window-cap` / `stuck-window`，绝不报干净
- **提交确认容错**：工具条「生成预览」点过之后，只看 `H.selBroken()` 这把尺子 —— **当前选中的卡片里还剩几张坏图**，两头同源才可比；它降了（或连续两次都为 0）才算提交成功，没降就在 `GEN_CONFIRM_MS` 预算内按 `GEN_POLL_MS` 复读，预算用尽再看一眼配额弹窗才退回右键。旧判据拿**全页**坏图数去比**快照口径**的本批候选数（实测 6863：全页 139→109 正好少掉本批 30 张，却永远过不了 `109 < 30`），加上 `broken` 的消失实测晚于提交 ~4s，两层叠加会把成功的提交判成 `gp-no-menu` 并白丢半格
- **全树复查**：通过 API 逐项 HEAD 审计，确保所有预览都已生成
- **假完成标记检测**：识别并撤销错误标记为完成的目录
- **缺口补跑**：多根跨格游标 runner + 离线进度统计
- **nosrc 目录与跳过记账**：`bad=0` 却全缺的第三态在修复轮按条目 id **自动强选**提交（`H.selNeedIds` + `H.forceSubmit`，本窗贪心、cap 90、选中清零才算受理）；两轮零转换收尾 `force-zero` 交用户定性，非标准 NVR 分段录像 / 0 字节原片记 `skipped` 单列，不伪造完成标记

## 🔧 系统要求

1. **Chrome 浏览器**已登录 Synology Photos
2. 安装 **Synology Image Assistant** 扩展
3. Node.js 环境（用于运行脚本）
4. 该扩展只在**前台可见**的页面里转换：判据是 `document.visibilityState === 'visible'`，不是「标签页被选中」。切到别的标签页、窗口最小化、**或被别的窗口完全遮挡**都会停止转换（Chrome 的 `CalculateNativeWinOcclusion` 会把被完全盖住的窗口判成 hidden）。批量期间不能关闭标签页；被遮挡时的处置见 `references/runbooks.md`「前台闸」节

## 📦 安装步骤

### 首次安装

1. **在 Qoder 的「技能」中安装**本 skill 的 `.zip` 包（zip 根目录为 `synology-photos-previews/`）

2. **配置参数**（优先级从高到低）：
   - 在装载库之前，在 cell 里设置：
     ```javascript
     globalThis.__CFG = {
       host: '<NAS地址>:<端口>',  // 必填，如 '192.168.1.100:5000'
       ledger: '<台账路径>'        // 可选，默认为 ~/Documents/synology-previews/ledger.json
     }
     ```
   - 或使用环境变量：`SYNOPHOTOS_HOST` / `SYNOPHOTOS_LEDGER`

3. **首次运行**时 `H.load()` 返回 `{loaded:false, reason:'no-ledger'}` 是正常的，说明还没有台账，可直接使用 `H.processTree(rootId)` 开始处理

## 🚀 快速开始

### 1. 装载核心库

在 `node_repl` 中装载 `scripts/synophotos_lib.mjs`：

```javascript
// 方式一：整份文件作为 cell code 提交
// （将 synophotos_lib.mjs 内容粘贴到 cell）

// 方式二：使用 import（需要先注入 browser-use）
globalThis.__bua = await import('@qoder-space/browser-use');
await import('file:///路径/synophotos_lib.mjs');

// 启动并接管标签页
await globalThis.__H.ready();
```

### 2. 确认选择器匹配

```javascript
// 验证页面元素选择器是否正常
await H.probe();
// 应返回当前页面的网格/坏图/选中节点计数
```

### 3. 定位目标目录

```javascript
// 先在树上核实根目录 id，别按年份猜（实测根 id 与直觉不符，目录名还可能含全角字符）
// 逐层进入目标路径，记录最终根目录 ID
await H.goto(id);
```

### 4. 开始批量处理

```javascript
// 深度优先递归处理整个目录树
var result = await H.processTree(rootId, {
  path: '<年度目录名>',
  deadline: Date.now() + 540000  // 9分钟超时
});

// 返回 {done: true} 表示完成
// 返回 {paused: true} 表示超时暂停，下次调用自动续跑
```

### 5. 生成处理报告

```bash
node scripts/summarize_ledger.cjs <台账.json>
```

## 📂 项目结构

```
synology-photos-previews/
├── SKILL.md                      # 详细技术文档
├── README.md                     # 本文件
├── scripts/
│   ├── synophotos_lib.mjs       # 核心库（导航、选择、提交、排空、前台闸、台账等）
│   ├── summarize_ledger.cjs     # 台账统计工具
│   ├── head_audit.mjs           # 单目录逐项 HEAD 审计（sm/xl）
│   ├── gap_runner.mjs           # 多根缺口补跑的跨格游标 runner
│   ├── gap_progress.cjs         # 离线读补跑进度（不依赖浏览器）
│   └── test_*.mjs               # 测试套件（38个测试文件，共487个测试用例）
├── references/
│   ├── dom-notes.md             # DOM判据、配额与延迟实测、已知问题清单
│   ├── recheck-recipe.md        # 全树复查配方与模板
│   └── runbooks.md              # 无人值守模板、前台闸、cell 节奏与故障恢复
└── assets/
    └── icon.png                 # Skill 图标
```

## 🔍 核心概念

### 坏图判定

- **判定标准**：卡片内出现 class `synofoto-item-image-broken`
- **瞬时状态**：待处理期间显示为坏图，转换完成后批量恢复
- **适用类型**：照片与**标准容器**视频使用同一判定方式；口径已收窄 —— 卡片还有第三态 `nosrc`（既不 broken 也不 loaded），非标准容器的视频长期停在这一态
- **`nosrc` 第三态**：`{all:81, bad:0, loaded:0, nosrc:81}` 而逐项 HEAD 全缺 ⇒ 按 broken 过滤的 `H.selBrokenIds` 一张都选不到，旧引擎反复 `stuck-window` + `sent:0`（小目录还会假 `clean/done`）。**判据已进引擎**：`H.nosrcWindow` + `H.nosrcConfirm`（等 2200ms 复读同一窗口，瞬时态不算）⇒ `pumpX2` 如实记 `blocked:'nosrc-window'`、`clean:false`、`done:false`，不试切尺寸/换排序。**强选已进引擎**：修复轮 `H.repairPass` 撞到 `nosrc-window` 自动调 `H.selNeedIds` + `H.forceSubmit`（按条目 id、本窗贪心、选满 cap 90、逐窗翻页、工具条提交、选中清零才算受理），主扫描 `pumpX2`/`processTree` 口径不变；这不是装载上限。**强选受理 ≠ 转绿**：headOnly 复验两轮缺口零下降 ⇒ `paused:'force-zero'` + `rep.zero`，定性与跳过归用户，引擎绝不自动写 `skipped`/`p2.done`（dom-notes 陷阱 40，回归 `test_nosrc_window.mjs` 13 例 + `test_force_submit.mjs` 23 例）
- **另一类缺陷**：目录封面坏图（`synofoto-small-item-folder-item`）扩展修不了，要单列
- **出不了预览的文件**：非标准 NVR 分段录像（`hiv*.mp4`、每段定长 256 MiB）提交被受理却**零转换**（扩展横幅消失 = 队列空闲）；0 字节原片同样修不了。两类都记 `skipped`（`nvr-nonstandard-video` / `zero-byte-original`）并单列，**绝不写成 `p2.done=1`**（dom-notes 陷阱 41）

### 渲染窗口与装载上限

- Synology Photos 使用虚拟化渲染，只挂载窗口内的卡片
- 窗口容量不固定：实测为 81-198 张，随视口变化
- 超出窗口的条目不会出现在 DOM 中，所以 `bad=0` / `loaded>=all` / `drain:converted` 都**只是窗口内结论**；全目录结论只有 API 逐项 HEAD
- **装载上限**：新鲜初始化的列表一次只装 **100 条**，**与预览尺寸无关**（实测 109 项目录在 medium `sh 2456` / small `sh 1438` 下都只装 100 条，`scrollTop` 写到底就被夹回）。装哪 100 条由**排序方向**决定：升序装最旧 100 条、降序装最新 100 条，所以「切 medium 就能扫到尾部」只对某些目录成立，换排序方向才是通用杠杆
- **排序方向跨 reload 保留**：进目录时页面可能本来就是降序，这时再点「降序」是空操作

### 尾部可达性与解钉

覆盖不足（跨窗去重 `seen>=tot` 不成立）时按顺序试，每一步都以证据判成功，失败就如实收尾：

1. `H.sizeMedium()` + `H.pageDown()` 逐窗扫（写有界 `scrollTop`，约一个视口；不许一口气拖到 `scrollHeight`，缺口常在中段）
2. `H.unstickList()`：开排序菜单 → `H.sortDir()` 读当前方向（选中项图标 `upload-on-btn-icon`、另一项 `empty-icon`，读不出回 `null` 绝不猜）→ 点**相反**那一项（升序↔降序）→ 以「列表长高（`grew`）**或**装载窗口首尾卡片 id 换了（`changed`）」判 `ok`；`dir`/`want` 一并回报，「点过了」不算成功
3. 仍扫不满 ⇒ `blocked:'window-cap'`（翻窗上限用尽）或 `'stuck-window'`（推不动），`clean:false / done:false`，交逐项 HEAD 定论

**判读口径**：`swept` 恰好 100 而 `total>100`、`sent:0` ⇒ 先怀疑装载上限，不是预览尺寸、不是 dwell 时序、不是扩展没装。

### 配额限制

- **每个共享空间最多 120 条待处理预览任务**
- 超限会整批拒绝（不是部分成功）
- 工具会自动进行空间级排空等待

## ⚠️ 重要注意事项

### 关键判读规则

1. **`broken` 是瞬时状态**：提交后仍显示坏图≠失败，要等转换完成再判断
2. **刚进目录时 `bad=0` 不等于干净**：broken class 需要等图片请求超时才会挂上（约2-3秒）
3. **完成判据是 `loaded >= all`**，不是 `bad === 0`
4. **安定判据是 `all + folders >= total`**：`total` 含子目录卡片，只比 `all` 会把「少照片+多子目录」的目录永远判不安定
5. **子目录清单必须用 API**：使用 `H.listChildren(id)` 获取完整子目录列表，不能依赖快照
6. **页面不可见就不提交**：每格开跑前过 `H.foregroundGate()`，返回 `tab-hidden` 立即收尾回报
7. **覆盖不足不许报干净**：只有「整目录一窗装得下」或「跨窗去重 `seen>=tot`」（差数能被子目录卡片解释掉也算）才允许 `clean/done`，否则如实记 `window-cap` / `stuck-window`
8. **`swept===100` 且 `total>100` ⇒ 先怀疑装载上限**：切尺寸抬不动它，要换排序方向（见「尾部可达性与解钉」）
9. **`bad=0 && nosrc>0 && loaded=0` 且 HEAD 仍缺 ⇒ nosrc 第三态**：按 broken 选卡片的泵会整目录空转，引擎现在如实记 `blocked:'nosrc-window'`（`H.nosrcWindow` + 复读确认，不再假 clean/done、也不混进 `stuck-window`）；修复轮已自动按 id 强选（`H.selNeedIds` + `H.forceSubmit`）+ 本窗贪心，不许按 API `takentime` 切前 N 条（页面排序不同源）；也不许据此记 `stuckIds`；强选受理后两轮零转换 ⇒ `force-zero` 收尾问用户，不自动跳过
10. **出不了预览的文件记 `skipped`，不伪造完成**：非标准 NVR 分段录像与 0 字节原片提交被受理也零转换，跳过要按文件特征不按目录 id，且从 `repairPass`/`p2Pass` 的 `ids` 里剔掉（引擎不认 `skipped`）

### 安全机制

- **台账隔离**：一个任务一个台账文件（如 `ledger-2026.json`）
- **原子落盘**：先写 `<台账>.tmp` 再 `renameSync`，别的读者不会读到半截 JSON
- **坏文件自愈**：主文件坏/缺而 `.bak` 可读时用 `.bak` 修好并恢复游标；两个都坏返回 `reason:'corrupt'` 并清零内存
- **回归保护**：防止误覆盖已有的处理记录
- **导航校验**：确保页面确实跳转到目标目录
- **渲染闸门**：确保网格内容渲染完成才开始处理

### 启动规范

**永远使用 `H.ready()` 启动**，它会先加载台账再连接浏览器：

```javascript
await H.ready();  // ✅ 正确：load 先于 boot
```

放行判据 = `load.loaded === true` 且目录数对得上，再要 `ok:true`。`ready().ok` 认**三种归属**：`claimed`（认领 openTabs 里唯一匹配的标签）、`created`（前两条都不行才新建）、`adopted`（kernel 回收后 openTabs 为空、活动标签本就是 Photos ⇒ 直接复用，同一格不许多开孤儿标签）。历史版本曾漏认 `adopted` 而假报 `ok:false`（`__tab` 其实已绑好），现已修并有 `boot_adopt` 回归钉住；若仍遇到 `ok:false` 但 `boot.adopted` 为真、`H.probe()` 能读到卡片，同样可用，别为它反复重启浏览器。

❌ **不要**把 `H.boot()` 放在 `H.load()` 前面

## 📊 处理流程

```
启动 H.ready()
    ↓
确认选择器 H.probe()
    ↓
前台闸 H.foregroundGate()
    ↓
定位根目录 H.goto(id)
    ↓
深度优先递归 H.processTree(rootId)
    ├─ 进入目录
    ├─ 提交当前坏图
    ├─ 等转换完成 (drain)
    ├─ 递归所有子目录
    ├─ 回来复检
    └─ 返回上级
    ↓
生成报告 summarize_ledger.cjs
```

## 🔄 断点续跑

工具支持断点续跑：

1. `processTree` 返回 `{paused: true}` 表示超时暂停
2. 下一个 cell 中重新 `H.ready()` 加载状态
3. 再次调用 `H.processTree(rootId, {deadline})` 自动从断点继续

```javascript
// Cell 1
var result = await H.processTree(rootId, {
  path: '<年度目录名>',
  deadline: Date.now() + 540000
});
// 返回 {paused: true, remaining: 100}

// Cell 2（新的 turn）
await H.ready();  // 加载台账恢复状态
var result = await H.processTree(rootId, {
  deadline: Date.now() + 540000
});
// 从断点继续
```

## 🔬 测试

项目包含完整的测试套件（38个测试文件，共487个测试用例）：

```bash
# 运行所有测试
cd scripts
for f in test_*.mjs; do node $f; done
```

| 套件 | 覆盖 | 例数 |
|---|---|---|
| boot_adopt | 启动与接管（含 `ready().ok` 认 `adopted`） | 8 |
| children | 子目录枚举（API 分页） | 9 |
| dialog_guard | 弹窗护栏：只关配额弹窗、危险/未知弹窗不点按钮；零宽门户不许滤掉开着的配额弹窗 | 21 |
| doc_coverage | 实测规则是否写进手册（含 no-cand 必须重试、修复轮只认逐项 HEAD、零宽门户判据、大目录覆盖闸、goto reload 与排序重建 unstickList、needDrain 护栏、headOnly 不受 pumpMs 预算闸、程序化滚动判态与逐窗扫、预览尺寸钉死根因与 medium 解钉、pageDown 焦点根因与有界 scrollTop 步长、翻窗上限按实测步长标定与 window-cap 覆盖闸出口、选择滚走虚拟窗口后必须重拍快照按新窗口认选中、坏图非连续不许区间过选须按 id 直选、装载上限 100 条与预览尺寸无关且降序换窗按窗口身份认 ok=grew||changed、陷阱 34 口径须收窄指向陷阱 39、解钉必须方向感知 sortDir 读当前方向后点相反项且读不出退回降序、README 与引擎同口径：直选首选/装载上限/方向感知/覆盖闸/adopted 已认；references 的 adopted 口径须注明已修 + boot_adopt 回归；nosrc 第三态须写进手册并给按 id 强选配方（本窗贪心、不按 takentime 切前 N、goto 重试、整站卡死人工停机）、非标准 NVR 分段录像与 0 字节原片须记 skipped 单列且不许伪造 p2.done=1（按文件特征不按目录 id、从 repairPass ids 剔掉、横幅空闲=零转换判据、交叉引用 fix-nvr-video）、全库不许再无条件宣称「坏图判定与条目类型无关」、nosrc 判据进引擎：H.nosrcWindow 纯函数 + H.nosrcConfirm 复读确认 + pumpX2 三处出口记 nosrc-window 且 clean 排除 nosrc、判定排在解钉之前、workerX2 认新停机原因、陷阱 40 不再写「引擎现状（未改）」、nosrc 自动强选进引擎：H.selNeedIds 不按 broken 过滤/本窗贪心选满 cap 即停/不滚动、H.forceSubmit 十道护栏（前台闸、尊重 skipped、HEAD 真值、subm 去重、进门重试、危险弹窗停机、配额驳回、选中清零才受理、不造 stuckIds、预算）、repairPass 只在 nosrc-window 触发且复用那次 HEAD、force-zero 两轮零下降收尾且不自动写 skipped/p2.done、pumpX2 与 submitAndDrain 不许调强选） | 62 |
| drain | 排空判据 | 14 |
| drain_loop | 排空循环 | 12 |
| fast | evaluate 快原语 | 10 |
| gap_ops | 补跑根集、runner 判据与收尾日志 | 26 |
| gap_progress | 离线进度统计 | 6 |
| goto_reload | `H.goto` 关菜单 Escape + 整页 reload 重新初始化虚拟列表（hash 导航复用旧视图卡在首 100 张，尾部坏图修不到） | 3 |
| head_audit | 逐项 HEAD 审计 | 8 |
| head_clean | 陈旧 broken 的 head-clean 逃生（提交被拦时用逐项 HEAD 判干净，拦不下也要记 headDecline 原因） | 21 |
| mount_cap | 列表一次只装 100 条（与预览尺寸无关，现场 27242：109 项只装 100）：覆盖不足不许 clean/done 且必须去试解钉、降序换窗后必须提交尾部 9 条、medium 真能抬上限时仍靠 medium+翻页、一屏装得下零解钉开销、混合容器差数被子目录解释掉不假拦、解钉失败仍如实 stuck-window；方向感知三例：进目录已降序且缺口只在升序窗口 ⇒ 必须点升序、一次都不点降序；方向读不出 ⇒ 退回降序仍如实 stuck-window；点了也不换窗 ⇒ 不许假成功 | 9 |
| p2_pass | 二轮扫描 | 16 |
| persist_atomic | 原子落盘与坏文件自愈 | 3 |
| persist_extra | 附加证据落盘 | 6 |
| persist_p2 | 二轮游标落盘 | 7 |
| publish_hygiene | 发布卫生检查 | 11 |
| nosrc_window | nosrc 第三态判据与 blocked:nosrc-window：H.nosrcWindow 纯函数（81 张全 nosrc ⇒ true；有 broken/有 loaded/混合/空窗 ⇒ false）、H.nosrcConfirm 等安定拍复读同一窗口（瞬时态挂 broken ⇒ 不确认并交回新快照、读空不确认）、pumpX2 小目录 tot<=win 不许假 clean/done、439 项/81 窗推不动记 nosrc-window 而非 stuck-window 且不试排序解钉、不造 stuckIds、tr 留诊断行、瞬时态照常提交、真干净目录零额外快照往返、混合窗口仍 stuck-window、submitAndDrain 仍缺 ⇒ SUBMIT_BLOCKED / HEAD 四零 ⇒ head-clean 放行 | 13 |
| force_submit | nosrc 目录的自动强选：H.selNeedIds 页内源码实跑（只点命中缺失清单的卡、不按 broken 过滤、已 checked 不再点、本窗贪心选满 cap 90 即停、绝不滚动、桥抛错回空集）；H.forceSubmit 十道护栏（前台闸 / 尊重 L.skipped / HEAD 报错或没回话停机 / L.subm 去重不重复挤占配额 / 进门重试 5 次不当空目录 / 危险弹窗一个按钮都不点 / 配额整批驳回 / 选中清零才算受理（selBroken 在 nosrc 态恒 0 不算证据）/ 选不到不造 stuckIds / 预算闸）+ 81 张基本记账与跨窗贪心 90；repairPass 撞 nosrc-window 自动强选并复用那次 HEAD、HEAD 四零不重复提交、stuck-window 不触发强选、headOnly 两轮零下降 ⇒ force-zero 且不自动写 skipped/p2.done、强选遇危险弹窗立即停机 | 23 |
| pump_coverage | 覆盖闸：首窗推不动且 tot>win 记 stuck-window，不报 clean/done；跨窗去重看满 seen>=tot 或整目录一窗装得下 tot<=win 才放行（旧 w>1 判据已废） | 3 |
| unstick_list | 排序重建：`H.unstickList` 开排序菜单、读当前方向后点**相反**那一项（升序↔降序）、以增长或换窗判 ok（ok=grew\|\|changed，listProbe 用 vm 实跑页内源码按 class 取首尾 id）；pumpX2 首窗卡死且 tot>win 重建成功就提交尾部、救不回仍 stuck-window；方向感知：`H.sortDir` 页内源码 vm 实跑（选中项 `upload-on-btn-icon` / 另一项 `empty-icon`，asc/desc/null 绝不猜），已降序 ⇒ 点升序且不点降序并回报 dir/want，方向探针抛错或回 null ⇒ 退回点降序不拖垮整次解钉 | 16 |
| size_trap | 预览尺寸陷阱：大目录需逐窗扫时 pumpX2/audit 必须 sizeMedium 不许 sizeSmall（small 会把新鲜初始化的列表钉死 sh1508；**只对 6867 那一支成立**，103–109 项目录两种尺寸都只装 100 条，见 mount_cap）；推不动且覆盖不足时先切 medium 再翻页解钉并继续提交；解不开仍如实 stuck-window/done:false；一屏装得下不改尺寸；sizeMedium 点对选择器且吞错 | 9 |
| scroll_step | pageDown 推进手段：键盘一步不动时仍必须写 scrollTop 推进（焦点被 Escape 挪走就静默失效）、步长有界且随视口自适应、绝不跳到 scrollHeight、连按三次单调推进、容器缺失/桥抛错退回键盘、推进后仍 sleep 等挂载；vm 沙箱真实执行 evaluate 源码对假 DOM | 8 |
| window_cap | pumpX2 翻窗上限与覆盖闸出口：上限用尽却没扫到尾部不许 clean/done（旧 maxWin 按 win*0.7≈57 张/步标定，pageDown 实测只推进 ~27 张）、314/80/27 与 905/81/27 两个现场形状必须扫到并提交尾部坏图、一屏装得下仍 1 窗、真扫到底仍 clean/done、step 0 仍走解钉/stuck-window、预算耗尽仍 budget、混合容器（total 含子目录卡片）差数能被子目录解释掉不许假拦 | 8 |
| render_gate | 渲染闸门 | 10 |
| repair_pass | 修复轮：提交一轮 + 逐项 HEAD 定论（不吃 DOM 二轮、不涨 strike、每目录重过前台闸、needDrain 整目录已提交只 HEAD 复验不空跑 pump、headOnly 紧预算仍 HEAD 复验不误停 budget） | 18 |
| revoke_marks | 假标记撤销 | 33 |
| sel | 选择与计数 | 4 |
| sel_broken_ids | 按 id 直选坏图不区间过选：`selBrokenIds` 一次 evaluate 只点「目标里仍坏且未选中」的卡、绝不滚动；`pumpX2` 坏图非连续（c2/c7 夹好图）时提交那一刻页面只选中坏图，不许 `selSpan3` 的 Shift 区间连带好图挤占 120 配额 | 3 |
| sel_integrity | 选中完整性：区间没吃满先补齐、只认页面承认选中的卡片、点空先重试且 stuck 只来自本批候选、`no-cand` 先重拍快照重试再硬拦 | 12 |
| sel_shift | 直选不滚动，但转换中 DOM 重挂仍可能滚走虚拟窗口（历史现场 `selSpan3` 的 scrollIntoViewIfNeeded 实测 scrollTop 2109→3940、首卡片 id 变）⇒ 选择后必须重拍快照按**新窗口**全扫认选中并提交，不许拿选择前的下标造出零往返的假 `no-cand`/`sent:0`；`shift=0` 时口径完全不变的回归保护 | 2 |
| settle | 安定闸门 | 9 |
| submit_drain | 提交与排空预算 | 19 |
| summarize | 汇总口径 | 8 |
| tail_reserve | 尾巴预算 | 6 |
| toolbar_gen | 工具条生成预览（提交确认只看 selBroken；页面承认选中后一路 `checked=0` 记 `selection-cleared`） | 21 |
| tree_false_done | 树处理假完成检测 | 10 |

**改引擎或改文档都要跑**（`doc_coverage` 会红）。
**发布前必须**：把整个目录复制到别的路径再跑一遍测试，验证换机可跑。

## 📖 进阶功能

### 全树复查

当需要确认「某年目录的预览都生成好了」时，使用全树复查：

1. 页内递归枚举整树 → 与台账求差集
2. 逐目录 API 取全部条目 + 每条 HEAD `sm`/`xl`
3. 只对实测 404 的目录修复（`H.repairPass`：每目录「提交一轮 + 逐项 HEAD 判定」，结论只认 HEAD 不认 DOM），修完再逐项 HEAD 复验

通过判据：`smBad=0 && xlBad=0 && errs=0 && nock=0` 且审计目录数 = 枚举目录数

详见：`references/recheck-recipe.md`

### 缺口补跑（整支子目录没跑）

差集非空时按「最小根集」补跑，别逐个 id、也别删年度根标记整年重跑：

```javascript
await import('file:///路径/scripts/gap_runner.mjs');   // 只定义全局函数，不自动跑
await globalThis.__gapRun({
  plan: globalThis.__plan,                  // 来自独立落盘的计划 JSON
  log: '<工作目录>/run-<任务>-<日期>.jsonl',
  cellMs: 565000, waitVis: 240000
});
```

```bash
node scripts/gap_progress.cjs <run.jsonl> <ledger.json> <plan.json>
```

`__gapRun` 的**任何出口都写恰好一行 `stop` 日志**（`all-done` / `cell-budget` / `paused` / `tab-hidden` / `stack-other-root` / `err` / `loop-cap` / `LEDGER_NOT_LOADED` / `NO_PLAN`）。**收尾信号 = 含 `stop` 的那一行**（逐根 `{root,…}` 行是格子中途写的，别当收尾去 wait，否则会打断 cell）；判完成看 `stop:'all-done'` 且 `rootsLeft === 0`。
`gap_progress` 的字段口径：`cells` = 已收尾格数（数 stop 行）、`lines` = 日志行数、`stops` = stop 行数；`perRoot[].cells` 是该根被几格碰过，不是总格数。

详见：`references/recheck-recipe.md` Cell 4 与 `references/runbooks.md`

### 假完成标记检测与撤销

自动检测并撤销不可信的完成标记：

```javascript
// 检测假标记（必须喂 head/kids 证据，否则会误撤销）
var marks = H.falseMarks(L, {head, kids});

// 撤销假标记
var result = await H.revokeFalseMarks({head, kids});
// 必须检查 result.ok === true
```

详见：`references/recheck-recipe.md` Cell 5

### 无人值守连续跑

支持多任务自动衔接，详见 `references/runbooks.md`

五条铁律：
1. **deadline 对齐**：给 processTree 传 `cellDeadline - 15000`，`paused` 后绝不原地重试
2. **完成标记**：跨 cell 判断看 `L.vDone[rootId].done`
3. **栈归属**：续跑前确认 `L.treeStack[0].path` 属于当前任务
4. **前台闸**：页面不可见就收尾，绝不提交
5. **wait 时机**：`node_repl_wait` 只能在格子**已跑完**时调（运行中调会报 `CAPABILITY_NOT_NEGOTIATED` 并打断 cell）；节奏是「发格 → 等日志出现含 `stop` 的新行 → wait 取结果 → 同 turn 立刻发下一格」（逐根 `{root,…}` 行是格子中途写的，不算收尾）

## 🛠️ 故障恢复

遇到以下情况的完整恢复步骤见 `references/runbooks.md`：

- Chrome 重启 / 只剩门户标签（boot 报 ambiguous）
- `TAB_NOT_OWNED` 错误
- CDP 整格卡死（`Tool command waited too long in queue`）
- Kernel 被回收
- 台账被覆盖或读不出来（`reason:'corrupt'`）
- Cell 中断

**四条最常踩的坑**：
1. 启动永远先 `H.ready()`，确认台账 loaded 且目录数正常再跑
2. `var` 声明的 cell 内变量跨 turn 会丢，只有 `globalThis.__*` 能活
3. CDP 整格卡死是**人工停机点**：请人刷新/重开该标签页，重试与新建会话都无效
4. 台账 `corrupt` 先手工救最新的 `.bak` / `.conflict-*`，别直接重跑整轮、也别带空内存跑批量

## 📈 性能数据

- **单次 DOM/点击往返**：2-8 秒
- **`PW().waitForTimeout(ms)`**：单次往返约 4.6 秒，等待改用本地 `H.sleep(ms)`
- **每目录地板耗时**：约 25-40 秒
- **转换速率（扩展端侧）**：约 0.5 张/秒（实测硬下限）；干净目录 ~4s、有坏图目录 30-65s
- **逐张点选平均耗时**：6.7 秒/张
- **批量选择**：首选 `H.selBrokenIds` 按 id 直选（一次 evaluate，不滚动、不过选）；Shift 区间选择会把首末之间的好图一起选上（实测 22 张坏图选成 72 张）并滚走虚拟窗口使下标失效，只在坏图连续时可用
- **API HEAD 并发**：约 100 次/秒（并发8）
- **全树复查实测**：1257 目录 / 20707 条约 7.5 分钟

## 📄 许可证

本项目为内部工具，请勿用于商业用途。

## 🤝 贡献

本项目为 Skill 工具包，修改前请：
1. 先运行所有测试确保通过
2. 修改后再次运行测试（改文档也要跑）
3. 阅读 `SKILL.md` 了解完整技术细节

## 📚 相关文档

- **SKILL.md** - 完整技术文档（必读）
- **references/dom-notes.md** - DOM 判据与实测数据
- **references/recheck-recipe.md** - 全树复查配方与模板
- **references/runbooks.md** - 无人值守、前台闸、cell 节奏与故障恢复

---

**最后更新**：2026-11-23  
**版本**：1.0.5
