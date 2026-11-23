// 「nosrc 第三态」判据与 blocked:'nosrc-window' 回归。
// 现场取证（2026-11-23，目录 29957/29958，只读 + 逐项 HEAD）：
//   页面读数是 {all:81, bad:0, loaded:0, nosrc:81, total:439} —— 卡片既没挂 synofoto-item-image-broken，
//   也没有缩略图 src。逐项 HEAD 实测 smBad 439 / xlBad 439（全缺）。
//   旧引擎的选择原语只挑 broken 卡片 ⇒ 一张都选不到 ⇒ 翻窗推不动后报 stuck-window（或 tot<=win 时
//   直接 clean:true/done:true），台账上分不清「列表钉死」与「这批条目根本没有缩略图可挂」。
// 判据：整窗「无 broken + 无 loaded + 全 nosrc」且**复读一次仍如此**（刚进目录的瞬时态也会全 nosrc，
//   ~1.3–1.9s 后才挂 broken）⇒ blocked:'nosrc-window'、clean:false、done:false、不造 stuckIds。
//   混合窗口（部分 loaded）与真干净窗口口径完全不变。
import assert from 'node:assert/strict';

await import('./synophotos_lib.mjs?t=' + Date.now());
const H = globalThis.__H, L = globalThis.__LED;

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); console.log('PASS  ' + name); pass++; }
  catch (e) { console.log('FAIL  ' + name + '\n      ' + String(e.message).split('\n')[0]); fail++; }
}

const card = (id, kind) => ({
  id: String(id), idx: 0, video: kind === 'video',
  broken: kind === 'broken', loaded: kind === 'loaded', noSrc: kind === 'nosrc', checked: false
});
const winOf = (n, kind, pfx) => Array.from({ length: n }, (_, i) => card((pfx || 'n') + i, kind));

/* ---------- 1. 纯函数判据 H.nosrcWindow ---------- */

await test('nosrcWindow：现场形状 81 张全 nosrc（bad=0 loaded=0）⇒ true', async () => {
  assert.equal(typeof H.nosrcWindow, 'function', '判据没进库');
  assert.equal(H.nosrcWindow(winOf(81, 'nosrc')), true);
});

await test('nosrcWindow：窗口里有 broken 卡片 ⇒ false（那是常规坏图，走老路）', async () => {
  const a = winOf(10, 'nosrc'); a[3] = card('x3', 'broken');
  assert.equal(H.nosrcWindow(a), false);
});

await test('nosrcWindow：有 loaded / 混合窗口 ⇒ false（不许把部分没加载当整窗 nosrc）', async () => {
  assert.equal(H.nosrcWindow(winOf(10, 'loaded')), false);
  const a = winOf(10, 'nosrc'); a[0] = card('x0', 'loaded');
  assert.equal(H.nosrcWindow(a), false);
});

await test('nosrcWindow：空窗口 ⇒ false（没读数就没有结论）', async () => {
  assert.equal(H.nosrcWindow([]), false);
  assert.equal(H.nosrcWindow(null), false);
});

/* ---------- 2. 复读确认 H.nosrcConfirm（瞬时态不许误判） ---------- */

const NAMES = ['G', 'PW', 'sleep', 'goto', 'snap', 'parse', 'sizeSmall', 'sizeMedium', 'pageDown', 'waitRender',
  'clearSel', 'dialogGate', 'selBrokenIds', 'selSpan3', 'selTap', 'selFill', 'checkedIdx', 'selCount2',
  'genPreview2', 'unstickList', 'st', 'drain', 'persist', 'splitBudget', 'headAudit', 'debtPaid', 'pumpX2'];
const ORIG = {};
NAMES.forEach((k) => { ORIG[k] = H[k]; });
function restore() { Object.assign(H, ORIG); }

