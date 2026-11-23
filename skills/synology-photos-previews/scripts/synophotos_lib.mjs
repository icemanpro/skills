// Synology Photos 预览重建 · 常驻 node_repl 库
// 装载方式二选一（都跑在 browser-use 的持久 kernel 里）：
//   A. 把本文件内容整体作为一个 node_repl cell 的 code 提交；
//   B. 用动态 import 装载省 token：
//      globalThis.__bua = await import('@qoder-space/browser-use');
//      await import('file:///<本 skill 目录>/scripts/synophotos_lib.mjs');
//      nodeRepl.write(Object.keys(globalThis.__H).length);
//   （B 必须在 cell 里先注入 __bua：模块自身无法解析裸包名。）
// 装载后 H / L / CFG 挂在 globalThis.__*，后续 cell 用 `var H=globalThis.__H` 取用。
// 注意：cell 内 var 绑定跨 turn 会丢，只有 globalThis.__* 能存活；新 turn 需要重新 boot() 标签页。

var guardImpl = (typeof nodeRepl !== 'undefined' && nodeRepl.signal && nodeRepl.signal.guardAwait)
  ? (f => nodeRepl.signal.guardAwait(f())) : (f => f());
var say = (typeof nodeRepl !== 'undefined' && nodeRepl.write) ? nodeRepl.write : (s => s);

// 配置解析顺序：globalThis.__CFG（装载前设置，可只给部分字段）
//   > 环境变量 SYNOPHOTOS_HOST / SYNOPHOTOS_LEDGER > 内置默认。
// host 没有默认值，必须配置（未配置时 boot 返回 NO_HOST）；
// 台账默认落在 <用户名>/Documents/synology-previews/ledger.json。
var CFG = globalThis.__CFG || {};
var __env = function (k) { return (typeof process !== 'undefined' && process.env && process.env[k]) || ''; };
var __home = (__env('USERPROFILE') || __env('HOME') || '.').replace(/\\/g, '/');
var __defaults = {
  host: __env('SYNOPHOTOS_HOST') || '',                           // 必填：DSM 地址（含 HTTPS 端口）
  app: 'SYNO.Foto.AppInstance',
  space: 'shared_space',                                          // 共享空间；个人空间把 space 改成 ''
  rootFolder: '1',                                                // 共享空间根目录 id
  ledger: __env('SYNOPHOTOS_LEDGER') || (__home + '/Documents/synology-previews/ledger.json'),
  quota: 120,                                                     // 每空间待处理预览上限
  cap: 110                                                        // 单批上限，留余量给配额
};
Object.keys(__defaults).forEach(function (k) { if (CFG[k] == null) CFG[k] = __defaults[k]; });
globalThis.__CFG = CFG;
CFG.base = 'https://' + CFG.host + '/?launchApp=' + CFG.app;
CFG.route = id => '#/' + (CFG.space ? CFG.space + '/' : '') + 'folder/' + id;

var H = globalThis.__H = {};
var L = globalThis.__LED = globalThis.__LED || {
  folders: {}, res2: {}, subm: {}, stuckIds: {}, vDone: {}, tr: [], retry: {}, needDrain: {},
  totSent: 0, vQueue: [], pendingSamples: []
};
// 复用一个已被旧版引擎建好的 L 时补齐缺字段（跨 turn 存活的全局可能少了新版本字段）
L.folders = L.folders || {}; L.res2 = L.res2 || {}; L.subm = L.subm || {}; L.stuckIds = L.stuckIds || {};
L.vDone = L.vDone || {}; L.tr = L.tr || []; L.retry = L.retry || {}; L.vQueue = L.vQueue || [];
L.pendingSamples = L.pendingSamples || []; L.aud = L.aud || {}; L.needDrain = L.needDrain || {};
L.headAudit = L.headAudit || {};                     // 逐项 HEAD 审计证据（附加字段，persist 会一起落盘）
L.p2 = L.p2 || {}; L.p2.done = L.p2.done || {};      // 第二轮复检游标（必须落盘，见 test_persist_p2.mjs）

/* ---------- 连接与导航 ---------- */

H.G = guardImpl;
H.PW = () => globalThis.__tab.playwright;
H.snap = async () => String(await H.G(() => H.PW().domSnapshot({ depth: 90 })));

// 接管已登录标签页；不唯一时返回候选让上层决定，绝不猜 id
H.boot = async function (factory) {
  // host 必填闸：发布版不带任何默认 NAS 地址，未配置直接报错，绝不静默指向别人的机器
  if (!CFG.host) return { err: 'NO_HOST', hint: '设 globalThis.__CFG.host="<NAS>:<端口>"（或环境变量 SYNOPHOTOS_HOST）后重试' };
  var create = factory || globalThis.__createBrowserAgent || (globalThis.__bua && globalThis.__bua.createBrowserAgent);
  if (!create) {
    try { var mod = await import('@qoder-space/browser-use'); create = mod.createBrowserAgent; }
    catch (e) { return { err: 'NO_BROWSER_MODULE', why: String((e && e.message) || e).slice(0, 120) }; }
  }
  globalThis.__createBrowserAgent = create;
  var agent = globalThis.__agent = await create();
  var list = await agent.browsers.list();
  if (!list || !list.length) return { err: 'NO_BROWSER', hint: '启用浏览器连接并连接 Qoder Browser Connector' };
  var browser = globalThis.__browser = await agent.browsers.get(list[0].id);
  var mine = [];
  try {
    var userTabs = await browser.user.openTabs();
    mine = userTabs.filter(t => String(t.url || '').indexOf(CFG.host) >= 0);
  } catch (e) { /* 没有可接管的标签页 */ }
  if (mine.length > 1) return { ambiguous: mine.map(t => ({ id: t.tabId, title: t.title, url: t.url })) };
  if (mine.length === 1) { globalThis.__tab = await browser.user.claimTab(mine[0]); return { claimed: mine[0].title }; }
  // openTabs() 只列「未被认领的用户标签」：claim 过或本库新建过的 Photos 页不会再出现。
  // kernel 被回收后 __tab 丢失，若直接 tabs.new() 就会每格多一个孤儿 Photos 标签，
  // 而扩展只在活动页转换 —— 多标签会互相抢活动态。先复用命中的活动标签。
  try {
    var sel = browser.tabs.selected ? await browser.tabs.selected() : null;
    if (sel) {
      var selUrl = '';
      try { selUrl = String(await sel.url()); } catch (e) { selUrl = ''; }
      // 只认同 host 还不够：DSM 门户页也是同一个 host，接管它会把整格导航跑偏。
      var isPhotos = selUrl.indexOf(CFG.app) >= 0 ||
        selUrl.indexOf('#/' + (CFG.space ? CFG.space + '/' : '') + 'folder/') >= 0;
      if (selUrl.indexOf(CFG.host) >= 0 && isPhotos) { globalThis.__tab = sel; return { adopted: selUrl }; }
    }
  } catch (e) { /* SDK 无 selected 或标签已失效：走新建 */ }
  var tab = globalThis.__tab = await browser.tabs.new();
  await tab.goto(CFG.base + CFG.route(CFG.rootFolder));
  await H.sleep(4000);
  return { created: true };
};

H.nav = async function (id) {
  await H.G(() => globalThis.__tab.goto(CFG.base + CFG.route(id)));
};

H.goto = async function (id) {
  await H.nav(id);
  await H.sleep(1200);
  // 先关掉开着的工具条菜单/弹窗：开着的菜单会让虚拟列表暂停初始化（2026-11-14 实测 6291 排序菜单
  // 开着时连 reload 都卡死在首 100 张，Escape 关掉后再 reload 才正常分页）。两次 Escape 收掉多层菜单。
  await H.G(() => H.PW().locator('body').press('Escape')).catch(() => {});
  await H.sleep(300);
  await H.G(() => H.PW().locator('body').press('Escape')).catch(() => {});
  // 整页重载重新初始化目录视图：hash 导航（tab.goto(base#/folder/id)）不重载文档，SPA 复用已挂载的
  // 旧视图会把虚拟列表卡在首 100 张 —— list-root 高度 1508px、scrollHeight 不增长，pageDown/scrollTop/
  // wheel/scrollIntoView 都加载不出尾部（实测 6867/6291/6854，905 项目录的 497 张缺失全在尾部）。
  // **这条只在卡死态（sh 钉死 1508）成立**：reload 生效、列表重新分页后程序化滚动可用
  // （写 .synofoto-list-scroll.scrollTop 即推进，见 H.listProbe 上方注释与 dom-notes 陷阱 33）。
  // reload 后列表正常 fetch+分页（n=143→198→231，坏图逐窗暴露），窗口 win>=120 也不再触发 sizeSmall 焦点陷阱。
  await H.G(() => globalThis.__tab.reload()).catch(() => {});
  await H.sleep(3200);
  await H.G(() => H.PW().locator('body').press('Escape')).catch(() => {});
};

/* ---------- 前台闸门（提交之前必须过） ----------
 * 扩展只在「可见」的标签页里转换。2026-11-11 10:20 用户切去别的站点，visibilityState=hidden，
 * 之后 4 个目录全部 stalled（loaded 0/7、0/19、0/12），每目录白烧 115–180s 还挤占空间配额。
 * 更隐蔽的一种：Photos 是选中页、hasFocus=true，但窗口被别的窗口完全盖住 ⇒ 仍然 hidden
 *（Chrome 的原生窗口遮挡计算）。SDK 侧无解，只能重启 Chrome 时关掉该特性，见 references/runbooks.md。
 * 最小化 / 切到别的标签页同样会 hidden，所以这道闸要一直留着：不可见就收尾回报，绝不提交。 */
H.visibility = async function () {
  return String(await H.G(() => H.PW().locator('body').evaluate('() => document.visibilityState')));
};

// 轮询等前台。opts: probe/sleep（可注入，便于测试）、waitMs（默认 240s）、pollMs（默认 10s）。
// 轮询次数由 waitMs/pollMs 封顶：探针抛错或时钟不走也不会死循环。
// 返回 {ok, vis, waited, polls}；ok:false 时 reason='tab-hidden'，调用方必须收尾而不是提交。
H.foregroundGate = async function (opts) {
  var o = opts || {};
  var probe = o.probe || H.visibility, sleep = o.sleep || H.sleep;
  var waitMs = o.waitMs == null ? 240000 : Number(o.waitMs);
  var pollMs = Math.max(1, o.pollMs == null ? 10000 : Number(o.pollMs));
  var maxPolls = Math.max(1, Math.ceil(waitMs / pollMs));   // 预算为 0 也要先探一次
  var t0 = Date.now(), polls = 0, vis = 'err';
  for (;;) {
    polls++;
    try { vis = String(await probe()); } catch (e) { vis = 'err'; }
    if (vis === 'visible') return { ok: true, vis: vis, waited: Date.now() - t0, polls: polls };
    if (polls >= maxPolls) return { ok: false, vis: vis, reason: 'tab-hidden', waited: Date.now() - t0, polls: polls };
    await sleep(pollMs);
  }
};

/* 图片状态安定闸门（第二遍扫描的干净判据必须过这一关）。
 * 实测（2026-11-11，同一台 5754）：导航后卡片 ~1.3s 就出现在 DOM 里，但「坏图」标记
 * 要等图片请求超时/失败才挂上，时间线是
 *   2705  645ms 0/0/0 → 1320ms all12 bad0 → 1934ms all12 bad12
 *   2711  649ms 0/0/0 → 1272ms all43 bad0 → 1904ms all43 bad22 → 2536ms all43 bad43
 * 所以「读到 bad=0」有两种完全不同的含义：真的干净 / 还没判出来。只看 bad 会把整个目录
 * 误标 done（H.goto 里那 3.2s 固定等待就是为这个存在的，别去掉）。
 * 安定判据：渲染出来的每张卡片都有确定状态（bad + loaded >= all），且渲染数不小于目录总数
 *（虚拟化只画前 ~100 张，剩下没画的一律算不安定，交给 pumpX2 的多窗口）。
 * 预算用完仍不安定 → settled:false，上层绝不标 done。 */
H.stSettled = async function (opts) {
  opts = opts || {};
  var exp = opts.expectTotal, dl = opts.deadline == null ? Date.now() + 6000 : opts.deadline;
  var maxMs = opts.maxMs == null ? 9000 : opts.maxMs, gap = opts.gapMs == null ? 700 : opts.gapMs;
  var t0 = Date.now(), st = null, reads = 0;
  while (true) {
    st = await H.st(); reads++;
    var rendered = st.all > 0 || st.folders > 0;
    if (!rendered) {
      if (st.total === 0 || st.emptyView) return { settled: true, empty: true, st: st, reads: reads, waited: Date.now() - t0 };
    } else if (st.all === 0 && st.folders > 0) {
      return { settled: true, onlyFolders: true, st: st, reads: reads, waited: Date.now() - t0 };   // 只有子目录，没有可判的图片
    } else {
      var want = st.total != null ? st.total : exp;
      // total 里含子目录卡片，而 all 只数图片卡：必须把 folders 一起算，
      // 否则「少量照片 + 一堆子目录」的目录永远判不安定（实测 3361：all5+folders9 / total14），
      // 上层会把其实干净的目录一路 retry 到标成「仍坏」。
      if ((want == null || st.all + st.folders >= want) && st.bad + st.loaded >= st.all) {
        return { settled: true, st: st, reads: reads, waited: Date.now() - t0 };
      }
    }
    if (reads >= 25 || Date.now() - t0 >= maxMs || Date.now() > dl - 8000) {
      return { settled: false, st: st, reads: reads, waited: Date.now() - t0 };
    }
    await H.sleep(gap);
  }
};

/* pageDown 一律靠**写 scrollTop** 推进，键盘只作退化路径（2026-11-15 修）。
 * 现场取证（目录 6863 / 332 项，只读 A/B，零提交）：
 *   goto → sizeMedium → PageDown：三次探针完全相同 {n:81,sh:2526,st:0}，**一步都不动**；
 *     紧接着写 scrollTop += 1500 ⇒ {n:135,sh:6970,st:1500}（分页加载），再按 PageDown ⇒ st:2185（又能用了）。
 *   sizeMedium → goto → PageDown：{n:81,sh:2526,st:0} → {n:117,sh:6970,st:685}，**能推进**。
 * ⇒ 变量是**调用顺序**不是尺寸：thumbSize 末尾那次 body.press('Escape') 把焦点挪出滚动容器，
 *   body 上的 PageDown 就静默失效。写 scrollTop 与焦点无关，两种状态下都有效。
 *   旧实现让 6 支目录（6863/6298/5007/6854/6857/6291）tr 签名一致地零推进：
 *   size-medium {"win":81,"changed":false} → unstick {"ok":false,"grew":false} → stuck-window。
 * 步长必须**有界**（约一个视口）：不许 scrollTop = scrollHeight 一口气拖到底 —— 那会跳过中段窗口，
 *   而实测缺口常在中段（6867 底部 135 张 bad0）。容器不存在 / 桥抛错时退回键盘，不向外抛。 */
H.pageDown = async function () {
  var moved = false;
  try {
    moved = await H.G(() => H.PW().locator('body').evaluate(
      '() => { var s = document.querySelector(".synofoto-list-scroll"); if (!s) return false; var step = Math.max(400, (s.clientHeight || 0) - 80); s.scrollTop = s.scrollTop + step; return true; }'));
  } catch (e) { moved = false; }
  if (!moved) { try { await H.G(() => H.PW().locator('body').press('PageDown')); } catch (e) {} }
  await H.sleep(1200);
};

/* ---------- 虚拟列表的两种状态：卡死态 vs 已重新初始化（2026-11-14 实测 6867，只读诊断零提交） ----------
 * **卡死态**：hash 导航复用已挂载的旧 SPA 视图 ⇒ 只 fetch 首 100 张、scrollHeight 钉死 **1508px**，
 * 此时 pageDown / 写 scrollTop / wheel / scrollIntoView 全都加载不出尾部，**整页 reload 也救不回**
 * （实测 reload 后仍 {n:100, sh:1508, st:717}）。排序重建 H.unstickList 在这一态下是
 * growth-gated best-effort、实测不可靠。
 * **已重新初始化态**（H.goto 的 reload 生效后，listProbe().sh 明显大于 1508）：**程序化滚动可用** ——
 * 写 `.synofoto-list-scroll.scrollTop = scrollHeight` 立刻推进并分页加载：实测 6867
 * {n:143, sh:4010, st:0} → 写 scrollTop 3227 → {n:231, sh:6512}、42 张坏图进窗；
 * PageDown 再推到 st 4597 / sh 9014，滚到底 sh 11585；pumpX2 逐窗扫 5 窗提交 110 张。
 * ⇒ 「滚动一律推不动」是错的，**只在卡死态成立**；判据看 listProbe().sh 是否钉在 1508。
 * 另一条实测：**最尾部可能全好、缺口在中段**（6867 底部 135 张 bad 0 / loaded 135），
 * 所以别一口气拖到底，要**逐窗扫**、见坏就提交。
 * unstickList 返回 {ok, grew, changed, before, after, clicked, dir, want}；ok = grew || changed（长高了，**或装载窗口的首尾 id 换了**）。
 * 2026-11-20 实测 27242：列表一次只装 100 条（与预览尺寸无关），换序把同样 100 条换成另一头 ⇒ sh/n 都不变、
 * 只有 id 区间变（473964–474063 → 473973–474072），旧 growth-gate 把这次有用的换序判成失败。
 * **方向感知**（同日只读 A/B）：排序方向跨 reload 保留，页面可能本来就是降序 ⇒ 固定点「降序」是空操作。
 * 所以先用 H.sortDir 读当前方向（菜单里选中项图标 upload-on-btn-icon、另一项 empty-icon），再点**相反**那一项；
 * 读不出来退回点降序（旧口径），ok=false 时调用方按 stuck-window 收尾，绝不报 clean/done。
 * probe/openSort/readDir/clickDesc/clickAsc/sleep 可注入便于测试。 */
H.listProbe = async function () {
  // first/last = 当前装载窗口的首尾卡片 id，用来认「换序有没有把窗口换成另一头」。
  // 坑：id 写在 **class** 上（class="file-draggable-zone-473964"），不是 data-testid ——
  // 实测 [data-testid^="file-draggable-zone-"] 命中 0 个，[class*="file-draggable-zone-"] 命中 81 == 81 张卡片。
  return await H.G(() => H.PW().locator('body').evaluate(
    '() => { var c = document.querySelectorAll(\'[data-testid="file-clickable-area"]\'); var s = document.querySelector(".synofoto-list-scroll"); var z = document.querySelectorAll(\'[class*="file-draggable-zone-"]\'); var f = null, l = null; for (var i = 0; i < z.length; i++) { var m = /file-draggable-zone-(\\d+)/.exec(String(z[i].className || "")); if (m) { if (f == null) f = m[1]; l = m[1]; } } return { n: c.length, sh: s ? s.scrollHeight : -1, st: s ? Math.round(s.scrollTop) : -1, first: f, last: l }; }'));
};
H.sortDir = async function () {
  // 菜单**开着**时读当前排序方向：选中项的图标是 `button-icon upload-on-btn-icon`，另一项是 `button-icon empty-icon`
  // （2026-11-20 只读 A/B 实测：点降序后这两个 class 正好互换，所以它是「当前选中」标记、不是方向箭头）。
  // 两项都是 button.synofoto-menu-text-button（父 .synofoto-menu-list），没有 aria-checked / aria-selected / role 可依赖。
  // 读不出（都 empty / 两项都像选中 / 菜单不可见）一律 null —— 调用方退回旧口径，绝不猜方向。
  return await H.G(() => H.PW().locator('body').evaluate(
    '() => { var b = document.querySelectorAll("button"); var act = null; for (var i = 0; i < b.length; i++) { var t = (b[i].innerText || "").trim(); if (t !== "升序" && t !== "降序") continue; var r = b[i].getBoundingClientRect(); if (!(r.width > 0 && r.height > 0)) continue; var ic = b[i].querySelector(".button-icon"); var c = ic ? String(ic.className || "") : ""; if (c && c.indexOf("empty-icon") < 0) { if (act) return null; act = t; } } return act === "升序" ? "asc" : (act === "降序" ? "desc" : null); }'));
};
H.unstickList = async function (opts) {
  var o = opts || {};
  var probe = o.probe || H.listProbe;
  var openSort = o.openSort || (async function () {
    try { await H.G(() => H.PW().locator('button[aria-label="排序方式"]').first().click({ timeout: 5000 })); return true; }
    catch (e) { return false; }
  });
  var clickItem = function (label) {
    return H.G(() => H.PW().locator('body').evaluate(
      '() => { var it = document.querySelectorAll("button, div, li, [role=menuitem]"); var hit = null; for (var i = 0; i < it.length; i++) { var t = (it[i].innerText || "").trim(); if (t === ' + JSON.stringify(label) + ') { var r = it[i].getBoundingClientRect(); if (r.width > 0 && r.height > 0) hit = it[i]; } } if (hit) { hit.click(); return "clicked"; } return "notfound"; }'));
  };
  var clickDesc = o.clickDesc || (async function () { return await clickItem('降序'); });
  var clickAsc = o.clickAsc || (async function () { return await clickItem('升序'); });
  var readDir = o.readDir || H.sortDir;
  var sleep = o.sleep || H.sleep;
  try {
    var before = await probe();
    var opened = await openSort();
    if (!opened) return { ok: false, grew: false, changed: false, reason: 'no-sort-button', before: before };
    await sleep(600);
    // **方向感知**：排序方向跨 reload 保留，H.goto 之后页面可能本来就是降序（实测 first=474072），
    // 这时再点「降序」是空操作 ⇒ changed/grew 全 false ⇒ 装载上限外的那一截永远修不到。
    // 所以先读当前方向，再点**相反**那一项；读不出来（null/抛错）退回旧口径点降序，不让整次解钉失败。
    var dir = null;
    try { dir = await readDir(); } catch (e) { dir = null; }
    if (dir !== 'asc' && dir !== 'desc') dir = null;
    var want = dir === 'desc' ? 'asc' : 'desc';
    var clicked = want === 'asc' ? await clickAsc() : await clickDesc();
    await sleep(o.settleMs == null ? 2500 : o.settleMs);
    var after = await probe();
    var grew = !!((after && before) && ((after.sh > before.sh) || (after.n > before.n)));
    // 装载上限（实测一次只装 100 条，与预览尺寸无关）下，换序只是把**同样 100 条换成另一头**：
    // sh 与 n 都不变 ⇒ 旧 growth-gate 判 ok:false，pumpX2 于是丢弃这次其实有用的换序
    // （2026-11-20 现场 27242：升序装 473964–474063、降序装 473973–474072，缺的 9 条只在降序窗口里）。
    // 所以窗口**身份**（首尾卡片 id）变了也算成功；st 只是滚动位置，不算身份证据。
    // 旧探针只回 {n,sh,st}（没有 id）时 changed 恒 false，口径完全不变。
    var changed = !!((after && before) && after.first != null && before.first != null
      && (String(after.first) !== String(before.first) || String(after.last) !== String(before.last)));
    return { ok: grew || changed, grew: grew, changed: changed, before: before, after: after, clicked: clicked, dir: dir, want: want };
  } catch (e) {
    return { ok: false, grew: false, changed: false, reason: String((e && e.message) || e).slice(0, 80) };
  }
};

