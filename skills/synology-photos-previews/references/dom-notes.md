# Synology Photos 预览重建 · 现场判据与实测数字

本文档记录的是在 **DSM 7.x 共享空间**（`https://<NAS>:<端口>`，Chrome + Synology Image Assistant）上亲自验证过的结果。换版本/换皮肤时先跑 `H.probe()` 重新确认，再批量执行。

## 页面结构与选择器（已验证）

| 用途 | 判据 | 备注 |
| --- | --- | --- |
| SPA 路由 | `#/shared_space/folder/{id}` | 根容器是 `folder/1`；个人空间的路由未验证 |
| 应用入口 | `?launchApp=SYNO.Foto.AppInstance` | 直接 goto 该 URL 可保持登录态 |
| 条目卡片 | `[data-testid="file-clickable-area"]` | 卡片 id 在 `file-draggable-zone-(\d+)` 里 |
| 坏图 | class `synofoto-item-image-broken`（位于 `div[data-testid="item-image-status"]`） | 照片与**标准容器**视频共用这一判定；但卡片还有第三态 `nosrc`（既不 broken 也不 loaded），按 broken 选卡片会一张都选不到 —— 见陷阱 40 |
| 视频条目 | class `synofoto-item-image-video` | 标准容器能进「生成预览」队列并转绿；**非标准容器（NVR 定长分段 `hiv*.mp4` 等）提交被受理却零转换**，见陷阱 41 |
| 未加载缩略图（`nosrc`，**第三态**） | `img[data-testid="item-image"]` 没有 `src` 属性 | 两种成因：① 提交后同一秒 src 就有了，所以不能当完成信号；② 元数据/容器取不到帧时**长期停在 nosrc**，此时 `bad=0` 也不代表干净（陷阱 40/41） |
| 已加载缩略图（**唯一可信的完成信号**） | `[data-testid="file-clickable-area"]:has([data-testid="item-image"].synofoto-item-image-loaded)` | `loaded >= all` 才算转换完成 |
| 子目录卡片 | `[data-testid="folder-click-area"]`；快照里按 `folder-draggable-zone-(\d+)` 切分 | `H.st.folders` 用快照切分；换版本时先与 locator 计数交叉验证 |
| 选中态（**每卡片 2 节点**） | `[data-testid="basic-selectable_0"].checked` + `.synofoto-selectable-wrapper.checked` | 用它计数会翻倍 |
| 选中态（每卡片 1 节点，推荐） | `[data-testid="file-clickable-area"]:has(.synofoto-selectable-wrapper.checked)` | 区间选择是否成功就靠它 |
| 单张选择按钮 | `button[data-testid="select-button"]` | 区间选择的锚点；**它是开关**：卡片已 checked 时再点一次会**取消**选中（`H.selTap` 内部先判 checked，返回 true 后计数读到 0 也按 1 处理） |
| 目录封面坏图（**另一类缺陷**） | 卡片是 `synofoto-small-item-folder-item`，不是 `file-clickable-area` | 目录内 `all=1` 且没有照片；扩展的「生成预览」对它**不生效**，在 `res2[id].err` 标 `folder-cover-broken` 单列（实测 3488/3515/3642/4052），既不算失败也不算完成 |
| 缩略图尺寸 | `button[aria-label="更改预览大小"]` → `[aria-label="small thumbnail size"]` | 容量**随视口变化**（见陷阱 16）；`更改预览大小` 按钮可能不存在（页面上只剩 small/medium/large thumbnail size），`H.sizeSmall` 吞错，调完必须复测窗口容量 |
| 右键菜单 | `.synofoto-right-click-menu` + 其中 `button` 名为「生成预览」 | 菜单 `boundingBox.x = -50000` 表示被 parked，等于没打开 |
| 配额弹窗 | 点「生成预览」后出现名为「确定」的按钮 | 文案：您每个空间最多可以新增120个项目以生成预览 |
| 目录条目总数 | 页面文本 `(\d+)\s*个项目` | `H.totalShown()`；**空目录没有这行文本** |
| 空目录 | 文本「无项目」+ `[data-testid="empty-view-wrapper"]` | 实测 2249：`countText=[]`、`total=null`、`emptyView=true`。`empty-view` 与 `.empty-view-wrapper` 两个选择器都命中 0，别用 |

子目录卡片判据：`H.st().folders` 数快照里的 `folder-draggable-zone-` 出现次数，locator 侧对应 `[data-testid="folder-click-area"]`。**`processTree` 的子目录清单一律走 `H.listChildren` API 分页枚举，快照只做交叉校验**——快照只有渲染窗口那一段，拿它当清单会整支漏跑（2026-11-11 的 7227 事故）。换 DSM 版本时先跑 `H.probe()` 打印 `testids`，并在一个含子目录的页面上交叉验证两者计数。

某次 `H.probe()` 在只含媒体条目的页面上采样到的 testid 全集（可作对照基线）：
`arrow-button, avatar-menu-btn, basic-selectable_0, breadcrumbs, file-clickable-area, file-content, folder-wall-footer, icon-button-icon, icon-text-button-icon, item-image, item-image-container, item-image-status, item-top-indicator, list-bottom-loading-indicator, list-root, list-root-wrapper, main-grid, menu, profile-btn, row-wrapper, select-button, synofoto-filetree-divider-wrapper, synofoto-filetree-expand-button, synofoto-filetree-wrapper, synofoto-react-select, thumbnail-size-changing-btn, toolbar-change-to-timeline-btn, toolbar-filter-off-btn, toolbar-more-btn, toolbar-new-btn, toolbar-photo-request-btn, toolbar-slideshow-btn, toolbar-sorting-btn, upload`。
注意这份采样里**没有**文件夹卡片专属 testid——它来自只放媒体条目的目录；要固化子目录选择器，必须在含子目录的目录页（如根容器 `folder/1`）再跑一次 `H.probe()`。另外 `thumbnail-size-changing-btn` 可能是「更改预览大小」按钮的真实 testid，可作为 `aria-label` 失效时的备选定位。

## 交互机制（已验证）

- 区间选择：点第 a 张的 `select-button`，再 `click({modifiers:['Shift']})` 第 b 张 → 精确选中 a..b。实测锚第 0 张 + Shift 第 95 张 = 96 张（DOM 里 192 个 checked 节点）。
- 单张选择：`focus()` + `press('Space')`。`hover()` 与 `page.mouse` 在 browser-use SDK 的 locator 上不可用。
- 清空选择：`Escape`（一键清空，不要逐张反选）。
- 网格是虚拟化的：翻页用 `body` 的 `Home` / `PageDown`；窗口身份用 `firstId~lastId`，两次快照同 key 说明到头了。

## 实测性能与阈值

| 项目 | 数值 | 影响 |
| --- | --- | --- |
| 空间级待处理预览配额 | 120 条/共享空间 | 超限整批拒绝，不是部分成功 |
| 单批上限（工程取值） | 110 | 留余量避开配额 |
| 逐张点选耗时 | 平均 6.7 秒/张（110 张≈12 分钟） | 区间选择是唯一可行路径 |
| 扩展桥单次往返 | 2–8 秒 | 每目录地板耗时约 25–40 秒 |
| `PW().waitForTimeout(ms)` | **单次往返约 4.6 秒**（与传入的 ms 无关） | 一律换成 `H.sleep(ms)`（本地 `setTimeout`，零往返）；引擎已全量替换，写新代码别再用它 |
| 页面内 `evaluate` 快原语 | 一次往返做完「点选 + 轮询 checked」 | `H.selTap` / `H.selShift`（elementFromPoint 合成 Shift）/ `H.selCount2` / `H.menuInfo` / `H.clickGen` / `H.brokenCount` / `H.dialogOpen` / `H.dismissDialog`；失败一律退回 Playwright 慢路径。整轮提速约 2 倍。**弹窗三条（`dialogOpen`/`dismissDialog`/`dialogGate`）只认可见对话框并按文案分类，见陷阱 20** |
| 转换速率（扩展端侧） | **约 0.5 张/秒**（硬下限） | 排空预算按这个估：二轮干净目录 ~4s、有坏图目录 30–65s，脏区一格只推进 10–13 个目录 |
| 单窗口条目（**随视口变化，不是常数**） | 最大化实测 198；Chrome 重启后视口变小，同一轮 13 目录抽样为 81 / 100 / 143 | 决定翻页次数与「大目录」阈值；窗口缩小后 >120 项目录的尾部扫不到（陷阱 16） |
| 大目录收敛实测 | 目录 22（261 项）提交 259 项 / 6 批 / 1 次配额退避 / 340 秒 | 提交优先、复检靠第二遍更省时间 |

## 已知陷阱（都曾造成错误结论）

1. **`broken` 与 `nosrc` 都不可作为完成判据**：实测目录 4112（16 张坏图），提交前 `{all:16, loaded:0, bad:16, nosrc:16}`，点完「生成预览」**同一秒**变成 `{all:16, loaded:2, bad:0, nosrc:0}`，约十几秒后才 `loaded:16`。（更早一轮曾观察到「提交后短期仍是坏图、完成后 81→0 阶跃恢复」，两次现象不一致，可能与取样时机/是否重新导航有关；结论是 bad 的变化规律不稳定，别依赖它。）**只有 `loaded >= all` 才是完成**。旧版 drain 用 `bad===0` 判完成，导致提交后立刻切目录、转换被打断（用户两次报「没等预览生成就退回上一级」）。
2. **排空预算被提交阶段吃光**：pumpX2 会吃满给它的预算（只在末尾留 20s）。若按 `pump = deadline-now-90000` 分配，排空阶段算出的预算恰好 ≈20000，被 `drainBudget > 20000` 挡掉，**整段排空被静默跳过**。必须用 `H.splitBudget()` 先扣 120s 排空预留再决定能不能提交；不够就暂停，不要「提交了再说」。
3. **`sent>0` 却因 `blocked` 跳过排空**：sel-fail / budget / quota 时前面几批已经提交出去了，`!r.blocked` 这种条件会把这些图直接丢下。只要提交过就必须排空。
4. **别用「已提交 id 集合」跨轮去重**：否则「提交过但没转出来」的条目永远不会被重提，大目录会长期全坏却报「已完成」。跨轮只看 `broken` 实际状态；本轮内可以按已提交 id 去重（`runDone`），避免刚提交的条目被重复提交。
5. **`checked` 节点数 = 卡片数 × 2**：误判超量会退回逐张点选，慢到跑不完。
6. **排空等待被截断**（残留的 `drainCap`）会导致「以为没转 → 再提一批」，白白挤占配额。
7. **上一批残留选中**会让本批实选数超出预期，直接触发配额拒绝；每批前先 `Escape`。
8. **右键要点卡片本体**，点到文件名文本上菜单是 parked 状态，等于没提交。
9. **配额满时逐目录重试无效**：待处理量是空间级的，撞配额后必须做空间级排空（`H.spaceDrain`）而不是继续提交或放弃目录。
10. **cell 在 turn 结束时被杀**：长时间跑批要按 chunk 切分，chunk 的 `deadlineMs` 留出余量小于 cell `timeout_ms`，并每批 `persist()` 落盘，这样中断后能读台账恢复而不必重放写操作。
11. **goto 后页面可能十几秒才渲染出瓦片**：实测 goto + 9s 等待后 `all=0/folders=0` 而 `totalShown=2`，再等几秒才出现 2 个瓦片。所以 `all===0` 必须先过渲染宽限（默认 20s）再结合 `total`/`folders` 判 `empty` 还是 `not-rendered`，不能直接当空目录。`H.waitRender()` 就是这道理：`all>0 || folders>0` 立刻放行；`total===0 || emptyView` 判 empty；宽限用完仍空则返回 `not-rendered` 并暂停（`NOT_RENDERED`），**绝不当空目录标 done**。
12. **空目录没有「N 个项目」文本**：`H.totalFrom()` 返回 null。只靠 `total===0` 判空会把真·空目录判成没渲染，进而每格都在同一目录暂停（死循环）。必须同时认「无项目」+ `data-testid="empty-view-wrapper"`（见上表）。
13. **会话过期会伪装成导航失败**：Photos 深链落到 `?launchApp=SYNO.Foto.Sharing.AppInstance&app_name=...&photos_action=external_login&folderId=<id>#/signin`，门户 `https://<host>/` 落在 `#/signin`（DOM 有 `input[name=password]`、`aria-label="登录"`）。实测 2026-11-10 11:11，距上一格 02:31Z（本地 10:31）约 40 分钟空闲，超过 DSM 默认 30 分钟自动登出。这不是渲染问题，重试无效，也不能标 done：停下来让人重新登录（建议勾「保持登录」或把控制面板→安全性→自动登出调长）。
14. **kernel 回收后 boot 会开新标签**：`browser.user.openTabs()` 只列「未被认领的用户标签」，claim 过/本库新建过的 Photos 页不会出现；`__tab` 丢了就直接 `tabs.new()`，每格多一个孤儿标签，而扩展只在活动页转换。现在 `H.boot()` 会先看 `browser.tabs.selected()`，URL 同时命中 host 和 `launchApp=SYNO.Foto.AppInstance`（或 `#/<space>/folder/`）才复用，否则才新建。注意 DSM 门户页也是同一 host，不能只看 host。
15. **`H.ready().ok` 曾漏认 adopted（历史口径，现已修）**：旧判定只认 `claimed || created`，直接复用活动标签时假报 `ok=false` 而 `__tab` 其实已绑好。**现在 `out.ok` 认三种归属 `claimed || created || adopted`**（`boot_adopt` 回归钉住），adopted 分支同样返回 `ok:true`。若仍遇到 `ok:false` 但 `boot.adopted` 为真、`H.probe()` 能读到卡片，照样可用，别为它反复重启浏览器。
16. **渲染窗口随视口变化，滚动不一定推得动**：早先最大化窗口实测 198 张（`2238 {all:198, bad:0, loaded:198, total:242}`、`2696 {198/0/198/271}`）。Chrome 重启后视口变小，2026-11-11 的 13 目录抽样里窗口容量是 **81 / 100 / 143** 三种：

    | 目录 | total | `st.all` | `audit.swept` | 说明 |
    | --- | --- | --- | --- | --- |
    | 7439 | 171 | 81 | 143 | 滚动**推进过**（swept > all） |
    | 2238 | 242 | 143 | 143 | 滚动一步没动（swept == all） |
    | 2696 | 271 | 143 | 143 | 同上 |
    | 2702 | 273 | 100 | 100 | 同上 |

    所以 **`PageDown` 不是「一律无效」**，`swept == all` 就是「没推进」的信号。**差异的根因已定（陷阱 35）：键盘按键只在焦点恰好落在滚动容器里时才推进**，`goto` 之后再切尺寸（`thumbSize` 末尾的 Escape 挪走焦点）就静默失效；写 `scrollTop` 与焦点无关，两种状态下都有效，所以 `H.pageDown` 现在一律写有界 `scrollTop`、键盘只作退化路径。缩窗状态下逐项试过的手段：

    | 手段 | 实测结果 |
    | --- | --- |
    | `H.sizeSmall()` | `更改预览大小` 按钮不存在（只剩 small/medium/large thumbnail size），两次 click 都被 `.catch(()=>{})` 吞掉，窗口容量不变 |
    | 程序化改 `list-root-wrapper.scrollTop` | scrollHeight 1508 / clientHeight 783，scrollTop 最多到 725 就到底，**不再加载更多**；写进去的值被回弹 |
    | `scrollIntoViewIfNeeded(末张卡片)` | 只推进一页，之后不动 |
    | `pw.mouse.wheel(...)` | 这个 shim 里 `pw.mouse` 是 undefined |
    | body `PageDown`（旧 `H.pageDown`） | 2238/2696/2702 上无效：窗口 key `firstId~lastId` 不变 → `H.audit` 判「到头了」提前 break；7439 上有效。**根因见陷阱 35：焦点在不在滚动容器里**，不是目录差异；现已改为写有界 `scrollTop` |
    | 派发 wheel 事件 | 同样推不动 |
    | `SYNO.Foto.Browse.Item` API 直取 | 个人空间接口：返回 HTML。**共享空间要用 `SYNO.FotoTeam.Browse.Item`，返回 JSON（2026-11-11 实测）** |

    结论：目录视图**只虚拟挂载窗口内的卡片**，滚动容器不是加载更多的入口。**不要再靠调窗口/滚动来拿全目录结论**：直接用页面上下文里的 `SYNO.FotoTeam.Browse.Item`（`method=list&version=7&folder_id=<id>&additional=["thumbnail"]&sort_by="takentime"&sort_direction="asc"&offset=N&limit=100`，头 `x-syno-token`）分页列出全部条目，再逐条 `HEAD /synofoto/api/v2/t/Thumbnail/get?id=..&cache_key=%22..%22&type=%22unit%22&size=%22sm%22&SynoToken=..`：404=缺、200=有；`size="xl"` 同法。**元数据 `additional.thumbnail.sm` 不可信**（2696/2702 有 40/130 条写 ready 而 HEAD 404）。并发 8 约 100 次/秒。
    修复窗口外的坏图：把「排序方式」切成**降序**，尾巴进入窗口（2696 的 40 条一次全进）；一次 evaluate 点掉所有 broken 卡片的 `select-button` → 工具条「生成预览」→ `H.drain` 等 `loaded>=all`；装不下的 `H.pageDown()` 再选（2702 三批 81+36+13）。修完用 HEAD 逐项复验。右键菜单/灯箱的「生成预览」在扩展没被识别的窗口会弹 `external_convert_intro`（「请先安装扩展」），**工具条按钮才可靠**。
    连带后果：`H.p2Pass` 的 capped 分支是 `ok = deep.broken === 0`，**不查 `swept >= 页项数`**，所以缩窗跑大目录会把只核验了 81–143 项的目录标成干净。跑完必须逐个核对 `L.aud[id].swept` 与 `folders[id].total`。
    计数口径：`H.parse(H.snap())` 切的是快照文本里的 `file-clickable-area` 标记，`H.grid().count()` / `querySelectorAll` 数的是活 DOM，**两者不同源、不保证一致**；判据统一用快照口径，不要互相「校正」。