// 假页面：reads 计快照次数。kinds 按「第几次快照」给卡片状态（缺省沿用最后一档），
// 用来复现「首读全 nosrc、复读挂上 broken」的瞬时态。
function scene({ tot, win, kinds, pages = 1, stuckFirst = false, folders = 0 }) {
  const st = { snaps: 0, sleeps: [], page: 0, sizeMedium: 0, unstick: 0, pageDown: 0 };
  const seq = Array.isArray(kinds) ? kinds : [kinds || 'nosrc'];
  const mk = () => {
    const kind = seq[Math.min(st.snaps - 1, seq.length - 1)];
    if (kind === 'mixed') {
      const a = winOf(win, 'nosrc', 'p' + st.page + '_');
      for (let i = 0; i < Math.floor(win / 2); i++) a[i] = card('p' + st.page + '_' + i, 'loaded');
      return a;
    }
    return winOf(win, kind, 'p' + st.page + '_');
  };
  L.folders = { '9100': { id: '9100', name: 'nosrc 目录', total: tot } };
  L.res2 = {}; L.vDone = {}; L.subm = {}; L.stuckIds = {}; L.tr = []; L.totSent = 0;
  L.pendingSamples = []; L.needDrain = {}; L.p2 = { done: {} }; L.retry = {};
  H.G = (fn) => fn();
  H.sleep = async (ms) => { st.sleeps.push(ms); };
  H.goto = async () => {};
  H.snap = async () => { st.snaps++; return 'snap' + st.snaps; };
  H.parse = () => mk();
  H.sizeSmall = async () => {};
  H.sizeMedium = async () => { st.sizeMedium++; };
  H.waitRender = async () => ({ ok: true, st: { all: win, bad: 0, loaded: 0, folders: folders } });
  H.pageDown = async () => { st.pageDown++; if (!stuckFirst || st.page > 0) st.page = Math.min(st.page + 1, pages - 1); };
  H.clearSel = async () => {};
  H.dialogGate = async () => ({ ok: true, kind: 'none', texts: [] });
  H.selBrokenIds = async (ids) => ({ n: (ids || []).length });
  H.selSpan3 = async () => 0;
  H.selTap = async () => false;
  H.selFill = async (c) => (c || []).length;
  H.checkedIdx = async (ask) => ask;
  H.selCount2 = async () => 0;
  H.genPreview2 = async () => ({ ok: true, via: 'toolbar', dialog: false });
  H.unstickList = async () => { st.unstick++; return { ok: false, grew: false, changed: false }; };
  H.st = async () => ({ all: win, bad: 0, loaded: 0, nosrc: win, folders: folders, total: tot });
  H.drain = async () => ({ reason: 'converted', loaded: win, all: win, bad: 0, waited: 1 });
  H.persist = async () => true;
  return st;
}

await test('nosrcConfirm：首读全 nosrc、复读挂上 broken ⇒ 不算 nosrc，且采纳复读快照', async () => {
  const st = scene({ tot: 6, win: 6, kinds: ['nosrc', 'broken'] });
  try {
    const first = H.parse(await H.snap());
    const c = await H.nosrcConfirm(first);
    assert.equal(c.nosrc, false, '瞬时态被当成 nosrc 目录：' + JSON.stringify(c));
    assert.ok(c.ps && c.ps.length === 6 && c.ps.every((p) => p.broken), '没把复读到的 broken 快照交回来');
    assert.ok(st.sleeps.some((ms) => ms >= 1500), '复读前没等安定拍：' + JSON.stringify(st.sleeps));
  } finally { restore(); }
});

await test('nosrcConfirm：复读仍整窗 nosrc ⇒ 确认 nosrc（不是刚进目录的瞬时态）', async () => {
  scene({ tot: 439, win: 81, kinds: 'nosrc' });
  try {
    const c = await H.nosrcConfirm(H.parse(await H.snap()));
    assert.equal(c.nosrc, true);
  } finally { restore(); }
});

/* ---------- 3. pumpX2：nosrc 目录不许假干净、也不许混进 stuck-window ---------- */

await test('pumpX2：6 项小目录整窗 nosrc（tot<=win）⇒ nosrc-window，绝不 clean/done（旧代码假干净）', async () => {
  scene({ tot: 6, win: 6, kinds: 'nosrc', stuckFirst: true });
  try {
    const r = await H.pumpX2('9100', 120000);
    assert.equal(r.sent, 0, JSON.stringify(r));
    assert.equal(r.blocked, 'nosrc-window', '没如实记 nosrc-window：' + JSON.stringify(r));
    assert.notEqual(r.clean, true, '整窗没有缩略图却报 clean：' + JSON.stringify(r));
    assert.notEqual(r.done, true, '假完成：' + JSON.stringify(r));
    assert.equal(Object.keys(L.stuckIds).length, 0, 'nosrc 不是「点不动」，不许造 stuckIds');
  } finally { restore(); }
});