/* ---------- 页面判读 ---------- */

H.grid = () => H.PW().locator('[data-testid="file-clickable-area"]');
H.bad = () => H.PW().locator('[data-testid="file-clickable-area"]:has([data-testid="item-image-status"].synofoto-item-image-broken)');
// 坑：一个卡片有 2 个 checked 节点，别用这个计数当卡片数
H.chkNodes = () => H.PW().locator('[data-testid="file-clickable-area"]:has([data-testid="basic-selectable_0"].checked)');
// 每卡片 1 个节点，这才是可信的选中计数
H.selCount = async () => await H.G(() => H.PW().locator('[data-testid="file-clickable-area"]:has(.synofoto-selectable-wrapper.checked)').count());

/* ---------- 热路径原语 ----------
 * 实测（2026-11-10）：这个 shim 的 PW().waitForTimeout 单次往返 ~4.6s、locator.click ~5.4-7s、
 * locator.count ~4.4s，而 page.evaluate 只要 0.2-0.5s；Node 本地 setTimeout 几乎为 0。
 * 一个坏目录 70-90s 里约 44s 花在这些往返上，所以等待一律走 H.sleep，
 * 选中/计数/读菜单改走 evaluate，并且每一处快路失败都必须退回原来的慢路径。 */
H.sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
// 注意：这个 shim 的 page.evaluate(fn) 永远返回 null（实测 2026-11-10），
// 页面级求值必须走 pw.locator('body').evaluate(fn)，同步/async 都能拿到真实返回值。

// evaluate 版选中计数：与 H.selCount 同一判据（每卡片一个 checked 节点）
H.selCountFast = async function () {
  var n = await H.G(() => H.PW().locator('body').evaluate(function () {
    var a = document.querySelectorAll('[data-testid="file-clickable-area"]'), c = 0;
    for (var i = 0; i < a.length; i++) if (a[i].querySelector('.synofoto-selectable-wrapper.checked')) c++;
    return c;
  }));
  return Number(n) || 0;
};
H.selCount2 = async function () {
  try { return await H.selCountFast(); } catch (e) { return await H.selCount(); }
};

// 合成点选单张：直接点卡片里的 select-button，并在页面内轮询到 checked 生效（实测 0.3s 内生效）。
// 关键：一旦页面报「已选中」就绝不再点第二次 —— select-button 是开关，重复点会把选中取消掉
// （2026-11-10 实测：单张目录 2501/2509/2526 因此全成 sel-fail）。
H.selTap = async function (i) {
  var r = await H.G(() => H.grid().nth(i).evaluate(async function (el) {
    var on = function () { return !!el.querySelector('.synofoto-selectable-wrapper.checked'); };
    var b = el.querySelector('button[data-testid="select-button"]');
    if (!b) return { ok: on(), why: 'no-btn' };
    if (!on()) b.click();
    for (var k = 0; k < 10; k++) {
      if (on()) return { ok: true, waited: k * 150 };
      await new Promise(function (res) { setTimeout(res, 150); });
    }
    return { ok: on(), why: 'no-change' };
  }));
  return !!(r && r.ok);
};

// 合成 Shift 区间：必须打在 elementFromPoint 命中的内层元素上（打在卡片本身不冒泡到内层处理器）。
// 返回 { ok, n }：n 是页面内读到的选中数，用来判断合成事件是否真的生效。
H.selShift = async function (i) {
  var r = await H.G(() => H.grid().nth(i).evaluate(async function (el) {
    var cnt = function () {
      var a = document.querySelectorAll('[data-testid="file-clickable-area"]'), c = 0;
      for (var k = 0; k < a.length; k++) if (a[k].querySelector('.synofoto-selectable-wrapper.checked')) c++;
      return c;
    };
    var n0 = cnt();
    var r = el.getBoundingClientRect();
    var x = r.left + r.width / 2, y = r.top + r.height / 2;
    var tgt = document.elementFromPoint(x, y) || el;
    var o = { bubbles: true, cancelable: true, shiftKey: true, view: window, clientX: x, clientY: y, button: 0 };
    ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach(function (tp) {
      tgt.dispatchEvent(tp.indexOf('pointer') === 0 ? new PointerEvent(tp, o) : new MouseEvent(tp, o));
    });
    for (var k = 0; k < 8; k++) {
      var n = cnt();
      if (n > n0) return { ok: true, n: n };
      await new Promise(function (res) { setTimeout(res, 150); });
    }
    return { ok: false, n: cnt() };
  }));
  return r || { ok: false, n: 0 };
};

// 这些下标里有几张「页面自己承认已选中」。判据与 H.selCountFast 同一口径（每卡片一个 checked 节点），
// 但逐卡片回报而不是给个总数 —— pumpX2 要拿它决定「哪几张算提交出去了」。
// 读不到（shim 返回 null / 非数组）就返回 null，让调用方退回旧口径，绝不因为探针失败漏提交。
H.checkedIdx = async function (idxs) {
  var list = (idxs || []).map(Number).filter(function (i) { return i >= 0; });
  if (!list.length) return [];
  // shim 约束：源码必须「求值后是一个函数」（IIFE 会被拒）、第二个参数会被丢掉 ⇒ 数据内联
  var src = 'async function () {'
    + ' var idxs = ' + JSON.stringify(list) + ';'
    + ' var g = document.querySelectorAll(\'[data-testid="file-clickable-area"]\');'
    + ' var on = [];'
    + ' for (var i = 0; i < idxs.length; i++) {'
    + '   var el = g[idxs[i]];'
    + '   if (el && el.querySelector(\'.synofoto-selectable-wrapper.checked\')) on.push(idxs[i]);'
    + ' }'
    + ' return on;'
    + '}';
  var r = null;
  try { r = await H.G(() => H.PW().locator('body').evaluate(src)); } catch (e) { return null; }
  if (Array.isArray(r)) return r;
  if (typeof r === 'string') { try { var p = JSON.parse(r); return Array.isArray(p) ? p : null; } catch (e2) { return null; } }
  return null;
};

// 区间选择没吃满时逐张补齐（2026-11-12 实测：坏图卡片上 Shift 区间只选中首张，目录 2372/2367/2383
// 因此每批只提交 1 张，另外 2 张被旧代码记成「已提交」，同一目录再没人管 ⇒ 排空永远 stalled 1/3）。
// 只对「页面还没承认选中」的下标补点：select-button 是开关，重复点会把已选中的取消掉。
// 返回补齐后真正选中的张数；checkedIdx 读不到时原样返回 have（不放水去乱点）。
H.selFill = async function (idxs, have) {
  var cand = (idxs || []).map(Number).filter(function (i) { return i >= 0; });
  var want = cand.length, n = have || 0;
  if (!want) return n;
  var on = await H.checkedIdx(cand);
  if (on === null) return n;
  if (on.length >= want) return Math.max(n, on.length);
  for (var i = 0; i < cand.length; i++) {
    if (on.indexOf(cand[i]) >= 0) continue;
    await H.selTap(cand[i]).catch(function () { return false; });
  }
  var on2 = await H.checkedIdx(cand);
  if (!Array.isArray(on2)) return n;
  return Math.max(n, on2.length);
};

// 读右键菜单：合成 contextmenu 实测打不开（菜单为 null），只能先用 Playwright 右键，再用 evaluate 判读
H.menuInfo = async function () {
  return await H.G(() => H.PW().locator('body').evaluate(function () {
    var m = document.querySelector('.synofoto-right-click-menu');
    if (!m) return { open: false, hasGen: false };
    var b = m.getBoundingClientRect();
    var bs = m.querySelectorAll('button'), gen = false;
    for (var i = 0; i < bs.length; i++) if (String(bs[i].textContent).trim() === '生成预览') gen = true;
    return { open: b.x > 0, hasGen: gen, x: Math.round(b.x), y: Math.round(b.y) };
  }));
};

H.clickGen = async function () {
  return await H.G(() => H.PW().locator('body').evaluate(function () {
    var m = document.querySelector('.synofoto-right-click-menu');
    if (!m) return 'no-menu';
    var bs = m.querySelectorAll('button');
    for (var i = 0; i < bs.length; i++) if (String(bs[i].textContent).trim() === '生成预览') { bs[i].click(); return 'clicked'; }
    return 'no-btn';
  }));
};

H.brokenCount = async function () {
  return Number(await H.G(() => H.PW().locator('body').evaluate(function () {
    return document.querySelectorAll('[data-testid="item-image-status"].synofoto-item-image-broken').length;
  }))) || 0;
};

/* 提交确认专用的尺子（2026-11-13）：只数「当前选中的卡片里还剩几张坏图」，一次遍历同时给出
 * 选中张数与其中仍坏的张数 —— 点按钮前后各读一次，两头同源才可比。
 * 为什么不能用 H.brokenCount 判这批有没有提交出去：它数的是**全页**（实测 6863：卡片 187 张、
 * 坏图 139 张，里面混着目录封面和没选中的卡片），而本批候选数来自**快照**口径（同一目录 30），
 * 两套计数不同源 ⇒ 139→109 这种「正好少掉本批 30 张」的真实下降永远过不了 `after < 30` 的闸。
 * 读不到卡片结构、或给出 checkedBroken > checked 这种自相矛盾的数 ⇒ 返回 null，上层一律不确认。 */
H.selBroken = async function () {
  var r = await H.G(() => H.PW().locator('body').evaluate(function () {
    var a = document.querySelectorAll('[data-testid="file-clickable-area"]');
    var checked = 0, cb = 0;
    for (var i = 0; i < a.length; i++) {
      if (!a[i].querySelector('.synofoto-selectable-wrapper.checked')) continue;
      checked++;
      if (a[i].querySelector('[data-testid="item-image-status"].synofoto-item-image-broken')) cb++;
    }
    return { checked: checked, checkedBroken: cb };
  }));
  if (!r || typeof r.checked !== 'number' || typeof r.checkedBroken !== 'number') return null;
  if (!(r.checked >= 0) || !(r.checkedBroken >= 0) || r.checkedBroken > r.checked) return null;
  return { checked: r.checked, checkedBroken: r.checkedBroken };
};

// 「这批提交出去了」的判据（纯函数，可单测）：prev=上一次读数，cur=这一次读数。
// 只认三种证据：① 选中仍坏的张数**降了**；② 两次读数都是「选中 > 0 且一张都不坏」（页面自己说干净，
// 快照口径滞后时不放行到右键去重提）；③ 没有 prev 时一律不确认 —— 确认至少要有两次同源读数。
// checked === 0（选中丢了/压根没选中）永远不确认：0/0 是没选中时的天然状态，不是提交成功的证据。
H.genConfirmed = function (prev, cur) {
  if (!cur || !(cur.checked > 0) || !prev) return false;
  if (cur.checkedBroken < prev.checkedBroken) return true;
  return cur.checkedBroken === 0 && prev.checkedBroken === 0;
};

/* ---------- 弹窗护栏（2026-11-12 补跑事故后新增，改之前务必读完） ----------
 * 事故：gap 补跑期间用户页面弹出「在删除之前启用回收站」。触发路径无法事后取证（L.tr 随 kernel
 * 回收丢了，且全树重数确认 0 个目录 / 0 条条目丢失），但库里确实存在两条能造成它的路径：
 *   ① genPreview2 的右键失败分支直接 `continue`，**不关残留的右键菜单** —— 菜单第一项就是「删除」，
 *      下一次 scrollIntoView / 翻页点击落在菜单上就是真删；
 *   ② 旧 dialogOpen / dismissDialog 对整份 document 扫第一个「确定」按钮并**直接点下去** ——
 *      那正是删除确认框的按钮。
 * 现在三条硬规则：
 *   ① 只认「真正可见的对话框节点」的文案。ReactModal 关掉后节点仍留在 DOM 且带 --after-open 类，
 *      按 button 文本全表扫必然误判（实测会一路报 open）；必须查 rect + computed style。
 *      反过来也成立：**零尺寸的祖先不一定藏住了内容** —— 开着的配额弹窗外面套着宽 0 的
 *      `synofoto-modal-with-mask` 门户，而它的 overlay 是 fixed 全屏（2026-11-13 实测漏判）。
 *      零尺寸祖先只算「直接 overlay」或「内容没有 fixed 逃逸」这两种（见 dialogTexts 的 ancHidden）。
 *   ② 文案命中危险词一律 danger：库的任何函数都不许点它的按钮，只回报给上层停机。
 *   ③ 只有配额弹窗（提到「生成预览」且「最多可以新增」）才允许 dismissDialog 点「确定」，
 *      其它一律 clicked:false。识别不了的弹窗按 danger 同等处置（见 H.dialogGate）。
 * 页面侧只负责「找可见对话框 + 取文案」，分类留给 node 侧纯函数 H.classifyDialog —— 判据只有一份，可单测。
 */

// 纯函数：给一段弹窗文案分类。危险词优先于配额判据（同时提到「删除」和「生成预览」时按 danger）。
H.classifyDialog = function (text) {
  var t = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  if (!t) return 'none';
  if (/(删除|移除|回收站|清空|永久|格式化|注销|退出登录|登出|卸载|delete|remove|recycle|wipe|sign out|log out|uninstall)/i.test(t)) return 'danger';
  if (t.indexOf('生成预览') >= 0 && /(最多可以新增|每个空间最多|待处理预览任务|超过)/.test(t)) return 'quota';
  return 'other';
};

// 可见对话框的候选选择器（页面改版时改这里；判可见一律走 vis()）
H.DIALOG_SEL = '[role="dialog"],[role="alertdialog"],.ReactModal__Content,.synofoto-dialog,.synofoto-message-dialog';

H.dialogTexts = async function () {
  var r = null;
  try {
    r = await H.G(() => H.PW().locator('body').evaluate(function () {
      var vis = function (el) {
        if (!el) return false;
        var b = el.getBoundingClientRect();
        if (!(b.width > 10 && b.height > 10)) return false;
        var cs = window.getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
        if (Number(cs.opacity) === 0) return false;
        return true;
      };
      // ReactModal 的 overlay 隐藏（display:none）时里面的 Content 也可能还留着尺寸，要一起查祖先。
      // 但「祖先 rect 小」不等于「藏住了内容」（2026-11-13 实测漏判开着的配额弹窗）：
      //   开着的配额弹窗 = content(static) → overlay(fixed 全屏) → 门户外壳
      //   `ReactModalPortal synofoto-modal-with-mask`(static, **宽 0**, overflow visible)。
      //   零宽外壳裁剪不到 fixed 的 overlay，弹窗其实开着；旧判据把它当隐藏掩码 ⇒ visibleDialog 报 none。
      //   关着没卸载的菜单 = content(absolute 仍有尺寸) → overlay(static, **0x0**)：
      //   这个 0x0 的直接 overlay 才真能藏住内容，必须继续滤掉（否则「关于注销」会被报成 danger）。
      // 所以零尺寸祖先只在两种情况下算隐藏：它是内容的直接 overlay，或内容一路到它都没有 fixed 逃逸。
      var ancHidden = function (el) {
        var n = el, hops = 0, fixed = false;
        while (n && hops++ < 8) {
          if (window.getComputedStyle(n).position === 'fixed') fixed = true;
          var p = n.parentElement;
          if (p && /ReactModal__Overlay|modal-mask|mask/.test(String(p.className || ''))) {
            var cs = window.getComputedStyle(p);
            if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return true;
            var b = p.getBoundingClientRect();
            if (!(b.width > 10 && b.height > 10) && (p === el.parentElement || !fixed)) return true;
          }
          n = p;
        }
        return false;
      };
      var sel = '[role="dialog"],[role="alertdialog"],.ReactModal__Content,.synofoto-dialog,.synofoto-message-dialog';
      var nodes = document.querySelectorAll(sel), out = [];
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        if (!vis(el) || ancHidden(el)) continue;
        var t = String(el.textContent || '').replace(/\s+/g, ' ').trim();
        if (t) out.push(t.slice(0, 400));
      }
      return out;
    }));
  } catch (e) { return []; }
  return Array.isArray(r) ? r : [];
};

// 回报页面上「真正可见」的弹窗分类：{kind:'none'|'danger'|'quota'|'other', texts:[...]}
// danger 永远优先 —— 宁可整批不提交，也绝不让代码碰到删除/回收站确认框。
H.visibleDialog = async function () {
  var ts = await H.dialogTexts();
  var kinds = ts.map(H.classifyDialog);
  var pick = function (k) { return kinds.indexOf(k) >= 0 ? k : null; };
  var kind = pick('danger') || pick('quota') || pick('other') || 'none';
  return { kind: kind, texts: ts };
};

// 提交前的最后一道闸。other 与 danger 同样拦：正常跑批期间页面不该有弹窗，判不准就当有危险。
// 传输层报错时 dialogTexts 返回 []（放行）—— 真弹窗挡着的话后面的点击本来就落不下去。
H.dialogGate = async function () {
  var d = await H.visibleDialog();
  if (d.kind === 'danger' || d.kind === 'other') return { ok: false, kind: d.kind, texts: d.texts };
  return { ok: true, kind: d.kind, texts: d.texts };
};

// 兼容老调用点：只有「配额弹窗」才算挡住提交的弹窗；danger/other 由 H.dialogGate 负责拦。
H.dialogOpen = async function () { return (await H.visibleDialog()).kind === 'quota'; };

// 只关配额弹窗：确定按钮必须位于「文案命中 quota 的那个可见对话框」内部。
// danger / other / 找不到 → 一个按钮都不碰，返回 {kind, clicked:false} 让上层停机回报。
H.dismissDialog = async function () {
  var d = await H.visibleDialog();
  if (d.kind !== 'quota') return { kind: d.kind, clicked: false };
  var src = '(function(){ var want=' + JSON.stringify(d.texts) + ';'
    + 'var vis=function(el){ if(!el)return false; var b=el.getBoundingClientRect();'
    + ' if(!(b.width>10&&b.height>10))return false; var cs=window.getComputedStyle(el);'
    + ' return !(cs.display==="none"||cs.visibility==="hidden"||Number(cs.opacity)===0); };'
    + 'var sel=' + JSON.stringify(H.DIALOG_SEL) + ';'
    + 'var ds=document.querySelectorAll(sel);'
    + 'for(var i=0;i<ds.length;i++){ var el=ds[i]; if(!vis(el))continue;'
    + ' var t=String(el.textContent||"").replace(/\\s+/g," ").trim().slice(0,400);'
    + ' if(want.indexOf(t)<0)continue;'
    + ' var bs=el.querySelectorAll("button");'
    + ' for(var k=0;k<bs.length;k++){ var x=String(bs[k].textContent||"").replace(/\\s+/g,"").trim();'
    + '  if(x==="确定"||x==="OK"||x==="Ok"||x==="ok"){ bs[k].click(); return true; } }'
    + '}'
    + 'return false; })';
  var clicked = false;
  try { clicked = !!(await H.G(() => H.PW().locator('body').evaluate(src))); } catch (e) { clicked = false; }
  return { kind: d.kind, clicked: clicked };
};

// 关掉可能残留的右键菜单。合成 contextmenu 关不掉（实测），Playwright 的 Escape 能；
// 吞错 —— 关不掉也不该打断提交判定，但调用点必须已经决定不再往这块区域点。
H.dismissMenu = async function () {
  try { await H.G(() => H.PW().locator('body').press('Escape')); } catch (e) {}
  await H.sleep(250);
};
// 一次快照取全部判据：6 次 locator.count 在这个 shim 里太慢，而且要与 pumpX2 的判读源保持一致。
// loaded 才是「预览真的生成完」的信号；bad/nosrc 在点完「生成预览」的同一秒就会归零。
H.st = async function () {
  var s = await H.snap(), ps = H.parse(s);
  return {
    all: ps.length,
    bad: ps.filter(function (p) { return p.broken; }).length,
    loaded: ps.filter(function (p) { return p.loaded; }).length,
    nosrc: ps.filter(function (p) { return p.noSrc; }).length,
    checked: ps.filter(function (p) { return p.checked; }).length,
    folders: s.split('folder-draggable-zone-').length - 1,
    total: H.totalFrom(s),
    // 真空目录显示「无项目」而不是「0 个项目」（实测 2249），必须认这个标记，否则闸门会永久卡住
    emptyView: s.indexOf('data-testid="empty-view-wrapper"') >= 0
  };
};
H.clearSel = async function () { await H.G(() => H.PW().locator('body').press('Escape')); await H.sleep(500); };
H.totalFrom = function (src) { var m = String(src).match(/(\d+)\s*个项目/); return m ? parseInt(m[1], 10) : null; };
H.totalShown = async () => H.totalFrom(await H.G(() => H.PW().domSnapshot({ depth: 30 })));