17. **Chrome 整个重启后的半初始化页面会伪装成空目录**：URL 已经落到 `#/shared_space/folder/<id>`，但 `H.st()` 全 0 且 `emptyView:true`。而 `H.waitRender`（L298）与 `H.stSettled`（L125）的判据是 `st.total === 0 || st.emptyView`，**不核对台账 total**，于是有项目的目录被判 empty，`p2Pass` 紧接着写 cleanMark。恢复顺序（2026-11-11 实测跑通）：
    ① `chrome_devtools.list_pages` 确认标签没了 → `navigate_page { type:'url', url:'https://<host>/?launchApp=SYNO.Foto.AppInstance', timeout:45000 }`。**第一次读到 `#/signin/password` 先重读一次**：实测它经 `external_login` 自己回到 `#/shared_space/folder/1`（侧栏共享文件夹都在）= 会话还活着；只有重读仍停在登录表单（`#account`/`#password` 字段在）才是真过期，停机等人工。读 URL 用 `list_pages` 或 `chrome_devtools.evaluate_script`（这条通道有返回值；browser-use shim 的 `page.evaluate` 恒 null）。
    ② 会话活着也可能全 0：这时 `H.goto(id)` 反复调用没用，要 `navigate_page { type:'url', url:'https://<host>/?launchApp=SYNO.Foto.AppInstance#/shared_space/folder/<id>', timeout:60000 }` 做**整页导航**（真文档导航，不是只改 hash）。
    ③ 这一步会自动多开一个 `https://<host>/` 门户标签：`list_pages` 拿它的 `pageId` → `close_page { pageId }`，只留一个 Photos 标签，否则 boot 认领歧义。
    ④ `H.probe()` 确认渲染出卡片再跑批量。
    连接层报错（「没有可用的外部浏览器」）只进 `rep.errs`，不标 done、不提交，收尾仍 persist，游标零损失（实测 8 个目录 7435/7436/7437/7438/7440/7441/7442/7443）。
18. **前台判据是 `visibilityState`，不是「标签被选中」；被完全遮挡也算 hidden**（2026-11-11 实测，代价最大的一条）：
    - 10:20 用户切去别的网站 → `document.visibilityState='hidden'` → 之后 4 个目录全 `stalled`（`loaded 0/7`、`0/19`、`0/12`），**每目录白烧 115–180s 还挤占空间级配额**。扩展只在可见页面转换，后台提交等于白提。
    - 11:21 更隐蔽：Photos 是**选中页**、`hasFocus=true`，`visibilityState` 仍 `hidden` ⇒ Chrome 的原生窗口遮挡计算 `CalculateNativeWinOcclusion` 把被别的窗口完全盖住的窗口判成隐藏。
    - **SDK 侧无解，别再逐个试**（都实测过）：

      | 手段 | 实测结果 |
      | --- | --- |
      | `visibility.set(true)`（SDK 能力） | 只恢复**最小化**，对遮挡无效 |
      | `Page.bringToFront`（CDP） | 被 CDP allowlist 拒绝 |
      | `management` 能力 | 只开放 `getVersion` / `getWindows` / `getSessionName`，没有置前/改窗口状态 |
      | 注册表策略 `HKCU\…\Google\Chrome\CalculateNativeWinOcclusion=0` | **不生效**（重启后仍 hidden） |

    - **有效解（15:3x 实测）**：让人用命令行重启 Chrome 带 `--disable-features=CalculateNativeWinOcclusion --restore-last-session <launchApp URL>`。复测（窗口 `state=maximized`、`focused=false`，即被完全遮挡）：`visibilityState=visible, hasFocus=false`。**最小化 / 切到别的标签页仍会 hidden，所以闸要留着**：`H.visibility()` 读判据、`H.foregroundGate({waitMs})` 每 10s 探一次，等不到就 `{ok:false, reason:'tab-hidden'}` → 收尾回报，绝不提交。
    - 重启的连带坑：DSM `launchApp` 会多开一个 `https://<host>/` **门户标签**，两个同 host 标签让 `boot()` 报 ambiguous → claim + `close_page` 关掉门户标签；此后 boot 走 **adopted** 分支，`ready().ok` 现在同样是 `true`（历史上曾假报 `false`，已修，见陷阱 15）。
19. **CDP 会话整格卡死是人工停机点**：实测一个目录完成后，接下来 3 个目录连续报 `Tool command waited too long in queue`，随后 `tab.url()` / `tabs.selected()` / `tabs.new()` 全部超时，**新建浏览器会话也无效**。只能让人刷新或关掉重开那个 Photos 标签页（有弹窗先点掉），再 `H.ready()` 从游标继续；报错目录未标 done 会自动重跑。别原地重试，也别误判成登录过期。
20. **弹窗识别：全表扫「确定」按钮＝可能点下删除确认**（2026-11-12 事故，用户报「为什么刚才弹出删除界面」）：
    - 现场：gap 补跑期间页面出现「**在删除之前启用回收站** —— File Station 中的回收站可让您恢复从 Synology Photo 删除的项目…」。这是 DSM 拦下的一次删除尝试（回收站没开，删除没执行）。**取证（只读）**：用 Folder/Item 接口把整棵树重数一遍分 4 块对比审计基线 —— `shrunk=[] grew=0 errs=0`，**没有任何目录或条目丢失**；但弹窗文案里「从 Synology Photo 删除的项目」是 DSM 的通用措辞，不足以证明删的就是这个库点出来的，触发路径也无法事后取证（`L.tr` 内存日志随 kernel 回收丢了 —— 又一条例外要记：判据日志别只挂内存）。
    - 库里确实存在的两条可疑路径：① 旧 `dialogOpen`/`dismissDialog` 遍历 `document.querySelectorAll('button')` 找**第一个**「确定」并直接 `click()` —— 删除确认框的按钮正是它；② `genPreview2` 的右键失败分支 `continue` **不关残留右键菜单**，菜单第一项是「删除」，而 `selSpan3`/翻页点击带 `force:true`（跳过可操作性检查，也不做遮挡命中测试），下一次点选可能直接打在菜单项上。
    - 判据修正：**关掉但没卸载的对话框节点仍留在 DOM**，按 `button` 文本全表扫会一路误报「有弹窗」（实测连按 Escape 也"关不掉"，因为那些本来就不是开着的）；必须按节点判可见 —— `getBoundingClientRect().width > 10` + `getComputedStyle` 的 `display/visibility/opacity`，并连带检查 `ReactModal__Overlay` / `mask` 祖先（隐藏遮罩里的内容不算开着）。候选选择器集中在 `H.DIALOG_SEL`。
    - 分类集中在纯函数 `H.classifyDialog(文案)`：`danger`（删除/移除/回收站/清空/永久/格式化/注销/退出登录/卸载 + 英文同名次）优先于 `quota`（同时命中「生成预览」与「最多可以新增/每个空间最多/待处理预览任务/超过」），认不出＝`other`，空＝`none`。**危险词优先**是刻意的：一条文案同时提到两者时宁可当危险处理。
    - 行为收敛（= 弹窗护栏）：`dialogOpen()` 只对 `quota` 为真；`dismissDialog()` 只点**那个配额对话框内部**的确定（页内源码先按文案定位节点，再在节点作用域里找按钮），`danger`/`other` 连页面都不进（一次 evaluate 都不发）；`dialogGate()` 在 `pumpX2` 每批点选前拦 `danger`/`other` ⇒ `blocked:'dialog-blocking'`、`done:false`，零提交经 `submitAndDrain` 变成 `SUBMIT_BLOCKED` 暂停，绝不标完成；`genPreview2` 每次换候选前与三次候选都用尽后都 `H.dismissMenu()`（Escape 关菜单，吞错）；工具条点过但没生效且页上挂着认不出的弹窗时**不再走右键慢路**（`reason:'dialog-blocking'`）。
    - 代价：每批多一次 evaluate 往返（2–8s），只在「这一批确实有坏图要点」时才花；干净目录不付这个钱。
    - 现场遇到 `danger`：一个按钮都不要点，把文案原样回报给人，由他决定（runbooks「删除/未知弹窗挡住时」）。别自行点「确定」或「取消」—— 那两类按钮的语义正是「确认删除」。
21. **区间选择不是永远吃满：`selSpan3` 的返回值才是选中张数**（2026-11-12，补跑到「点工用工单」一带）：
    - 症状：`needDrain` 从 3 单调涨到 24（一格 +9，正好等于那格处理的目录数），24 条全是 `drain:stalled {all:3, loaded:1, bad:2, waited:48s}`。台账看着像「排空慢」，实际是**根本没提交上去**。
    - 取证（同一目录 2372，3 条全坏）：`H.selSpan3(0, 2)` 返回 `selected:1` —— 首张走 `select-button` 点上了，**Shift 区间没把 1、2 两张吃进来**。工具条提交后 150s 内逐 15s 复读 API：只有 `64217` 的 `cache_key` 换了（1793728604 → 1794495345），`64218/64219` 原封不动，页面 `bad=2 loaded=1` 一直到头。
    - **实测结论：在坏图（broken）卡片堆里，Shift 区间经常只选中首张**——区间依赖两端之间各卡片的可交互状态，坏图那几张没渲染出正常缩略图就扩不进去。别把「点了首尾两张」当成「区间里全选中了」，一切以 `selSpan3` 的返回值为准。
    - 对照实验（同一目录换个选法）：`H.clearSel()` 后逐张 `H.selTap(1)`、`H.selTap(2)` → `selCount2 = 2` → 工具条提交 → **15s 内两张 `cache_key` 都变、`bad=0 loaded=3`**。所以坏图卡片「点得动、就是区间扩不进去」，逐张补点是可用路径，成本 ~2–4s/张（比 Playwright 逐张 6.7s/张便宜，只在缺口上花）。
    - 第二条缺陷（记账口径）：旧 `pumpX2` 提交成功后按 `ix >= f0 && ix <= last` 的**候选下标区间**把条目写进 `subm`/`runDone` 并 `sent += 3`。`badNew()` 会把 `runDone` 里的 id 滤掉 ⇒ 那 2 张在同一目录的后续 attempt、后续轮次里再也不会被选中，`r.sent=3`、`done:true`、`blocked:null`，台账与「只有 1 张真换过 cache_key」彻底脱钩。修好后：`got < cand.length` 先 `H.selFill(cand, got)` 补齐（只补页面还没承认选中的下标，`select-button` 是开关，重复点会取消选中）；提交前用 `H.checkedIdx(cand)` 回读页面承认的下标，`sent`/`subm`/`runDone` 只按它计，剩下的进 `stuckIds`（`why:'unselectable'`），`r.done` 随之为 false。`checkedIdx` 探针返回非数组（shim 读不到）时退回候选全集 —— 探针故障不许造成漏提交，也不许造成虚报。
    - 交叉校验：`H.genPreview2` 的右键候选原来取 `ps` 里所有 `broken` 的下标，现在限定在真正选中的那些（`gps` 把未选中卡片的 `broken` 清掉），否则右键慢路可能对着没选中的卡片点「生成预览」。
    - 回归：`scripts/test_sel_integrity.mjs` 7 例，含 `checkedIdx` 页内源码在假 DOM 下**实跑**（窗外下标不算）、`selFill` 选满时一张都不许多点、`pumpX2` 两种漏提交路径。