await test('pumpX2：439 项目录窗口 81 全 nosrc、推不动 ⇒ nosrc-window（不是 stuck-window），不试排序解钉', async () => {
  const st = scene({ tot: 439, win: 81, kinds: 'nosrc', stuckFirst: true });
  try {
    const r = await H.pumpX2('9100', 120000);
    assert.equal(r.sent, 0, JSON.stringify(r));
    assert.equal(r.blocked, 'nosrc-window', '与「列表钉死」混为一谈：' + JSON.stringify(r));
    assert.notEqual(r.done, true, JSON.stringify(r));
    assert.notEqual(r.clean, true, JSON.stringify(r));
    assert.equal(st.unstick, 0, '整窗 nosrc 还去切排序白烧往返');
    assert.equal(Object.keys(L.stuckIds).length, 0);
    assert.ok(L.tr.some((x) => /nosrc/.test(x.m)), 'tr 里没有 nosrc 诊断行');
  } finally { restore(); }
});

await test('pumpX2：首读 nosrc 是瞬时态、复读挂 broken ⇒ 照常提交（不许被 nosrc 判据拦死）', async () => {
  scene({ tot: 6, win: 6, kinds: ['nosrc', 'broken', 'broken', 'broken', 'broken', 'broken'] });
  try {
    const r = await H.pumpX2('9100', 120000);
    assert.ok(r.sent > 0, '瞬时 nosrc 把常规提交拦死了：' + JSON.stringify(r));
    assert.notEqual(r.blocked, 'nosrc-window', JSON.stringify(r));
  } finally { restore(); }
});

await test('pumpX2：真干净小目录（全 loaded）口径不变，且不花 nosrc 复读往返', async () => {
  const st = scene({ tot: 6, win: 6, kinds: 'loaded', stuckFirst: true });
  try {
    const r = await H.pumpX2('9100', 120000);
    assert.equal(r.clean, true, JSON.stringify(r));
    assert.equal(r.done, true, JSON.stringify(r));
    assert.equal(r.blocked, null, JSON.stringify(r));
    assert.equal(st.snaps, 1, '干净目录多花了快照往返：' + st.snaps);
  } finally { restore(); }
});

await test('pumpX2：混合窗口（一半 loaded 一半 nosrc）推不动 ⇒ 仍 stuck-window，不误判 nosrc', async () => {
  scene({ tot: 439, win: 81, kinds: 'mixed', stuckFirst: true });
  try {
    const r = await H.pumpX2('9100', 120000);
    assert.equal(r.blocked, 'stuck-window', '混合窗口被误判成 nosrc：' + JSON.stringify(r));
    assert.notEqual(r.done, true, JSON.stringify(r));
  } finally { restore(); }
});

/* ---------- 4. 上层不许把 nosrc-window 当干净放行 ---------- */

await test('submitAndDrain：nosrc-window + 逐项 HEAD 仍缺 ⇒ SUBMIT_BLOCKED（绝不放行标 done）', async () => {
  scene({ tot: 6, win: 6, kinds: 'nosrc' });
  try {
    H.splitBudget = () => ({ ok: true, pump: 120000 });
    H.pumpX2 = async () => ({ id: '9100', sent: 0, clean: false, done: false, blocked: 'nosrc-window' });
    H.headAudit = async () => ({ ok: false, n: 6, smBad: ['1', '2'], xlBad: ['1', '2'], other: [], errs: [], nock: 0 });
    H.debtPaid = () => false;
    const r = await H.submitAndDrain({ id: '9100' }, 6, Date.now() + 300000, 'enter', { atReady: true });
    assert.equal(r.pause, 'SUBMIT_BLOCKED', JSON.stringify(r));
  } finally { restore(); }
});

await test('submitAndDrain：nosrc-window 但逐项 HEAD 四零（DOM 陈旧）⇒ head-clean 放行', async () => {
  scene({ tot: 6, win: 6, kinds: 'nosrc' });
  try {
    H.splitBudget = () => ({ ok: true, pump: 120000 });
    H.pumpX2 = async () => ({ id: '9100', sent: 0, clean: false, done: false, blocked: 'nosrc-window' });
    H.headAudit = async () => ({ ok: true, n: 6, smBad: [], xlBad: [], other: [], errs: [], nock: 0 });
    H.debtPaid = () => false;
    L.needDrain['9100'] = { total: 6, at: Date.now(), sent: 6 };
    const r = await H.submitAndDrain({ id: '9100' }, 6, Date.now() + 300000, 'enter', { atReady: true });
    assert.equal(r.pause, null, JSON.stringify(r));
    assert.equal(r.headClean, true, JSON.stringify(r));
    assert.ok(!L.needDrain['9100'], 'HEAD 四零却没销欠账');
  } finally { restore(); }
});

console.log(`\nnosrc_window: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);