// 渲染闸门：URL 对了不代表瓦片好了。实测 goto 后 11s 仍可能 all=0/folders=0 而 total=2。
// 不等就判「空叶子」会把整支子目录静默丢掉（2026-11-08 的 414 事故同类）。
// 返回 ok:false 时上层必须暂停，绝不标 done。
H.waitRender = async function (deadline, graceMs, intMs) {
  var t0 = Date.now(), grace = graceMs == null ? 25000 : graceMs, gap = intMs || 2000, st = null;
  while (true) {
    st = await H.st();
    if (st.all > 0 || st.folders > 0) return { ok: true, st: st, waited: Date.now() - t0 };
    if (st.total === 0 || st.emptyView) return { ok: true, empty: true, st: st, waited: Date.now() - t0 };   // 页面明确显示空（「0 个项目」或「无项目」）
    // total 为 null（还没渲染出计数）或有项目却看不到瓦片：都只能继续等
    if (Date.now() - t0 >= grace || Date.now() > deadline - 60000) {
      return { ok: false, reason: 'not-rendered', st: st, waited: Date.now() - t0 };
    }
    await H.sleep(gap);
  }
};

/* ---------- 预览尺寸：大目录必须 medium，small 会把新鲜初始化的虚拟列表钉死 ----------
 * 实测（2026-11-14，目录 6867 / 905 项，只读诊断零提交，同日两次独立复现）：
 *   small + H.goto（含整页 reload）⇒ listProbe {n:100, sh:1508, st:0}；写 scrollTop 只到 725
 *   （=1508−783）就被夹回、sh 不增长 ⇒ **尾部永远加载不出来**（这就是「大目录尾部修不到」的根因）。
 *   medium + H.goto ⇒ {n:81, sh:2526}（同样只初始化首屏），但写 scrollTop 会**分页加载**
 *   ⇒ {n:135, sh:6970, st:1743}，尾部可达；在钉死态直接切 medium 也能当场解钉（1508→4748，不必再 reload）。
 *   注意：**已分页**的列表上切 small 不会钉死（{n:135, sh:11585} 仍能滚到底）——
 *   钉死只在「新鲜初始化 + small」时出现，别拿已分页态的 A/B 外推（第一次 A/B 就是这么看错的）。
 * ⇒ 需要逐窗扫的大目录（pumpX2 / audit）一律 medium；small 只留给人工配方与一屏装得下的场合。
 * 两次 click 都吞错（按钮可能不存在），调完要复测窗口容量：单窗容量随视口变化（81/100/135/143/198 都实测过）。 */
H.thumbSize = async function (kind) {
  var pw = H.PW();
  await H.G(() => pw.locator('button[aria-label="更改预览大小"]').first().click({ timeout: 5000 })).catch(() => {});
  await H.sleep(800);
  await H.G(() => pw.locator('[aria-label="' + kind + ' thumbnail size"]').first().click({ timeout: 5000 })).catch(() => {});
  await H.sleep(1500);
  await H.G(() => pw.locator('body').press('Escape')).catch(() => {});
};
H.sizeSmall = async function () { await H.thumbSize('small'); };
H.sizeMedium = async function () { await H.thumbSize('medium'); };

H.parse = function (src) {
  var cs = String(src).split('data-testid="file-clickable-area"'), out = [];
  for (var i = 1; i < cs.length; i++) {
    var c = cs[i], seg = c.slice(0, 3000), idm = c.match(/file-draggable-zone-(\d+)/);
    out.push({
      idx: i - 1, id: idm ? idm[1] : null,
      broken: /synofoto-item-image-broken/.test(seg),     // 照片与视频共用该判据
      video: /synofoto-item-image-video/.test(seg),
      loaded: /synofoto-item-image-loaded/.test(seg),
      noSrc: !(/data-testid="item-image"[^>]*src=/.test(seg)),
      checked: /synofoto-selectable-wrapper[^"]*checked/.test(c.slice(0, 1200))
    });
  }
  return out;
};

// 页面改版 / 首次部署时先跑它，确认判据仍能命中，并采样 testid 供子目录选择器固化
H.probe = async function () {
  var s = await H.snap();
  var ids = {}, m, re = /data-testid="([^"]+)"/g;
  while ((m = re.exec(s)) && Object.keys(ids).length < 200) ids[m[1]] = (ids[m[1]] || 0) + 1;
  var ps = H.parse(s);
  return {
    tiles: ps.length,
    broken: ps.filter(p => p.broken).length,
    videos: ps.filter(p => p.video).length,
    noSrc: ps.filter(p => p.noSrc).length,
    totalShown: await H.totalShown().catch(() => null),
    st: await H.st().catch(() => null),
    selCount: await H.selCount().catch(() => null),
    testids: Object.keys(ids).sort()
  };
};

/* ---------- 选择 + 提交 ---------- */

H.selSpan3 = async function (first, last) {
  var pw = H.PW(), g = H.grid();
  await H.clearSel();
  await H.G(() => g.nth(first).scrollIntoViewIfNeeded()).catch(() => {});
  var n = 0;
  // 快路：evaluate 里点 select-button，页面内轮询到 checked；一旦页面确认选中，绝不再点第二次
  var okTap = await H.selTap(first).catch(() => false);
  if (okTap) { n = await H.selCount2(); if (n < 1) n = 1; }   // 计数慢一拍时信任页面状态
  if (n < 1) {
    // 慢路径：Playwright 点 select-button。
    // 单张不能靠 Space：实测（2026-11-10，目录 7047）focus() 之后 document.activeElement 仍是 null，
    // Space 打在 body 上一个也没选中；同页点 select-button 立刻选中。53 个 total=1 的目录因此全成 sel-fail。
    await H.G(() => g.nth(first).locator('button[data-testid="select-button"]').first().click({ force: true, timeout: first === last ? 4000 : 6000 })).catch(() => {});
    await H.sleep(first === last ? 700 : 400);
    n = await H.selCount2();
  }
  if (n < 1) {   // select-button 不可达时退回 focus+Space
    await H.G(() => g.nth(first).focus()).catch(() => {});
    await H.G(() => pw.locator('body').press('Space')).catch(() => {});
    await H.sleep(first === last ? 700 : 600);
    n = await H.selCount2();
  }
  if (n < 1) return 0;
  if (last > first) {
    await H.G(() => g.nth(last).scrollIntoViewIfNeeded()).catch(() => {});
    var sh = await H.selShift(last).catch(() => null);
    if (sh && sh.ok) { var n2 = await H.selCount2(); if (n2 > n) return n2; }   // 合成 Shift 生效
    // 合成 Shift 没生效（或读数是旧值）：退回 Playwright Shift 点击
    await H.G(() => g.nth(last).click({ modifiers: ['Shift'], force: true, timeout: 6000 })).catch(() => {});
    await H.sleep(800);
    return await H.selCount2();
  }
  return n;
};

// 按 id 直选坏图（2026-11-15）：一次 evaluate 点掉「目标 id 里仍坏且未选中」的卡片 select-button。
// 为什么不用 selSpan3 的 Shift 区间：区间会把首末坏图之间的好图也一起选中（实测 22 张坏图选成 72 张），
// 连带提交挤占 120 空间配额；且 selSpan3 内部 scrollIntoViewIfNeeded 会滚走虚拟窗口使快照下标失效。
// 直选按 id 命中、不滚动、不过选，一次桥往返选完整批（不像逐张 Playwright ~6.7s/张）。
// 返回 {clicked, n}：clicked 是页面承认选中的目标 id（含本来就已选中的）；读不到时退空集，上层据此重试/判 stuck。
H.selBrokenIds = async function (ids) {
  var list = (ids || []).map(String).filter(function (x) { return x.length; });
  if (!list.length) return { clicked: [], n: 0 };
  var tset = {}; list.forEach(function (x) { tset[x] = 1; });
  // shim 约束：源码必须「求值后是一个函数」（IIFE 会被拒）、第二个参数会被丢掉 ⇒ 数据内联
  var src = 'async function () {'
    + ' var tset = ' + JSON.stringify(tset) + ';'
    + ' var cards = document.querySelectorAll(\'[data-testid="file-clickable-area"]\');'
    + ' var clicked = [];'
    + ' for (var i = 0; i < cards.length; i++) {'
    + '   var c = cards[i]; var m = c.innerHTML.match(/file-draggable-zone-(\\d+)/); if (!m) continue;'
    + '   var cid = m[1]; if (!tset[cid]) continue;'
    + '   if (!c.querySelector(\'.synofoto-item-image-broken\')) continue;'   // 只选坏图，好图不碰（不过选）
    + '   var on = !!c.querySelector(\'.synofoto-selectable-wrapper.checked\');'
    + '   var b = c.querySelector(\'button[data-testid="select-button"]\');'
    + '   if (b && !on) b.click();'   // select-button 是开关：已选中绝不再点（再点会取消选中）
    + '   if (c.querySelector(\'.synofoto-selectable-wrapper.checked\')) clicked.push(cid);'
    + ' }'
    + ' return { clicked: clicked, n: clicked.length };'
    + '}';
  var r = null;
  try { r = await H.G(() => H.PW().locator('body').evaluate(src)); } catch (e) { return { clicked: [], n: 0 }; }
  if (r && Array.isArray(r.clicked)) return { clicked: r.clicked.map(String), n: r.clicked.length };
  if (typeof r === 'string') { try { var p = JSON.parse(r); if (p && Array.isArray(p.clicked)) return { clicked: p.clicked.map(String), n: p.clicked.length }; } catch (e2) {} }
  return { clicked: [], n: 0 };
};

// 按条目 id 强选（2026-11-23，nosrc 第三态）：与 selBrokenIds 同形，但**去掉 broken 过滤**。
// nosrc 卡片既没挂 synofoto-item-image-broken 也没 loaded，按 broken 选一张都选不到（dom-notes 陷阱 40）。
// 其余护栏一条不减：只点「目标 id 命中」的卡片、已 checked 绝不再点（select-button 是开关）、
// 绝不滚动虚拟列表（滚动会让快照下标失效）；cap 是「本次还能选几张」，本窗贪心选满就停，
// 防超选挤占每空间 120 条待处理配额。返回 {clicked, n}，读不到/抛错一律退空集。
H.FORCE_CAP = 90;                 // < 120 空间配额，留出别的目录已在排队的余量
H.FORCE_MAX_WINDOWS = 14;
H.FORCE_DWELL_MS = 1500;
H.FORCE_ENTER_TRIES = 5;          // 实测 goto 后常读到 {all:0,total:null}+转圈，第 3 次才渲染
H.FORCE_ENTER_WAIT_MS = 6000;
H.selNeedIds = async function (ids, cap) {
  var list = (ids || []).map(String).filter(function (x) { return x.length; });
  if (!list.length) return { clicked: [], n: 0 };
  var lim = Math.max(1, Number(cap == null ? H.FORCE_CAP : cap) || 1);
  var tset = {}; list.forEach(function (x) { tset[x] = 1; });
  // shim 约束：源码必须「求值后是一个函数」（IIFE 会被拒）、第二个参数会被丢掉 ⇒ 数据内联
  var src = 'async function () {'
    + ' var tset = ' + JSON.stringify(tset) + '; var cap = ' + lim + ';'
    + ' var cards = document.querySelectorAll(\'[data-testid="file-clickable-area"]\');'
    + ' var clicked = [];'
    + ' for (var i = 0; i < cards.length; i++) {'
    + '   var c = cards[i]; var m = c.innerHTML.match(/file-draggable-zone-(\\d+)/); if (!m) continue;'
    + '   var cid = m[1]; if (!tset[cid]) continue;'   // 只点目标 id，非目标不碰（不按 broken 过滤）
    + '   var on = !!c.querySelector(\'.synofoto-selectable-wrapper.checked\');'
    + '   var b = c.querySelector(\'button[data-testid="select-button"]\');'
    + '   if (b && !on) b.click();'   // 开关：已选中绝不再点（再点会取消选中）
    + '   if (c.querySelector(\'.synofoto-selectable-wrapper.checked\')) clicked.push(cid);'
    + '   if (clicked.length >= cap) break;'   // 本窗贪心选满就停
    + ' }'
    + ' return { clicked: clicked, n: clicked.length };'
    + '}';
  var r = null;
  try { r = await H.G(() => H.PW().locator('body').evaluate(src)); } catch (e) { return { clicked: [], n: 0 }; }
  if (r && Array.isArray(r.clicked)) return { clicked: r.clicked.map(String), n: r.clicked.length };
  if (typeof r === 'string') { try { var p = JSON.parse(r); if (p && Array.isArray(p.clicked)) return { clicked: p.clicked.map(String), n: p.clicked.length }; } catch (e2) {} }
  return { clicked: [], n: 0 };
};

// 工具条里的「生成预览」：选中之后 DOM 里就存在这个按钮（不在右键菜单里，被 park 在 x=-49992，
// 视觉隐藏但 JS click 有效）。实测（2026-11-11，目录 2709 选 29 张）：点它之后 broken 29→0、
// drain 判 converted 29/29，与右键菜单提交完全等效，却省掉一次 5-7s 的真实右键。
// 只认非菜单里的那个，避免和右键菜单的按钮互相干扰。
H.genToolbar = async function () {
  return await H.G(() => H.PW().locator('body').evaluate(function () {
    var bs = document.querySelectorAll('button'), t = null;
    for (var i = 0; i < bs.length; i++) {
      if (String(bs[i].textContent || '').trim() !== '生成预览') continue;
      if (bs[i].closest && bs[i].closest('.synofoto-right-click-menu')) continue;
      t = bs[i]; break;
    }
    if (!t) return 'no-btn';
    t.click();
    return 'clicked';
  }));
};

// 右键候选必须来自「本批要提交的 broken 下标」，不能用快照里的旧 checked 状态
// 右键菜单只能由 Playwright 的真实右键打开（合成 contextmenu 实测无效）；
// 之后的「读菜单 / 点生成预览 / 判弹窗」全部用 evaluate，省掉每次 2-4s 的往返。
// 「工具条点击是否生效」的确认预算：broken class 的消失可以晚于提交本身（实测 6868 到 ~4.2s 才归 0，
// 4730/4762/4796 因此在 900ms 首读上被判成没提交）。GEN_CONFIRM_MS 是**总预算**、GEN_POLL_MS 是间隔，
// 扣掉确认本身要花的往返（每次坏图读取 2–8s）后，实测落在 1–2 次复读内。
H.GEN_CONFIRM_MS = 6000;
H.GEN_POLL_MS = 1500;
H.genPreview2 = async function (ps) {
  var pw = H.PW(), g = H.grid(), idxs = [];
  ps.forEach(function (p, k) { if (p.broken && p.id) idxs.push(k); });
  if (!idxs.length) ps.forEach(function (p, k) { if (p.checked) idxs.push(k); });
  if (!idxs.length) return { ok: false, reason: 'no-cand' };
  /* 快路：先点工具条按钮。「提交成功」的判据是**选中卡片里仍坏的张数**下降（H.selBroken 两头同源），
   * 不是全页坏图数 —— 后者混着目录封面与没选中的卡片，跟本批候选数根本不可比（见 H.selBroken 注释）。
   * 按钮不存在时（页面改版/未选中）**一次确认读数都不花**，直接退回右键路径。 */
  var tb = await H.genToolbar().catch(() => 'err');
  if (tb === 'clicked') {
    await H.sleep(900);
    if (await H.dialogOpen()) {           // 配额拒绝：整批被驳回，绝不能再用右键重提一遍
      await H.dismissDialog();
      return { ok: false, dialog: true, via: 'toolbar' };
    }
    // 基线之后按 GEN_POLL_MS 复读：broken class 的消失可以晚于提交本身。实测曲线（2026-11-13，
    // 目录 6868 选 56 张点工具条后逐 ~800ms 复读）13ms / 844 / 1668 / 2492 / 3313 全不降，
    // **4163ms 才归 0**；6863 本批 30 张提交成功、全页坏图 139→109 却过不了旧闸。
    // 首读没降就误判「没提交」⇒ 退右键慢路 ⇒ 菜单又打不开 ⇒ `gp-no-menu` + `sent:0` +
    // 整格 SUBMIT_BLOCKED（实测 4730/4762/4796/4835/6863，事后逐项 HEAD 全绿）。
    var prevSb = await H.selBroken().catch(() => null);
    // 点击后所有读数一起数「选中还在不在」：提交会清空页面的选中集合，而右键慢路不会。
    // 实测（2026-11-13，游标根 2752 的 4848/4849/4850/4851）：genToolbar 返回 clicked，之后
    // selBroken 五连读全是 {checked:0, checkedBroken:0}，预算用尽退右键 ⇒ 菜单当然打不开 ⇒
    // 旧代码记 blocked:'gp-no-menu' + sent:0 + SUBMIT_BLOCKED；而 19s 后这些条目 cache_key 全换、
    // HEAD 四零 —— 提交其实生效了，只是**没有任何一条 DOM 读数能指出它**（选中已经没了，
    // 「坏图数下降」这根尺子当场失效），整条游标因此每个目录白多烧一格。
    // 签名要求：本批是页面承认选中的（idxs 来自 checkedIdx 过滤后的卡片）且**每一次**点击后读数都是 checked===0；
    // 有一次读到 checked>0（选中没清空）就不算，照旧退回右键。最终结果仍由排空与逐项 HEAD 判定。
    var clearedReads = (prevSb && prevSb.checked === 0) ? 1 : 0;
    var sawSelected = (prevSb && prevSb.checked > 0) ? 1 : 0;
    var polls = Math.max(1, Math.ceil(H.GEN_CONFIRM_MS / H.GEN_POLL_MS));
    for (var pk = 0; pk < polls; pk++) {
      await H.sleep(H.GEN_POLL_MS);
      var curSb = await H.selBroken().catch(() => null);
      if (H.genConfirmed(prevSb, curSb))
        return { ok: true, via: 'toolbar', dialog: false, confirmed: 'poll-' + (pk + 1), sel: curSb };
      if (curSb) { prevSb = curSb; if (curSb.checked === 0) clearedReads++; else sawSelected++; }
    }
    // 预算烧完仍未确认：退右键之前最后看一眼弹窗 —— 配额拒绝也可能晚一拍出现，
    // 那一刻整批是被驳回的，绝不能再拿右键重提一遍。
    if (await H.dialogOpen().catch(() => false)) {
      await H.dismissDialog();
      return { ok: false, dialog: true, via: 'toolbar' };
    }
    if (idxs.length > 0 && clearedReads > 0 && sawSelected === 0)
      return { ok: true, via: 'toolbar', dialog: false, confirmed: 'selection-cleared', sel: { checked: 0, checkedBroken: 0 }, want: idxs.length };
  }
  var tryIdx = [idxs[0], idxs[idxs.length - 1], idxs[Math.floor(idxs.length / 2)]];
  // 慢路要真的右键点卡片：屏幕上若挂着认不出来的弹窗（非配额），先停下来，别往那块区域点
  if (tb === 'clicked') {
    var g0 = await H.dialogGate();
    if (!g0.ok) return { ok: false, reason: 'dialog-blocking', kind: g0.kind };
  }
  for (var j = 0; j < tryIdx.length; j++) {
    // 上一轮可能留下没提交成的右键菜单，先关掉再点 —— 菜单第一项是「删除」，
    // 「残留菜单 + 下一次 scrollIntoView/click」就是莫名弹出删除框的候选路径（2026-11-12）。
    if (j > 0) await H.dismissMenu();
    var t = g.nth(tryIdx[j]);
    await H.G(() => t.scrollIntoViewIfNeeded()).catch(() => {});
    await H.G(() => t.click({ button: 'right', force: true, timeout: 5000 })).catch(() => {});
    await H.sleep(900);
    var mi = await H.menuInfo().catch(() => null);
    if (!mi || !mi.open) continue;                       // x=-50000 表示菜单被 parked，等于没打开
    // 菜单里没有「生成预览」＝这不是能提交的卡片（目录封面/其它类型）：关掉，绝不留给下一次点击
    if (!mi.hasGen) { await H.dismissMenu(); continue; }
    var badBefore = await H.brokenCount().catch(() => -1);
    await H.clickGen().catch(() => 'err');
    await H.sleep(900);
    if (await H.dialogOpen()) {   // 配额弹窗：整批已被拒绝
      await H.dismissDialog();
      return { ok: false, dialog: true, usedIndex: tryIdx[j] };
    }
    // 校验「生成预览」真的生效：坏图 class 应当减少；没变就退回 Playwright 点一次（慢但可信）
    var badAfter = await H.brokenCount().catch(() => -1);
    if (badBefore < 0 || badAfter < 0 || badAfter >= badBefore) {
      await H.G(() => pw.getByRole('button', { name: '生成预览', exact: true }).first().click({ timeout: 4000 })).catch(() => {});
      await H.sleep(900);
      if (await H.dialogOpen()) {
        await H.dismissDialog();
        return { ok: false, dialog: true, usedIndex: tryIdx[j] };
      }
    }
    return { ok: true, via: 'menu', usedIndex: tryIdx[j], dialog: false };
  }
  await H.dismissMenu();   // 三次都没打开可用菜单：别把残留菜单留给上层的下一次点击/翻页
  return { ok: false, reason: 'no-menu' };
};

/* ---------- 排空 ---------- */

