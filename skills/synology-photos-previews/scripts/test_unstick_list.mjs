// 「卡死的虚拟列表靠排序重建才救得回」—— H.unstickList + pumpX2 尾部可达回归。
// 现场取证（2026-11-14，目录 6867，只读诊断、零提交）：
//   H.goto 已含整页 reload，但 reload 后列表仍卡死：{n:100, sh:1508, st:717}，
//   pageDown / 写 scrollTop / wheel 全都加载不出尾部（905 项目录缺的 497 张全在窗外）。
//   ⇒ 「reload 就能修好卡死列表」被实测推翻。唯一可靠的重新初始化是「排序方式 → 降序」：
//   点开后列表重建，{n:100,sh:1508} → {n:143,sh:4010} → 滚动后 {n:231,sh:6512}，尾部坏图进窗口。
// 所以：① H.unstickList 必须真的去开排序菜单 + 点「降序」，并以 scrollHeight/卡片数是否增长判 ok；
//   ② pumpX2 首窗卡死且 tot>win 时必须试一次 unstick，重建成功就重读窗口继续提交，而不是直接 stuck-window。
import assert from 'node:assert/strict';
import vm from 'node:vm';

await import('./synophotos_lib.mjs?t=' + Date.now());
const H = globalThis.__H, L = globalThis.__LED;

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); console.log('PASS  ' + name); pass++; }
  catch (e) { console.log('FAIL  ' + name + '\n      ' + String(e.message).split('\n')[0]); fail++; }
}

/* ---------- 1. H.unstickList 单元：排序重建增长才算 ok ---------- */

await test('H.unstickList 存在（卡死虚拟列表的可靠重新初始化入口）', async () => {
  assert.equal(typeof H.unstickList, 'function', '库里缺 H.unstickList —— 尾部坏图永远修不到');
});

await test('H.unstickList：开排序菜单 + 点降序后列表增长 ⇒ ok:true/grew:true，且真的点了排序与降序', async () => {
  const calls = [];
  let pn = 0;
  const probe = async () => { pn++; return pn === 1 ? { n: 100, sh: 1508, st: 717 } : { n: 231, sh: 6512, st: 0 }; };
  const openSort = async () => { calls.push('openSort'); return true; };
  const clickDesc = async () => { calls.push('clickDesc'); return 'clicked'; };
  const r = await H.unstickList({ probe, openSort, clickDesc, sleep: async () => {} });
  assert.ok(r && r.ok === true, '列表明明增长了却没判 ok：' + JSON.stringify(r));
  assert.ok(r.grew === true, JSON.stringify(r));
  assert.ok(calls.includes('openSort'), '没开排序菜单：' + JSON.stringify(calls));
  assert.ok(calls.includes('clickDesc'), '没点降序（不切排序列表不会重建）：' + JSON.stringify(calls));
});

await test('H.unstickList：排序后列表仍卡死（reload 那种无效情形）⇒ ok:false，绝不假报成功', async () => {
  const probe = async () => ({ n: 100, sh: 1508, st: 717 });   // 前后一样，没增长
  const r = await H.unstickList({ probe, openSort: async () => true, clickDesc: async () => 'clicked', sleep: async () => {} });
  assert.ok(r && r.ok === false, '列表没增长却报 ok（会让上层把没覆盖全的目录当修好）：' + JSON.stringify(r));
});

await test('H.unstickList：探针/点击抛错 ⇒ ok:false（吞错收尾，不让 pumpX2 崩）', async () => {
  const r = await H.unstickList({ probe: async () => { throw new Error('boom'); }, openSort: async () => true, clickDesc: async () => 'clicked', sleep: async () => {} });
  assert.ok(r && r.ok === false, '抛错没被吞成 ok:false：' + JSON.stringify(r));
});

/* ---------- 2. pumpX2 集成：首窗卡死的大目录，unstick 重建后必须提交尾部 ---------- */

const NAMES = ['G', 'PW', 'sleep', 'goto', 'snap', 'parse', 'sizeSmall', 'sizeMedium', 'pageDown', 'waitRender',
  'clearSel', 'dialogGate', 'selSpan3', 'selTap', 'selFill', 'checkedIdx', 'selCount2', 'genPreview2', 'unstickList'];