22. **工具条提交其实成功了，却被判成 `gp-no-menu`：确认判据混用了两套计数口径（2026-11-13，目录 4730 / 4762 / 4796 / 4835 / 6863）**：
    - 症状：一格跑到一半 `SUBMIT_BLOCKED` 收工（只用了 280s / 565s），台账 `res2[id]={blocked:'gp-no-menu', sent:0, done:false, clean:false, stillBadWindow:4/23, elapsed:11s}`。日志形状固定：`sel 1 bad=N win=1` → `fill N/N`（选中完整性没问题，全都选上了）→ `gp {"ok":false,"reason":"no-menu"} sel=N bad=N`。
    - 取证（只读）：事后 `__headAudit(id)` → `smBad=0 xlBad=0 nock=0 ok=true`，页面 `st.bad=0 loaded=all`。**缩略图全生成了** —— 提交成功，只是判定失败。这些目录都是**第一次**被访问（缺口审计里它们全缺），所以不可能是更早批次的功劳。
    - **真正的根因（前两版修法都没打中）**：快路判据写成 `H.brokenCount() < idxs.length` —— 左边是**全页 DOM** 的坏图数，右边是**快照口径**的本批候选数，两套计数不同源。实测 6863（一次带探针的只读复现）：快照 `{all:143, bad:56}`、DOM 卡片 **187** 张、全页坏图 **139** 张（含目录封面与没选中的卡片），本批选中并提交 30 张 ⇒ 全页坏图 `139 → 109`，**正好少掉这 30 张**，提交确实成功了；但 `109 < 30` 永远不成立 ⇒ 判成没提交 ⇒ 退右键慢路 ⇒ 菜单三次打不开 ⇒ `gp-no-menu`。快照 `bad` 是渲染窗口口径、`brokenCount` 是全页 DOM 口径、`total` 是页项数口径 —— **任何判据都不许把这三者放在一起比**（这条通病在 drain 的 `loaded>=all` 与 `win>=total` 上已经踩过一次）。
    - 机制里的第二层（也是前两版只治了皮毛的原因）：**`broken` class 的消失晚于提交本身**。实测曲线（目录 6868 选 56 张，点完工具条后逐 ~800ms 复读）`13ms bad=56 → 844 56 → 1668 56 → 2492 56 → 3313 56 → **4163ms bad=0** → 4991 0`（`loaded` 之后才爬到 1→2→3）。所以「同一把尺子」还得**允许它晚一点到位**。
    - 修法演进：v1 只多等 2.6s 复读一次（合计 3.5s，仍卡在 4.2s 那条线之前，4796 就是这么漏掉的）；v2 改成轮询预算（`H.GEN_CONFIRM_MS` 6000ms ÷ `H.GEN_POLL_MS` 1500ms ＝ 最多 4 次复读）但**仍拿全页坏图数比候选数**，4835 照样 `gp-no-menu`；v3（现在这份）把尺子换成 `H.selBroken()` —— 一次遍历只数「**当前选中的卡片**里还剩几张坏图」，点前点后同源可比，判据集中到纯函数 `H.genConfirmed(prev, cur)`：① 选中仍坏的张数**降了**；② 连续两次都是「选中 > 0 且一张都不坏」（快照口径滞后时页面才是新证据）；③ 没有 `prev`（只读到一次）一律不确认。`checked === 0`（选中丢了/压根没选中）**永远不确认** —— 0/0 是没选中时的天然状态，不是提交成功的证据；探针读不到或给出 `checkedBroken > checked` 这种自相矛盾的数 ⇒ 返回 `null`，同样不确认。确认预算用尽后先 `dialogOpen()` 看一眼（配额拒绝也可能晚一拍出现，那一刻整批是被驳回的，绝不许再拿右键重提），再退回右键慢路 —— 没证据时宁可走慢路，绝不空口算成功。
    - 为什么不能改成「点过就算成功」：`genToolbar` 只保证按钮存在并点了，配额整批驳回时它同样返回 `clicked`（弹窗要晚一拍才出现）。判据必须仍然看页面证据，只是要**看对的那把尺子、并允许它晚一点到位**。
    - 代价与收益：每次确认多 1 趟 `selBroken` 往返（2–8s），换来的是本批真提交时不再退右键（右键单张 5–7s × 3 个候选）——实测这种误判会把整格变成 `SUBMIT_BLOCKED`（280s 白烧 + 目录留欠账）。
    - 回归：`scripts/test_toolbar_gen.mjs` 19 例 —— 6863 的形状（全页 139→109 但选中 30→0 ⇒ 判成功且一次都不读全页坏图）、复读到下降/复读到 0/基线即 0（快照滞后）、`checked=0` 与 `null` 探针绝不确认、预算用尽退右键、按钮不多花往返、配额弹窗两条路，外加 `selBroken` 页内源码在假 DOM 下**实跑**（只数选中卡片、结构读歪返回 null）。

23. **一次区间点空就判「整窗点不动」＝批量假阳性 stuck（2026-11-13，目录 6863）**：
    - 症状：`pumpX2('6863', 420000)` 只花 **7.5s** 就返回 `{sent:0, batches:1, blocked:'sel-fail', stillBadWindow:109}`，`L.stuckIds` 当场从 139 涨到 248 —— 多出来的 **109 条**正是那一窗的全部坏图，`why:'unselectable'`。
    - 取证（紧接着手工只读复现，同一目录同一次导航）：`H.selTap(1)` → `true`、`H.selCount2()` → `1`、`H.checkedIdx([1])` → `[1]`、`H.selBroken()` → `{checked:1, checkedBroken:1}`。**卡片完全点得动**。差别只在时机：那一刻该目录正在大批转换，两次读数之间 `bad` 从 **197 掉到 66**（`loaded` 3→78→…），卡片 DOM 一直在重挂，锚点那一张正好在被换掉，`selSpan3` 这一次自然点空。
    - 根因：旧代码 `got < 1` 分支直接 `bi.forEach(...)` 把**整窗坏图下标**写进 `stuckIds` 并 `blocked:'sel-fail'`。`bi` 是「这一窗有几张坏图」，跟「每一张点不点得动」毫无关系 —— 一次点空只证明「这一趟没点上」，不证明任何一张卡片点不动。报告里的「无法选中条目」因此会凭空多出上百条假阳性（技能手册明令禁止的那类）。
    - 修法（已落地，回归 `test_sel_integrity.mjs` 10 例）：`got < 1` 先 `H.sleep(1600)` 等重挂落定再**重试一次** `selSpan3`（记 `sel-retry` 日志）；仍为 0 就交给 `H.selFill(cand, 0)` **逐张定论**（每张都真的点过、并用 `checkedIdx` 回读页面承认的选中态）；只有逐张试过页面仍不承认选中时，才把**本批候选 `cand`**（不是整窗 `bi`）记进 `stuckIds`。判据一句话：**stuck 的最低门槛是「这一张逐张试过还不认」，不是「这一批一次没点上」。**
    - 代价：只在点空这一支多 ~2–8s（重试 + 逐张），换来的是报告里的 stuck 列表重新可信；不修的代价是每次撞上一大批转换就污染一次台账。
    - 顺带记一笔（同一目录的只读观察）：6863 的 `needDrain` 欠账（`sent:324 / total:332`）在什么都没提交的情况下自己从 197 坏图降到 66 —— 说明扩展仍在按提交顺序转换，`H.selBroken()` 这类瞬时读数**必须等它落定再判**（与陷阱 22 同源：别拿一次采样当结论）。
24. **`H.selBroken()` 的 `checkedBroken` 可能为 0 而 `brokenCount` 还有几十张**（同一时刻实测：`{checked:1, checkedBroken:0}` / 全页 66）：不是探针坏了，是**选中的那一张已经不再是坏图**（刚转换完）而其它没选中的还坏着。这正是确认要用「选中口径」的原因，也是 `checked===0` 时绝不能确认的原因 —— 全页坏图数与选中集合是两件事。
25. **`broken` 可以是转换完成前的陈旧读数：页面说坏，逐项 HEAD 说两档都在（2026-11-13，目录 4902）**
    - 症状：补跑游标（根 2752）每格都在 4902 返回 `SUBMIT_BLOCKED`，`res2={sent:0, batches:1, blocked:'gp-no-menu', clean:false, stillBadWindow:1, win:1, total:1}`，日志 `sel 1 bad=1 win=1 → gp {"ok":false,"reason":"no-menu"}`；16 个缺口根全排在它后面，一格 24s 就收工。
    - 取证（全部只读）：① 基线审计 `recheck-2025-20261112.json` 里 4902 = `{total:1, smBad:["82859"], xlBad:[], nock:0}` —— **确实缺过**，不是新上传；② 事后 `__headAudit('4902')` = `{n:1, nock:0, smBad:[], xlBad:[], other:[], errs:[], ok:true}`；③ 直接探卡片自己那个 `src`：`HEAD …/Thumbnail/get?id=82859&cache_key="82859_1794503374"…&size="sm"` 实测 **200**，卡片 `broken:false`、`naturalWidth:240`，`H.st()` 变 `{all:1, loaded:1, bad:0}`；④ 台账 `subm` 里没有 82859、`res2` 也没有 `headAudit` 记录 —— 生效的是**更早那批提交**（转换队列排在后面），而不是这一格的点击。
    - 根因：卡片的 `broken` class 由「图片请求失败/超时」挂上，而请求只在卡片挂载时发一次。早前批次提交后转换还没完成，这一格重新进入时读到的就是那次**已经失败的旧状态**（旧 `cache_key` 的请求结果），于是 DOM 一直 `bad=1`，而服务端两档预览其实都已经生成好了。DOM 与 HEAD 不同源，DOM 又只反映「这次页面渲染成功没有」。
    - 修法（已落地，回归 `test_head_clean.mjs` 21 例）：`H.submitAndDrain` 的「零提交且不干净」这一支在返回 `SUBMIT_BLOCKED` 之前跑一次 `H.headAudit(id)`（API 分页取全部条目 + 页内逐项 HEAD 两档，**全目录结论**）：`ok`（`n>0` 且 `nock/smBad/xlBad/other/errs` 全空）才放行，并 `res2[id].headClean=true` + `L.headAudit[id]` 留证据 + 销掉 `needDrain` + `vDone[id].via='head-clean'`。不 ok（仍缺 / `nock>0` 测不了 / `n===0` 目录封面坏图 / 探针抛错）照旧拦。`blocked==='dialog-blocking'` 不跑逃生（人工停机点），`sent>0` 与页面已 `clean` 的路径也不跑（别给正常目录加审计往返）。
    - **追记（同一天，目录 4845）：拦下来也要说得出为什么拦。** 游标推进到 4845 时又报 `SUBMIT_BLOCKED`（`res2={sent:0, batches:1, blocked:'gp-no-menu', stillBadWindow:20, win:20, clean:false}`，**没有** `headClean`），而几分钟之后只读复测是 `headAudit={n:20, sm:[], xl:[], other:[], errs:[], nock:0, ok:true}` + `st={all:20, bad:0, loaded:20}` —— 逃生当时要么没跑、要么没通过，台账里却没有痕迹，「HEAD 当时真缺数（转换还没排完）」「桥返回非 JSON / 接口挂了」「kernel 里还是旧库」三种解释分不开。现在的判据：审计跑了而没放行 ⇒ `res2[id].headDecline = {at, why, …}`，`why` 三类 —— `head-not-green`（带 `n/smBad/xlBad/other/errs/nock` **计数**，不存 id 清单，免得台账再涨一截）、`probe-<err>`（接口自己失败，如 `HEAD_NO_RESULT` / `ITEMS_API` / `PAGE_CAP`）、`probe-throw`（带报错原文，能区分 803 掉登录与桥超时）；同时落一次 `head-decline-<id>` 的 persist 标记。**语义一点没变**：仍 `SUBMIT_BLOCKED`、仍不销 `needDrain`、仍不标 done —— 加的只是证据。4845 属于「转换落定后自愈」：下一格 DOM 自己 `bad=0`，走 `clean` 那支正常完成，所以它的记录停在旧形状（`headDecline` 是这之后才有的字段）。
    - 自查口径：`grep '"headDecline"' <台账>` 看最近被拦的目录 —— `head-not-green` 是真缺数（等排空 / 按缺口修），`probe-*` 是测不了（先修桥/登录态，别把「测不了」当成「没修好」），两者都没有又没 `headClean` ⇒ 那次拦截出自没装逃生的旧库，补跑一次 `__headAudit` 再决定要不要重跑这一目录。
    - 原语归属：审计实现搬进库（`H.headAudit`），`scripts/head_audit.mjs` 的 `globalThis.__headAudit` 只委托 —— 引擎的逃生判据和全树复查共用同一份分页/去重/URL/并发判据，两处各写一遍必然走偏。
    - 代价：只在被拦的目录多一趟审计（小目录 1–3s，332 项那种 ~5s）；不修的代价是整条游标永久卡死，每格白烧 24s 且进度为 0。