// 纯判据：null=继续等，否则给出结束原因。
// 坑（实测 folder 4112，16 张坏图）：点完「生成预览」的同一秒 broken class 就消失、src 就有了，
// 但 loaded 只有 2/16。所以 bad===0 / nosrc===0 都不能当完成信号，唯一可信的是 loaded >= all。
H.drainDecide = function (sample, ctx, opts) {
  var st = sample || {}, c = ctx || {}, o = opts || {};
  var all = st.all || 0, loaded = st.loaded || 0, folders = st.folders || 0;
  var elapsed = c.elapsed || 0, total = o.total || 0;
  var maxMs = o.maxMs == null ? 180000 : o.maxMs;
  var minDwell = o.minDwellMs == null ? 8000 : o.minDwellMs;
  var grace = o.renderGraceMs == null ? 20000 : o.renderGraceMs;
  var stallNeed = o.stallNeed == null ? 6 : o.stallNeed;

  // 1) 全部瓦片 loaded，且不是刚提交完的瞬时假信号
  if (all > 0 && loaded >= all && elapsed >= minDwell) return 'converted';

  // 2) 一张图片瓦片都没有：区分「只有子目录的空目录」与「有图但还没渲染出来」
  if (all === 0) {
    if (elapsed < grace) return null;
    if (total === 0) return 'empty';
    if (folders >= total) return 'empty';
    return 'not-rendered';   // 绝不能当成完成
  }

  // 3) 未齐：看 loaded 有没有在推进（旧版看 bad，提交后 bad 恒为 0，永远判不出停滞）
  var h = Array.isArray(c.hist) ? c.hist : [];
  var win = h.slice(-stallNeed).map(function (x) { return (x && x.loaded) || 0; }).concat([loaded]);
  if (win.length > stallNeed) {
    var progressed = false;
    for (var i = 1; i < win.length; i++) { if (win[i] > win[i - 1]) { progressed = true; break; } }
    if (!progressed) return 'stalled';
  }

  if (elapsed > maxMs) return 'timeout';
  return null;
};

// 等当前目录的预览转换真正完成。判据全部交给纯函数 H.drainDecide，便于回归测试。
// 返回 reason ∈ converted | empty | not-rendered | stalled | timeout（不再有 zero：bad=0 不等于完成）
H.drain = async function (maxMs, stallNeed, intMs, opts) {
  var o = opts || {}, t0 = Date.now(), hist = [], gap = intMs || 8000;
  var rule = {
    total: o.total || 0, maxMs: maxMs, stallNeed: stallNeed || 6,
    minDwellMs: o.minDwellMs == null ? 8000 : o.minDwellMs,
    renderGraceMs: o.renderGraceMs == null ? 20000 : o.renderGraceMs
  };
  while (true) {
    var st = await H.st();
    var prev = hist.slice(); hist.push(st); if (hist.length > 60) hist.shift();
    var reason = H.drainDecide(st, { elapsed: Date.now() - t0, hist: prev }, rule);
    if (reason) {
      return {
        reason: reason, bad: st.bad, loaded: st.loaded, all: st.all, nosrc: st.nosrc, folders: st.folders,
        waited: Date.now() - t0, samples: hist.length, hist: hist.map(function (x) { return x.loaded; })
      };
    }
    await H.sleep(gap);
  }
};

// 尾巴预算：外层循环进脏目录之前，用它判断「剩下的窗口够不够跑完这个目录」。
// 成本模型来自实测（满窗 30~38）：脏目录固定开销 ~17s（导航 3.3 + 安定 1 + 选择 4 + 工具条 1.5 + 排空 minDwell 8），
// 之后约 1.1s/张（扩展的转换速率，硬下限）。写死 250s 会让只有几十张图的目录也白占窗口，
// 每格扔掉 ~200s；2026 二轮有 845 个目录要跑，照旧口径要多烧近两小时。
// 地板取 H.smallBudget().window：外层放行的窗口必须真的够内层跑完，
// 小于它等于外层放行、submitAndDrain 自己拒提，白花一次导航。见 scripts/test_tail_reserve.mjs。
// 小目录（一屏装得下）的窗口切分。外层 tailReserve 的地板就是这里的 window，
// 两边必须来自同一个数，否则会出现「外层放行、submitAndDrain 拒提」的饿死
// （2026-11-11 审计 4 实测：2526/2528/2529/2530/2532 五个 1-5 项目录全吃 SUBMIT_BUDGET）。
//   safety  12s：留给 persist + 复验 + 收尾（大目录的 90s 是给弹栈/多轮用的，小目录白占）
//   reserve 20s：drainNode 的最低排空预算（goto 3.3 + minDwell 8 + 至少一轮 8s 轮询）
//   minPump 30s：pumpX2 进窗口前先扣 20s 截止，且 goto/snap 自己就吃掉 3~5s
//   slack    8s：外层判定到内层取时之间真实花掉的几秒（安定闸门、上一次 persist）；
//                没有它，边界上永远差几毫秒被判拒提，等于把饿死又请回来
H.smallBudget = function () {
  var b = { safety: 12000, reserve: 20000, minPump: 30000, slack: 8000 };
  b.window = b.safety + b.reserve + b.minPump + b.slack;   // 派生，别手写第二个数
  return b;
};

H.tailReserve = function (total) {
  var n = Math.min(Math.max(0, Number(total) || 0), 120);   // >120 是大目录，走另一条截止线
  return Math.max(H.smallBudget().window, 20000 + 1200 * n);
};

// processTree 的 enter / exit 共用这一份提交口径，别让两处走偏：
//   atReady：上层刚 goto + 过渲染闸门 + 拍过快照，pumpX2 再导航一次要白烧 ~41s（实测 7333 elapsed 41678）
//   小目录（<=120 项，一屏装得下）按 smallBudget 放行；大目录仍用 90s+120s 的默认口径。
// 不这么做的后果：300s 的格子被前置开销吃掉 41.6s，再扣 210s 只剩 48s 给 pump，
// 而 pumpX2 的预算闸是 budgetMs-20000 ≈ 28s < 41.6s 前置 —— 第一批都没提交就 blocked='budget'。
H.treeSubmitOpts = function (total) {
  var o = { atReady: true };
  if ((Number(total) || 0) <= 120) {
    var b = H.smallBudget();
    o.safety = b.safety; o.reserve = b.reserve; o.minPump = b.minPump;
  }
  return o;
};

// 提交前先预留排空时间。pumpX2 会吃满给它的预算（只在预算末尾留 20s），
// 若按旧写法 pump=deadline-now-90000，排空阶段算出来的预算恰好 ≈20000，
// 会被 `drainBudget > 20000` 挡掉 —— 这就是「提交了却根本没等」的第二条根因。
H.splitBudget = function (deadline, now, opts) {
  var o = opts || {};
  var safety = o.safety == null ? 90000 : o.safety;      // 留给 persist / 弹栈 / 下一格接管
  var reserve = o.reserve == null ? 120000 : o.reserve;  // 留给转换排空
  var cap = o.cap == null ? 420000 : o.cap;
  var minPump = o.minPump == null ? 30000 : o.minPump;
  var left = deadline - now - safety;
  var pump = Math.min(cap, left - reserve);
  return { pump: pump, reserve: reserve, left: left, ok: pump > minPump };
};

// 「这个目录还欠一次排空吗」的唯一判据。零提交 + clean 只说明**渲染窗口内**没有坏图：
// 7979 有 82 项、窗口只挂载 81 张，页面报 clean、台账 drain:converted，而窗外第 82 条
// HEAD sm 连测 3 次都是 404。所以销账必须要求整页覆盖（win >= total），
// 或者根本没有可转换的图（noTiles / total===0）。拿不到窗口证据就一律留着欠账。
H.debtPaid = function (r, total) {
  if (!r || !r.clean) return false;
  var tot = Number(total == null ? r.total : total) || 0;
  if (r.noTiles) return true;
  if (tot === 0) return true;
  var win = Number(r.win) || 0;
  return win > 0 && win >= tot;
};

// 在当前目录等转换完成，并把结果记进台账。
// 返回 pause 非空时上层必须保存栈退出：宁可停在这一格，也不能把没转换完的目录丢下。
// opts.safety 由调用方透传（小目录用 H.smallBudget().safety）：90s 安全垫是给大目录的
// persist/弹栈余量，套在 60s 窗口的小目录头上就永远排不了空。
H.drainNode = async function (node, total, deadline, opts) {
  var o = opts || {};
  var safety = o.safety == null ? 90000 : o.safety;
  L.needDrain = L.needDrain || {}; L.res2 = L.res2 || {}; L.retry = L.retry || {}; L.tr = L.tr || [];
  var budget = Math.min(180000, deadline - Date.now() - safety);
  if (budget < 20000) return { dr: null, pause: 'DRAIN_BUDGET' };   // 不导航：留在原地等下一格
  await H.goto(node.id);   // 回到目录顶部，确保能看到首屏瓦片
  var dr = await H.drain(budget, 6, 8000, { total: total || 0 });
  L.res2[node.id] = Object.assign({}, L.res2[node.id], {
    id: node.id, drain: { reason: dr.reason, loaded: dr.loaded, all: dr.all, bad: dr.bad, waited: dr.waited, at: new Date().toISOString() }
  });
  L.tr.push({ t: Date.now(), id: node.id, m: 'drain ' + dr.reason + ' ' + dr.loaded + '/' + dr.all + ' bad=' + dr.bad });
  if (L.tr.length > 900) L.tr.shift();
  if (dr.reason === 'converted' || dr.reason === 'empty') { delete L.needDrain[node.id]; return { dr: dr, pause: null }; }
  if (dr.reason === 'not-rendered') return { dr: dr, pause: 'DRAIN_NOT_RENDERED' };
  L.retry[node.id] = (L.retry[node.id] || 0) + 1;   // stalled / timeout：标记保留，第二遍复检补做
  return { dr: dr, pause: null };
};

// 提交 + 等转换完成。enter / exit 两个阶段共用，避免两处策略走偏。
// opts.safety / opts.reserve / opts.minPump 透传给 splitBudget，safety 继续透传给 drainNode：
// 默认 90+120 是给大目录的口径，小目录（一屏装得下）按 H.smallBudget() 放行才不会饿死。
H.submitAndDrain = async function (node, total, deadline, phase, opts) {
  var o = opts || {};
  L.needDrain = L.needDrain || {};
  var b = H.splitBudget(deadline, Date.now(), { safety: o.safety, reserve: o.reserve, minPump: o.minPump });
  if (!b.ok) return { r: null, dr: null, pause: 'SUBMIT_BUDGET', submitted: 0 };   // 没时间等转换就别提交
  var r = await H.pumpX2(node.id, b.pump, { atReady: !!o.atReady });
  await H.persist('tree-' + phase + '-' + node.id);
  if (r.blocked === 'quota') {
    var rem = deadline - Date.now() - 90000 - 60000;   // 给排空留时间，别让 spaceDrain 吃光
    if (rem > 60000) await H.spaceDrain(rem);
  }
  if (r.blocked === 'not-rendered') return { r: r, dr: null, pause: 'NOT_RENDERED', submitted: 0 };   // 页面没渲染出来，绝不标 done
  // 零提交分两种：clean=true 是页面本来就干净，可以走；否则 blocked 说明一张都没提交进去
  // （budget / sel-fail / gp-* / quota / stuck-window / window-cap / nosrc-window），必须暂停。返回 pause=null 会让
  // processTree 的叶子分支无条件标 done —— 2026-11-11 的 7333/7335/7336 就是这样假完成的。
  if (!(r.sent > 0)) {
    if (r.clean) {
      // 整页已证明干净才销账；证据只盖渲染窗口时保留 needDrain（下一格补排空 / 逐项 HEAD 再说）
      if (H.debtPaid(r, total)) delete L.needDrain[node.id];
      return { r: r, dr: null, pause: null, submitted: 0 };
    }
    // head-clean 逃生（2026-11-13 实测 4902）：broken class 是转换完成前的**陈旧读数** ——
    // 早前批次提交过、cache_key 已换新、卡片 src 的 HEAD 实测 200，可 DOM 一路 bad>0，
    // 于是每格都「提交不进去 → SUBMIT_BLOCKED」，整条游标被一支已修好的目录卡死。
    // 只在这一条会被拦的路上花一次逐项 HEAD（全目录结论）：四零才放行，任何缺数/报错/测不了都照旧拦。
    if (r.blocked !== 'dialog-blocking') {
      var hc = null, dec = null;
      try { hc = await H.headAudit(node.id); }
      catch (e) { dec = { why: 'probe-throw', err: String((e && e.message) || e).slice(0, 200) }; }   // 探针不可用 = 没证据，绝不放行
      if (hc && hc.ok) {
        r.headClean = true;                                   // clean 仍留 false：DOM 那次读数没被推翻
        L.headAudit = L.headAudit || {}; L.headAudit[String(node.id)] = hc;
        L.res2[String(node.id)] = Object.assign({}, L.res2[String(node.id)] || {}, { id: String(node.id), headClean: true, headN: hc.n, headAt: hc.at });
        delete L.needDrain[String(node.id)];                   // HEAD 是全目录结论，欠账就此销掉
        await H.persist('head-clean-' + node.id);
        return { r: r, dr: null, pause: null, submitted: 0, headClean: true };
      }
      // 审计跑了却没放行 ⇒ 必须留下「为什么没放行」，否则离线读台账时分不清
      // 「HEAD 当时真缺数（转换还没排完）」「桥返回非 JSON / 接口挂了」「逃生没装载」。（2026-11-13 实测 4845）
      if (hc) dec = hc.err ? { why: 'probe-' + hc.err, code: hc.code, pages: hc.pages }
        : { why: 'head-not-green', n: hc.n, smBad: (hc.smBad || []).length, xlBad: (hc.xlBad || []).length,
            other: (hc.other || []).length, errs: (hc.errs || []).length, nock: hc.nock };
      if (dec) {
        dec.at = Date.now();
        L.res2[String(node.id)] = Object.assign({}, L.res2[String(node.id)] || {}, { id: String(node.id), headDecline: dec });
        await H.persist('head-decline-' + node.id);            // 判据不变：照样 SUBMIT_BLOCKED、照样留着欠账
      }
    }
    return { r: r, dr: null, pause: 'SUBMIT_BLOCKED', submitted: 0 };
  }
  // 只要提交过就必须等，blocked（sel-fail / budget / quota）也不例外。
  // 标记先落：drain 中途抛错或 kernel 被回收，下一格也知道这个目录还欠一次排空。
  L.needDrain[node.id] = { total: total || 0, at: Date.now(), sent: r.sent };
  await H.persist('tree-submit-' + phase + '-' + node.id);   // 标记必须先落盘：排空中 kernel 被回收也能补排空
  var d = await H.drainNode(node, total, deadline, { safety: o.safety });
  await H.persist('tree-drain-' + phase + '-' + node.id);
  return { r: r, dr: d.dr, pause: d.pause, submitted: r.sent || 0 };
};

// 空间级排空：配额撞墙时提交多少都进不去，只能等这台浏览器的转换队列消化。
// 探针用「刚提交过、之前是好的」目录，它们的坏图数就是近似待处理量。
H.spaceDrain = async function (maxMs, samples) {
  var s = (samples && samples.length ? samples : L.pendingSamples).slice(0, 3);
  var t0 = Date.now(), hist = [], prev = Infinity, stall = 0;
  if (!s.length) return { reason: 'no-samples', pending: null, waited: 0, hist: [] };
  while (true) {
    var tot = 0;
    for (var i = 0; i < s.length; i++) {
      await H.goto(s[i]);
      var ps = H.parse(await H.snap());
      tot += ps.filter(p => p.broken && p.id).length;
    }
    hist.push(tot);
    if (tot === 0) return { reason: 'empty', pending: 0, waited: Date.now() - t0, hist: hist };
    if (Date.now() - t0 > maxMs) return { reason: 'timeout', pending: tot, waited: Date.now() - t0, hist: hist };
    if (tot >= prev) { stall++; if (stall >= 3) return { reason: 'stalled', pending: tot, waited: Date.now() - t0, hist: hist }; } else stall = 0;
    prev = tot;
    await H.sleep(20000);
  }
};

/* ---------- 第二遍扫描 / 假干净审计（一个循环，两种口径） ---------- */

// cell 里只留三行，语义由 scripts/test_p2_pass.mjs 钉住（11 例先红后绿）。
// 为什么收进库：2025 审计还剩两百多个目录，2026 二轮 845 个，2024 一整轮 —— 十几格循环手贴在
// cell 里，尾巴常量抄错过一次（白烧一格），语义也没地方回归。
// opts:
//   ids          有序候选（调用方定优先级：大目录先做 / 审计池切片）；缺省 = 全部 folders 按 id 升序
//   deadline     本格硬截止（时间戳）。进目录前先判 `> dl-25000`，绝不开着脏目录越线
//   cleanMark    判干净时写进 L.p2.done 的值：主扫描 1、审计通过 3；跳过条件同样是「等于 cleanMark」
//   skip         自定义跳过判定 function(id)（主扫描用 `!!L.p2.done[id]`：1/2/3 都算已覆盖）
//   bigGate / bigRounds / bigRoundCap   大目录（total>120）的尾巴闸门、轮次与每目录限时
//   consecLimit  尾巴连续跳过的收工阈值；缺省自适应（seen>=20 且干净率<15% → 5，否则 12）
//   persistEvery 每处理这么多个落一次盘；收尾必落盘
H.p2Pass = async function (opts) {
  var o = opts || {};
  L.p2 = L.p2 || {}; L.p2.done = L.p2.done || {}; L.retry = L.retry || {};
  var dl = o.deadline || (Date.now() + 520000), tag = o.tag || 'p2';
  var cleanMark = o.cleanMark == null ? 1 : o.cleanMark;
  var bigRounds = o.bigRounds == null ? 4 : o.bigRounds;
  var bigRoundCap = o.bigRoundCap == null ? 200000 : o.bigRoundCap;
  var bigGate = o.bigGate == null ? 140000 : o.bigGate;
  var persistEvery = o.persistEvery == null ? 20 : o.persistEvery;
  var sb = H.smallBudget();
  var ids = o.ids || Object.keys(L.folders).sort(function (a, b) { return (+a) - (+b); });
  var rep = { seen: 0, skipped: 0, wasClean: 0, falseClean: 0, repaired: 0, stillBad: 0, pending: 0,
    tailSkip: 0, starved: 0, rounds: 0, sent: 0, trusted: 0, reVer: 0, deep: 0, deepClean: 0,
    gaveUp: [], pauses: [], samp: [], errs: [] };
  var t0 = Date.now(), consec = 0;
  for (var i = 0; i < ids.length; i++) {
    var id = String(ids[i]);
    if (o.skip ? o.skip(id) : L.p2.done[id] === cleanMark) { rep.skipped++; continue; }
    if (Date.now() > dl - 25000) break;
    var f = L.folders[id] || {}, tot = f.total || 0, isBig = tot > 120, ta = Date.now();
    try {
      await H.goto(id);
      var q = await H.stSettled({ deadline: dl, expectTotal: tot });        // 安定闸门，不看裸 bad
      rep.seen++;
      var s = q.st, pgTot = s.total == null ? tot : s.total;               // 页项数含子目录卡片
      // 页项数超过渲染窗口时，「渲染满」这条闸门永远过不去：
      // 只能靠 H.audit 滚动全目录（按 id 去重）拿结论。实测 2238/2696 就是这样被误判到
      // retry=6、标成 p2=2（仍坏），而深度扫显示 bad=0。
      // 注意：窗口容量随视口变化（最大化实测 198，视口变小后同一轮抽样 81/100/143），且下面只看
      // broken===0、不查 swept 覆盖率 —— 缩窗跑大目录会漏判尾部，调用方必须核对 L.aud[id].swept >= 页项数。
      var capped = pgTot != null && (s.all + (s.folders || 0)) < pgTot;
      var deep = null;
      if (!q.settled && capped) { deep = await H.audit(id); rep.deep++; }
      if ((q.settled && s.bad === 0) || (deep && deep.broken === 0)) {
        rep.wasClean++; if (deep) rep.deepClean++;
        consec = 0; L.p2.done[id] = cleanMark;
        if (L.needDrain) delete L.needDrain[id];        // 页面已证明整目录转换完，欠排空的债就此销掉
        if (rep.seen % persistEvery === 0) await H.persist(tag);
        continue;
      }
      rep.falseClean++;                                                     // 之前标过 done，现在仍坏
      var gate = isBig ? bigGate : H.tailReserve(pgTot || tot);             // 与 submitAndDrain 同源
      if (Date.now() > dl - gate) {
        rep.tailSkip++; consec++;
        var lim = o.consecLimit != null ? o.consecLimit : (rep.seen >= 20 && rep.wasClean / rep.seen < 0.15 ? 5 : 12);
        if (consec >= lim) break;                                            // 纯脏区别空扫尾巴
        continue;
      }
      consec = 0;
      var roundsN = isBig ? bigRounds : 1, convDr = null, last = null, sentR = 0, q2 = null;
      for (var r2 = 0; r2 < roundsN && Date.now() < ta + bigRoundCap && Date.now() < dl - 60000; r2++) {
        var x = { atReady: true };                                          // 刚过安定闸门，pumpX2 不必再导航
        if (!isBig && pgTot <= 120) { x.safety = sb.safety; x.reserve = sb.reserve; x.minPump = sb.minPump; }
        last = await H.submitAndDrain({ id: id, path: f.name || id }, pgTot || tot, dl, tag, x);
        rep.rounds++; sentR += (last && last.submitted) || 0;
        if (last.pause) { rep.pauses.push([id, last.pause]); if (/BUDGET/.test(last.pause)) rep.starved++; break; }
        if (last.dr && (last.dr.reason === 'converted' || last.dr.reason === 'empty')) {
          convDr = last.dr;
          if (isBig) break;                       // 大目录一轮 converted 就收口：pumpX2 内部已扫多个窗口，再提交是白烧窗口
        }
        if (!(last.r && last.r.sent > 0)) break;                            // 小目录只做一轮：pumpX2 内部已分批
      }
      rep.sent += sentR;
      var ok = false;
      if (convDr && pgTot <= 120 && convDr.all >= pgTot) { ok = true; rep.trusted++; }   // 整页渲染满 + converted，省掉复验导航
      else if (capped) { deep = await H.audit(id); rep.deep++; ok = deep.broken === 0; if (ok) rep.deepClean++; }   // 渲染窗口装不下：滚动全扫才是结论
      else { await H.goto(id); q2 = await H.stSettled({ deadline: dl, expectTotal: pgTot || tot }); ok = !!(q2.settled && q2.st.bad === 0); rep.reVer++; }
      if (ok) { rep.repaired++; L.p2.done[id] = cleanMark; L.retry[id] = 0; if (L.needDrain) delete L.needDrain[id]; }
      else {
        rep.stillBad++;
        L.retry[id] = (L.retry[id] || 0) + 1;
        if (L.retry[id] >= 6) { L.p2.done[id] = 2; rep.gaveUp.push(id + ':' + JSON.stringify((q2 && q2.st) || (deep && { broken: deep.broken, videos: deep.videos }) || (convDr && convDr.reason))); }
        else { delete L.p2.done[id]; rep.pending++; }                       // 退回主扫描：下一格接着补做
        if (rep.samp.length < 6) rep.samp.push([id, pgTot, deep ? ('deep ' + deep.broken + '/vid ' + deep.videos) : (q2 ? (q2.st.bad + '/' + q2.st.all) : (convDr && convDr.reason))]);
      }
      if (rep.seen % persistEvery === 0) await H.persist(tag);
    } catch (e) {
      rep.errs.push([id, String((e && e.message) || e).slice(0, 70)]);
      if (/TAB|OWNED/i.test(String(e && e.message))) break;                 // 标签页易主：立刻收，别拿别人的页面记账
    }
  }
  rep.persist = await H.persist(tag);
  rep.needDrain = Object.keys(L.needDrain || {});
  rep.totSent = L.totSent;
  rep.p2all = Object.keys(L.p2.done).length;
  rep.pauses = rep.pauses.slice(0, 12);
  rep.errs = rep.errs.slice(0, 8);
  rep.ms = Date.now() - t0;
  return rep;
};