const ORIG = {};
NAMES.forEach((k) => { ORIG[k] = H[k]; });
function restore() { Object.assign(H, ORIG); }

// 升序首窗：win 张全干净、pageDown 推不动（卡死）。unstick(grows) 后切到降序窗：
// 窗里前 5 张是坏图（尾部坏图被排序拉进窗口），提交后转干净。
// 降序窗必须造够 tot-win 张，使 asc+desc 的去重 id 数覆盖 declared total —— 旧夹具只造 231 张
// （合计 331 < 905），断言 done:true 是靠「maxWin 用尽不查覆盖」那个漏洞才成立的（2026-11-15 修）。
function unstickScene({ tot, win, grows }) {
  let phase = 'asc';
  const asc = Array.from({ length: win }, (_, i) => 'a' + i);
  const desc = Array.from({ length: Math.max(1, tot - win) }, (_, i) => 'd' + i);
  const descBroken = new Set(desc.slice(0, 5));
  const submitted = new Set();
  L.folders = { '9100': { id: '9100', name: '大目录', total: tot } };
  L.res2 = {}; L.vDone = {}; L.subm = {}; L.stuckIds = {}; L.tr = []; L.totSent = 0; L.pendingSamples = [];
  H.G = (fn) => fn();
  H.sleep = async () => {};
  H.goto = async () => {};
  H.snap = async () => 'snap';
  H.parse = () => {
    if (phase === 'asc') return asc.map((id) => ({ id, broken: false, checked: false, loaded: true }));
    return desc.map((id) => ({ id, broken: descBroken.has(id) && !submitted.has(id), checked: false, loaded: true }));
  };
  H.sizeSmall = async () => {};
  H.sizeMedium = async () => {};   // 解钉第一手（切 medium）在本套里当无操作，专验排序重建那条退路
  H.waitRender = async () => ({ ok: true, st: { all: win, bad: 0, loaded: win, folders: 0 } });
  H.pageDown = async () => {};   // 卡死：永远推不动
  H.clearSel = async () => {};
  H.dialogGate = async () => ({ ok: true, kind: 'none', texts: [] });
  H.selSpan3 = async (f0, last) => last - f0 + 1;
  H.selTap = async () => true;
  H.selFill = async (c) => c.length;
  H.checkedIdx = async (c) => c.slice();
  H.selCount2 = async () => 0;
  H.genPreview2 = async () => { desc.forEach((id) => { if (descBroken.has(id)) submitted.add(id); }); return { ok: true, via: 'toolbar', dialog: false }; };
  H.unstickList = async () => { if (grows) { phase = 'desc'; return { ok: true, grew: true, before: { n: win, sh: 1508 }, after: { n: desc.length, sh: 6512 } }; } return { ok: false, grew: false }; };
  return { getPhase: () => phase };
}

await test('pumpX2：905 项首窗 100 张全干净且卡死，unstick 降序重建后 ⇒ 提交尾部坏图（sent>0、不再 stuck-window）', async () => {
  unstickScene({ tot: 905, win: 100, grows: true });
  try {
    const r = await H.pumpX2('9100', 120000);
    assert.ok(r.sent > 0, '重建后尾部坏图进了窗口却一张没提交（旧代码直接 stuck-window）：' + JSON.stringify(r));
    assert.notEqual(r.blocked, 'stuck-window', 'unstick 成功仍报 stuck-window：' + JSON.stringify(r));
    assert.equal(r.done, true, JSON.stringify(r));
  } finally { restore(); }
});

await test('pumpX2：905 项首窗卡死、unstick 也救不回（grows:false）⇒ 仍如实 stuck-window/done:false（不许假干净）', async () => {
  unstickScene({ tot: 905, win: 100, grows: false });
  try {
    const r = await H.pumpX2('9100', 120000);
    assert.equal(r.sent, 0, JSON.stringify(r));
    assert.equal(r.blocked, 'stuck-window', 'unstick 失败却没如实记 stuck-window：' + JSON.stringify(r));
    assert.notEqual(r.done, true, JSON.stringify(r));
  } finally { restore(); }
});