26. **「提交被拦（`gp-no-menu`、`subm` 空）之后，目录自己变干净」不等于任何一次动作生成了预览 —— 两条省事的路已被实测否掉（2026-11-13）**
    - 观测（4848）：17:55:13 逃生的逐项 HEAD 报 `n=33 smBad=21`（`res2={sent:0, batches:1, blocked:'gp-no-menu'}`、`subm['4848']` 为空、`totSent` 没涨），17:57:02 同目录 HEAD 四零，卡片 `src` 的 `cache_key` 时间戳是 `…_1794506132`（= 17:55:32，正是被拦后 19s），`st` 从 `bad:33` 变 `{all:33, loaded:33, bad:0}`。**生成确实发生了，而台账里没有我们的任何提交记录 —— 归因未定，别拿它当「不用提交也会好」的结论。**
    - 已否掉的两种省事解释（都是现场只读实验，非推断）：
      ① **「HEAD 请求本身触发生成」**：目录 4198（4 项，基线全缺）只对第 1 项发一次 `sm` HEAD（404），100s 后复测该仍是 404，且从未经请求的第 2 项同样 404，`cache_key` 两处都还是旧值（`78077_1793734485`）。⇒ HEAD 不生成。
      ② **「打开目录页面就会按需生成」**：目录 4196（6 项，全缺，从未访问）`H.goto` 后原地停 138s，`st` 三次读数都是 `{all:6, bad:6, loaded:0, nosrc:6}`，结束时 HEAD 仍 `6/6` 缺；同批未访问的对照目录 4195 也仍 `9/9` 缺。⇒ 浏览不生成（注意这批卡片是 `nosrc`：元数据没准备好时页面连请求都不发，与 4848 那种「有 src 但请求失败标坏」不是同一种状态）。
    - 该怎么用这条：**判「完成」永远以逐项 HEAD 为准，别以「它自己好了」为准，也别反过来据此取消提交流程**。遇到 `headDecline.why==='head-not-green'` 的目录，先按下一格的自然重试走（实测会自愈），只有复查仍报缺才当「真没修好」处理。

27. **`gp{ok:false,reason:'no-cand'}` 是「这一刻页面没认出一张选中」的瞬时读数，不是「这批提交不出去」——当场硬拦会造出假「仍坏」（2026-11-13，目录 6867）**
    - 症状：`sel 1 bad=10 win=1 → fill 1/10 → gp {"ok":false,"reason":"no-cand"}`。`no-cand` 出自 `H.genPreview2` 的第一行 `if (!idxs.length) return {ok:false, reason:'no-cand'}` —— 递给它的候选（`H.checkedIdx` 读回的「页面承认选中」的下标）为空。旧代码在这里与 `no-menu` 同等处置：`clearSel()` + `blocked='gp-no-cand'` + `windowDone=true` 直接跳出整窗。
    - 为什么它是瞬时的：`select-button` 的选中集合会被**上一次提交清空**（陷阱见 SKILL 的 `selection-cleared`），DOM 在转换批次落地时还会整体重挂（实测 6863 两次读数间坏图 197→66）。`pumpX2` 的 `selFill` 刚点完 `fill 1/10`，下一步 `checkedIdx` 再读就可能是 0 —— 这不代表卡片点不动。
    - 代价：6867 因此**一次都没提交**却拿到 `sent:0 + SUBMIT_BLOCKED`，被 `p2Pass` 的 strike 打到第六次写成 `p2.done=2`「六次仍坏」。**这条标记是假的**：它记录的是「引擎放弃了」，不是「扩展修不好」。793 张 sm 缺数始终没被真正提交过一次，游标却再也想不起要回去修它。
    - 修法（已落地，回归 `test_sel_integrity.mjs` 12 例）：`no-cand` 单独一支 —— `clearSel()` + `H.sleep(1200)` + **重拍快照**在同一窗口重试，最多 2 次（`noCand < 2`），且必须还在预算内（`Date.now()-t0 < budgetMs - 25000`）；成功一次就把 `noCand` 归零。真耗尽才如实记 `blocked:'gp-no-cand'`：**不标 done、不造 stuck**（判 stuck 的门槛仍是「逐张试过」，见陷阱 23）。
    - 自查口径：`res2[id].blocked==='gp-no-cand'` 且 `sent===0` ⇒ 别当成「这批点不动」，先看 `L.tr` 里有没有 `no-cand retry` 行；没有 retry 行说明跑的是旧库。修复轮（`H.repairPass`）会照逐项 HEAD 的缺口继续推，`p2.done=2` 由它清掉。

28. **修复轮别拿 DOM 二轮当判据：一格 433s 只提交 124 张，还把排队中的目录判成「六次仍坏」（2026-11-13，6867 / 6291 / 6298）**
    - 现场：照全树复查的缺失清单修 9 支大目录，用 `H.p2Pass({ids})`。一格 433s 的回报是 `sent=124 / deep=11 / stillBad` 若干，其中 6867 被打满 strike 写 `p2.done=2`。有效速率 0.29 张/秒 —— 不到转换硬下限（~0.5 张/秒）的六成。
    - 为什么慢且判错：`p2Pass` 的「干净/仍坏」结论来自 DOM（安定闸门 `H.stSettled` + 大目录的 `H.audit` 全窗滚动）。而 `broken` 是**瞬时**状态：提交出去、还在扩展队列里排的条目同样显示坏（陷阱 25 的另一面）。于是每格对每支大目录先花十几秒滚动扫一遍、判「仍坏」、`retry++`，**扫出来的东西对判定毫无帮助**，还把排队误判成失败。
    - 修法（已落地，回归 `test_repair_pass.mjs` 18 例）：`H.repairPass({ids, deadline, pumpMs, headReserve, tag})` —— 每目录只做「`pumpX2` 提交一轮 + `H.headAudit` 整目录真值」，判定完全离开 DOM：
      ① HEAD 四零 ⇒ `p2.done=1` + 销 `needDrain` + `retry=0`；`n===0`（纯容器）判 empty 同样登记；
      ② 仍缺 ⇒ **不 strike、不写 2**，只在 `L.repairStat[id]` 推进 `tries` 与 `smBad/xlBad`，并把「这一格少了几张」记成 `resolved`（唯一可信的推进量），欠账留在 `needDrain`；顺手 `delete` 掉旧的 `p2.done===2`（假死标记留着就再没人修）；
      ③ `headAudit` 报错或**压根没回话**（`NO_RESULT`）⇒ 立即收尾 `paused:'head-err'` 并回报 `left` —— 「测不了」绝不当「已修好」，也不继续跑后面的目录；
      ④ 进门前过前台闸（`waitMs:0`，hidden 就 `paused:'tab-hidden'`，一张都不提交）；要 pump 的目录预算不够「提交一轮 + HEAD」（`room<pumpMs`）就 `paused:'budget'`，绝不开着脏目录越线。**headOnly 目录不受 pumpMs 预算闸**（2026-11-14 修复）：闸 `if (room < (headOnly ? 0 : pumpMs))` 移到 headOnly 判定之后——headOnly 不 pump，只需 `room>=0`（HEAD 预留排得下）即放行，短 deadline 纯 HEAD 复验/登记不再误停 `budget`/`seen:0`（实测 B 登记格曾被迫改用 `deadline+200s`）；`room<0` 才收尾。
      ⑤ **needDrain 护栏（2026-11-14）**：整目录已提交（跨轮累计、落盘的 `L.subm[id]` 条目数 ≥ `needDrain[id].total`）只等转换 ⇒ 只 `headAudit` 复验、不再空跑 `pumpX2`（`rep.headOnly` 计数）；部分提交（subm < total）/无提交记录仍照常 pump，绝不漏修。根因：旧版只跳 `p2.done===1`、不跳 needDrain，队首一堆「已提交等转换」的目录每格空跑 pump（窗口已无 broken 卡片）烧光预算，挡住后面从没提交的目录（实测 2025 队列 6 支已提交压住 120 支未提交）。
    - **前台闸必须「每个目录前」过一次，不是每格一次**（2026-11-13 同轮实测）：一格要跑 6 分钟，进门那次判定管不到中途。5007 提交 100 张后 `drain stalled loaded:0 all:100 bad:100` 整整 48s 一张都没转 —— 窗口在跑批中途被别的窗口盖住了。扩展停转时继续提交只会把 120 条空间配额占满、下一批整批驳回（`gp {"ok":false,"dialog":true}`）。现在循环体每开一支新目录前先 `H.foregroundGate({waitMs:0})`，被遮挡就 `paused:'tab-hidden'` 收尾并回报 `left`。
    - 905 项那种目录 HEAD 约 20s，比一次 DOM 深度扫更快也更准。**p2Pass 仍用于「没有 HEAD 清单的第一遍清扫」**；有清单就照 repairPass 走。

29. **开着的配额弹窗会被「零宽门户外壳」滤掉：`visibleDialog` 报 none、`dismissDialog` 不关、`dialogGate` 放行（2026-11-13 实测）**
    - 现场：截屏明明挂着「在共享空间中选择较少的项目 / 您每个空间最多可以新增120个项目以生成预览。请选择较少的项目并重试。」，`H.visibleDialog()` 却回 `{kind:'none',texts:[]}`。逐层复算页内判据，找到滤掉它的那一层：`ReactModalPortal synofoto-modal-with-mask` —— **宽 0**、高 897、`display:block`、`overflow:visible`。旧 `ancHidden` 的规则是「类名含 mask/overlay 且 rect 小 ⇒ 隐藏掩码」，于是把**开着的**弹窗当残留滤掉。
    - 两种形状必须分清（都是实测 computed style，假 DOM 回归钉住）：开着的配额弹窗 = content(static,520×160) → overlay(**fixed**,1920×897) → 零宽门户；零宽门户裁剪不到 fixed 的 overlay，弹窗其实开着。关着没卸载的菜单 = content(absolute,120×176 **仍有尺寸**) → overlay(**static,0×0**)；这个 0×0 的**直接 overlay** 才真能藏住内容 —— 它若被报出来，文案「个人信息设置说明关于注销」会判 danger，拦停一切提交。
    - 修法（已落地，回归 `test_dialog_guard.mjs` 21 例，新增 4 例用假 DOM 实跑页内判据）：零尺寸祖先只在两种情况下算隐藏 —— 它是内容的**直接 overlay**，或内容一路到它都**没有 `position:fixed` 逃逸**；`display:none` / `visibility:hidden` / `opacity:0` 的祖先照旧一律算隐藏。
    - 代价与自查：漏判期间撞配额的整批驳回看不见弹窗，`pumpX2` 会把它记成别的 blocked；**截屏与 `visibleDialog` 不一致时先逐层 dump 祖先的 rect/position/overflow**，别信「弹窗已关」的口头回报 —— 本轮用户两次说已关，DOM 里它仍开着（overlay fixed 全屏、opacity 1），最后由修好的 `H.dismissDialog()`（只点 quota 弹窗内部的确定）关掉。判弹窗开闭以 DOM 的 computed style 为准。

30. **大目录尾部坏图「永远修不到」①：hash 导航复用卡死的虚拟列表（2026-11-14 实测 6867/6291/6854）**
    - 现场：905 项目录 6867，HEAD 逐项证明缺 497 张 `sm`，但 `pumpX2` 每轮 `sent:0`、`windowsSeen:1`、`win:100`、首窗 100 张全 `bad=0`。逐层 dump 虚拟列表：`list-root` 高度钉在 **1508px**、`scrollHeight` 不增长、`scrollTop` 写到 717（=1508−791）就被夹回。PageDown / 写 `scrollTop` / `wheel` / `scrollIntoView` / `resize` 全都加载不出尾部 —— 缺失的 497 张全在窗外，DOM 里根本不存在。
    - 根因（同日二次修正，真根因见陷阱 34）：`H.goto` 走 `tab.goto(base#/folder/id)` 是 **hash 导航，不重载文档**，SPA 复用已挂载的旧目录视图；但改成整页 reload 后列表**也只初始化首屏 ~100 项**，此后能不能继续分页**取决于预览尺寸**：`small` 钉死（`sh` 恒 1508、`scrollTop` 被夹回），`medium` 才能逐窗加载。所以「reload 也救不回」的真正原因不是 reload 无效，而是**当时尺寸是 small** —— 旧引擎在 `tot>120 && win<120` 时主动调 `H.sizeSmall()`，自己把列表钉死。（曾怀疑「开着的工具条菜单让列表暂停初始化」，2026-11-14 只读诊断推翻：那些「可见 overlay」其实是**关着没卸载的工具条门户**，不是开着的菜单。）
    - 修法（已落地，回归 `test_goto_reload.mjs` 3 例钉调用序列）：`H.goto` 先 **Escape×2** 收掉多层菜单 → `__tab.reload()` **整页重载** → 再补一次 Escape。**注意区分两种状态**：对**已卡死**的虚拟列表 reload alone 不够（实测 reload 后仍 `{n:100, sh:1508, st:717}`）；但 reload 生效、列表重新分页后（`sh` 明显大于 1508）**程序化滚动就能逐窗加载尾部**（陷阱 33，实测 6867 `scrollTop` 一写即动）。排序重建（陷阱 32，`H.unstickList`，`pumpX2` 在 stuck-window 时自动调）在卡死态下只是 growth-gated best-effort、实测不可靠；覆盖闸（陷阱 31）保证救不回时不假报 done。
    - 自查：`L.tr` 里 `H.goto` 之后仍 `windowsSeen:1 / win:100` 且没有 `unstick` 行 ⇒ kernel 里还是旧库，重装库再跑。手工兜底走 `chrome_devtools.navigate_page` 整页导航（见 runbooks「失败恢复」），或手工把「排序方式」切成降序重建列表（陷阱 32）。

31. **大目录尾部坏图「永远修不到」②：覆盖不足却报 clean/done（2026-11-14，与陷阱 30 叠加）**
    - 现场：同上 6867，首窗推不动（`key(p2)===key(ps)`）且 `badOf(p2).length===0`，旧 `pumpX2` 在此 `break` 且 `blocked=null` ⇒ `rec({done:true, clean:(sent===0&&fin===0)})` 把 905 项目录判成 `clean:true/done:true`、`sent:0`。`repairPass` 以 HEAD 为地面真值不会被这个假 `done` 污染，但每轮 `sent:0` 零推进，连续 5 轮缺口纹丝不动。
    - 根因：「推不动 + 首窗无坏图」被当成「整目录扫完了」，而它其实只覆盖了首 100 张（`tot=905 > win=100`）。覆盖不足与「真的干净」是两回事。
    - 修法（已落地，回归 `test_pump_coverage.mjs` 3 例）：加**覆盖闸** —— 只有「整目录就在这一窗」(`tot <= ps.length`) 或「已翻过多窗扫到尾部」(`w > 1`) 才允许 break 报干净；否则如实记 `blocked:'stuck-window'`，交上层/HEAD 定论，**绝不标 done**。三例分别钉：905/win100/首窗卡死 ⇒ `stuck-window` 不 done；200/win100/两窗 ⇒ 扫到尾部正常 done；50/win100 ⇒ 一窗装得下正常 clean。**（2026-11-20 收窄：`w > 1` 这半条已删，改成跨窗去重 `seen >= tot`（差数能被子目录解释掉也算满），见陷阱 39 —— 列表一次只装 100 条时「翻过几窗」恒真，27242 翻了 4 窗仍只 swept 100。）**
    - 代价与自查：`stuck-window` 不是失败结论，是「这一窗没覆盖全」的如实回报；**先分清是卡死态还是已重新初始化**（`H.listProbe().sh` 钉在 1508 = 卡死态，此时排序重建实测不可靠；`sh` 已增长则程序化滚动可用，见陷阱 33）。查 `L.tr` 有 `unstick {ok:false}` 行说明新库已装、探针已试但没增长；卡死态下按 HEAD 定论收尾，别原地循环。

