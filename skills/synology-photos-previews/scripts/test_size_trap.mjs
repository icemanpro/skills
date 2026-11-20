// 「大目录自己把虚拟列表钉死」—— 预览尺寸陷阱回归。
// 现场取证（2026-11-14，目录 6867，905 项，只读诊断零提交，同一支目录两次独立复现）：
//   small 尺寸下 H.goto（含整页 reload）后 listProbe = {n:100, sh:1508, st:0}；
//   写 .synofoto-list-scroll.scrollTop = scrollHeight 只到 st:725（=1508-783）就被夹回，sh 不增长 ⇒ 尾部永远加载不出来。
//   同一页切 medium（不重载）当场 {n:117, sh:4748}；medium 下 H.goto 后 {n:81, sh:2526}，
//   再写 scrollTop ⇒ {n:135, sh:6970, st:1743}，**分页加载、尾部可达**。
//   注意：在「已分页」的列表上切 small 不会钉死（{n:135, sh:11585} 仍能滚），
//   所以钉死只在**新鲜初始化 + small**时出现 —— 别拿已分页态的 A/B 外推。
// 根因：pumpX2 与 audit 在 `tot>120 && win<120`（正是需要逐窗扫的大目录）时主动调 H.sizeSmall()，
//   等于自己把列表钉死，随后 pageDown 推不动 ⇒ 覆盖不足 ⇒ stuck-window / 零推进。
// 判据：需要逐窗扫的大目录必须选 medium；推不动且覆盖不足时先试 medium 解钉再继续扫；
//   解不开仍如实 stuck-window、done:false（覆盖闸不许被削弱）。
import assert from 'node:assert/strict';

await import('./synophotos_lib.mjs?t=' + Date.now());
const H = globalThis.__H, L = globalThis.__LED;

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); console.log('PASS  ' + name); pass++; }
  catch (e) { console.log('FAIL  ' + name + '\n      ' + String(e.message).split('\n')[0]); fail++; }
}

const NAMES = ['G', 'PW', 'sleep', 'goto', 'snap', 'parse', 'sizeSmall', 'sizeMedium', 'pageDown', 'waitRender',
  'clearSel', 'dialogGate', 'selSpan3', 'selTap', 'selFill', 'checkedIdx', 'selCount2', 'genPreview2',
  'unstickList', 'listProbe'];
const ORIG = {};
NAMES.forEach((k) => { ORIG[k] = H[k]; });
function restore() { Object.assign(H, ORIG); }

// 假页面：pages 页、每页 win 张。smallPinned=true 时「small 尺寸下 pageDown 一步都不动」，
// 切到 medium 才恢复分页 —— 与现场实测同签名。badPerPage>0 时每页前几张是坏图。
function trapScene({ tot, win, pages = 1, smallPinned = true, badPerPage = 0, startSize = 'small' }) {
  const pageIds = Array.from({ length: pages }, (_, p) =>
    Array.from({ length: win }, (_, i) => 'p' + p + '_' + i));
  let page = 0, size = startSize;
  const calls = { small: 0, medium: 0 };
  const submitted = {};   // 现场口径：提交过的条目转换完成后 broken 会消失，不是永远挂着
  L.folders = { '9100': { id: '9100', name: '大目录', total: tot } };
  L.res2 = {}; L.vDone = {}; L.subm = {}; L.stuckIds = {}; L.tr = []; L.totSent = 0;
  L.pendingSamples = []; L.aud = {}; L.needDrain = {};
  H.G = (fn) => fn();
  H.sleep = async () => {};
  H.goto = async () => {};
  H.snap = async () => 'snap';
  H.parse = () => pageIds[Math.min(page, pageIds.length - 1)].map((id, i) =>
    ({ id, broken: i < badPerPage && !submitted[id], checked: false, loaded: i >= badPerPage || !!submitted[id] }));
  H.sizeSmall = async () => { calls.small++; size = 'small'; };
  H.sizeMedium = async () => { calls.medium++; size = 'medium'; };
  H.listProbe = async () => ({ n: win, sh: size === 'small' ? 1508 : 4748, st: 0 });
  H.waitRender = async () => ({ ok: true, st: { all: win, bad: badPerPage, loaded: win - badPerPage, folders: 0 } });
  H.pageDown = async () => { if (!smallPinned || size === 'medium') page = Math.min(page + 1, pageIds.length - 1); };
  H.clearSel = async () => {};
  H.dialogGate = async () => ({ ok: true, kind: 'none', texts: [] });
  H.selSpan3 = async (f0, last) => last - f0 + 1;
  H.selTap = async () => true;
  H.selFill = async (c) => c.length;
  H.checkedIdx = async (cand) => cand.slice();
  H.selCount2 = async () => 0;
  H.genPreview2 = async (gps) => {
    (gps || []).forEach((p) => { if (p && p.broken && p.id) submitted[p.id] = 1; });
    return { ok: true, via: 'toolbar', dialog: false };
  };
  H.unstickList = async () => ({ ok: false, grew: false });   // 排序重建在钉死态实测不可靠
  return { calls, getPage: () => page, getSize: () => size };
}