/* ---------- 3. 装载上限 100 条时的换窗：高度/卡片数不变，只有 id 区间变了（2026-11-20 现场 27242） ----------
 * 只读复现：109 项目录只装 100 条（medium sh 2456 / small sh 1438 都一样），升序装最旧 100（473964–474063），
 * 降序装最新 100（473973–474072）—— 缺的 9 条（474064–474072）只在降序窗口里。
 * 换序前后 n 与 sh 一模一样 ⇒ growth-gate 判 ok:false，pumpX2 于是丢弃这次其实有用的换序。
 * 判据：窗口**身份**（首尾卡片 id）变了也算成功；grew 仍如实回报，滚动位置 st 变化不算身份证据。 */

await test('H.listProbe：页内源码必须回报窗口首尾卡片 id（id 在 class 里，不是 data-testid）', async () => {
  // 实测：[data-testid^="file-draggable-zone-"] 命中 0 个；id 写在 class="file-draggable-zone-473964" 上，
  // [class*="file-draggable-zone-"] 命中 81 个 == 81 张卡片。源码在 vm 沙箱里**真的执行**。
  const zones = ['473964', '473965', '474044'].map((id) => ({ className: 'file-draggable-zone-' + id + ' other' }));
  const doc = {
    querySelectorAll: (sel) => {
      if (sel === '[data-testid="file-clickable-area"]') return zones.map(() => ({}));
      if (sel === '[class*="file-draggable-zone-"]') return zones;
      return [];
    },
    querySelector: (sel) => (sel === '.synofoto-list-scroll' ? { scrollHeight: 2456, scrollTop: 0 } : null)
  };
  const pw = { locator: () => ({ evaluate: async (src) => vm.runInNewContext('(' + src + ')', { document: doc }, { timeout: 2000 })() }) };
  const OG = H.G, OP = H.PW;
  H.G = (fn) => fn(); H.PW = () => pw;
  try {
    const r = await H.listProbe();
    assert.equal(r.n, 3, JSON.stringify(r));
    assert.equal(r.sh, 2456, JSON.stringify(r));
    assert.equal(r.first, '473964', '没回报窗口首卡片 id（换序成功就没法认）：' + JSON.stringify(r));
    assert.equal(r.last, '474044', '没回报窗口末卡片 id：' + JSON.stringify(r));
  } finally { H.G = OG; H.PW = OP; }
});

await test('H.listProbe：一张卡片都没装载时 first/last 为 null，不许抛错（n/sh 口径不变）', async () => {
  const doc = { querySelectorAll: () => [], querySelector: () => null };
  const pw = { locator: () => ({ evaluate: async (src) => vm.runInNewContext('(' + src + ')', { document: doc }, { timeout: 2000 })() }) };
  const OG = H.G, OP = H.PW;
  H.G = (fn) => fn(); H.PW = () => pw;
  try {
    const r = await H.listProbe();
    assert.equal(r.n, 0, JSON.stringify(r));
    assert.equal(r.first, null, JSON.stringify(r));
    assert.equal(r.last, null, JSON.stringify(r));
  } finally { H.G = OG; H.PW = OP; }
});

await test('H.unstickList：n/sh 不变但装载 id 区间换了（降序换另一头）⇒ ok:true / grew:false / changed:true', async () => {
  const before = { n: 100, sh: 2456, st: 1673, first: '473964', last: '474063' };
  const after = { n: 100, sh: 2456, st: 0, first: '473973', last: '474072' };
  let pn = 0;
  const r = await H.unstickList({
    probe: async () => (++pn === 1 ? before : after),
    openSort: async () => true, clickDesc: async () => 'clicked', sleep: async () => {}
  });
  assert.ok(r && r.ok === true, '换窗成功却判 ok:false（pumpX2 会丢弃这次有用的换序）：' + JSON.stringify(r));
  assert.equal(r.grew, false, '高度/卡片数没变，grew 必须如实为 false：' + JSON.stringify(r));
  assert.equal(r.changed, true, '没回报 changed（离线分不清「换窗」与「长高」）：' + JSON.stringify(r));
});