32. **大目录尾部坏图「永远修不到」③：「排序方式 → 降序」重建只是 best-effort，卡死态下实测不可靠（2026-11-14 实测 6867；列表已重新初始化时改用程序化滚动，见陷阱 33）**
    - 现场：陷阱 30 的 `H.goto` 已含整页 reload，但 6867 reload 后列表**仍卡死** `{n:100, sh:1508, st:717}`，PageDown / 写 `scrollTop` / wheel 全都加载不出尾部 ⇒ 「reload 就能修好卡死列表」被实测推翻。**真因见陷阱 34：当时预览尺寸是 small**（引擎自己调的），切 medium 当场解钉，不需要排序重建。
    - 实测不可靠（先复核再修）：一次只读诊断曾观察到开 `button[aria-label="排序方式"]` → 点「降序」后列表增长 `{n:100,sh:1508} → {n:143,sh:4010} → {n:231,sh:6512}`，但**随后的 live `repairPass` 在 6867 上 `unstick {ok:false,grew:false}`，5 次只读复测（升↔降切换 / fresh-reload+降序 / 结构 dump / 改 wrapper 高度）都救不回**：虚拟列表**内部 item model 钉死 100**（`st.total=905` 但 wrapper 高度恒 1508px、无 spinner、视口 1920×953），改 wrapper 高度反而把 n 打成 1。⇒ 那次增长**不可复现**，排序重建**不是可靠机制**，别把它当成已修好的解药。（清理现场时「清掉内联高度 + scrollTop=0 + dispatch scroll」曾意外得到 `{n:143,sh:4010}` 的部分增长，机理未明，**不作为已验证的修法**。）
    - best-effort 探针（已落地，growth/identity-gated + **方向感知**，回归 `test_unstick_list.mjs` 16 例钉的是「增长**或换窗**才放行」「已降序必须点升序」的逻辑、不是 live 有效性；2026-11-20 起 `ok = grew || changed`，见陷阱 39）：`H.unstickList(opts)` 开排序菜单 → `H.sortDir()` 读当前方向 → 点**相反**那一项（`want = dir==='desc' ? 'asc' : 'desc'`；读不出 null/抛错退回点降序）+ 等重建，以 `scrollHeight`/卡片数是否增长（`grew`）**或窗口首尾卡片 id 是否换了**（`changed`）判 `{ok, grew, changed, before, after, clicked, dir, want}`；探针/点击抛错或两者都没发生一律 `ok:false`（吞错收尾，绝不假报成功，**「点过了」不算成功**）。`pumpX2` 在覆盖闸判定首窗卡死且 `tot>ps.length` 时**自动调一次**（`unstuck` 标志防重复）：`ok` 且新窗口 `key` 变了 ⇒ 重读 `ps` 继续提交；否则才记 `stuck-window`。**真正的安全网是覆盖闸（陷阱 31），不是这个探针** —— 探针救不回时如实 `stuck-window`、交 HEAD 定论，绝不假 done。`probe/openSort/readDir/clickDesc/clickAsc/sleep` 可注入便于测试。
    - 自查与现状：**卡死态**（`sh` 钉死 1508）下大目录 `unstick {ok:false,grew:false}` 是常态，按 `stuck-window` 交 HEAD 定论、别原地循环；偶发 `unstick {ok:true,grew:true}` 才 `windowsSeen>1`。`H.goto` 的 reload 仍保留（收菜单 + 重初始化半初始化 SPA）。**「尾部无可靠页内可达手段」这个结论已被同日后续实测推翻**：同一支 6867 在 reload 生效、列表重新分页后，程序化写 `scrollTop` 就能逐窗加载并提交（陷阱 33）。先前失败的那一轮是在卡死态下测的，把「那一态推不动」当成了普遍规律 —— 教训：下结论前先 `H.listProbe()` 看 `sh` 属于哪一态。

33. **程序化滚动可用（推翻陷阱 30/32 的「一律推不动」）：判据是列表处于哪一态；缺口可能在中段，必须逐窗扫（2026-11-14 实测 6867，只读诊断 + 实提交）**
    - 现场：6867（905 项、HEAD 缺 341）`H.goto` 后 `H.listProbe()` = `{n:143, sh:4010, st:0}` —— **不是**卡死态的 1508。写 `.synofoto-list-scroll.scrollTop = scrollHeight` 后 `st 0→3227`、`n 143→231`、`sh 4010→6512`，**42 张坏图当场进窗**（class 陆续挂上到 80）；`H.pageDown()` ×2 再推到 `st 4597 / sh 9014`；一路滚到底 `sh 11585`。
    - 合成 `wheel` 事件**不推进**（`st` 不变），但 `scrollTop` 写入与 `PageDown` 都有效 ⇒ 别用「wheel 无效」推断「滚动无效」。
    - **最尾部可能全好、缺口在中段**：滚到底那一窗 `{all:135, bad:0, loaded:135}`，而中段窗口有几十张坏图。所以「一口气拖到底」既选不到中段坏图，还会让 `pumpX2` 在底部空窗记 `stuck-window`；正确做法是**逐窗扫**（回顶部 → `pumpX2` 自己 `pageDown` 逐窗提交，或按 `clientHeight` 步进写 `scrollTop`）。
    - 实提交验证：回顶部后 `H.pumpX2('6867', 210000, {atReady:true})` → `windowsSeen:5 / win:231 / sent:110 / batches:7 / quota:5 / drained:3 / blocked:'budget'`，`totSent +110`。**此时真正的瓶颈是空间配额 120 待处理 + 约 0.4 张/秒的消化速率，不是「尾部够不到」**。
    - 配方（可跑，见 runbooks「程序化滚动逐窗扫」）：**先确认预览尺寸是 medium**（small 会让新鲜初始化的列表钉死，陷阱 34）→ `H.goto(id)` → `H.listProbe()` 判态（`sh≈1508` 才是卡死态）→ 非卡死态直接 `H.pumpX2(id, ms, {atReady:true})` 逐窗扫；要手动定位某一段就写 `scrollTop` 再 `H.sleep(3000)` 等 broken class 挂上，然后 `pumpX2{atReady}`（`atReady` 不导航、保留滚动位置）。
    - 教训（先复核再修）：陷阱 30/32 的失败结论是在**卡死态**下测的，被当成了普遍规律，一度把「人工滚动」当成唯一出路并让用户动手。**下「页内不可达」结论前必须先 `listProbe()` 分清状态**，并在同一支目录上复测，别拿别的目录/别的态的失败外推。

34. **大目录尾部坏图「永远修不到」④（6867 那一支的根因；口径已于 2026-11-20 收窄，见陷阱 39）：预览尺寸 small 把「新鲜初始化」的虚拟列表钉死，medium 才能分页（2026-11-14 实测 6867，只读诊断零提交，同日两次独立复现）**
    - 对照实验（同一支 6867 / 905 项、同一页、不提交），`H.listProbe()` 逐步读数：
      small 且列表**已分页** `{n:135, sh:11585, st:10802}`（正常，写 `scrollTop` 还能到底）→ small + `H.goto`（含整页 reload）`{n:100, sh:1508, st:0}`（**钉死态复现**）→ 钉死态写 `scrollTop = scrollHeight` `{n:100, sh:1508, st:725}`（被夹回，725 = 1508−783，`sh` 不增长）→ 钉死态直接切 medium（不重载）`{n:117, sh:4748, st:725}`（**当场解钉**）→ medium + `H.goto` `{n:81, sh:2526, st:0}`（同样只初始化首屏）→ medium 写 `scrollTop = scrollHeight` `{n:135, sh:6970, st:1743}`（**分页加载、尾部可达**）。
    - 结论（**只适用于 6867 这一支**）：**reload 后列表只初始化首 ~100 项**（`sh` ≈ 100 × 单卡节距），这一支此后能否继续分页取决于尺寸 —— `small` 夹死、`medium` 可逐窗加载。陷阱 30/32 的「hash 导航 / reload 也救不回」只说对了一半：reload 确实重初始化了，但**当时尺寸是 small**，所以看起来救不回。**装载上限本身与尺寸无关**（103–109 项的目录两种尺寸都只装 100 条），别把本条外推成「所有大目录钉死都是尺寸造成的」，见陷阱 39。
    - **反例必须记住**：在**已分页**的列表上切 small **不会**钉死（`{n:135, sh:11585}` 仍能滚到底）。第一次 A/B 就是在已分页态切尺寸，据此得出「small 也能滚 ⇒ 尺寸无关」的错误结论；钉死只在**新鲜初始化 + small**时出现。判态要连「是不是刚 goto/reload 过」一起看，别只看当前 `sh`。
    - 自伤路径（已修，回归 `test_size_trap.mjs` 9 例）：旧 `pumpX2` 与 `H.audit` 在 `tot>120 && win<120`（正是需要逐窗扫的大目录）时主动 `await H.sizeSmall()` ⇒ 自己把列表钉死 ⇒ `pageDown` 推不动 ⇒ 覆盖闸记 `stuck-window`、每轮 `sent:0`。现在两处都改 `await H.sizeMedium()`；`pumpX2` 在「推不动 + 覆盖不足」时**先切一次 medium 再翻一次页**（`resized` 标志防重复，`L.tr` 留 `size-medium {win,changed}` 行）：切尺寸本身不改当前窗口首尾卡片，**推进发生在下一次滚动**，所以必须再 `pageDown` 一次才判解钉成功；成功就继续逐窗扫，失败才退回排序重建（陷阱 32）/`stuck-window`。
    - 尺寸菜单的 DOM 关闭后会残留：`.synofoto-thumbnail-size-option-selected` 在按过 Escape 之后仍查得到，**不能拿它判「菜单开着」**（与陷阱 30 那条「关着没卸载的工具条门户」同源）。
    - 人工配方：要扫大目录尾部，先把预览尺寸切成 **medium**（`aria-label="更改预览大小"` → `medium thumbnail size`），再 `H.goto(id)` / 写 `scrollTop` 逐窗扫；`small` 只适合一屏装得下的目录。**「进目录先调小预览尺寸」这条旧口径对大目录是有害的**，已按本条限定。
    - **口径收窄（2026-11-20 实测 27242 / 27235 / 28507，只读复现零提交）**：切 medium **不是万能解钉**。103–109 项的目录在 **small 与 medium 下都只装载 100 条**（medium `sh 2456`、`scrollTop` 夹在 1673；small `sh 1438`、夹在 655），尾部那几条永远进不了视野。真正管用的杠杆是**排序方向**：降序把装载窗口换成另一头（陷阱 39）。
    - **被台账否掉的旧归因**：「引擎只在 `total>120` 时才抬 medium，所以 82–120 项的目录被钉死」**不成立** —— 2023 那一轮 19 支 `window-cap` 目录里 **10 支 `total>120`**（入口尺寸闸本来就为它们抬了 medium），照样卡在 100 条；强制 `H.sizeMedium()` 的第 12、13 格 sent 202 / 0，turnaround 也不是尺寸带来的。

35. **大目录尾部坏图「永远修不到」⑤：`PageDown` 只在焦点恰好落在滚动容器里时才推进，`goto` 之后再切尺寸就静默失效（2026-11-15 实测 6863，只读 A/B 零提交）**
    - 陷阱 34 修完尺寸后，`repairPass` 仍有 6 支目录（6863/6298/5007/6854/6857/6291）`sent:0`、`tr` 签名完全一致：`size-medium {"win":81,"changed":false}` → `unstick {"ok":false,"grew":false}` → `stuck-window`。尺寸已经是 medium，所以**不是尺寸问题**。
    - 对照实验（同一支 6863 / 332 项、同一页、不提交），`H.listProbe()` 逐步读数：
      **A 组** `sizeMedium` → `goto` → `pageDown`：`{n:81, sh:2526, st:0}` → `{n:117, sh:6970, st:685}`（**能推进**）。
      **B 组** `goto` → `sizeMedium` → `pageDown`：`{n:81, sh:2526, st:0}` → `{n:81, sh:2526, st:0}` → `{n:81, sh:2526, st:0}`（**三次探针完全相同，一步都不动**）；紧接着写 `.synofoto-list-scroll.scrollTop += 1500` ⇒ `{n:135, sh:6970, st:1500}`（**分页加载**）；再按 `PageDown` ⇒ `{n:135, sh:6970, st:2185}`（**又能用了**）。此时 `document.activeElement` 是 `DIV.synofoto-folder-view-list.synofoto-list-scroll`。
    - 根因：旧 `H.pageDown` 只做 `body.press('PageDown')`。键盘按键**只在焦点落在滚动容器里时**才滚动它；`H.thumbSize` 末尾那次 `body.press('Escape')`（收尺寸菜单）把焦点挪走了，于是 **`goto` 之后再调 `sizeMedium`，后续 `PageDown` 全部静默失效**。写 `scrollTop` 与焦点无关，两种状态下都有效 —— 而且实测**就是它触发分页加载**。
    - 变量是**调用顺序**，不是尺寸、不是目录、不是「碰运气」。第 16 条那张表里「2238/2696/2702 上无效、7439 上有效」的差异由此解释：取决于按键那一刻焦点在哪。第一次我曾据此断言「PageDown 推不动新鲜 medium 列表」，被 A 组当场推翻 —— **别拿单组实验外推**。
    - 已修（回归 `test_scroll_step.mjs` 8 例，用 vm 沙箱真实执行 `evaluate` 源码对假 DOM，不是断言 mock 调用）：`H.pageDown` 一律**写有界 `scrollTop`**（步长 `Math.max(400, clientHeight - 80)`，约一个视口），容器不存在或桥抛错才退回键盘，保留 `sleep(1200)` 等虚拟列表挂载。**步长必须有界**：不许 `scrollTop = scrollHeight` 一口气拖到底，那会跳过中段窗口，而实测缺口常在中段（陷阱 33：6867 底部 135 张 `bad0`）。覆盖闸（陷阱 31）一个字没动。