/* ---------- 1. 根因：需要逐窗扫的大目录不许选 small ---------- */

await test('pumpX2：905 项首窗 100 张（需逐窗扫）⇒ 必须调 sizeMedium、一次都不许调 sizeSmall', async () => {
  const sc = trapScene({ tot: 905, win: 100, pages: 3, smallPinned: false });
  try {
    await H.pumpX2('9100', 120000);
    assert.equal(sc.calls.small, 0, '大目录调了 small：reload 后列表会钉死 sh:1508、尾部加载不出来');
    assert.ok(sc.calls.medium >= 1, '没调 medium：' + JSON.stringify(sc.calls));
  } finally { restore(); }
});

await test('H.audit：905 项窗口 100 张 ⇒ 同样调 sizeMedium 不调 sizeSmall（只读复检也要能扫到尾部）', async () => {
  const sc = trapScene({ tot: 905, win: 100, pages: 3, smallPinned: false });
  try {
    const r = await H.audit('9100', 12);
    assert.equal(sc.calls.small, 0, 'audit 调了 small，把只读复检的列表钉死了');
    assert.ok(sc.calls.medium >= 1, 'audit 没调 medium：' + JSON.stringify(sc.calls));
    assert.ok(r.swept > 100, '只扫到首窗就收工：' + JSON.stringify(r));
  } finally { restore(); }
});

/* ---------- 2. 解钉：推不动 + 覆盖不足时先试 medium，能推进就继续提交 ---------- */

await test('pumpX2：small 钉死态首窗推不动、覆盖不足 ⇒ 先试 medium 解钉并继续逐窗提交，不许直接 stuck-window', async () => {
  // pages 必须造够覆盖 tot 的 id（10×100=1000 ≥ 905）。旧夹具只造 3 页=300 个 id 却声明 total 905，
  // 断言 blocked:null 其实是靠「maxWin 用尽不查覆盖」那个漏洞才成立的（2026-11-15 修，见 test_window_cap）。
  const sc = trapScene({ tot: 905, win: 100, pages: 10, smallPinned: true, badPerPage: 4 });
  try {
    const r = await H.pumpX2('9100', 120000);
    assert.ok(sc.calls.medium >= 1, '推不动时没试 medium 解钉：' + JSON.stringify(sc.calls));
    assert.ok(r.sent > 0, '解钉后没提交：' + JSON.stringify(r));
    assert.ok(r.windowsSeen >= 2, '没继续逐窗扫：' + JSON.stringify(r));
    assert.equal(r.blocked, null, '解钉成功却仍记 blocked：' + JSON.stringify(r));
  } finally { restore(); }
});

await test('pumpX2：首窗 135 张（入口尺寸分支不触发）+ small 钉死推不动 ⇒ 覆盖不足时切 medium 再翻页解钉，扫完不许记 stuck-window', async () => {
  const sc = trapScene({ tot: 905, win: 135, pages: 7, smallPinned: true, badPerPage: 4 });   // 7×135=945 ≥ 905，同上
  try {
    const r = await H.pumpX2('9100', 120000);
    assert.equal(sc.calls.small, 0, JSON.stringify(sc.calls));
    assert.ok(sc.calls.medium >= 1, '推不动时没试 medium 解钉：' + JSON.stringify(sc.calls));
    assert.ok(r.sent > 0, '解钉后没提交：' + JSON.stringify(r));
    assert.ok(r.windowsSeen >= 2, '解钉后没继续逐窗扫：' + JSON.stringify(r));
    assert.equal(r.blocked, null, '解钉成功却仍记 blocked：' + JSON.stringify(r));
  } finally { restore(); }
});