await test('H.unstickList：只有滚动位置 st 变了、首尾 id 没变 ⇒ 仍 ok:false（st 不是换窗证据）', async () => {
  const before = { n: 100, sh: 2456, st: 0, first: '473964', last: '474063' };
  const after = { n: 100, sh: 2456, st: 703, first: '473964', last: '474063' };
  let pn = 0;
  const r = await H.unstickList({
    probe: async () => (++pn === 1 ? before : after),
    openSort: async () => true, clickDesc: async () => 'clicked', sleep: async () => {}
  });
  assert.ok(r && r.ok === false, '只滚了一下就当换序成功：' + JSON.stringify(r));
});

/* ---------- 4. 方向感知：解钉必须切到「另一个」方向，不是固定点降序（2026-11-20 现场 27242） ----------
 * 只读 A/B 取证（零提交，台账 totSent 38543 / subm['27242'] 100 条前后一致）：
 *   排序菜单里**当前方向**那一项的图标是 `button-icon upload-on-btn-icon`，另一项是 `button-icon empty-icon`；
 *   升序态 {升序:upload-on-btn-icon, 降序:empty-icon}，点降序后正好翻转 {升序:empty-icon, 降序:upload-on-btn-icon}。
 *   两项都是 <button class="icon-text-button synofoto-icon-text-button synofoto-menu-text-button">，
 *   父节点 .synofoto-menu-list，没有 aria-checked / aria-selected / role 可依赖。
 * 为什么必须方向感知：**排序方向跨 reload 保留**。H.goto 之后页面若本来就是降序，固定点「降序」是空操作
 *   （实测 unstick {ok:false,grew:false,changed:false}、pumpX2 stuck-window / swept 100 / sent 0），
 *   而缺的那一截只在**升序**窗口里。所以要先读当前方向，再点相反的那一项。 */

function menuDoc(items) {
  const btns = items.map((it) => ({
    innerText: it.t,
    getBoundingClientRect: () => ({ width: it.w == null ? 142 : it.w, height: it.h == null ? 32 : it.h }),
    querySelector: (sel) => (sel === '.button-icon' ? { className: it.icon } : null)
  }));
  return { querySelectorAll: (sel) => (sel === 'button' ? btns : []) };
}
function menuPW(doc) {
  return { locator: () => ({ evaluate: async (src) => vm.runInNewContext('(' + src + ')', { document: doc }, { timeout: 2000 })() }) };
}
async function withMenu(items, fn) {
  const OG = H.G, OP = H.PW;
  H.G = (f) => f(); H.PW = () => menuPW(menuDoc(items));
  try { return await fn(); } finally { H.G = OG; H.PW = OP; }
}

await test('H.sortDir：菜单里升序项带非 empty 图标、降序项 empty ⇒ 读出当前方向 asc（页内源码真跑）', async () => {
  assert.equal(typeof H.sortDir, 'function', '库里缺 H.sortDir —— 读不出当前方向就只能固定点降序，已降序的页面永远解不了钉');
  const r = await withMenu([
    { t: '升序', icon: 'button-icon upload-on-btn-icon' },
    { t: '降序', icon: 'button-icon empty-icon' }
  ], () => H.sortDir());
  assert.equal(r, 'asc', '当前是升序却没读出来：' + JSON.stringify(r));
});

await test('H.sortDir：图标标记翻转后 ⇒ 读出 desc（标记是「当前选中」而不是方向箭头）', async () => {
  const r = await withMenu([
    { t: '升序', icon: 'button-icon empty-icon' },
    { t: '降序', icon: 'button-icon upload-on-btn-icon' }
  ], () => H.sortDir());
  assert.equal(r, 'desc', '当前是降序却没读出来（这正是固定点降序空操作的那一格）：' + JSON.stringify(r));
});

await test('H.sortDir：两项都 empty / 都带标记 / 菜单不可见 ⇒ null，绝不猜方向', async () => {
  const both = await withMenu([
    { t: '升序', icon: 'button-icon empty-icon' },
    { t: '降序', icon: 'button-icon empty-icon' }
  ], () => H.sortDir());
  assert.equal(both, null, '没有选中标记却猜了一个方向：' + JSON.stringify(both));
  const two = await withMenu([
    { t: '升序', icon: 'button-icon upload-on-btn-icon' },
    { t: '降序', icon: 'button-icon upload-on-btn-icon' }
  ], () => H.sortDir());
  assert.equal(two, null, '两项都像选中（残留菜单）却挑了一个：' + JSON.stringify(two));
  const hidden = await withMenu([
    { t: '升序', icon: 'button-icon upload-on-btn-icon', w: 0, h: 0 },
    { t: '降序', icon: 'button-icon empty-icon', w: 0, h: 0 }
  ], () => H.sortDir());
  assert.equal(hidden, null, '不可见的菜单项被当成当前方向：' + JSON.stringify(hidden));
});