36. **大目录尾部坏图「永远修不到」⑥：`pumpX2` 的翻窗上限按错的步长标定，而且「上限用尽」这条出口绕过覆盖闸 ⇒ 尾部没扫到也报 `clean:true/done:true`（2026-11-15 实测 6298/6863，只读诊断零提交）**
    - 陷阱 35 修完 `pageDown` 后，`repair-2025-1115c-scrollfix` 一格推进了 243 张（6291 从 `stuck-window w:1` 变成扫 6 窗提交 65），但 **6298 与 6863 仍 `clean:true, sent:0`**，而逐项 HEAD 实测它们分别缺 **26 / 31** 张。
    - 先排除「渲染/时序」：对 6298（314 项）做只读 11 步逐窗扫，**覆盖 314/314**，26 张缺失 id **全部看到且 broken 已挂上**（`missHit 26 / badNotMiss 0`）。所以不是没渲染、也不是 broken 没挂上。
    - **被证伪的假设**：我曾提出「`pageDown` 的 1200ms dwell 短于 broken 挂上的 ~1.9s，导致假干净」。同页双臂 A/B（dwell 1200 vs 4200）结果**完全相同**：`steps 11, seen 314, badN 26, missHit 26, badNotMiss 0`。假设当场推翻，没有据此改代码。
    - 真因是 `pumpX2` 里**两个叠加缺陷**：
      ① **上限标定错**：`maxWin = min(16, ceil(tot / max(60, win*0.7)) + 1)` 假设一步推进 ~57 张，而陷阱 35 修完后 `pageDown` 写有界 `scrollTop`（`clientHeight-80 ≈ 703px`）实测只推进 **~27 张**。6298（314 项 / 窗口 80）算出 **7** 窗，实需 **11** ⇒ 尾部 72 张根本没进入视野。
      ② **出口绕过覆盖闸**：`if (w === maxWin) break;` 退出时 `blocked` 仍是 `null`，末尾 `clean:(sent===0 && fin===0)` 只看**最后一窗**。于是「没扫到尾部」被写成 `clean:true / done:true / sent:0`，`repairPass` 每轮零推进还当它已修好。**这是陷阱 31 那道闸没守住的另一个出口** —— 31 只守 `key(p2)===key(ps)` 那条分支。
    - 已修（回归 `test_window_cap.mjs` 8 例，含 6298 的 314/80/27 与 6867 的 905/81/27 两个现场形状）：
      - 跨窗按条目 id 去重记 `seen`（`H.audit` 早就这么数，`pumpX2` 旧版不数），并把 `swept` 写进台账证据；
      - `maxWin = min(64, ceil(tot / 20) + 2)`，按保守 20 张/步留余量（314→18、905→48），上限 64 防超大目录烧光一格；
      - 「上限用尽」与「窗口读空」两条出口都过覆盖闸：只有 `tot <= win`（整目录就在这一窗）或 `seen >= tot` 才算扫完，否则如实记 **`blocked:'window-cap'`、`clean:false`、`done:false`**，交给上层 / 逐项 HEAD 定论。`clean` 现在也要求 `covered`。
      - **混合容器豁免**：`total` 含子目录卡片，而 `H.parse` 只切 `file-clickable-area`（图片瓦片），`seen` 数不到子目录。直接拿 `tot` 比会把 3361（5 张图 + 9 支子目录 / total 14）这类目录永远判成「没扫完」。差数能被子目录卡片解释掉（`tot - seenN <= st.folders`）就仍算覆盖；这次 `H.st()` **只在失败路径上**花，正常路径零额外往返。
    - 顺带纠出两处**夹具自相矛盾**：`test_size_trap` 声明 `total 905` 却只造 3 页×100=300 个 id，`test_unstick_list` 只造 100+231=331 个。它们的 `blocked:null` / `done:true` 断言**正是靠缺陷②才成立的**；已把夹具改成造够覆盖 `tot` 的 id，断言强度一个字没减。
    - 判读口径不变：**`clean` / `done` 只在覆盖被证明时才算数**。`sent:0 + clean:true` 而 HEAD 有缺 ⇒ 先查 `swept` 与 `total`，别急着归因渲染或时序。

37. **大目录尾部坏图「永远修不到」⑦：选择本身会滚走虚拟窗口，`checkedIdx` 拿选择前的快照下标去查活 DOM ⇒ 空集 ⇒ 零往返的假 `no-cand` ⇒ `sent:0`（2026-11-15 实测 6298，只读取证零提交）**
    - 陷阱 36 修完后 `repair-2025-1115d-windowcap` 在 6298/6863 上不再假干净，改成如实 `{sent:0, blocked:'window-cap', clean:false, done:false, swept:260, w:6}` —— **覆盖闸生效了，但一张也没提交**。`L.tr` 签名：`13768 sel 72 bad=22 win=3` → `13775 gp {"ok":false,"reason":"no-cand"} sel=72 bad=22` → `13775 no-cand retry 1 win=3`。
    - **`sel` 与 `gp` 只隔 7ms** 是关键线索：`H.genPreview2` 的 `no-cand` 是**纯数组检查、零桥往返**（`idxs` 为空立刻 return），而单次 DOM 往返要 2–8s。所以「no-cand」不是页面拒绝，是**递进去的那批卡片一张都没被标成候选**。
    - 顺着 `pumpX2` 的 `gps` 构造往回读：`on = await H.checkedIdx(cand)` → `on=[]` 时 `off=cand` 全集 → `gps` 把**每张**卡片写成 `broken:false` → `genPreview2` 必然 `no-cand`。而 `sel 72` 证明页面确实承认选中了 72 张。**选中没丢，丢的是下标对应关系。**
    - 一次只读测量定根因（同一目录、同一批坏图，零提交）：
      ```
      {"badN":26,"f0":76,"last":102,"got":63,"selCount2":63,"checkedIdxOn":[],
       "stBefore":2109,"stAfter":3940,"nBefore":135,"nAfter":135,
       "live":{"anyChecked":63,"firstIdx":[4,5,6,7,8,9,10,11],"lastIdx":[63,64,65,66],"n":135,"wrapperChecked":63},
       "snapN1":135,"snapN2":135,"sameFirstId":false}
      ```
      `H.selSpan3` 内部两次 `scrollIntoViewIfNeeded()` 把 `scrollTop` 从 **2109 推到 3940**（1831px），快照**首卡片 id 都换了**（`sameFirstId:false`）；页面承认选中的 **63** 张落在**新窗口**下标 **4..66**，而 `checkedIdx` 被问的是**选择前**的 **76..102** ⇒ `[]`。卡片数没变（135→135），所以「窗口容量/渲染」这类解释都不成立。
    - **被排除的解释**：① 「选中丢失」——`selCount2=63`、活 DOM `.synofoto-selectable-wrapper.checked=63`，选中好好的；② 「`clearSel` 的 Escape 重置窗口」——只读探针实测 `st 2109`、`bad 26`、首 id、`n 135` 全不变；③ 「broken 挂得慢 / dwell 不够」——陷阱 36 的双臂 A/B 已证伪。
    - 已修（回归 `test_sel_shift.mjs` 2 例：滚动错位形状必须仍提交 + `shift=0` 口径不变的回归保护）：
      - 选择（含 `selFill` 补点）**之后重拍快照**，按**首尾卡片 id** 判窗口有没有被滚走；
      - 没动 ⇒ 口径完全不变（仍问 `cand`）；动了 ⇒ 在**新窗口全扫**问页面承认选中哪些下标，`gps`/`subm`/`runDone` 一律用新快照的 id；
      - 窗口动了而探针读不到 ⇒ 退回**空集**（宁可 `no-cand` 重试，也不许拿失效下标假装选中）；
      - **滚出窗外的原候选不算「点不动」**：`stuckIds` 只记「原候选 id 仍在新窗口里、页面却不承认选中」的那些，否则又是几百条假阳性（与陷阱 27 同口径）；
      - `L.tr` 留 `sel-shift <旧窗>-><新窗>` 行，事后可辨。
    - 代价：每批多一次 `H.snap()` 往返（2–8s）。正确性优先；这也解释了为什么旧代码「看起来选中成功却零提交」能连续多轮不被发现。
    - 判读口径：**`sel N`（N>0）紧跟 `gp no-cand` 且两者只隔几毫秒 ⇒ 先怀疑下标错位，不是页面拒绝提交**。查 `L.tr` 有没有 `sel-shift` 行、以及 `checkedIdx` 被问的下标范围是否覆盖整个新窗口。
    - **后续（2026-11-15，见陷阱 38）**：`selSpan3` 的 Shift 区间还有「过选」另一半缺陷（坏图非连续时连带首末之间的好图），而它内部的 `scrollIntoViewIfNeeded` 正是滚走窗口的元凶。现已改用 `H.selBrokenIds` 按 id 直选（不滚动、不过选），本陷阱的「重拍快照认选中」**保留作防御**——直选虽不滚动，转换中 DOM 重挂仍可能把虚拟窗口滚走。

38. **坏图非连续时区间选择会「过选」连带好图（2026-11-15 实测 6867/6291 取证 + 单元复现，`selSpan3` → `selBrokenIds`）**
    - 陷阱 37 修的是「下标失效」，但 `selSpan3(f0,last)` 还有另一半缺陷：它是 **Shift 区间**选择，坏图非连续时会把首末坏图**之间的好图也一起选中**。现场 `L.tr` 签名 `sel 72 bad=22 win=3`——窗口里只有 22 张坏图，却选上了 72 张，多出的 50 张是好图。
    - 连带提交好图会挤占「每个空间最多 120 条待处理预览任务」的配额（超限整批拒绝，见 SKILL 前提 3）；这是按配额规则推得的危害，**过选本身（72≫22）是实测，配额被拒那一环未单独取证**。
    - 现有回归全用**连续**坏图（`test_sel_shift` badFrom=20/badN=26 连续、`test_sel_integrity` 3 张全坏），所以从没暴露过选。单元复现（`test_sel_broken_ids.mjs`）：10 张 c0..c9、坏图只有非连续的 c2/c7，旧 `selSpan3` 区间把 c2..c7 全选上（6 张，RED 实测 `["c2","c3","c4","c5","c6","c7"]`），新 `selBrokenIds` 只选 c2/c7（GREEN）。
    - 已修（回归 `test_sel_broken_ids.mjs` 3 例：原语存在性 + 页内实跑「只点目标里仍坏且未选中的卡、绝不滚动」+ `pumpX2` 非连续坏图提交那一刻只选中坏图）：
      - 新增 `H.selBrokenIds(ids)`：**一次 evaluate** 按 id 命中，只点「目标 id 里仍 `broken` 且未 `checked`」卡片的 `select-button`（开关：已选中绝不再点），**不 `scrollIntoView`、不区间过选**，返回 `{clicked, n}`；读不到退空集，上层据此重试/判 stuck。
      - `pumpX2` 的选择与重试都改用 `selBrokenIds(candIds)`，不再调 `selSpan3` 的 Shift 区间；`selSpan3` 原语保留（`test_sel`/`test_fast` 仍直接测它）。
      - 陷阱 37 的「重拍快照认选中」保留作防御（直选不滚动，但 DOM 重挂仍可能滚走窗口）。
    - 判读口径：**`sel N` 远大于 `bad=M`（N≫M）就是过选**——查 `L.tr` 的 `sel`/`bad` 比值。直选后 `sel` 应≈`bad`（只选坏图）；若仍 N≫M，说明又退回了区间选择。