/* ---------- 修复轮：每目录「提交一轮 + 逐项 HEAD 判定」 ----------
 * 什么时候用：已经拿到逐项 HEAD 的缺失清单（全树复查产物），要照着清单补转换。
 * 为什么不复用 p2Pass：p2Pass 的干净/仍坏结论来自 DOM（安定闸门 + H.audit 深度扫），而 broken 是
 *   **瞬时**状态 —— 提交出去、还在扩展队列里排的条目同样显示坏。2026-11-13 实测 9 支大目录一格 433s
 *   只提交 124 张，其中 11 次深度扫（每次数十分钟级窗口滚动）占了大头，6867 因此被打满 6 次 strike
 *   写成 p2.done=2「六次仍坏」，而它只是还在排队。HEAD 才是整目录地面真值（905 条约 20s），
 *   还顺带给出「这一格少了几张」这个唯一可信的推进量。
 * opts: ids（必填，调用方定顺序）、deadline、pumpMs（每目录提交预算，默认 150000）、
 *       headReserve（HEAD 预留，默认 45000）、tag、skip
 * 六条硬规则（判据由 scripts/test_repair_pass.mjs + test_force_submit.mjs 钉住）：
 *   ① 只有 HEAD 四零才登记 p2.done=1 并销欠账；n===0（整目录没有直属条目）判 empty 同样登记，
 *      但「压根没返回结果」（NO_RESULT）按测不了停机 —— 探针挂了不是空目录；
 *   ② 仍缺**不 strike、不写 2**，只在 L.repairStat 里推进 tries/resolved，并把欠账留在 needDrain；
 *   ③ headAudit 报错（803/NOT_JSON/PAGE_CAP）或没回话 = 人工停机点：立即收尾，绝不把「测不了」当「已修好」；
 *   ④ 前台闸**每个目录前都过一次**（一格 6+ 分钟，进门那一次管不了一整格；被遮挡后继续提交 = 白烧配额）；
 *   ⑤ pumpX2 回 blocked:'nosrc-window'（整窗既不 broken 也不 loaded，按 broken 选卡片恒空）⇒ 本格自动
 *      H.forceSubmit 按条目 id 强选（十道护栏见该函数注释），并复用它那次 HEAD 当本轮前态，不重复审计；
 *      别的 blocked（stuck-window 等）不触发强选。tab-hidden/head-err/dialog-blocking/not-rendered 立即收尾；
 *   ⑥ 强选受理 ≠ 转绿：headOnly 复验连续两轮缺口零下降（prev.smBad != null && got === 0）⇒ 收尾
 *      paused:'force-zero' 并回报 rep.zero=[id,smBad,xlBad,已提交数]，交用户定性（NVR 非标准容器 / 0 字节原片）。
 *      **引擎绝不自动写 L.skipped 或 p2.done** —— 跳过与完成都是用户的决定；第一轮零下降不停机（可能还没排到）。 */
H.repairPass = async function (opts) {
  var o = opts || {};
  var ids = o.ids || [];
  var dl = o.deadline == null ? (Date.now() + 520000) : Number(o.deadline);
  var pumpMs = o.pumpMs == null ? 150000 : Number(o.pumpMs);
  var headReserve = o.headReserve == null ? 45000 : Number(o.headReserve);
  var tag = o.tag || 'repair';
  L.retry = L.retry || {}; L.p2 = L.p2 || {}; L.p2.done = L.p2.done || {};
  L.needDrain = L.needDrain || {}; L.repairStat = L.repairStat || {}; L.forceStat = L.forceStat || {};
  var t0 = Date.now();
  var rep = { seen: 0, green: 0, empty: 0, dirty: 0, sent: 0, resolved: 0, skipped: 0, headOnly: 0, forced: 0, zero: null, left: 0, paused: null, errs: [], samp: [] };
  var finish = async function (why) {
    rep.left = ids.filter(function (x) { return L.p2.done[String(x)] !== 1; }).length;
    if (why) rep.paused = why;
    rep.persist = await H.persist(tag);
    rep.ms = Date.now() - t0;
    return rep;
  };
  var g = await H.foregroundGate({ waitMs: 0 });
  if (!g.ok) return finish('tab-hidden');
  for (var i = 0; i < ids.length; i++) {
    // 一格要跑 6+ 分钟：进门那一次判定管不了一整格。窗口中途被盖住 ⇒ 扩展立刻停转，
    // 继续提交就是白烧配额（实测 5007：提交后 drain 停在 loaded 0/100 整整 48s）。
    var g2 = await H.foregroundGate({ waitMs: 0 });
    if (!g2.ok) return finish('tab-hidden');
    var id = String(ids[i]);
    if (o.skip ? o.skip(id) : L.p2.done[id] === 1) { rep.skipped++; continue; }
    var f = L.folders[id] || {};
    // needDrain 护栏（2026-11-14）：整目录已提交、只等转换的目录不再空跑 pumpX2。
    // 判据用跨轮累计、随台账落盘的 L.subm[id]（已提交条目 id 表）：subm 数 >= needDrain.total
    // （HEAD 直属条目数 h.n）才算「整目录已提交」⇒ 直接 HEAD 复验（转好标 done 销债，没转好留着等）。
    // 部分提交（subm < total）/ 无提交记录仍照常 pump，绝不漏修。队首一堆「已提交等转换」的目录每格
    // 空跑 pumpX2（窗口里已无 broken 卡片、选不到东西）会烧光预算，挡住后面从没提交的目录（实测 2025 队列）。
    var nd = L.needDrain[id];
    var headOnly = !!(nd && (nd.total || 0) > 0 && Object.keys(L.subm[id] || {}).length >= nd.total);
    var room = dl - Date.now() - headReserve;
    // 预算闸按 headOnly 分流（2026-11-14 修复）：headOnly 不 pump，只需 HEAD 预留排得下（room>=0）；
    // 要 pump 的目录仍需 room>=pumpMs（提交一轮 + HEAD）。闸必须在 headOnly 判定之后——否则短 deadline
    // 纯 HEAD 复验/登记会被 pumpMs 闸误停 budget/seen:0，一张 HEAD 都没跑（实测 B 登记格被迫改用 deadline+200s）。
    if (room < (headOnly ? 0 : pumpMs)) return finish('budget');   // 绝不开着脏目录越线
    var r, fr = null;
    if (headOnly) {
      rep.headOnly++;
    } else {
      try { r = await H.pumpX2(id, Math.min(pumpMs, room)); }
      catch (e) { rep.errs.push([id, 'pump ' + String((e && e.message) || e).slice(0, 60)]); return finish('pump-throw'); }
      // nosrc 第三态（2026-11-23）：按 broken 过滤的泵一张都选不到 ⇒ 按条目 id 自动强选。
      // 只在这一种 blocked 上触发（stuck-window/window-cap 仍走覆盖闸与解钉口径，不许被绕过）。
      if (r && r.blocked === 'nosrc-window') {
        try { fr = await H.forceSubmit(id, { deadline: Date.now() + Math.max(0, dl - Date.now() - headReserve) }); }
        catch (e3) { rep.errs.push([id, 'force ' + String((e3 && e3.message) || e3).slice(0, 60)]); return finish('force-throw'); }
        rep.forced++;
        if (fr && fr.sent) r = Object.assign({}, r, { sent: fr.sent, force: true });
        else if (fr && fr.blocked) r = Object.assign({}, r, { blocked: fr.blocked, force: true });
        // 强选路上的停机点与 HEAD/前台闸同级：立即收尾，绝不继续跑下一个目录
        if (fr && ['tab-hidden', 'head-err', 'dialog-blocking', 'not-rendered'].indexOf(fr.blocked) >= 0) {
          rep.errs.push([id, 'force ' + fr.blocked + (fr.kind ? ':' + fr.kind : '')]);
          return finish(fr.blocked);
        }
      }
    }
    rep.seen++; rep.sent += (r && r.sent) || 0;
    var h;
    if (fr && fr.h && !fr.h.err) {
      h = fr.h;                                  // 强选那次 HEAD 当本轮前态，不重复审计（下一格再复验）
    } else {
      try { h = await H.headAudit(id); }
      catch (e2) { rep.errs.push([id, 'head ' + String((e2 && e2.message) || e2).slice(0, 60)]); return finish('head-throw'); }
    }
    if (h && h.err) {                                    // 接口/登录问题：判不了就是停机点
      rep.errs.push([id, 'head ' + (h.code || h.err || h.why || 'ERR')]);
      return finish('head-err');
    }
    var prev = L.repairStat[id] || {};
    var smBad = (h && h.smBad && h.smBad.length) || 0, xlBad = (h && h.xlBad && h.xlBad.length) || 0;
    var indet = (h && ((h.nock || 0) + (h.other || []).length + (h.errs || []).length)) || 0;
    if (!h) {                                            // 探针没回话 ≠ 目录是空的：判不了就是停机点
      rep.errs.push([id, 'head NO_RESULT']);
      return finish('head-err');
    }
    if (!h.n) {                                          // 整目录没有直属条目（纯容器 / 空目录）
      rep.empty++;
      L.p2.done[id] = 1; delete L.needDrain[id]; L.retry[id] = 0;
      L.repairStat[id] = { tries: (prev.tries || 0) + 1, smBad: 0, xlBad: 0, n: 0, sent: (r && r.sent) || 0, at: new Date().toISOString(), empty: true };
      continue;
    }
    if (h.ok && smBad === 0 && xlBad === 0 && indet === 0) {
      rep.green++;
      L.p2.done[id] = 1; L.retry[id] = 0;
      delete L.needDrain[id];
      L.repairStat[id] = { tries: (prev.tries || 0) + 1, smBad: 0, xlBad: 0, n: h.n, sent: (r && r.sent) || 0, at: new Date().toISOString(), green: true };
      if (rep.seen % 5 === 0) await H.persist(tag);
      continue;
    }
    rep.dirty++;
    var got = (prev.smBad == null ? 0 : Math.max(0, prev.smBad - smBad)) + (prev.xlBad == null ? 0 : Math.max(0, prev.xlBad - xlBad));
    rep.resolved += got;
    if (L.p2.done[id] === 2) delete L.p2.done[id];       // 「六次仍坏」多是排队误判，留着就再没人修
    L.needDrain[id] = { total: h.n, at: Date.now(), sent: (prev.sent || 0) + ((r && r.sent) || 0), why: 'repair-dirty' };
    L.repairStat[id] = { tries: (prev.tries || 0) + 1, smBad: smBad, xlBad: xlBad, n: h.n,
      prevSmBad: prev.smBad == null ? null : prev.smBad, got: got, sent: (r && r.sent) || 0,
      blocked: (r && r.blocked) || null, indet: indet, total0: f.total || 0, at: new Date().toISOString() };
    // 零转换保护（2026-11-23，陷阱 41）：整目录已提交（headOnly）且缺口相对上轮**零下降**，
    // 说明这批文件可能本来就出不了预览（非标准 NVR 分段录像 / 0 字节原片）。连续两轮零下降就停机问用户，
    // 绝不无限重提烧配额，也**绝不自动写 skipped / p2.done**（丢弃决定是用户的）。
    var fs0 = L.forceStat[id] || {};
    var zeroRounds = fs0.zeroRounds || 0;
    if (headOnly && prev.smBad != null && got === 0) zeroRounds++;
    else if (got > 0) zeroRounds = 0;
    L.forceStat[id] = Object.assign({}, fs0, { zeroRounds: zeroRounds, smBad: smBad, xlBad: xlBad, n: h.n, at: new Date().toISOString() });
    if (zeroRounds >= 2) {
      rep.zero = [id, smBad, xlBad, Object.keys(L.subm[id] || {}).length];
      return finish('force-zero');
    }
    if (rep.samp.length < 6) rep.samp.push([id, h.n, smBad, xlBad, (r && r.sent) || 0, (r && r.blocked) || '']);
    if (rep.seen % 5 === 0) await H.persist(tag);
  }
  return finish(null);
};

/* ---------- nosrc 第三态判据（2026-11-23 实测 29957/29958） ---------- */
// 卡片除了 loaded / broken 还有第三态：**既没挂 synofoto-item-image-broken，也没有缩略图 src**。
// 现场读数 {all:81, bad:0, loaded:0, nosrc:81, total:439}，逐项 HEAD 实测 smBad 439 / xlBad 439（全缺）。
// 只挑 broken 的选择原语（selBrokenIds / badOf）对这种窗口一张都选不到 ⇒ 旧引擎小目录报 clean:true/done:true
// （假干净）、大目录报 stuck-window（与「列表钉死」混为一谈）。判据集中在下面两个函数，pumpX2 只调用它们。
H.NOSRC_SETTLE_MS = 2200;
// 纯函数：整窗「无 broken + 无 loaded + 全 nosrc」才算。混合窗口（部分 loaded）与空窗口一律 false ——
// 没读数就没有结论，部分没加载也不许当成整窗 nosrc。
H.nosrcWindow = function (a) {
  if (!a || !a.length) return false;
  for (var i = 0; i < a.length; i++) { var p = a[i]; if (!p || p.broken || p.loaded || !p.noSrc) return false; }
  return true;
};
// 复读确认：**刚进目录的瞬时态同样全 nosrc**（卡片 ~1.3s 出现、broken 要等图片请求失败才挂上，
// 实测 1320ms {bad:0} → 1934ms {bad:12}），所以一次读数什么都证明不了。等一个安定拍再读同一窗口：
// 仍整窗 nosrc 才确认；挂上 broken 就把新快照交回调用方照常提交。复读读空 = 没证据，不确认。
H.nosrcConfirm = async function (a, opts) {
  var o = opts || {};
  if (!H.nosrcWindow(a)) return { nosrc: false, ps: a || [] };
  await H.sleep(o.waitMs == null ? H.NOSRC_SETTLE_MS : o.waitMs);
  var b = H.parse(await H.snap());
  if (!b || !b.length) return { nosrc: false, ps: a || [], why: 're-read-empty' };
  return { nosrc: H.nosrcWindow(b), ps: b };
};

/* ---------- nosrc 目录的自动强选（2026-11-23，把手工配方做进引擎） ----------
 * 为什么需要：nosrc 第三态的卡片没挂 broken，pumpX2 的候选恒空 ⇒ 如实报 blocked:'nosrc-window'、
 *   sent:0（判据见上）。修复轮以前只能停下来让人手工跑「按 id 强选 + 本窗贪心 + 工具条提交」配方。
 * 入口只在 H.repairPass（pumpX2 报 nosrc-window 时调一次）；processTree/submitAndDrain 口径不变，
 *   仍如实暂停 SUBMIT_BLOCKED —— 主扫描不做绕过 broken 过滤的选择。
 * 护栏（判据由 scripts/test_force_submit.mjs 钉住）：
 *   ① 前台闸 waitMs:0：hidden 零动作（后台提交整批 stalled 还占配额）；
 *   ② 用户已决定跳过的目录（L.skipped）一个动作都不做；
 *   ③ 缺失清单来自逐项 HEAD（整目录真值），测不了/没回话 ⇒ head-err 停机，绝不瞎选；
 *   ④ 剔掉 L.subm 已提交过的之后为空 ⇒ already-submitted，只等转换，绝不重提挤占 120 配额；
 *   ⑤ 进目录重试（实测第 3 次才渲染）；5 次仍读不到瓦片 ⇒ not-rendered（整站卡死是人工停机点）；
 *   ⑥ danger/other 弹窗 ⇒ dialog-blocking，选卡片与工具条一个都不点；
 *   ⑦ 本窗贪心（不许按 API takentime 切前 N 条：页面排序不同源，实测 need.slice(0,80) 只命中 10 张）；
 *   ⑧ 受理只认「点击后选中清零」（selection-cleared）：nosrc 态没有 broken 可数，selBroken 那把尺子
 *      恒 0、不能当证据；仍 checked>0 ⇒ force-unconfirmed，不记账；配额弹窗 ⇒ quota，整批驳回不重提；
 *   ⑨ 选不到 ⇒ force-no-sel，**不造 stuckIds**（nosrc 不是「点不动」）；
 *   ⑩ 记账只按真正受理的那批：subm/totSent/needDrain/forceStat/tr/persist。
 * 返回 {ok, sent, clicked, windows, need, blocked, h}；h 是本轮那次 HEAD，调用方复用它当本轮前态，
 *   不重复审计（905 条一次约 20s）。**强选受理 ≠ 转绿**：结论一律以逐项 HEAD 为准（陷阱 41 零转换）。 */
H.forceSubmit = async function (id, opts) {
  var o = opts || {};
  var fid = String(id), t0 = Date.now();
  var cap = Number(o.cap == null ? H.FORCE_CAP : o.cap);
  var maxWin = Number(o.maxWindows == null ? H.FORCE_MAX_WINDOWS : o.maxWindows);
  var dl = o.deadline == null ? (Date.now() + (o.budgetMs == null ? 150000 : Number(o.budgetMs))) : Number(o.deadline);
  L.subm = L.subm || {}; L.stuckIds = L.stuckIds || {}; L.needDrain = L.needDrain || {};
  L.forceStat = L.forceStat || {}; L.tr = L.tr || [];
  var push = function (m) { L.tr.push({ t: Date.now() - t0, id: fid, m: m }); if (L.tr.length > 900) L.tr.shift(); };
  var out = function (e) {
    var r = Object.assign({ id: fid, ok: false, sent: 0, clicked: [], windows: 0, need: [], blocked: null, h: null }, e);
    push('force ' + JSON.stringify({ ok: r.ok, sent: r.sent, windows: r.windows, need: r.need.length, blocked: r.blocked }));
    return r;
  };
  var g = await H.foregroundGate({ waitMs: o.waitVis == null ? 0 : Number(o.waitVis) });
  if (!g.ok) return out({ blocked: 'tab-hidden' });
  if (L.skipped && L.skipped[fid]) return out({ blocked: 'skipped', why: L.skipped[fid].reason });
  var h = o.head || null;
  if (!h && !o.need) {
    try { h = await H.headAudit(fid); } catch (e) { return out({ blocked: 'head-err', err: String((e && e.message) || e).slice(0, 80) }); }
    if (!h || h.err) return out({ blocked: 'head-err', err: (h && (h.code || h.err)) || 'NO_RESULT', h: h || null });
  }
  var need = (o.need || []).map(String);
  if (!need.length && h) {
    var uniq = {};
    (h.smBad || []).concat(h.xlBad || []).forEach(function (x) { var k = String(x); if (!uniq[k]) { uniq[k] = 1; need.push(k); } });
  }
  var sub0 = L.subm[fid] || {};
  need = need.filter(function (x) { return !sub0[x]; });
  if (!need.length) return out({ blocked: 'already-submitted', h: h });
  var st = null, tries = Number(o.enterTries == null ? H.FORCE_ENTER_TRIES : o.enterTries);
  for (var k = 0; k < tries; k++) {
    await H.goto(fid);
    st = await H.st();
    if (st && st.all > 0) break;
    if (k < tries - 1) await H.sleep(H.FORCE_ENTER_WAIT_MS);
  }
  if (!st || !(st.all > 0)) return out({ blocked: 'not-rendered', need: need, h: h });
  var gate = await H.dialogGate();
  if (!gate.ok) return out({ blocked: 'dialog-blocking', kind: gate.kind, texts: gate.texts, need: need, h: h });
  var sel = [], keys = {}, w = 0, blocked = null;
  for (;;) {
    if (Date.now() > dl) { blocked = 'force-budget'; break; }
    var ps = H.parse(await H.snap());
    if (!ps.length) break;
    var key = ps.map(function (p) { return p.id; }).join(',');
    if (keys[key]) break;                 // 窗口没动（推不动/到底）：再翻也是同一批
    keys[key] = 1; w++;
    var got = await H.selNeedIds(need, cap - sel.length);
    (got.clicked || []).forEach(function (x) { var s = String(x); if (sel.indexOf(s) < 0) sel.push(s); });
    if (sel.length >= cap || w >= maxWin) break;
    await H.pageDown();
    await H.sleep(H.FORCE_DWELL_MS);
  }
  if (blocked) return out({ blocked: blocked, clicked: sel, windows: w, need: need, h: h });
  if (!sel.length) return out({ blocked: 'force-no-sel', windows: w, need: need, h: h });
  if (Date.now() > dl) return out({ blocked: 'force-budget', clicked: sel, windows: w, need: need, h: h });
  var tb = await H.genToolbar().catch(function () { return 'err'; });
  if (tb !== 'clicked') return out({ blocked: 'force-no-btn', clicked: sel, windows: w, need: need, h: h });
  await H.sleep(900);
  if (await H.dialogOpen()) {              // 配额整批驳回：绝不重提
    await H.dismissDialog();
    return out({ blocked: 'quota', clicked: sel, windows: w, need: need, h: h });
  }
  var c0 = Date.now(), accepted = false, reads = 0;
  for (;;) {
    var cn = await H.selCount2().catch(function () { return null; });
    reads++;
    if (typeof cn === 'number' && cn === 0) { accepted = true; break; }
    if (reads >= 4 || Date.now() - c0 >= H.GEN_CONFIRM_MS) break;
    await H.sleep(H.GEN_POLL_MS);
  }
  if (!accepted) return out({ blocked: 'force-unconfirmed', clicked: sel, windows: w, need: need, h: h, reads: reads });
  var sb = L.subm[fid] || (L.subm[fid] = {});
  sel.forEach(function (x) { sb[x] = 1; delete L.stuckIds[x]; });
  L.totSent = (L.totSent || 0) + sel.length;
  L.needDrain[fid] = { total: (h && h.n) || ((L.folders[fid] || {}).total || 0), at: Date.now(), sent: sel.length, why: 'force' };
  var prevF = L.forceStat[fid] || {};
  L.forceStat[fid] = Object.assign({}, prevF, { tries: (prevF.tries || 0) + 1, sent: sel.length, need: need.length, windows: w, zeroRounds: 0, at: new Date().toISOString() });
  if (L.pendingSamples && L.pendingSamples.indexOf(fid) < 0) L.pendingSamples.push(fid);
  await H.persist('force-' + fid);
  return out({ ok: true, sent: sel.length, clicked: sel, windows: w, need: need, h: h });
};