await test('H.unstickList：当前已是降序 ⇒ 点的是「升序」、一次都不点降序，换窗成功 ok:true 并回报 dir/want', async () => {
  const calls = [];
  const before = { n: 81, sh: 2456, st: 0, first: '474072', last: '473992' };
  const after = { n: 81, sh: 2456, st: 0, first: '473964', last: '474044' };
  let pn = 0;
  const r = await H.unstickList({
    probe: async () => (++pn === 1 ? before : after),
    openSort: async () => { calls.push('openSort'); return true; },
    readDir: async () => { calls.push('readDir'); return 'desc'; },
    clickDesc: async () => { calls.push('clickDesc'); return 'clicked'; },
    clickAsc: async () => { calls.push('clickAsc'); return 'clicked'; },
    sleep: async () => {}
  });
  assert.ok(calls.includes('clickAsc'), '已降序却没去点升序（固定点降序是空操作）：' + JSON.stringify(calls));
  assert.ok(!calls.includes('clickDesc'), '对着已经是降序的页面又点了一次降序：' + JSON.stringify(calls));
  assert.equal(r.dir, 'desc', '没回报读到的当前方向：' + JSON.stringify(r));
  assert.equal(r.want, 'asc', '没回报要点的那个方向：' + JSON.stringify(r));
  assert.ok(r.ok === true && r.changed === true, '换窗成功却没认：' + JSON.stringify(r));
});

await test('H.unstickList：当前是升序 ⇒ 仍点降序（旧口径不变），dir/want 如实回报', async () => {
  const calls = [];
  let pn = 0;
  const r = await H.unstickList({
    probe: async () => (++pn === 1 ? { n: 100, sh: 1508, st: 717 } : { n: 231, sh: 6512, st: 0 }),
    openSort: async () => true,
    readDir: async () => 'asc',
    clickDesc: async () => { calls.push('clickDesc'); return 'clicked'; },
    clickAsc: async () => { calls.push('clickAsc'); return 'clicked'; },
    sleep: async () => {}
  });
  assert.deepEqual(calls, ['clickDesc'], '升序态点的不是降序：' + JSON.stringify(calls));
  assert.equal(r.dir, 'asc', JSON.stringify(r));
  assert.equal(r.want, 'desc', JSON.stringify(r));
  assert.ok(r.ok === true && r.grew === true, JSON.stringify(r));
});

await test('H.unstickList：方向读不出来（探针抛错 / 返回 null）⇒ 退回点降序，仍按 grew/changed 判 ok，不许整体失败', async () => {
  let pn = 0;
  const probe = async () => (++pn === 1 ? { n: 100, sh: 1508, st: 717 } : { n: 231, sh: 6512, st: 0 });
  const calls = [];
  const thrown = await H.unstickList({
    probe, openSort: async () => true,
    readDir: async () => { throw new Error('menu-probe-boom'); },
    clickDesc: async () => { calls.push('clickDesc'); return 'clicked'; },
    clickAsc: async () => { calls.push('clickAsc'); return 'clicked'; },
    sleep: async () => {}
  });
  assert.ok(thrown && thrown.ok === true, '读方向失败把整次解钉拖成 ok:false（旧口径本来能救回）：' + JSON.stringify(thrown));
  assert.deepEqual(calls, ['clickDesc'], '读不到方向时没退回点降序：' + JSON.stringify(calls));
  assert.equal(thrown.dir, null, '读不到方向却报了个方向：' + JSON.stringify(thrown));
  pn = 0;
  const nul = await H.unstickList({
    probe, openSort: async () => true, readDir: async () => null,
    clickDesc: async () => 'clicked', clickAsc: async () => 'clicked', sleep: async () => {}
  });
  assert.ok(nul && nul.ok === true && nul.want === 'desc', 'null 方向没退回降序：' + JSON.stringify(nul));
});

console.log(`\nunstick_list: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);