39. **大目录尾部坏图「永远修不到」⑧：列表一次只装 100 条（与预览尺寸无关），装哪 100 条由排序决定；引擎三处让「换排序」这招用不上（覆盖闸 / growth-gate / 方向盲）（2026-11-20 实测 27242，只读复现 + 台账对账 + 修后 live 复验；已按 TDD 修）**
    - 现场：2023 修复轮 19 支目录 `blocked:'window-cap'`、`sent:0`，逐项 HEAD 证明尾部仍缺。页面自己报「109 个项目」，列表只装载最前面 100 条，第 101 条起永远进不了视野。
    - **尺寸不是变量**（只读 A/B，27242 / 27235 / 28507，零提交）：medium 新鲜初始化 `shown:109 / n:100 / sh:2456`，写 `scrollTop` 0→703→1406→1673 后夹住；small `sh:1438`、夹在 655。**两种尺寸都只装 100 条** ⇒ 与陷阱 34（6867 那一支 small 钉死 1508、切 medium 当场增长）**不是同一机制**，别把 34 外推过来。
    - **排序才是杠杆**：升序装最旧 100 条（27242 = id 473964–474063，缺的 9 条不在内），降序装最新 100 条（id 473973–474072，缺的 9 条 474064–474072 全在内）⇒ 一轮就提交完（阶段二实测 `sent 0 → 9`、HEAD `smBad 0`）。
    - 离线对账：19 支 `window-cap` 里 **11 支**「从未提交过的条目数」正好 = `total − 100`，且都是 id 最大的那一截（27242 的 9 条连号）。**`L.subm` 没有每目录 100 条的上限**（源码无截断，台账里 21 支 >100）；「恰好 100」是装载上限的投影，不是记账截断。
    - 引擎缺陷①（`pumpX2` 推不动那条出口，旧 `synophotos_lib.mjs:1450`）：判据 `badOf(p2).length===0 && (tot<=ps.length || w>1)` 只看「翻过几窗」，不看跨窗去重覆盖。前 100 条转好之后 `w>1` 恒真 ⇒ 每轮都从这里 break，**切 medium（1454）与换排序（1464）两条解钉路一次都不走** ⇒ 永远 `window-cap`、零提交。把实测滚动序列走一遍代码，得到的正是台账那组数：`windowsSeen 4 / win 73 / swept 100 / sent 0`。
    - 引擎缺陷②（`H.unstickList` 的成功判据，旧 `:245`）：`ok = grew = (after.sh > before.sh) || (after.n > before.n)`。降序只是把同样 100 条换成另一头，`sh`/`n` 都不变 ⇒ `ok:false`，`pumpX2` 的 `if (u && u.ok)`（旧 `:1468`）于是丢弃这次其实有用的换序。实测 `clicked:'clicked'` 而 `ok:false / grew:false`，装载 id 区间确实换了。
    - 已修（先红后绿：`test_mount_cap.mjs` 9 例 + `test_unstick_list.mjs` 16 例，全套 446 例绿）：
      - `H.listProbe` 增回 `first/last`（当前装载窗口的首尾卡片 id）。**id 写在 class 上**：`class="file-draggable-zone-473964"`；`[data-testid^="file-draggable-zone-"]` 实测命中 **0** 个，`[class*="file-draggable-zone-"]` 命中 81 == 81 张卡片。
      - `H.unstickList` 返回 `{ok, grew, changed, before, after, clicked, dir, want}`，**`ok = grew || changed`**；`changed` 要求两边都读到 id 且首或末 id 变了（`st` 只是滚动位置，**不算**身份证据）。旧探针只回 `{n,sh,st}` 时 `changed` 恒 false，口径完全不变。
      - `pumpX2` 推不动那条出口改过**覆盖闸**：`cleanHere && coveredHere` 才 break；`coveredHere = tot<=ps.length || seenHere>=tot`，差数能被子目录解释掉（`tot-seenHere <= foldersOnce()`）也算覆盖。否则继续试解钉，失败仍如实 `stuck-window`。子目录读数只花一次并缓存（`foldersOnce`），与末尾覆盖闸共用同一份。
      - `L.tr` 的 `unstick` 行增记 `changed` 与 `dir`/`want`，离线可分「换窗」与「长高」、也看得出当时是哪个方向、点了哪一头。
    - **修后 live 复验（同一支 27242，零提交、台账计数器未动）**：① 升序→降序那次 `H.unstickList()` 回报 `{ok:true, grew:false, changed:true, clicked:'clicked'}`，`before {first:473964, last:474053, n:90, sh:2456}` → `after {first:474072, last:473992, n:81, sh:2456}` —— 正是旧版会丢弃的那一次。② `pumpX2` 在覆盖不足时**不再报 clean/done**：`{sent:0, blocked:'stuck-window', clean:false, done:false, windowsSeen:4, win:73, swept:100}`，`tr` 留下 `size-medium {"win":73,"changed":false}` → `unstick {"ok":false,"grew":false,"changed":false}`（两条解钉路都真的走了一遍）。
    - **修后暴露的局限 → 方向感知（同日第二轮，已按 TDD 修）**：②那次 `stuck-window` 的真因是「解钉只点**降序**」。**排序方向跨 reload 保留**（实测上一格切了降序，这一格 `H.goto` 含整页 reload 后仍是降序，`p0.first=474072`），所以页面已是降序时再点降序是**空操作**，而够不着的换成**最旧**那一截。只读 A/B 取证（零提交，`totSent 38543` / `subm['27242']` 100 条前后一致）：排序菜单里**当前方向**那一项的图标是 `button-icon upload-on-btn-icon`、另一项是 `button-icon empty-icon`；点降序后两个 class 正好互换 ⇒ 它是「当前选中」标记、**不是方向箭头**。两项都是 `button.icon-text-button.synofoto-icon-text-button.synofoto-menu-text-button`（父 `.synofoto-menu-list`，实测 142×32），**没有** `aria-checked` / `aria-selected` / `role` 可依赖。据此新增 `H.sortDir()`（菜单开着时读，返回 `asc`/`desc`/`null`；两项都 empty、两项都像选中（残留菜单）、或菜单不可见一律 `null`，**绝不猜方向**），`H.unstickList` 先读方向再点**相反**那一项（`want = dir==='desc' ? 'asc' : 'desc'`），读不出（`null`/抛错）退回点降序、不让整次解钉失败；返回值与 `L.tr` 的 `unstick` 行都带 `dir`/`want`。`ok` 仍只认 `grew || changed`，**「点过了」不算成功**。回归 `test_unstick_list.mjs` 16 例（含 vm 真跑 `H.sortDir` 页内源码的三种读数）+ `test_mount_cap.mjs` 9 例（含「进目录已降序 ⇒ 必须点升序且一次都不点降序」「方向读不出 ⇒ 退回降序仍如实 stuck-window」「点了升序但窗口没换 ⇒ 不许假成功」）。
    - 判读口径：`swept` 恰好 100 而 `total>100`、`sent:0`、`blocked:'window-cap'`/`stuck-window` ⇒ 先怀疑**装载上限**，别再去切尺寸；看 `tr` 的 `unstick` 行：`changed:true` 或 `grew:true` 就是解钉成功；`ok:false` 时再看 `dir`/`want` —— `dir:null` = 菜单方向读不出来（退回点了降序），`dir`/`want` 都有值却仍 false = 点了相反方向也没换窗，这两种才需要人工切排序再扫。修完仍以**逐项 HEAD** 定论（DOM 的 `bad=0` 只覆盖渲染窗口）。
    - 未解释的变异（如实记录，不用于任何结论）：27242 在 small 下曾有一次装载全部 109 条，随后五次可比对照都只装 100 条。

40. **`nosrc` 是第三态（既不 `broken` 也不 `loaded`）：按 broken 过滤的选择会整目录空转，必须按条目 id 强选（2026-11-23 实测 29957/29958，强选实提交 + 逐项 HEAD 取证）**
    - 现场：两支监控录像目录的窗口读数是 `{all:81, bad:0, loaded:0, nosrc:81, total:439}` —— 卡片渲染出来了，但既没挂 `synofoto-item-image-broken`、也没 `loaded`。逐项 HEAD 却是 `smBad 439 / xlBad 439`（全缺）。
    - **引擎现状（判据已按 TDD 进库，2026-11-23；选择原语仍按 broken 过滤）**：`H.selBrokenIds` 只点「目标 id 里仍 `broken` 且未 checked」的卡片（`if (!c.querySelector('.synofoto-item-image-broken')) continue;`），`pumpX2` 的候选因此恒空 ⇒ 旧台账反复 `blocked:'stuck-window'` + `sent:0`，`repairPass` 每轮零推进；`tot<=win` 的小目录更糟——旧代码在「bad=0 且一窗装得下」那条出口直接 `clean:true/done:true`（假干净）。**现在判据在库里**：纯函数 `H.nosrcWindow(a)` 只认「整窗无 broken + 无 loaded + 全 nosrc」（空窗、混合窗口一律 false），`H.nosrcConfirm(a)` 等一个安定拍（`H.NOSRC_SETTLE_MS` 2200ms）**复读同一窗口**才确认（刚进目录的瞬时态同样全 nosrc，复读读空 = 没证据、不确认）；`pumpX2` 在三处认它——小目录早退出口、推不动分支（**排在切尺寸/换排序之前**，那两条解钉路对这一态无效、白烧往返）、末尾 `clean` 公式（`&& !nosrcWin`）——如实记 **`blocked:'nosrc-window'`、`clean:false`、`done:false`、`nosrc:true`**，`L.tr` 留 `nosrc {win,confirmed,re}` 与 `nosrc-window {tot,win,seen}` 两行；`workerX2` 的 bad 分类也认它。上层 `submitAndDrain` 因此不会把它当干净放行：零提交 + 不干净 ⇒ 走一次逐项 HEAD，四零才 head-clean 放行，仍缺就 `SUBMIT_BLOCKED`。**强选已按 TDD 进引擎（2026-11-23，入口只在修复轮）**：`H.selNeedIds(ids, cap)` 与 `selBrokenIds` 同形但**去掉 broken 过滤**（只点目标 id、已 checked 绝不再点、绝不滚动、本窗贪心选满 cap 就停），`H.forceSubmit(id, opts)` 编排整条配方；`H.repairPass` 在 `pumpX2` 报 `blocked:'nosrc-window'` 时自动调它，**主扫描口径不变**（`pumpX2` 的候选仍按 broken 过滤，`processTree`/`submitAndDrain` 仍如实暂停 `SUBMIT_BLOCKED`）。判 stuck 的门槛仍是「逐张试过、页面不承认选中」，nosrc 不是「点不动」，`forceSubmit` **一个 `stuckIds` 都不造**，也别把它当装载上限（陷阱 39）。回归 `test_nosrc_window.mjs` 13 例（现场 81/439 形状、小目录假干净复现、瞬时态照常提交、混合窗口仍 stuck-window、真干净目录零额外快照往返、submitAndDrain 两条路）+ `test_force_submit.mjs` 23 例。
    - **`H.forceSubmit` 的护栏与判据（逐条由 `test_force_submit.mjs` 钉住）**：① 前台闸 `waitMs:0`，hidden ⇒ `tab-hidden` 零导航零点击；② `L.skipped[id]`（用户已决定跳过）⇒ `skipped`，一个动作都不做、连 HEAD 都不跑；③ 缺失清单来自**逐项 HEAD**（`opts.need`/`opts.head` 可复用），报错或没回话 ⇒ `head-err` 停机，绝不瞎选；④ 剔掉 `L.subm[id]` 已提交过的之后为空 ⇒ `already-submitted`，只等转换、**绝不重提**挤占 120 配额；⑤ 进目录重试 `H.FORCE_ENTER_TRIES` 5 次（实测第 3 次才渲染），仍 `{all:0}` ⇒ `not-rendered`（整站卡死是人工停机点）；⑥ `H.dialogGate()` 不 ok ⇒ `dialog-blocking`，选卡片与工具条一个都不点；⑦ 逐窗 `H.selNeedIds(need, cap - sel.length)` + `H.pageDown()`，窗口 key 不变 / 选满 `H.FORCE_CAP` 90 / `H.FORCE_MAX_WINDOWS` 14 / 预算用尽（`force-budget`）就停；⑧ 一张都选不到 ⇒ `force-no-sel`，不点工具条；⑨ `H.genToolbar()` 后**先查配额弹窗**（`quota` ⇒ 整批驳回、`dismissDialog` 后不重提），再按 `GEN_CONFIRM_MS`/`GEN_POLL_MS` 复读 `H.selCount2()`，**受理只认「点击后选中清零」**（`selection-cleared`，陷阱 22）—— nosrc 态没有 broken 可数，`H.selBroken` 那把尺子恒 0、**不能当证据**；仍 `checked>0` ⇒ `force-unconfirmed`，`sent:0` 且不记账；⑩ 受理后按条目 id 记 `L.subm`/`L.totSent`/`L.needDrain`（`why:'force'`）/`L.forceStat`（`tries/sent/need/windows/zeroRounds`）+ `L.tr` 的 `force {ok,sent,windows,need,blocked}` 行 + `H.persist('force-'+id)`。返回 `{ok,sent,clicked,windows,need,blocked,h}`，`h` 是本轮那次 HEAD，`repairPass` **复用它当本轮前态**（不重复审计，905 条一次约 20s），下一格再复验。
    - **零转换保护 `force-zero`（陷阱 41 的自动化护栏）**：`repairPass` 在「整目录已提交（`headOnly`）+ 有上轮读数（`prev.smBad != null`）+ 本轮缺口零下降（`got === 0`）」时推进 `L.forceStat[id].zeroRounds`，**连续两轮** ⇒ `paused:'force-zero'` 收尾并报 `rep.zero = [id, smBad, xlBad, 已提交数]`，**停机问用户**（跳过 / 先 `fix-nvr-video` 重封装）。首轮零下降不停机（转换本来就要等）；缺口一下降就归零。**引擎绝不自动写 `L.skipped`、绝不写 `p2.done`** —— 丢弃决定是用户的。强选路上的 `tab-hidden`/`head-err`/`dialog-blocking`/`not-rendered` 与 HEAD/前台闸同级：立即收尾，不碰下一个目录。
    - **强选受理 ≠ 转绿**：结论一律以逐项 HEAD 为准（29957/29958 提交后零转换，见陷阱 41）。
    - 判读签名：`bad===0 && nosrc>0 && loaded===0` 且逐项 HEAD 仍缺 ⇒ nosrc 态。与陷阱 26 里 4196 那批区分：那批读数是 `{all:6, bad:6, loaded:0, nosrc:6}`（**broken 已挂上**，只是 src 还没有），原地停 138s 后 HEAD 仍 6/6 缺 ⇒ 证明「浏览本身不生成预览」；本条是 `bad:0` 的纯 nosrc 态，broken 过滤器**根本看不到这些卡片**，所以连提交都发不出去。
    - **手工配方（兜底：引擎已在修复轮自动做，下面这份留给人工单目录补提 / 引擎停机后接管）：按 id 强选（绕过 broken 过滤）+ 本窗贪心 + 工具条提交。** `need` 是该目录逐项 HEAD 的缺失 id 全集（不是前 N 条），一次 evaluate 在本窗里凡是命中 `need` 的就点，选满上限为止；逐窗 `H.pageDown()` 累积到 cap：
      ```js
      // cap 90 < 120 空间配额；need = HEAD 缺失 id 全集（内联进源码，shim 会丢 evaluate 第二参）
      var src = 'async function(){var t=new Set(' + JSON.stringify(need) + ');var cap=90;'
        + 'var cs=[].slice.call(document.querySelectorAll(\'[data-testid="file-clickable-area"]\'));var out=[];'
        + 'for(var i=0;i<cs.length;i++){var c=cs[i];'
        + 'var m=(c.innerHTML.match(/file-draggable-zone-(\\d+)/)||[])[1];if(!m||!t.has(m))continue;'
        + 'var w=c.querySelector(".synofoto-selectable-wrapper");'
        + 'if(w&&w.className.indexOf("checked")>=0){out.push(m);continue;}'   // 开关：已选中绝不再点
        + 'var b=c.querySelector(\'button[data-testid="select-button"]\');if(!b)continue;b.click();'
        + 'var w2=c.querySelector(".synofoto-selectable-wrapper");'
        + 'if(w2&&w2.className.indexOf("checked")>=0){out.push(m);}'
        + 'if(out.length>=cap)break;}return out;}';
      var sel = [];
      for (var wi = 0; wi < 14 && sel.length < 90; wi++) {
        var got = await H.G().locator('body').evaluate(src);          // page.evaluate 恒 null，必须走 locator
        (got || []).forEach(function (id) { if (sel.indexOf(id) < 0) sel.push(id); });
        await H.pageDown(); await H.sleep(1500);
      }
      var gate = await H.dialogGate();                                 // 危险/未知弹窗 ⇒ 停机，一个按钮都不点
      if (gate.ok) { await H.genToolbar(); await H.sleep(4000); }
      // 点击后 checked 清零 = 提交被受理（selection-cleared 签名，见陷阱 22）；仍要逐项 HEAD 才知道转没转
      sel.forEach(function (itemId) { LED.subm[id] = LED.subm[id] || {}; LED.subm[id][itemId] = 1; LED.totSent++; });
      await H.persist('tail-force-' + id);
      ```
    - **必须「本窗贪心」，不许按 API 顺序切前 N 条**：页面当前排序与 `SYNO.FotoTeam.Browse.Item` 的 `takentime` 升序**不同源**。实测 `need.slice(0,80)` 在 81 张的窗口里只命中 **10** 张，三轮 `selected=10/80`、`subm` 停在 10（反复提交同样 10 条）；改成「本窗里凡是还缺的就选」后一次选满 **90** 张。
    - **进目录要重试**：这两支大目录 `H.goto` 后常读到 `{all:0, total:null}` + 转圈，重试到第 **3** 次才渲染出 81 张。单次 `waitRender` 失败不能当「目录空 / 不可达」（上层口径仍是暂停 `NOT_RENDERED`，绝不标 done）：
      ```js
      async function enter(id) { for (var k = 0; k < 5; k++) { await H.goto(id); var s = await H.st(); if (s && s.all > 0) return s; await H.sleep(6000); } return await H.st(); }
      ```
    - **整站网格卡死是人工停机点**：中途出现「所有目录都 `{all:0}` + 转圈」（扩展横幅还挂着），自动 goto / reload 都无效，要请人刷新该标签页；刷新后恢复。别把它误诊成选择器改版或目录空。
    - 强选提交成功 **≠** 转绿：受理签名只说明任务进了队列，结论一律以逐项 HEAD 为准（这两支提交后零转换，见陷阱 41）。