/* ---------- 逐目录引擎（提交优先，复检靠第二遍） ---------- */

var badOf = function (a) { var o = []; a.forEach(function (p, k) { if (p.broken && p.id) o.push(k); }); return o; };

H.pumpX2 = async function (id, budgetMs, opts) {
  var o = opts || {};
  var t0 = Date.now(), tot = ((L.folders[id] || {}).total || 0), cap = CFG.cap;
  var push = function (m) { L.tr.push({ t: Date.now() - t0, id: id, m: m }); if (L.tr.length > 900) L.tr.shift(); };
  var rec = function (e) { var r = Object.assign({}, L.res2[id] || {}, { id: id, total: tot, elapsed: Date.now() - t0, pass: 'submit' }, e); L.res2[id] = r; return r; };
  var ps, win;
  if (o.atReady) {
    // 上层（第二遍扫描）刚导航并过安定闸门，不必再花 3.3s 重进一次；读不到瓦片仍按老路重导航
    ps = H.parse(await H.snap()); win = ps.length;
    if (!win) { await H.goto(id); ps = H.parse(await H.snap()); win = ps.length; }
  } else {
    await H.goto(id);
    ps = H.parse(await H.snap()); win = ps.length;
  }
  if (!win) {
    // goto 会重导航，瓦片可能还没回来；先过渲染闸门，别把「没渲染」当「空目录已处理」
    var wrp = await H.waitRender(t0 + budgetMs);
    if (!wrp.ok) return rec({ sent: 0, batches: 0, quota: 0, stillBadWindow: 0, windowsSeen: 0, done: false, blocked: 'not-rendered' });
    ps = H.parse(await H.snap()); win = ps.length;
  }
  if (!win) { var r0 = rec({ sent: 0, batches: 0, quota: 0, stillBadWindow: 0, windowsSeen: 0, win: win, clean: true, noTiles: true, done: true, blocked: null }); L.vDone[id] = r0; return r0; }
  // 大目录要逐窗扫 ⇒ 必须 medium：small 会让 reload 后的列表钉死 sh:1508、scrollTop 被夹回，尾部加载不出来
  // （2026-11-14 实测 6867；旧代码在这里调 sizeSmall，等于自己把列表钉死，随后 pageDown 推不动 ⇒ 零推进）。
  if (tot > 120 && win < 120) { await H.sizeMedium(); ps = H.parse(await H.snap()); win = ps.length; }
  // win 是「这次判干净覆盖了多少张」的证据：H.debtPaid 靠它决定能不能销 needDrain 欠账
  // nosrc 第三态（判据见 H.nosrcWindow / H.nosrcConfirm）：整窗没挂 broken 也没缩略图 src ⇒
  // 只挑 broken 的选择原语一张都选不到。旧代码在「bad=0 且 tot<=win」这条出口直接 clean:true/done:true
  // （假干净），大目录则一路报 stuck-window，台账上分不清「列表钉死」与「这批条目根本没有缩略图可挂」。
  // 只在窗口**看起来整窗 nosrc** 时才花复读那一趟往返：真干净 / 混合窗口零额外开销。
  var nosrcWin = false;
  var nosrcCheck = async function (a) {
    if (!H.nosrcWindow(a)) return { nosrc: false, ps: a };
    var c = await H.nosrcConfirm(a);
    if (c.nosrc) nosrcWin = true;
    push('nosrc ' + JSON.stringify({ win: (a || []).length, confirmed: !!c.nosrc, re: (c.ps || []).length, why: c.why || null }));
    return c;
  };
  if (badOf(ps).length === 0 && tot <= win) {
    var nc = await nosrcCheck(ps);
    if (nc.ps && nc.ps.length) { ps = nc.ps; win = ps.length; }   // 复读可能挂上 broken：采纳新快照，别拿陈旧读数判干净
    if (nc.nosrc) {
      var rn = rec({ sent: 0, batches: 0, quota: 0, stillBadWindow: 0, windowsSeen: 1, win: win, swept: win, nosrc: true, clean: false, done: false, blocked: 'nosrc-window' });
      L.vDone[id] = rn; return rn;
    }
    if (badOf(ps).length === 0 && tot <= win) { var r1 = rec({ sent: 0, batches: 0, quota: 0, stillBadWindow: 0, windowsSeen: 1, win: win, clean: true, done: true, blocked: null }); L.vDone[id] = r1; return r1; }
  }
  var sub = L.subm[id] || (L.subm[id] = {});
  // 本轮内已提交的 id：broken 是瞬时状态，刚提交完仍会显示坏图，不去重就会重复提交并挤占配额
  var runDone = {};
  var badNew = function (a) { return badOf(a).filter(function (ix) { return !runDone[String(a[ix].id)]; }); };
  var sent = 0, batches = 0, quota = 0, blocked = null, w = 1, drained = 0, noCand = 0, unstuck = false, resized = false;
  // seen：跨窗去重的**已看到条目 id**。判「扫完了没有」只认它，不认最后一窗 —— H.audit 早就这么数，
  // pumpX2 旧版不数，于是 maxWin 用尽就 break 且 blocked=null，末尾 clean 只看最后一窗 ⇒ 假 clean/done。
  var seen = {};
  var mark = function (a) { (a || []).forEach(function (x) { if (x && x.id != null) seen[String(x.id)] = 1; }); };
  // 子目录卡片数只读一次并缓存：tot 含子目录卡片而 seen 只数图片瓦片，混合容器的差数要能被子目录解释掉。
  // 只在**失败路径**上花这一趟往返（覆盖不足时），干净路径零额外开销；两条出口共用同一份读数。
  var foCache = null;
  var foldersOnce = async function () {
    if (foCache == null) { try { foCache = (await H.st()).folders || 0; } catch (e) { foCache = 0; } }
    return foCache;
  };
  // maxWin 必须按**实测每步推进量**标定，不是按窗口容量。旧式 `ceil(tot / max(60, win*0.7))` 假设
  // 一步推进 ~57 张，而 H.pageDown 现在写有界 scrollTop（clientHeight-80 ≈ 703px ≈ **27 张**，dom-notes 陷阱 35）。
  // 现场 6298：314 项 / 窗口 80 ⇒ 旧式算出 7，实需 11 ⇒ 尾部 72 张根本没看到就 clean:true/done:true、sent:0。
  // 按保守 20 张/步留足余量（314→18、905→48）；上限 64 防超大目录把一格烧光，用尽仍由下面的覆盖闸如实拦。
  var onePage = tot <= win, maxWin = onePage ? 1 : Math.min(64, Math.ceil(tot / 20) + 2);
  for (; w <= maxWin; w++) {
    mark(ps);   // 放在循环体首：size-medium / unstick 解钉后 continue 回来的新窗口也要计入覆盖
    if ((Date.now() - t0) > (budgetMs - 20000)) { blocked = 'budget'; break; }
    var attempt = 0, windowDone = false;
    while (attempt < 4 && !windowDone) {
      attempt++;
      var bi = badNew(ps);
      if (!bi.length) { windowDone = true; break; }
      // 弹窗闸（2026-11-12）：即将往卡片上点选/右键了，页面上却挂着认不出的对话框 ⇒ 一张都不点。
      // 放在「确认这批有坏图要提交」之后：干净目录不花这一趟往返；每批一次，中途弹出来的也拦得住。
      var dg = await H.dialogGate();
      if (!dg.ok) {
        blocked = 'dialog-blocking';
        push('dialog ' + dg.kind + ' ' + String((dg.texts || [])[0] || '').slice(0, 60));
        rec({ dialog: dg.kind, dialogText: String((dg.texts || [])[0] || '').slice(0, 160) });
        windowDone = true; break;
      }
      var k = Math.min(bi.length, cap), f0 = bi[0], last = Math.min(bi[k - 1], ps.length - 1);
      var cand = bi.slice(0, k);
      // 按 id 直选坏图（不区间过选、不滚动）：旧 selSpan3(f0,last) 是 Shift 区间，坏图非连续时会把
      // 首末之间的好图也选上（实测 22 张坏图选成 72 张）连带提交挤占 120 配额。直选只点本批坏图 id。
      var candIds = cand.map(function (ix) { return ps[ix] && ps[ix].id; }).filter(function (x) { return x != null; }).map(String);
      var sel = await H.selBrokenIds(candIds); var got = (sel && sel.n) || 0; batches++;
      push('sel ' + got + ' bad=' + bi.length + ' win=' + w);
      if (got < 1) {
        // 一次点空多半是页面正在重挂：实测 6863 在大批转换进行中（两次读数间 bad 197→66）返回 0，
        // 旧代码当场把整窗 109 条写成 stuckIds{why:'unselectable'} 假阳性，而手工紧接着 H.selTap(1) 就选中了。
        // 等一拍重试一次；还不行就交给下面的 selFill 逐张定论 ——
        // 判 stuck 的最低门槛是「这一张卡片逐张试过、页面还不承认选中」，一次区间点空什么都证明不了。
        await H.sleep(1600);
        sel = await H.selBrokenIds(candIds); got = (sel && sel.n) || 0;
        push('sel-retry ' + got + ' bad=' + bi.length + ' win=' + w);
      }
      // 区间没吃满 ⇒ 逐张补齐。实测（2026-11-12，目录 2372/2367/2383）坏图卡片上 Shift 区间只选中首张，
      // 旧代码把「候选下标里的坏图」当成「已提交」，剩下那几张在同一目录里被 runDone 永久滤掉，
      // 排空因此永远停在 loaded=1/all=3 的 stalled。
      if (got < cand.length) { var gf = await H.selFill(cand, got); push('fill ' + gf + '/' + cand.length); got = gf; }
      if (got < 1) {
        push('unsel ' + f0 + '-' + last + ' bad=' + bi.length);
        cand.forEach(function (ix) { if (ps[ix] && ps[ix].id) L.stuckIds[String(ps[ix].id)] = { folder: id, video: !!ps[ix].video, why: 'unselectable' }; });
        blocked = 'sel-fail'; windowDone = true; break;
      }
      // 直选原语 selBrokenIds 本身不滚动（按 id 命中、不 scrollIntoView），正常窗口不变、下标稳定。
      // 但**重拍快照认选中仍保留作防御**：转换进行中卡片 DOM 持续重挂，虚拟窗口仍可能被页面自己滚走。
      // 历史现场（2026-11-15，目录 6298，只读取证）：旧 selSpan3 内部两次 scrollIntoViewIfNeeded
      // 把 scrollTop 从 2109 推到 3940、快照首卡片 id 都换了；页面承认选中的 63 张落在**新窗口**
      // 下标 4..66，而旧代码拿**选择前**的 cand 下标 76..102 去问 checkedIdx ⇒ 返回 [] ⇒ 每张被写成
      // broken:false ⇒ genPreview2 的纯数组检查零桥往返立刻 no-cand（tr 里 sel 与 gp 只隔 7ms）⇒ sent:0，
      // 再被覆盖闸漏洞写成 clean:true/done:true（dom-notes 陷阱 37）。选中其实是成功的，错的是下标映射。
      // 所以选择之后必须重拍快照：窗口没动 ⇒ 口径完全不变；动了 ⇒ 在**新窗口**里重新问页面承认选中哪些下标。
      var ps0 = ps, want = {};
      cand.forEach(function (ix) { if (ps0[ix] && ps0[ix].id) want[String(ps0[ix].id)] = 1; });
      var psSel = H.parse(await H.snap());
      var shifted = psSel.length > 0 && (String(psSel[0].id) !== String(ps0[0].id)
        || String(psSel[psSel.length - 1].id) !== String(ps0[ps0.length - 1].id));
      if (shifted) { ps = psSel; push('sel-shift ' + ps0.length + '->' + psSel.length); }
      // 「提交得出去」的判据回到页面：只认页面承认选中的那些下标（探针读不到时退回候选全集，口径不变）
      var ask = shifted ? ps.map(function (_, ix) { return ix; }) : cand;
      var on = await H.checkedIdx(ask);
      // 窗口动了却没有探针读数 = 没有证据，退回空集（宁可 no-cand 重试，也不许拿失效下标假装选中）
      if (!Array.isArray(on)) on = shifted ? [] : cand;
      // 滚出窗外的原候选**不是**「点不动」，不许记 stuck（否则又是几百条假阳性）；
      // 只有「原候选 id 仍在新窗口里、页面却不承认选中」才算 unselectable。
      var off = shifted
        ? ps.map(function (_, ix) { return ix; }).filter(function (ix) { return on.indexOf(ix) < 0 && ps[ix] && want[String(ps[ix].id)]; })
        : cand.filter(function (ix) { return on.indexOf(ix) < 0; });
      // 右键慢路径的候选必须限定在真正选中的卡片上，否则会对着没选中的卡片点「生成预览」
      var gps = ps.map(function (p, ix) { return on.indexOf(ix) >= 0 ? p : Object.assign({}, p, { broken: false }); });
      var gp = await H.genPreview2(gps);
      push('gp ' + JSON.stringify({ ok: gp && gp.ok, dialog: gp && gp.dialog, reason: gp && gp.reason }) + ' sel=' + got + ' bad=' + bi.length);
      if (gp && gp.dialog) {
        quota++; await H.clearSel();
        if (L.pendingSamples.indexOf(String(id)) < 0) L.pendingSamples.push(String(id));
        var rem = budgetMs - (Date.now() - t0) - 40000;
        if (attempt < 4 && rem > 30000) { var d = await H.drain(Math.min(rem, 150000), 6, 8000, { total: tot }); drained++; push('drain ' + JSON.stringify({ r: d.reason, loaded: d.loaded, all: d.all, bad: d.bad, w: d.waited })); ps = H.parse(await H.snap()); continue; }
        blocked = 'quota'; windowDone = true; break;
      }
      if (!gp || !gp.ok) {
        // no-cand = 递进去的那批卡片这一刻没一张被页面认成选中：上一次提交刚清空选中，或 DOM 正在重挂。
        // 这**不是**「这批提交不出去」的结论：实测 2026-11-13 目录 6867「sel 1 bad=10 → fill 1/10 →
        // gp{ok:false,reason:'no-cand'}」当场硬拦 ⇒ 零提交 + SUBMIT_BLOCKED，被 strike 满六次写成
        // p2.done=2（假「仍坏」），而那批条目其实一次都没提交过。重拍快照在同一窗口重试，最多两次，
        // 仍失败才如实记 blocked（既不标 done 也不造 stuck）。
        if (gp && gp.reason === 'no-cand' && noCand < 2 && (Date.now() - t0) < budgetMs - 25000) {
          noCand++;
          push('no-cand retry ' + noCand + ' win=' + w);
          await H.clearSel();
          await H.sleep(1200);
          var ps2 = H.parse(await H.snap());
          if (ps2.length) ps = ps2;
          continue;
        }
        await H.clearSel(); blocked = 'gp-' + ((gp && gp.reason) || 'fail'); windowDone = true; break;
      }
      noCand = 0;
      var n = 0;
      on.forEach(function (ix) {
        var p = ps[ix];
        if (p && p.broken && p.id && !runDone[String(p.id)]) { sub[String(p.id)] = 1; runDone[String(p.id)] = 1; delete L.stuckIds[String(p.id)]; n++; }
      });
      // 补齐后仍点不动的候选：算 stuck，不算已提交（旧代码把它们混在 sent 里，台账就再也找不到它们了）
      if (off.length) {
        off.forEach(function (ix) { if (ps[ix] && ps[ix].broken && ps[ix].id) L.stuckIds[String(ps[ix].id)] = { folder: id, video: !!ps[ix].video, why: 'unselectable' }; });
        push('off ' + off.length + ' ids=' + off.map(function (ix) { return ps[ix] && ps[ix].id; }).join(','));
      }
      sent += n; L.totSent = (L.totSent || 0) + n;
      if (L.pendingSamples.indexOf(String(id)) < 0) L.pendingSamples.push(String(id));
      await H.clearSel();
      ps = H.parse(await H.snap());   // 同窗口可能还剩超出 cap 的坏图，继续下一批
    }
    // sel-fail 与 dialog-blocking：整目录别再往下翻（前者会重复失败，后者绝不许在弹窗上继续点）
    if (blocked === 'sel-fail' || blocked === 'dialog-blocking' || String(blocked || '').indexOf('gp-dialog') === 0) break;
    if (w === maxWin) break;
    await H.pageDown();
    var p2 = H.parse(await H.snap());
    if (!p2.length) break;
    mark(p2);
    var key = a => String(a[0].id) + '~' + String(a[a.length - 1].id);
    // 推不动了：只有「整目录就在这一窗」(tot<=win) 或「跨窗去重已扫满页项数」(seen>=tot) 才算扫完。
    // 第一窗就推不动且 tot>win ⇒ 尾部根本没加载/没看到，绝不报 clean/done（2026-11-14 目录 6867：
    // 905 项首窗只 100 张全干净、scrollHeight 卡死，旧代码在此 break 且 blocked=null ⇒ 假 clean/done、
    // repairPass 每轮 sent:0 零推进）。覆盖不足必须如实记 stuck-window，交给上层/HEAD 定论。
    if (key(p2) === key(ps)) {
      // 这条出口也要过覆盖闸（2026-11-20 现场 27242）：旧判据 `tot<=ps.length || w>1` 只看「翻过几窗」，
      // 不看**跨窗去重到底看到了多少条**。列表一次只装 100 条（medium/small 都一样，与预览尺寸无关），
      // 升序装的是最旧 100 条；这 100 条转好之后每一轮都从这里 break ⇒ 切尺寸 / 换排序两条解钉路
      // 一次都不走 ⇒ 永远 window-cap、零提交（台账 windowsSeen 4 / win 73 / swept 100 / sent 0）。
      // 现在：窗口干净**且覆盖足够**才收工；覆盖不足就继续往下试解钉，失败仍如实 stuck-window。
      var cleanHere = badOf(p2).length === 0;
      var seenHere = Object.keys(seen).length;
      var coveredHere = tot <= ps.length || seenHere >= tot;
      if (cleanHere && !coveredHere && (tot - seenHere) <= await foldersOnce()) coveredHere = true;
      // nosrc 第三态：窗口「干净」只是因为一张缩略图都没挂上（不是转换好了）。复读确认后如实记
      // nosrc-window，**不再去切尺寸 / 换排序**（那两条解钉路救不了「没有 src 可挂」，白烧往返），
      // 也绝不许走下面 cleanHere && coveredHere 那条干净出口。瞬时态（复读挂上 broken）回循环照常提交。
      if (cleanHere) {
        var nc2 = await nosrcCheck(p2);
        if (nc2.ps && nc2.ps.length) p2 = nc2.ps;
        if (nc2.nosrc) {
          blocked = 'nosrc-window';
          push('nosrc-window ' + JSON.stringify({ tot: tot, win: p2.length, seen: Object.keys(seen).length }));
          break;
        }
        if (badOf(p2).length) { ps = p2; continue; }
      }
      if (cleanHere && coveredHere) break;
      // 大目录首窗推不动、尾部根本没加载。**第一手解钉是切 medium**：实测 small 下 reload 后钉死
      // {n:100,sh:1508}，切 medium 当场增长（1508→4748）并恢复分页（dom-notes 陷阱 34）。只试一次。
      // 切完必须**再翻一次页**才看得出解钉成功：尺寸变化本身不改当前窗口的首尾卡片，推进发生在下一次滚动。
      if (!resized && tot > ps.length) {
        resized = true;
        await H.sizeMedium();
        await H.pageDown();
        var pm = H.parse(await H.snap());
        push('size-medium ' + JSON.stringify({ win: pm.length, changed: pm.length > 0 && key(pm) !== key(ps) }));
        if (pm.length && key(pm) !== key(ps)) { ps = pm; continue; }
      }
      // medium 也解不开时才退回「排序方式 → 切到另一个方向」重建/换窗（dom-notes 陷阱 32/39，best-effort：
      // 钉死态下实测不可靠，装载上限下靠换窗把另一头拉进来）。同样只试一次：成功且新窗口 key 变了 ⇒ 重读窗口继续提交；
      // 否则如实记 stuck-window。方向由 H.sortDir 读（页面可能本来就是降序，再点降序是空操作）。
      if (!unstuck && tot > ps.length) {
        unstuck = true;
        var u = await H.unstickList();
        push('unstick ' + JSON.stringify({ ok: u && u.ok, grew: u && u.grew, changed: u && u.changed, dir: u && u.dir, want: u && u.want, reason: u && u.reason }));
        if (u && u.ok) {
          var p3 = H.parse(await H.snap());
          if (p3.length && key(p3) !== key(ps)) { ps = p3; continue; }
        }
      }
      blocked = 'stuck-window'; break;
    }
    ps = p2;
  }
  var fin = badOf(ps).length;
  var seenN = Object.keys(seen).length;
  // 覆盖闸（2026-11-15）：`w === maxWin` 与「窗口读空」这两条出口旧版都留 blocked=null，
  // 末尾 clean 只看**最后一窗** ⇒ 尾部根本没扫到也报 clean:true/done:true、sent:0。
  // 现场 6298：314 项 / 窗口 80，旧 maxWin 算出 7 而实需 11 ⇒ 尾部 72 张没看到，HEAD 实测 26 张缺。
  // 这是 trap 31 那道闸**没守住的另一个出口**，判据同源：只有「整目录就在这一窗」或
  // 「跨窗去重已看满页项数」才算扫完，否则如实记 window-cap，交给上层 / 逐项 HEAD 定论。
  // 注意 tot 含子目录卡片，而 seen 只数图片瓦片（H.parse 按 file-clickable-area 切）——
  // 混合容器（实测 3361：5 张图 + 9 支子目录 / total 14）不能拿 tot 直接比，否则永远假拦。
  // 差数能被子目录卡片解释掉就仍算覆盖；为此只在**失败路径上**多花一次 H.st()，正常路径零额外往返。
  var covered = onePage || seenN >= tot;
  if (!blocked && !covered) {
    var fo = await foldersOnce();   // 读不到 = 没证据（缓存 0），照旧拦；与上面那条出口共用同一份读数
    if (tot - seenN <= fo) covered = true; else blocked = 'window-cap';
  }
  var r = rec({ sent: sent, batches: batches, quota: quota, drained: drained, stillBadWindow: fin, blocked: blocked, done: !blocked, windowsSeen: w, win: ps.length, swept: seenN, nosrc: nosrcWin || undefined, clean: (sent === 0 && fin === 0 && covered && !nosrcWin) });
  L.vDone[id] = r;
  return r;
};