/* ---------- 3. 不许削弱覆盖闸：medium 也解不开时仍如实 stuck-window ---------- */

await test('pumpX2：medium 解不开 + 排序重建也失败 ⇒ 仍 stuck-window/done:false，且必须先试过 medium', async () => {
  const sc = trapScene({ tot: 905, win: 100, pages: 1, smallPinned: true, badPerPage: 4 });
  try {
    const r = await H.pumpX2('9100', 120000);
    assert.ok(sc.calls.medium >= 1, '没试 medium 就放弃：' + JSON.stringify(sc.calls));
    assert.equal(r.blocked, 'stuck-window', '覆盖不足没如实记 stuck-window：' + JSON.stringify(r));
    assert.notEqual(r.done, true, '只覆盖 100/905 却报 done：' + JSON.stringify(r));
    assert.ok(!(r.clean && r.done), 'clean+done 同时成立 = 假完成：' + JSON.stringify(r));
  } finally { restore(); }
});

/* ---------- 4. 不许误伤：一屏装得下的目录不改尺寸 ---------- */

await test('pumpX2：50 项首窗 100 张装得下 ⇒ 一次尺寸都不改（small/medium 都不调）', async () => {
  const sc = trapScene({ tot: 50, win: 100, pages: 1, smallPinned: true });
  try {
    const r = await H.pumpX2('9100', 120000);
    assert.equal(sc.calls.small, 0, JSON.stringify(sc.calls));
    assert.equal(sc.calls.medium, 0, '一屏装得下却去改尺寸：' + JSON.stringify(sc.calls));
    assert.equal(r.done, true, JSON.stringify(r));
    assert.equal(r.clean, true, JSON.stringify(r));
  } finally { restore(); }
});

/* ---------- 5. sizeMedium 原语：点对选择器、按钮缺失吞错 ---------- */

function fakePW(log, broken) {
  return {
    locator: (sel) => ({
      first: () => ({ click: async () => { log.push(sel); if (broken) throw new Error('no such button'); } }),
      press: async (k) => { log.push('press:' + k); }
    })
  };
}

await test('H.sizeMedium：点「更改预览大小」→「medium thumbnail size」→ Escape', async () => {
  const log = [];
  H.G = (fn) => fn(); H.sleep = async () => {}; H.PW = () => fakePW(log, false);
  try {
    assert.equal(typeof H.sizeMedium, 'function', '库里缺 H.sizeMedium');
    await H.sizeMedium();
    assert.ok(log.indexOf('button[aria-label="更改预览大小"]') >= 0, '没开尺寸菜单：' + JSON.stringify(log));
    assert.ok(log.indexOf('[aria-label="medium thumbnail size"]') >= 0, '没点 medium：' + JSON.stringify(log));
    assert.ok(log.indexOf('press:Escape') >= 0, '没收菜单：' + JSON.stringify(log));
  } finally { restore(); }
});

await test('H.sizeMedium：按钮不存在/点击抛错时吞错不抛（与 sizeSmall 同口径）', async () => {
  const log = [];
  H.G = (fn) => fn(); H.sleep = async () => {}; H.PW = () => fakePW(log, true);
  try {
    await H.sizeMedium();   // 不许抛
    assert.ok(log.length >= 1, '一次都没试：' + JSON.stringify(log));
  } finally { restore(); }
});

await test('H.sizeSmall 保留且仍点 small（人工配方/小目录还在用，不许顺手删掉）', async () => {
  const log = [];
  H.G = (fn) => fn(); H.sleep = async () => {}; H.PW = () => fakePW(log, false);
  try {
    await H.sizeSmall();
    assert.ok(log.indexOf('[aria-label="small thumbnail size"]') >= 0, JSON.stringify(log));
  } finally { restore(); }
});

console.log(`\nsize_trap: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);