41. **提交被受理却零转换：非标准 NVR 分段录像与 0 字节原片本来就出不了预览 ⇒ 记 `skipped`，不许伪造完成（2026-11-23 实测 29957/29958/29743，用户决定跳过）**
    - 文件特征（**按文件特征跳过，不按目录 id 硬编码**）：文件名全是 `hiv00000.mp4` / `hiv00001.mp4` 这种序号模式，每段**正好 268435456 字节 = 256 MiB**（录像机定长分段导出），两支合计 1320 段约 336 GB。其他年份遇到同类文件同样跳过。
    - 实测证据链：强选 90 张 → `H.genToolbar()` → 选中清零（受理）→ 累计提交 100 条 → **20+ 分钟后这 100 条 HEAD 仍全 404**；4.5 分钟内对前 30 条做 4 次采样，转绿数恒 **0**；页面顶部「Synology Image Assistant 正在生成预览图/压缩视频…」**横幅消失 = 队列空闲、扩展没在处理它们**（不是转换慢）。29958 历史提交 49 条同样 0 转换。
    - **反例对照（排除「文件大就不行」「视频就不行」）**：28650 里 153.7 MB 的单视频能正常转绿；2024 全树 25 支含视频目录中 **23 支**已 HEAD 转绿。所以问题在**容器非标准、浏览器端取不到帧**。
    - **未验证的部分（如实标注）**：具体容器/编码（MPEG-PS、裸 H.265 等）没取证 —— `SYNO.FotoTeam.Browse.Item` 的 `list` 加 `additional:["thumbnail","video"]`、以及 `method=get` 加 additional 都返回**非 JSON**，只拿到 `filename/filesize/type/indexed_time`。要定性走 `fix-nvr-video` skill 的文件头诊断（`00 00 01 BA` 等），别在这里猜编码。
    - 另一类数据缺陷：**0 字节原片**。29743 的 1732 张照片已好 1731 张，唯一没好的 524524（`IMG_…_uw_original.jpg`）`filesize=0`、缩略图元数据 `sm:"broken"`、本轮重复提交 **285** 次仍 404。原片是空的，预览重建无从下手 ⇒ 需补传原图或删掉该空条目（用户侧动作）。
    - **处置（用户决定跳过后，四步都要做）**：
      ```js
      LED.skipped = LED.skipped || {};
      LED.skipped[id] = { reason: 'nvr-nonstandard-video',            // 或 'zero-byte-original' + items:[itemId]
        rule: 'hiv*.mp4 定长分段（非标准容器，浏览器端无法取帧）', n: 439, by: 'user', decidedAt: new Date().toISOString() };
      LED.res2[id] = LED.res2[id] || {}; LED.res2[id].skipped = LED.skipped[id].reason;
      delete LED.needDrain[id];                                        // 跳过就不再欠排空
      await H.persist('skip-' + id);                                   // 必须核对返回 true（被拒时返回字符串）
      ```
      **绝不写 `p2.done=1`**（那是谎报 HEAD 转绿），也不写 `2`（不是「六次仍坏」）。`skipped` 是白名单外的附加字段，`persist` 会落盘、`load` 会读回；决定与证据另写一份独立 JSON（`skip-*.json`）。
    - **跳过目录要从修复清单里剔掉**：`H.repairPass` / `p2Pass` 仍不按 `skipped` 跳目录，调用方自己 `ids = order.filter(id => !LED.skipped[id])`，否则每轮都空跑导航 + 选择预算。（`H.forceSubmit` 认它：即使漏进了清单，强选那一步也会 `blocked:'skipped'` 零动作退出。）
    - 报告口径：与 `folder-cover-broken` 并列**单列**，既不算失败也不算完成；缺失数要写成「sm 36268 → 1321，其中 1320 是跳过的分段录像 + 1 是 0 字节原片」，**别把跳过说成修好**。
    - 若日后确实要给这些录像出预览：先按 `fix-nvr-video` 无损重封装成带 faststart 与关键帧索引的标准 MP4，再走预览重建流程。重封装耗时且改原文件，是**用户侧动作**，不自动跑。

## 台账落盘与自愈（已按 TDD 修，`test_persist_atomic.mjs`）

- **原子替换**：`persist()` 先写 `<台账>.tmp` 再 `renameSync` 覆盖主文件，跑完不留 `.tmp`。起因是实测事故：直接 `writeFileSync` 覆写 900KB 台账时，常驻监视进程读到半截文件，报 `SyntaxError: Expected double-quoted property name in JSON at position 930625`。写的人自己没事，但**内核若恰好在同一时刻被回收**，重启 `load()` 会抛异常 → 二轮游标从零开始。
- **`.bak` 自愈**：`load()` 不再裸 `JSON.parse`。主文件坏/缺而 `.bak` 可读时，**用 `.bak` 修好主文件并恢复游标**；两个都坏才返回 `{loaded:false, reason:'corrupt'}`，并把内存（含 `p2.done`）一起清零 —— **绝不抛异常、也绝不带着半个游标继续跑**。
- **`corrupt` 的处置是手工救，不是重跑整轮**：按修改时间挑最新的 `ledger-*.bak` / `ledger-*.conflict-*`，逐个验能 `JSON.parse`、`folders/vDone/p2.done/totSent` 数量对得上，`cp` 成主文件后再 `H.load()`。直接重跑会白烧几小时浏览器时间。
- **`force:true` 不写 `.bak`**（走的是另一条分支）：撤销假标记前自己 `copyFileSync` 留一份 `.before-revoke`。
- **附加证据一起落盘**：固定白名单之外的自有字段（`apiAudit` / `repair` / `headAudit` / `apiAuditMeta` …）都写盘并在 `load` 时读回；`__` 前缀内部状态与 `tr` 内存日志不落盘；换台账时附加字段一并清零（防串任务）。审计结论仍要另写一份独立 JSON。

## 台账 schema（`__LED` / 持久化 JSON）

```
folders[id]        = {id, name, total, kids}    // 目录清单；name 是完整路径，total 是页面「N 个项目」= 直属条目 + 子目录卡片，kids 是 API 枚举到的子目录数
                                               // ⇒ 图片槽位 = total - kids。旧版不记 kids（2026 台账 1257 条里只有 45 条有），
                                               //   缺 kids 时别把 total 当图片数：纯容器（total==kids）会被误判成「全是图且无证据」
                                               // processTree 重入时整条覆盖（不是合并），事后写的 src:'api-recheck-…' 会被冲掉
                                               // 手工建档（API 补漏）必须写 name，不是 path：p2Pass 取 f.name || id 当 node.path，
                                               //   写成 path 会让报告/排空日志里的路径退化成裸 id（2026 台账 32341–32345 这 5 条就是）
res2[id]           = {id, pass, total, sent, batches, quota, drained, stillBadWindow, blocked, clean, done, elapsed, windowsSeen, win}
                                               // win = 这次判干净覆盖了多少张（pumpX2 的 rec 写）；H.debtPaid 靠它决定能不能销 needDrain 欠账
                                               // err:'folder-cover-broken' = 目录封面坏图，扩展修不了，单列（见选择器表）
res2[id].drain     = {reason, loaded, all, bad, waited, at}   // 排空审计：reason=converted 才是真的转换完；all 只覆盖渲染窗口
res2[id].repair    = {smBrokenBefore, items, batches, fixed, drain, at, via}   // 尾部/窗外补修记账（desc-sort + toolbar）
res2[id].noTiles   = true                       // 只有子目录、没有图片瓦片
res2[id].headClean = true, headN, headAt        // 「零提交且不干净」但逐项 HEAD 四零 ⇒ 按 head-clean 放行（DOM 那次读数没被推翻，clean 仍留 false）
res2[id].headDecline = {at, why, …}             // 审计跑了却没放行 ⇒ 记下为什么（语义不变，仍 SUBMIT_BLOCKED）
                                               // why='head-not-green'：带 n/smBad/xlBad/other/errs/nock **计数**（不存 id 清单）
                                               // why='probe-<err>'：接口自己失败（HEAD_NO_RESULT / ITEMS_API / PAGE_CAP），带 code、pages
                                               // why='probe-throw'：调用抛错，带报错原文（区分 803 掉登录与桥超时）
                                               // 两条都各落一次 persist 标记（head-clean-<id> / head-decline-<id>）；dialog-blocking 两支都不写
subm[id][itemId]   = 1                          // 本目录提交过的条目 id（跨轮累计）
                                               // 两处当门槛用：repairPass 的 headOnly 护栏（subm 数 >= needDrain.total ⇒ 只 HEAD 复验）、
                                               //   H.forceSubmit 的重提门槛（need 剔掉 subm 后为空 ⇒ already-submitted，绝不重提挤占配额）
                                               // pumpX2 仍只用它作记录（本轮去重靠内存 runDone）
stuckIds[itemId]   = {folder, video, why}       // 只应记录「确实无法选中」的条目
vQueue             = [id...]                    // 待处理队列；quota/budget/stuck-window/gp-* 会重新入尾，最多 3 次
pendingSamples     = [id...]                    // 空间级排空探针目录（刚提交过、之前是好的）
treeStack          = [{id, path, phase}]        // DFS 栈，末元素是下一个要处理的节点；phase ∈ enter|exit
vDone[id]          = {id, total, done}          // 已处理目录；由 processTree（enter/exit）或 pumpX2 写，p2Pass 判干净的分支不写
needDrain[id]      = {total, at, sent, why}     // 已提交但还没排空完；续跑进该目录时先补排空，converted/empty 后删除；why:'revoke' 是撤销假标记时补的欠账
                                               // 销账判据 H.debtPaid(r,total)：r.clean 且（win>=total 整页覆盖 / noTiles / total===0）才删；
                                               // 证据只盖渲染窗口时保留欠账（7979：82 项、窗口 81、converted，窗外那条 HEAD sm 404）
retry[id]          = n                          // stalled/timeout 等记账，第二遍复检补做；>=6 时 p2.done 标 2
aud[id]            = {id, swept, broken, noSrc, videos, at}   // H.audit 滚动全扫；swept < 页项数时 broken===0 只是窗口内结论
headAudit[id]      = {id, total, n, pages, nock, types, videos, smBad, xlBad, other, errs, ok, at}
                                               // scripts/head_audit.mjs 的单目录逐项 HEAD 证据（附加字段，persist 会落盘）
                                               // ok = n>0 && nock===0 && smBad/xlBad/other/errs 四个都空；other 是非 200/404，算结论不确定
p2.done[id]        = 1 | 2 | 3                  // 二轮游标：1=亲验干净，2=六次仍坏（已知坏，不是假干净），3=证据/审计采信
                                               // 修复轮（H.repairPass）只用 HEAD 写 1，并会 delete 掉误判出来的 2（见陷阱 28）
repairStat[id]     = {tries, smBad, xlBad, n, prevSmBad, got, sent, blocked, indet, total0, at, green?, empty?}
                                               // H.repairPass 的逐目录修复记账：got = 上一轮至今少了几张（唯一可信的推进量）
                                               // indet = nock + other + errs（这一轮测不准的条目数），非 0 时不登记完成
                                               // nosrc 目录自动强选后 sent 是强选受理量、blocked 仍留 'nosrc-window'（另带 force:true）
forceStat[id]      = {tries, sent, need, windows, zeroRounds, smBad?, xlBad?, n?, at}
                                               // H.forceSubmit 的强选记账（附加字段，persist 落盘）；zeroRounds 由 repairPass 推进：
                                               // headOnly + 有上轮读数 + 本轮缺口零下降 ⇒ ++，>=2 ⇒ paused:'force-zero' 停机问用户
                                               // 缺口一下降就归零；强选受理成功也归零（新任务进了队列）。引擎绝不据此自动写 skipped
skipped[id]        = {reason, rule?|items?, n, greenItems?, by, decidedAt}
                                               // 用户决定跳过 / 数据缺陷导致本来就出不了预览（附加字段，persist 落盘、load 读回）
                                               // reason='nvr-nonstandard-video'：hiv*.mp4 定长分段等非标准容器，提交被受理却零转换（陷阱 41）
                                               // reason='zero-byte-original'：原片 filesize=0，带 items:[itemId] 与 greenItems（同目录已转绿数）
                                               // 记 skipped 时同步 res2[id].skipped + delete needDrain[id]；**绝不写 p2.done=1/2**
                                               // H.forceSubmit 认它（skipped 目录一个动作都不做）；repairPass/p2Pass 仍不按它跳目录，
                                               //   ids 要调用方自己 filter 掉（否则每轮空跑导航 + 选择预算）
totSent            = n                          // 该台账累计提交条目数
```

`stillBadWindow` 是提交后快照里的坏图数，**不是完成度指标**：实测 98% 的已提交目录该值为 0（2025 年 756/760、2026 年 376/380），因为 broken class 在提交瞬间就消失了。要看转换结果请读 `res2[id].drain`。

报告口径要分开：会话内 `totSent` 与跨会话累计不能混为一谈；「已提交但仍是坏图」单列；`stuckIds` 若被旧版引擎污染（把待处理条目也记进去），必须在报告里说明并只采用带 `why:'unselectable'` 的条目。