// 连续跑队列；配额连续撞墙时做一次空间级排空再继续；每批写盘，chunk 可安全中断
H.workerX2 = async function (deadlineMs) {
  L.retry = L.retry || {};
  var t0 = Date.now(), out = [], quotaStreak = 0;
  while (L.vQueue.length) {
    var id = String(L.vQueue[0]), tot = ((L.folders[id] || {}).total || 0);
    var need = Math.min(420000, 60000 + Math.ceil(Math.max(1, tot) / CFG.cap) * 45000);
    if (deadlineMs - (Date.now() - t0) < need + 30000) break;
    var r;
    try { r = await H.pumpX2(id, need); }
    catch (e) { r = { id: id, total: tot, err: String((e && e.message) || e).slice(0, 90), blocked: 'err' }; }
    out.push([r.id, r.total, r.sent || 0, r.batches || 0, r.quota || 0, r.stillBadWindow === undefined ? '?' : r.stillBadWindow, (r.blocked || r.err || (r.clean ? 'clean' : 'ok'))].join('/'));
    quotaStreak = (r.blocked === 'quota') ? quotaStreak + 1 : 0;
    await H.persist('worker');
    var bad = !!r.err || r.blocked === 'quota' || r.blocked === 'budget' || r.blocked === 'stuck-window' || r.blocked === 'window-cap' || r.blocked === 'nosrc-window' || r.blocked === 'not-rendered' || r.blocked === 'dialog-blocking' || String(r.blocked || '').indexOf('gp-') === 0;
    if (bad) L.retry[id] = (L.retry[id] || 0) + 1;
    if (bad && L.retry[id] <= 3) L.vQueue.push(L.vQueue.shift()); else L.vQueue.shift();
    if (quotaStreak >= 2) {   // 整个空间的队列满了，小批量继续提交只会撞配额
      var left = deadlineMs - (Date.now() - t0) - 60000;
      if (left > 40000) { var sd = await H.spaceDrain(left); out.push('SPACE_DRAIN/' + sd.reason + '/' + sd.pending + '/' + Math.round(sd.waited / 1000) + 's'); quotaStreak = 0; }
      else break;
    }
  }
  await H.persist('worker-end');
  return { rows: out, totSent: L.totSent, left: L.vQueue.length, pendingSamples: L.pendingSamples.slice(-6), next: L.vQueue.slice(0, 4).map(i => i + ':' + (((L.folders[i] || {}).total) || 0)) };
};

// 只读复检：跨窗口扫描一个目录，回报坏图/无 src/视频数，不提交任何东西。
// swept < 目录 total 说明窗口推不动（视口太小/虚拟挂载），此时 broken===0 只代表窗口内干净，
// 不是全目录结论：先最大化浏览器窗口再重扫。
H.audit = async function (id, maxPages) {
  await H.goto(id);
  var ps = H.parse(await H.snap()), win = ps.length;
  // 与 pumpX2 同口径：大目录只读复检也要能扫到尾部 ⇒ medium（small 会钉死列表，swept 永远停在首窗）
  if (win && ((L.folders[id] || {}).total || 0) > 120 && win < 120) { await H.sizeMedium(); ps = H.parse(await H.snap()); }
  var swept = 0, broken = 0, noSrc = 0, videos = 0, seen = {};
  var pages = maxPages || 12;
  for (var i = 0; i < pages; i++) {
    if (!ps.length) break;
    var key = String(ps[0].id) + '~' + String(ps[ps.length - 1].id);
    ps.forEach(function (p) { if (p.id && !seen[p.id]) { seen[p.id] = 1; swept++; if (p.broken) broken++; if (p.noSrc) noSrc++; if (p.video) videos++; } });
    if (seen[key]) break;
    seen[key] = 1;
    await H.pageDown();
    ps = H.parse(await H.snap());
  }
  var res = { id: id, swept: swept, broken: broken, noSrc: noSrc, videos: videos, at: new Date().toISOString() };
  (L.aud = L.aud || {})[id] = res;
  return res;
};

/* ---------- 深度优先递归处理（边发现边提交） ---------- */

// 页面上下文里的 WebAPI POST。两个 shim 坑必须绕开：
//   ① page.evaluate 恒返回 null，只能走 locator('body').evaluate；
//   ② 这个 shim **会丢掉 evaluate 的第二个参数**（实测传 {hello:1} 收到 {}），
//      所以数据只能内联进函数源码字符串，不能当参数传。
H.synoToken = async function (force) {
  if (!force && globalThis.__synoTok) return globalThis.__synoTok;
  var t = await H.G(() => H.PW().locator('body').evaluate(function () {
    try {
      var es = performance.getEntriesByType('resource');
      for (var i = es.length - 1; i >= 0; i--) {
        var m = /[?&]SynoToken=([^&]+)/.exec(es[i].name);
        if (m) return decodeURIComponent(m[1]);
      }
    } catch (e) {}
    return '';
  }));
  globalThis.__synoTok = String(t || '');
  return globalThis.__synoTok;
};

H.apiPost = async function (api, params) {
  var tok = await H.synoToken();
  var call = async function (tk) {
    var src = '(async function () {'
      + ' var tok = ' + JSON.stringify(tk) + ', api = ' + JSON.stringify(api) + ', params = ' + JSON.stringify(params) + ';'
      + ' var res = await fetch("/webapi/entry.cgi/" + api, { method: "POST",'
      + '   headers: { "content-type": "application/x-www-form-urlencoded; charset=UTF-8", "x-syno-token": tok },'
      + '   body: new URLSearchParams(params) });'
      + ' var txt = await res.text();'
      + ' try { return JSON.parse(txt); } catch (e) { return { success: false, err: "NOT_JSON", status: res.status, head: txt.slice(0, 120) }; }'
      + '})';
    return await H.G(() => H.PW().locator('body').evaluate(src));
  };
  var j = await call(tok);
  // 803 = 会话/token 失效：重读一次 token 再试一次（重登后 performance 里会有新的 SynoToken）
  if (j && j.success === false && Number(j.code) === 803) {
    var t2 = await H.synoToken(true);
    if (t2 && t2 !== tok) j = await call(t2);
  }
  return j;
};

// 子目录清单：分页 API，按 id 去重。**不要用 domSnapshot 切 folder-draggable-zone-**——
// 文件夹视图只虚拟挂载渲染窗口内的卡片，2026-11-11 实测 7227 的 130 个子目录快照里只有前 90 个，
// 窗口外的 40 支（1289 条条目）整支没被访问，父目录却标了 done。
H.listChildren = async function (id) {
  var api = CFG.space ? 'SYNO.FotoTeam.Browse.Folder' : 'SYNO.Foto.Browse.Folder';
  var seen = new Map(), off = 0, pages = 0;
  for (;;) {
    var j = await H.apiPost(api, { api: api, method: 'list', version: '2', id: String(id), offset: String(off), limit: '100' });
    if (!j || j.success === false || !j.data || !Array.isArray(j.data.list)) {
      return { ok: false, err: 'CHILDREN_API', code: j && j.code, why: (j && (j.err || j.head)) || 'no-json' };
    }
    var arr = j.data.list;
    arr.forEach(function (x) {
      seen.set(String(x.id), { id: String(x.id), name: String(x.name || '').split('/').pop() || '?' });
    });
    pages++;
    if (arr.length < 100) break;
    if (pages >= 40) return { ok: false, err: 'CHILDREN_API', why: 'page-cap' };  // 宁可暂停也不交半截清单
    off += arr.length;
  }
  return { ok: true, kids: Array.from(seen.values()) };
};

// 进入目录 → 提交当前坏图 → 等转换完成 → 递归子目录 → 回来复检 → 等转换完成 → 返回上级
// opts: { path, deadline, fresh }  fresh=true 时忽略已保存的 treeStack
H.processTree = async function (rootId, opts) {
  opts = opts || {};
  var deadline = opts.deadline || (Date.now() + 540000);
  var rootPath = opts.path || '';
  // 安全闸：没见过 load() 的 L 不允许写台账（2026-11-08 空 L 覆盖事故）
  if (!L.__loadedAt && !opts.allowUnloaded) {
    return { err: 'LEDGER_NOT_LOADED', hint: '先 await H.ready() 或 await H.load()，确认 loaded 后再跑' };
  }
  L.needDrain = L.needDrain || {};   // 复用旧 kernel 里的 L 时可能没这个字段

  // 恢复或初始化栈
  if (!opts.fresh && L.treeStack && L.treeStack.length > 0) {
    // 从上次中断处继续
  } else {
    L.treeStack = [{ id: String(rootId), path: rootPath, phase: 'enter' }];
  }
  var stack = L.treeStack;
  var count = 0, submitted = 0;

  while (stack.length > 0) {
    // 超时前保存栈并退出
    if (Date.now() > deadline - 60000) {
      await H.persist('tree-pause');
      return { paused: true, remaining: stack.length, processed: count, submitted: submitted };
    }

    var node = stack[stack.length - 1];

    if (node.phase === 'enter') {
      await H.goto(node.id);
      // 导航校验：URL 没落到目标目录说明页面没渲染完/被弹走，绝不能当成「空目录」标 done
      var curUrl = '';
      try { curUrl = String(await H.G(() => globalThis.__tab.url())); } catch (e) { curUrl = ''; }
      if (curUrl.indexOf('/folder/' + node.id) < 0) {
        await H.sleep(4000);
        await H.goto(node.id);
        try { curUrl = String(await H.G(() => globalThis.__tab.url())); } catch (e) { curUrl = ''; }
        if (curUrl.indexOf('/folder/' + node.id) < 0) {
          await H.persist('tree-nav-mismatch');
          return { paused: true, err: 'NAV_MISMATCH', node: node.id, url: curUrl, remaining: stack.length };
        }
      }
      // 渲染闸门：URL 对了不代表瓦片好了（实测 goto 后 11s 仍 all=0/folders=0 而 total=2）。
      // 不等就判「空叶子」会把整支子目录静默丢掉，所以等不到就暂停，绝不标 done。
      var wr = await H.waitRender(deadline);
      if (!wr.ok) {
        await H.persist('tree-not-rendered-' + node.id);
        return { paused: true, err: 'NOT_RENDERED', node: node.id, total: wr.st && wr.st.total, waited: wr.waited, remaining: stack.length };
      }
      // 渲染确认后拍快照：只用来做交叉校验，**不再当子目录清单**（快照只有渲染窗口那一段）
      var snap0 = await H.snap();
      var zones = snap0.split('folder-draggable-zone-');
      var domIds = [];
      for (var j = 1; j < zones.length; j++) {
        var idM = zones[j].slice(0, 4000).match(/^(\d+)/);
        if (idM) domIds.push(idM[1]);
      }
      // 子目录清单走分页 API：窗口外的分支一个都不能漏（7227：130 个子目录快照里只有 90 个）
      var ch = await H.listChildren(node.id);
      if (!ch.ok) {
        await H.persist('tree-children-api-' + node.id);
        return { paused: true, err: 'CHILDREN_API', node: node.id, why: ch.why, code: ch.code, remaining: stack.length, processed: count, submitted: submitted };
      }
      var subs = ch.kids;
      // 交叉校验：快照里出现而 API 没返回的 id 说明两边不同源，宁可暂停也不静默采信一方
      var knownIds = {};
      subs.forEach(function (s) { knownIds[String(s.id)] = 1; });
      var extraIds = domIds.filter(function (x) { return !knownIds[String(x)]; });
      if (extraIds.length > 0) {
        await H.persist('tree-children-mismatch-' + node.id);
        return { paused: true, err: 'CHILDREN_MISMATCH', node: node.id, extra: extraIds.slice(0, 5), remaining: stack.length, processed: count, submitted: submitted };
      }

      // 注册目录并提交当前坏图（total 与 st 复用闸门那次快照，省一次往返）
      var total = wr.st.total != null ? wr.st.total : await H.totalShown();
      L.folders[node.id] = { id: node.id, name: node.path, total: total || 0, kids: subs.length };
      var st = wr.st;
      // 上一格提交过但没排空完（中断 / 预算不足）：先补排空，再决定要不要提交
      if (L.needDrain[node.id]) {
        var pd = await H.drainNode(node, total || 0, deadline);
        await H.persist('tree-redrain-' + node.id);
        if (pd.pause) {
          await H.persist('tree-pause');
          return { paused: true, err: pd.pause, node: node.id, remaining: stack.length, processed: count, submitted: submitted };
        }
        st = await H.st();
      }
      if (st.bad > 0) {
        // 提交与排空是一个整体：预算不够就整段不做，宁可暂停也不能提交完就走
        var sd = await H.submitAndDrain(node, total || 0, deadline, 'enter', H.treeSubmitOpts(total));
        submitted += sd.submitted;
        if (sd.pause) {
          await H.persist('tree-pause');
          return { paused: true, err: sd.pause, node: node.id, remaining: stack.length, processed: count, submitted: submitted };
        }
      }
      count++;

      if (subs.length > 0) {
        // 有子目录：标记为 exit 阶段（子目录全部完成后复检），然后压入子目录
        node.phase = 'exit';
        for (var k = subs.length - 1; k >= 0; k--) {
          stack.push({ id: subs[k].id, path: node.path + '/' + subs[k].name, phase: 'enter' });
        }
      } else {
        // 叶子目录：直接完成，弹栈返回上级。via 记下结论来源：head-clean 是逐项 HEAD 判的，
        // 不是 DOM 窗口（报告要能单列这类「页面仍显示坏图但预览其实都在」的目录）。
        stack.pop();
        L.vDone[node.id] = { id: node.id, total: total || 0, done: true, via: (sd && sd.headClean) ? 'head-clean' : null };
      }

    } else {
      // exit 阶段：子目录全部处理完，回来复检当前目录
      await H.goto(node.id);
      var wr2 = await H.waitRender(deadline);
      if (!wr2.ok) {
        await H.persist('tree-not-rendered-exit-' + node.id);
        return { paused: true, err: 'NOT_RENDERED', node: node.id, total: wr2.st && wr2.st.total, waited: wr2.waited, remaining: stack.length };
      }
      var st2 = wr2.st;
      var total2 = (L.folders[node.id] || {}).total || 0;
      if (L.needDrain[node.id]) {
        var pd2 = await H.drainNode(node, total2, deadline);
        await H.persist('tree-redrain-exit-' + node.id);
        if (pd2.pause) {
          await H.persist('tree-pause');
          return { paused: true, err: pd2.pause, node: node.id, remaining: stack.length, processed: count, submitted: submitted };
        }
        st2 = await H.st();
      }
      if (st2.bad > 0) {
        // 复检提交后同样必须等转换完成再返回上级
        var sd2 = await H.submitAndDrain(node, total2, deadline, 'exit', H.treeSubmitOpts(total2));
        submitted += sd2.submitted;
        if (sd2.pause) {
          await H.persist('tree-pause');
          return { paused: true, err: sd2.pause, node: node.id, remaining: stack.length, processed: count, submitted: submitted };
        }
      }
      stack.pop();
      L.vDone[node.id] = { id: node.id, total: total2, done: true, via: (sd2 && sd2.headClean) ? 'head-clean' : null };
    }
  }

  L.treeStack = [];
  await H.persist('tree-complete');
  return { done: true, processed: count, submitted: submitted, totSent: L.totSent };
};

/* ---------- 缺口补跑游标 + 逐项 HEAD 审计原语 ----------
 * 这两件事此前只活在一次性 cell 里：多根跨格游标手贴一遍、分页/去重/URL quoting/8 并发再手贴一遍，
 * 常量抄错就白烧一格，语义也没地方回归。收进库后由 scripts/gap_runner.mjs、scripts/head_audit.mjs 调用，
 * 判据由 test_gap_ops.mjs / test_head_audit.mjs 钉住。 */

// 本格该跑哪一根：栈非空就续栈底那一根（fresh:false），栈空取计划里第一个未完成的根（fresh:true）。
// 栈底不在本计划里 ⇒ stack-other-root，绝不硬跑（两个任务的游标会互相踩）。
H.gapNextRoot = function (plan, led) {
  var G2 = led || L, st = G2.treeStack || [], list = plan || [];
  var isDone = function (id) { var v = (G2.vDone || {})[String(id)]; return !!(v && v.done); };
  if (st.length) {
    var bottom = String(st[0].id);
    var hit = list.find(function (x) { return String(x.id) === bottom; });
    if (!hit) return { err: 'stack-other-root', id: bottom };
    return { id: String(hit.id), path: hit.path, fresh: false };
  }
  var next = list.find(function (x) { return !isDone(x.id); });
  if (!next) return { done: true };
  return { id: String(next.id), path: next.path, fresh: true };
};

// 缩略图 HEAD 探针 URL。cache_key / size 都要带 %22 引号（服务端按 JSON 字符串解析），
// 缺 SynoToken 会 803。404=缺、200=有；size="sm" 是网格那一档、"xl" 是灯箱那一档。
H.thumbHeadUrl = function (id, ck, size, tok) {
  return '/synofoto/api/v2/t/Thumbnail/get?id=' + id
    + '&cache_key=' + encodeURIComponent(JSON.stringify(String(ck)))
    + '&type=%22unit%22&size=' + encodeURIComponent(JSON.stringify(String(size || 'sm')))
    + '&SynoToken=' + encodeURIComponent(String(tok == null ? '' : tok));
};

// 按 id 去重、保留首次出现顺序：takentime 相同的条目跨页会重复出现。
H.dedupeItems = function (list) {
  var seen = {}, out = [];
  (list || []).forEach(function (x) {
    if (!x || x.id == null) return;
    var k = String(x.id);
    if (seen[k]) return;
    seen[k] = 1; out.push(x);
  });
  return out;
};

// 页内一次跑完全部条目的 HEAD 探针源码。三个 shim 约束：
//   ① 必须「求值后是一个函数」，IIFE 会被拒；② evaluate 的第二个参数会被丢掉 ⇒ 数据内联；
//   ③ 逐条往返太慢，8 并发实测 ~100 次 HEAD/秒（271 条约 5.5s）。
// rows: [{id, ck, type}]；返回 JSON 字符串 {smBad, xlBad, errs, n, types}。
// URL 构造与 H.thumbHeadUrl 同一口径，改一处要改两处。
H.headAuditSource = function (rows, tok) {
  return 'async function () {'
    + ' var rows = ' + JSON.stringify(rows || []) + ', tok = ' + JSON.stringify(String(tok == null ? '' : tok)) + ';'
    + ' var sizes = ["sm", "xl"], out = { smBad: [], xlBad: [], other: [], errs: [] }, types = {};'
    + ' rows.forEach(function (r) { var t = r.type || "?"; types[t] = (types[t] || 0) + 1; });'
    + ' var url = function (r, size) {'
    + '   return "/synofoto/api/v2/t/Thumbnail/get?id=" + r.id'
    + '     + "&cache_key=" + encodeURIComponent(JSON.stringify(String(r.ck)))'
    + '     + "&type=%22unit%22&size=" + encodeURIComponent(JSON.stringify(String(size)))'
    + '     + "&SynoToken=" + encodeURIComponent(tok);'
    + ' };'
    + ' var i = 0;'
    + ' var worker = async function () {'
    + '   while (i < rows.length) {'
    + '     var r = rows[i++];'
    + '     for (var s = 0; s < sizes.length; s++) {'
    + '       var size = sizes[s];'
    + '       try {'
    + '         var res = await fetch(url(r, size), { method: "HEAD" });'   // 404 会带 12KB HTML，别读 body
    + '         if (res.status === 404) (size === "sm" ? out.smBad : out.xlBad).push(r.id);'
    + '         else if (res.status !== 200) out.other.push([r.id, size, res.status]);'   // 500/803 不是「缺图」，别混判
    + '       } catch (e) { out.errs.push([r.id, size, String((e && e.message) || e).slice(0, 60)]); }'
    + '     }'
    + '   }'
    + ' };'
    + ' var ws = []; for (var k = 0; k < 8; k++) ws.push(worker());'
    + ' await Promise.all(ws);'
    + ' out.n = rows.length; out.types = types;'
    + ' return JSON.stringify(out);'
    + '}';
};

// 单目录「全目录结论」审计：API 分页取全部条目 → 页内一次逐项 HEAD（sm + xl）。
// 从 scripts/head_audit.mjs 搬进库（那边只留 __headAudit 委托），因为**引擎自己也要用这个结论**：
// 实测 2026-11-13 目录 4902（total=1）—— 基线审计 smBad:["82859"]，早前批次提交过，转换其实已完成
// （cache_key 换新 82859_1794503374、卡片 src 的 HEAD 实测 200），可卡片的 broken class 是转换完成前的
// 陈旧读数 ⇒ DOM 一路 bad=1，pumpX2 反复提交、反复 gp-no-menu，processTree 每格 SUBMIT_BLOCKED，
// 16 个缺口根全卡在它后面。判据见 H.submitAndDrain 的 head-clean 逃生（回归 test_head_clean.mjs）。
// 通过判据 = n>0 且 nock===0 且 smBad/xlBad/other/errs 全空；元数据 thumbnail.sm:"ready" 不可信。
H.headAudit = async function (id, opts) {
  var o = opts || {};
  var api = (globalThis.__CFG && globalThis.__CFG.space) ? 'SYNO.FotoTeam.Browse.Item' : 'SYNO.Foto.Browse.Item';
  var fid = String(id), off = 0, pages = 0, raw = [];
  for (;;) {
    var j = await H.apiPost(api, {
      api: api, method: 'list', version: '7', folder_id: fid,
      additional: JSON.stringify(['thumbnail']),
      sort_by: JSON.stringify('takentime'), sort_direction: JSON.stringify('asc'),
      offset: String(off), limit: '100'
    });
    if (!j || j.success === false || !j.data || !Array.isArray(j.data.list)) {
      // 803 / NOT_JSON 先核对登录态：掉登录是人工停机点，不自动重试
      return { ok: false, id: fid, err: 'ITEMS_API', code: j && j.code, why: (j && (j.err || j.head)) || 'no-json', pages: pages };
    }
    var arr = j.data.list;
    raw = raw.concat(arr); pages++;
    if (arr.length < 100) break;
    if (pages >= 60) return { ok: false, id: fid, err: 'PAGE_CAP', pages: pages };
    off += arr.length;
  }
  var items = H.dedupeItems(raw);                       // takentime 相同的条目跨页会重复
  var rows = items.map(function (x) {
    var th = (x.additional && x.additional.thumbnail) || {};
    return { id: String(x.id), ck: th.cache_key == null ? '' : String(th.cache_key), type: String(x.type || '?') };
  });
  var probe = rows.filter(function (r) { return !!r.ck; });
  var nock = rows.length - probe.length;                // 没有 cache_key = 测不了，如实报出，别混进 smBad
  var types = {};
  rows.forEach(function (r) { types[r.type] = (types[r.type] || 0) + 1; });

  var tok = await H.synoToken();
  var src = H.headAuditSource(probe, tok);
  var res = await H.G(() => H.PW().locator('body').evaluate(src));
  var p;
  try { p = typeof res === 'string' ? JSON.parse(res) : (res || null); } catch (e) { p = null; }
  if (!p) return { ok: false, id: fid, err: 'HEAD_NO_RESULT', n: rows.length, pages: pages };

  var rep = {
    id: fid, total: ((L.folders || {})[fid] || {}).total || 0, n: rows.length, pages: pages,
    nock: nock, types: types, videos: types.video || 0,
    smBad: p.smBad || [], xlBad: p.xlBad || [], other: p.other || [], errs: p.errs || [],
    at: new Date().toISOString()
  };
  rep.ok = rep.n > 0 && !rep.nock && !rep.smBad.length && !rep.xlBad.length && !rep.other.length && !rep.errs.length;
  if (o.write) {
    L.headAudit = L.headAudit || {};
    L.headAudit[fid] = rep;
    await H.persist(o.tag || ('head-audit-' + fid));
  }
  return rep;
};

/* ---------- 台账持久化 ---------- */

// 台账的固定口径字段。之外的自有字段一律视为「附加证据」（apiAudit / repair / apiAuditMeta …），
// 必须一起落盘并读回：2026-11-11 发现 #14 的 3006 条逐项 HEAD 审计结果就是因为旧 persist
// 只写这份白名单而被静默丢掉（主台账和两个 .bak 里都查不到）。
var LEDGER_KEYS = ['at', 'tag', 'host', 'totSent', 'folders', 'res2', 'subm', 'stuckIds',
  'vQueue', 'pendingSamples', 'aud', 'retry', 'treeStack', 'vDone', 'needDrain', 'p2'];
var LEDGER_MEMONLY = { tr: 1 };   // 内存日志，不落盘
var isExtraKey = function (k) {
  return k.slice(0, 2) !== '__' && LEDGER_KEYS.indexOf(k) < 0 && !LEDGER_MEMONLY[k];
};
var clearExtras = function () { Object.keys(L).forEach(function (k) { if (isExtraKey(k)) delete L[k]; }); };

H.persist = async function (tag, opts) {
  opts = opts || {};
  try {
    var fs = await import('node:fs');
    var p = String(CFG.ledger).replace(/\\/g, '/');
    var dir = p.slice(0, p.lastIndexOf('/'));
    if (dir) fs.mkdirSync(dir, { recursive: true });   // 新机器上目录可能还不存在
    // 回归保护：盘上台账进度明显高于内存时拒绝覆盖（防「空 L / 旧 L」把台账洗掉）
    // 确实要重置时显式传 { force: true }
    if (!opts.force && fs.existsSync(CFG.ledger)) {
      try {
        var disk = JSON.parse(fs.readFileSync(CFG.ledger, 'utf8'));
        var diskDone = Object.keys(disk.vDone || {}).length;
        var memDone = Object.keys(L.vDone || {}).length;
        var diskSent = disk.totSent || 0, memSent = L.totSent || 0;
        if (diskDone > memDone + 5 || diskSent > memSent + 50) {
          fs.writeFileSync(CFG.ledger + '.conflict-' + Date.now(), JSON.stringify(disk));
          return 'PERSIST_REFUSED disk(vDone=' + diskDone + ',totSent=' + diskSent + ') > mem(vDone=' + memDone + ',totSent=' + memSent + ')';
        }
      } catch (e2) { /* 盘上文件坏了就不拦 */ }
      try { fs.copyFileSync(CFG.ledger, CFG.ledger + '.bak'); } catch (e3) { }
    }
    // 原子替换：先写 .tmp 再 rename。直接覆写 900KB 台账时，同一时刻的读者（监视进程、
    // 或恰好被回收后重启的 load）会读到半截 JSON —— 见 scripts/test_persist_atomic.mjs。
    var out = {
      at: new Date().toISOString(), tag: tag || '', host: CFG.host, totSent: L.totSent,
      folders: L.folders, res2: L.res2, subm: L.subm, stuckIds: L.stuckIds,
      vQueue: L.vQueue, pendingSamples: L.pendingSamples, aud: L.aud || {}, retry: L.retry,
      treeStack: L.treeStack || [], vDone: L.vDone || {}, needDrain: L.needDrain || {},
      p2: L.p2 && L.p2.done ? { done: L.p2.done } : { done: {} }
    };
    // 附加证据一起落盘（函数/undefined 跳过，保证 JSON 安全）
    Object.keys(L).forEach(function (k) {
      if (!isExtraKey(k)) return;
      var v = L[k];
      if (v === undefined || typeof v === 'function') return;
      out[k] = v;
    });
    fs.writeFileSync(CFG.ledger + '.tmp', JSON.stringify(out));
    fs.renameSync(CFG.ledger + '.tmp', CFG.ledger);
    return true;
  } catch (e) { return 'PERSIST_FAIL ' + String((e && e.message) || e).slice(0, 120); }
};

// kernel 被回收后从盘上恢复（boot() 之后调用；不依赖浏览器，boot 失败也能先 load）
H.load = async function () {
  var fs = await import('node:fs');
  var tryRead = function (fp) {
    try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; }
  };
  var reset = function (reason) {
    // 台账读不出来（或该任务还没有台账）：内存必须一起清零，避免串用上一个任务的 folders/游标
    Object.assign(L, { folders: {}, res2: {}, subm: {}, stuckIds: {}, vQueue: [], pendingSamples: [], totSent: 0, aud: {}, retry: {}, treeStack: [], vDone: {}, tr: [], needDrain: {}, p2: { done: {} } });
    clearExtras();   // 附加证据也要清，否则上一个任务的审计会串到新台账
    L.__loadedAt = new Date().toISOString();
    L.__ledgerPath = String(CFG.ledger);
    return { loaded: false, reason: reason, ledger: CFG.ledger };
  };
  // 盘上主文件不存在、或者只剩半截（覆写被打断）而 .bak 能读时，先拿 .bak 把主文件修好
  if (((!fs.existsSync(CFG.ledger)) || tryRead(CFG.ledger) === null) && fs.existsSync(CFG.ledger + '.bak')) {
    if (tryRead(CFG.ledger + '.bak')) { try { fs.copyFileSync(CFG.ledger + '.bak', CFG.ledger); } catch (e) { } }
  }
  if (!fs.existsSync(CFG.ledger)) return reset('no-ledger');  // 新机器首次运行：还没有台账，直接建队列
  var s = tryRead(CFG.ledger);
  if (!s) return reset('corrupt');   // 主文件和 .bak 都坏：如实报，绝不抛异常、也绝不带着半个游标继续跑
  // p2 游标规则：
  //   盘上有 -> 以盘上为准（同一文件时，内存里更多则保留内存，防止 re-import 清掉跑到一半的游标）
  //   盘上没有 -> 只有「还是同一个台账文件」（同内核 re-import）才保留内存，换任务必须清零，
  //             否则 2025 的游标会串到 2024 的台账上（同 folders/totSent 那类事故）。
  var sameLedger = L.__ledgerPath === String(CFG.ledger);
  var diskP2 = (s.p2 && s.p2.done) ? s.p2.done : null;
  var memP2 = (L.p2 && L.p2.done && sameLedger) ? L.p2.done : null;
  var p2done = !diskP2 ? (memP2 || {})
    : (!memP2 ? diskP2 : (Object.keys(diskP2).length >= Object.keys(memP2).length ? diskP2 : memP2));
  Object.assign(L, { folders: s.folders || {}, res2: s.res2 || {}, subm: s.subm || {}, stuckIds: s.stuckIds || {}, vQueue: s.vQueue || [], pendingSamples: s.pendingSamples || [], totSent: s.totSent || 0, aud: s.aud || {}, retry: s.retry || {}, treeStack: s.treeStack || [], vDone: s.vDone || {}, needDrain: s.needDrain || {}, p2: { done: p2done } });
  L.tr = [];
  // 附加证据：先清掉内存里上一个任务留下的，再以盘上为准（换台账不能串，同台账要能读回）
  clearExtras();
  Object.keys(s).forEach(function (k) { if (isExtraKey(k)) L[k] = s[k]; });
  L.__loadedAt = new Date().toISOString();
  L.__ledgerPath = String(CFG.ledger);
  return { loaded: true, at: s.at, tag: s.tag, folders: Object.keys(L.folders).length, queue: L.vQueue.length, totSent: L.totSent, treeStack: L.treeStack.length, vDone: Object.keys(L.vDone).length, p2: Object.keys(L.p2.done).length };
};

// 一键准备：先 load（不依赖浏览器），再 boot（失败只记录不抛），最后返回可判定结果
// 批量前必须看到 ok:true 才允许 processTree
H.ready = async function () {
  var out = {};
  out.load = await H.load();
  try { out.boot = await H.boot(); }
  catch (e) { out.boot = { err: 'BOOT_FAIL', why: String((e && e.message) || e).slice(0, 200) }; }
  out.ok = !!(out.boot && (out.boot.claimed || out.boot.created || out.boot.adopted) && out.load && out.load.loaded !== undefined);
  return out;
};

/* ---------- 整支 missing 子树的补跑根集 + 假完成标记的检测与撤销 ---------- */

// 最小补跑根集：parent 不在 missing 里的那些 id。
// processTree(root) 用 API 递归枚举 root 的全部后代，所以从这些根进去恰好覆盖 missing（含孙目录），
// 不必对年度根重跑整棵树 —— 年度根的 vDone 已 done:true，照无人值守模板会被判 already-done 跳过；
// 删掉它的 vDone 再 fresh:true 则是整年重跑，还会撞 persist 回归保护。
// 注意：processTree 不按 vDone 跳过已完成子目录，所以根下若混有已完成的后代会被重跑一遍（只补提仍坏的，安全但费时）。
H.missingRoots = function (parents, missing) {
  var m = {};
  (missing || []).forEach(function (id) { m[String(id)] = 1; });
  return Object.keys(m).filter(function (id) {
    var p = parents ? parents[id] : null;
    return p == null || !m[String(p)];      // 孤儿（parent 查不到）也当根，宁可多跑不可漏跑
  }).sort(function (a, b) { return (+a) - (+b); });
};

// 完成标记可信吗？金标准只有两条：逐项 HEAD 全覆盖，或排空证据盖满**图片槽位**。
// bad=0 / loaded>=all / drain:converted 都只覆盖渲染窗口（81–198 张）：
// 7979 有 82 项、窗口 81，页面全绿、p2.done=1，窗外第 82 条 HEAD sm 实测 404。
// led = {folders, res2, vDone, p2}
// opts.head = 逐目录 HEAD 结果，两种口径都认：recheck.json 的 {total, smBad:[ids], xlBad:[ids], other:[…], nock}
//   与简写的 {n, smBad:数字, xlBad:数字}。other（非 200/404）与 nock（无 cache_key）都算结论不确定。
// opts.kids = {id:子目录数}，从 API 父链（tree-recheck.json 的 rows）算；台账 folders 里 1212/1257 条没有 kids。
// total 是页面「N 个项目」= 直属条目 + 子目录卡片，所以图片槽位 = total - kids；
// drain 落盘只有 {reason, loaded, all, bad, waited, at}，没有 folders。
// kids 三处都拿不到时报 unknown（不撤销）：把 total 当图片数会把纯容器 7227 判成「130 张全无证据」。
H.headStat = function (h) {
  if (!h) return null;
  var cnt = function (v) { return Array.isArray(v) ? v.length : (Number(v) || 0); };
  var n = h.total != null ? h.total : (h.items != null ? h.items : h.n);   // recheck.res=total / repair.dirRecheck=items / 简写=n
  return {
    n: Number(n) || 0,
    smBad: cnt(h.smBad), xlBad: cnt(h.xlBad), other: cnt(h.other), nock: Number(h.nock) || 0
  };
};

H.falseMarks = function (led, opts) {
  var o = opts || {}, l = led || {};
  var folders = l.folders || {}, res2 = l.res2 || {}, vDone = l.vDone || {};
  var p2done = (l.p2 && l.p2.done) || {}, head = o.head || {}, kidsMap = o.kids || {};
  var out = { bad: [], trusted: [], unknown: [], gaveup: 0, unmarked: 0 };
  Object.keys(folders).forEach(function (id) {
    var f = folders[id] || {}, tot = Number(f.total) || 0;
    var hs = H.headStat(head[id]);
    var known = f.kids != null, kids = Number(f.kids) || 0;
    if (!known && kidsMap[id] != null) { kids = Number(kidsMap[id]) || 0; known = true; }
    // HEAD 把直属条目列全了 ⇒ total 与条目数的差额就是子目录卡片数
    if (!known && hs) { kids = Math.max(0, tot - hs.n); known = true; }
    var slots = Math.max(0, tot - kids);
    var mark = p2done[id];
    if (mark === 2) { out.gaveup++; return; }        // 复检六次仍坏：已知坏，不是假干净，别动
    var done = !!(vDone[id] && vDone[id].done);
    if (!done && mark == null) { out.unmarked++; return; }
    var r = res2[id] || {}, d = r.drain, why = null;
    var rec = function (bucket, via) {
      var x = { id: id, total: tot, kids: known ? kids : null, all: d ? (Number(d.all) || 0) : null,
        mark: mark == null ? null : mark, vDone: done };
      if (via) x.via = via; else { x.why = why; x.smBad = hs ? hs.smBad : null; x.xlBad = hs ? hs.xlBad : null; }
      out[bucket].push(x);
    };
    // ① HEAD 实测：与 kids / 渲染窗口都无关，最硬的证据
    if (hs && (hs.smBad > 0 || hs.xlBad > 0)) { why = 'head-missing'; rec('bad'); return; }
    if (hs && hs.smBad === 0 && hs.xlBad === 0 && hs.other === 0 && hs.nock === 0 && hs.n >= slots) { rec('trusted', 'head'); return; }
    // ② 页面证据本身就是脏的：同样不需要 kids
    if (r.blocked) { why = 'blocked:' + r.blocked; rec('bad'); return; }
    if ((r.stillBadWindow || 0) > 0) { why = 'still-bad-window'; rec('bad'); return; }
    if (r.sent === 0 && r.clean === false) { why = 'zero-submit-dirty'; rec('bad'); return; }
    // ③ 排空证据盖满 total（slots <= total，所以不需要知道 kids）
    if (d && (d.reason === 'converted' || d.reason === 'empty') && (Number(d.all) || 0) >= tot) { rec('trusted', 'drain'); return; }
    if (!known) { why = 'kids-unknown'; rec('unknown'); return; }
    if (slots === 0) { rec('trusted', 'container'); return; }   // 纯容器：没有直属条目要转换
    if (d && (d.reason === 'converted' || d.reason === 'empty')) {
      if ((Number(d.all) || 0) >= slots) { rec('trusted', 'drain'); return; }
      why = 'window-partial';                        // 证据只盖窗口：7979 那一类
    } else why = d ? 'drain:' + d.reason : 'no-drain';
    rec('bad');
  });
  return out;
};

// 撤销不可信的完成标记并落盘。撤销会让内存 vDone 变少 ⇒ 必然撞 persist 的回归保护
// （disk.vDone > mem.vDone + 5 就拒绝覆盖并留 .conflict），所以这里一律 force:true。
// 不 force 的后果不是抛错而是**静默不生效**：persist 返回 'PERSIST_REFUSED…' 字符串，
// 下一次 load 又从盘上把假标记读回来。调用方必须看 ok（=== persist 返回 true）。
// 只删 vDone / p2.done，保留 res2 与审计证据；提交过却没排空的补一笔 needDrain 欠账。
// p2.done=2（已知仍坏）不动；kids 与 HEAD 都缺的进 unknown 桶，同样不动（先补证据再判）。
// 撤销后重跑：整支子树用 processTree(根)（会建档 folders 并写 vDone）；已建档的平铺目录用 p2Pass({ids})。
// p2Pass 自己不写 folders/vDone：判干净的分支只写 p2.done，脏目录分支经 submitAndDrain→pumpX2 才写 vDone。
// 所以撤销后只用 p2Pass 复跑，判干净的那些目录 vDone 不会回来（汇总口径会少）：要么走 processTree，要么按 HEAD 证据登记。
H.revokeFalseMarks = async function (opts) {
  var o = opts || {};
  // 与 processTree 同一道闸：没 load 就跑，空 L 配 force:true 会绕过回归保护把真台账洗成空。
  if (!L.__loadedAt) return { ok: false, err: 'LEDGER_NOT_LOADED', bad: [], revoked: 0, debt: 0, dryRun: !!o.dryRun, persist: null };
  var rep = H.falseMarks(L, o);
  var sentOf = function (id) { return ((L.res2 || {})[id] || {}).sent || 0; };
  var debtOf = function (b) { return sentOf(b.id) > 0 && !((L.res2 || {})[b.id] || {}).drain; };
  // revoked/debt 是「将会做什么」，dryRun 下同样要算出来（否则 dry run 报 0，调用方以为没影响）
  var res = { bad: rep.bad, trusted: rep.trusted.length, unknown: rep.unknown.length, unknownIds: rep.unknown.map(x => x.id),
    gaveup: rep.gaveup, unmarked: rep.unmarked,
    revoked: rep.bad.length, debt: rep.bad.filter(debtOf).length,
    dryRun: !!o.dryRun, persist: null, ok: false };
  if (o.dryRun) return res;
  L.vDone = L.vDone || {}; L.p2 = L.p2 || { done: {} }; L.p2.done = L.p2.done || {}; L.needDrain = L.needDrain || {};
  rep.bad.forEach(function (b) {
    var id = b.id;
    delete L.vDone[id];
    delete L.p2.done[id];
    if (debtOf(b)) L.needDrain[id] = { total: b.total || 0, at: Date.now(), sent: sentOf(id), why: 'revoke' };
  });
  res.persist = await H.persist(o.tag || 'revoke-false-marks', { force: true });
  res.ok = res.persist === true;
  return res;
};

say(JSON.stringify({
  loaded: true, host: CFG.host, ledger: CFG.ledger,
  bootHint: '先 await globalThis.__H.boot()；再 await H.probe() 校验判据',
  fns: Object.keys(H).filter(k => typeof H[k] === 'function')
}));
