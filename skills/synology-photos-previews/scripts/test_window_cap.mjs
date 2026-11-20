// 「翻窗上限耗尽 = 假干净」—— 覆盖闸的第二个出口。
// 现场取证（2026-11-15，目录 6298 / 314 项，只读诊断零提交）：
//   手工逐窗扫 11 步扫满 314/314，26 个 HEAD 缺失 id **全部进过窗口**、broken 全部挂上
//   （dwell 1200ms 与 4200ms 两组 A/B 完全相同：seen 314 / badN 26 / missHit 26 / badNotMiss 0
//    ⇒ 「broken 挂得慢」这个假设被推翻，不是 dwell 问题）。
//   但 pumpX2 只扫了 6 窗就报 {sent:0, clean:true, blocked:null}，HEAD 仍缺 26。
// 根因两条：
//   ① maxWin = ceil(tot / max(60, win*0.7)) + 1 假设每步推进 ~57 张，而有界 scrollTop 步长
//      （约一个视口 703px）实际只推进 ~27 张 ⇒ 314 项算出 7 窗，实需 11 窗，尾部 ~72 张根本没看到。
//   ② `if (w === maxWin) break;` 这个出口**不过覆盖闸**：blocked 仍是 null，
//      末尾 clean:(sent===0 && fin===0) 只看最后一窗 ⇒ 没扫到尾部也报 clean/done。
//      陷阱 31 的覆盖闸只守住了 `key(p2)===key(ps)`（推不动）那一支，守不住这一支。
// 判据：翻窗上限耗尽而覆盖不足 ⇒ 必须如实 blocked、clean/done 都不许成立；
//   上限要按**实测每步推进量**校准，让能扫完的目录真的扫完（尾部坏图必须被提交）。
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
  'unstickList', 'listProbe', 'st'];
const ORIG = {};
NAMES.forEach((k) => { ORIG[k] = H[k]; });
function restore() { Object.assign(H, ORIG); }

// 假页面：tot 张条目、窗口 win 张、每次 pageDown 前进 step 张（实测 ~27）。
// badFrom..badFrom+badN-1 是坏图；提交过的条目 broken 会消失（现场口径）。
function capScene({ tot, win, step, badFrom = -1, badN = 0, startSize = 'medium', folders = 0 }) {
  const ids = Array.from({ length: tot }, (_, i) => 'i' + i);
  const bad = new Set();
  for (let i = 0; i < badN; i++) bad.add(badFrom + i);
  let off = 0, size = startSize;
  const submitted = {};
  const calls = { small: 0, medium: 0 };
  const maxOff = Math.max(0, tot - win);
  L.folders = { '9200': { id: '9200', name: '大目录', total: tot } };
  L.res2 = {}; L.vDone = {}; L.subm = {}; L.stuckIds = {}; L.tr = []; L.totSent = 0;
  L.pendingSamples = []; L.aud = {}; L.needDrain = {};
  H.G = (fn) => fn();
  H.sleep = async () => {};
  H.goto = async () => {};
  H.snap = async () => 'snap';
  H.parse = () => ids.slice(off, off + win).map((id, k) => {
    const isBad = bad.has(off + k) && !submitted[id];
    return { id, broken: isBad, checked: false, loaded: !isBad };
  });
  H.sizeSmall = async () => { calls.small++; size = 'small'; };
  H.sizeMedium = async () => { calls.medium++; size = 'medium'; };
  H.listProbe = async () => ({ n: Math.min(win, tot - off), sh: tot * 28, st: off * 28 });
  // 覆盖闸只在失败路径上读一次子目录卡片数：tot 含子目录卡片，seen 只数图片瓦片，
  // 混合容器（5 张图 + 9 支子目录 / total 14）的差数必须能被子目录解释掉，否则永远假拦。
  H.st = async () => ({ all: Math.min(win, tot - off), bad: 0, loaded: win, folders, total: tot });
  H.pageDown = async () => { off = Math.min(off + step, maxOff); };
  H.waitRender = async () => ({ ok: true, st: { all: win, bad: 0, loaded: win, folders: 0 } });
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
  H.unstickList = async () => ({ ok: false, grew: false });
  return { calls, getOff: () => off, submitted };
}

/* ---------- 1. 上限耗尽 + 覆盖不足：绝不许 clean/done ---------- */

await test('pumpX2：翻窗上限耗尽但没扫到尾部（尾部有坏图）⇒ 不许 clean/done，必须如实 blocked', async () => {
  // 2000 项 / 窗口 80 / 每步 27 张 ⇒ 需要 ~72 窗，任何合理上限都扫不完；坏图放在最尾部
  const sc = capScene({ tot: 2000, win: 80, step: 27, badFrom: 1950, badN: 26 });
  try {
    const r = await H.pumpX2('9200', 600000);
    assert.ok(!(r.clean && r.done), '没扫到尾部却 clean+done：' + JSON.stringify({ sent: r.sent, w: r.windowsSeen, win: r.win, clean: r.clean, done: r.done, blocked: r.blocked }));
    assert.ok(r.blocked, '覆盖不足却没记 blocked：' + JSON.stringify(r));
    assert.equal(r.sent, 0, '这个场景尾部根本没看到，不该有提交：' + r.sent);
  } finally { restore(); }
});

/* ---------- 2. 上限要按实测推进量校准：能扫完的目录必须真的扫完 ---------- */

await test('pumpX2：314 项 / 窗口 80 / 每步 27 张，26 张坏图在尾部 ⇒ 必须扫到并提交（现场 6298 形状）', async () => {
  const sc = capScene({ tot: 314, win: 80, step: 27, badFrom: 250, badN: 26 });
  try {
    const r = await H.pumpX2('9200', 600000);
    assert.ok(r.windowsSeen >= 10, '翻窗次数不够扫满 314（实需 ~11 窗）：' + JSON.stringify({ w: r.windowsSeen, sent: r.sent, blocked: r.blocked }));
    assert.ok(r.sent >= 26, '尾部 26 张坏图没提交：' + JSON.stringify({ sent: r.sent, w: r.windowsSeen, blocked: r.blocked }));
    assert.equal(r.blocked, null, '能扫完却记 blocked：' + JSON.stringify(r));
  } finally { restore(); }
});

await test('pumpX2：905 项 / 窗口 81 / 每步 27 张，坏图在最尾部 ⇒ 同样必须扫到（现场 6867 形状）', async () => {
  const sc = capScene({ tot: 905, win: 81, step: 27, badFrom: 860, badN: 30 });
  try {
    const r = await H.pumpX2('9200', 900000);
    assert.ok(r.sent >= 30, '尾部 30 张没提交：' + JSON.stringify({ sent: r.sent, w: r.windowsSeen, blocked: r.blocked }));
    assert.equal(r.blocked, null, JSON.stringify({ w: r.windowsSeen, blocked: r.blocked }));
  } finally { restore(); }
});

/* ---------- 3. 不许误伤：本来就扫得完 / 一屏装得下的目录口径不变 ---------- */

await test('pumpX2：一屏装得下（50 项 / 窗口 100）⇒ 仍 1 窗 clean/done，不许多翻', async () => {
  const sc = capScene({ tot: 50, win: 100, step: 27 });
  try {
    const r = await H.pumpX2('9200', 120000);
    assert.equal(r.windowsSeen, 1, JSON.stringify(r));
    assert.equal(r.clean, true, JSON.stringify(r));
    assert.equal(r.done, true, JSON.stringify(r));
    assert.equal(r.blocked, null, JSON.stringify(r));
  } finally { restore(); }
});

await test('pumpX2：扫到底后窗口不再变（真的扫完了）⇒ 仍 clean/done，不许因为新覆盖判据误拦', async () => {
  const sc = capScene({ tot: 314, win: 80, step: 27 });
  try {
    const r = await H.pumpX2('9200', 600000);
    assert.equal(r.blocked, null, '扫完了却记 blocked：' + JSON.stringify(r));
    assert.equal(r.clean, true, JSON.stringify(r));
    assert.equal(r.done, true, JSON.stringify(r));
  } finally { restore(); }
});

await test('pumpX2：一步都推不动（step 0）+ 覆盖不足 ⇒ 仍走解钉/stuck-window，不许被新判据改成别的', async () => {
  const sc = capScene({ tot: 905, win: 100, step: 0, badFrom: 0, badN: 4 });
  try {
    const r = await H.pumpX2('9200', 120000);
    assert.ok(sc.calls.medium >= 1, '没试 medium 解钉：' + JSON.stringify(sc.calls));
    assert.equal(r.blocked, 'stuck-window', JSON.stringify(r));
    assert.notEqual(r.done, true, JSON.stringify(r));
  } finally { restore(); }
});

await test('pumpX2：预算耗尽仍如实 blocked:budget（不许被覆盖判据吃掉）', async () => {
  const sc = capScene({ tot: 2000, win: 80, step: 27, badFrom: 1950, badN: 26 });
  try {
    const r = await H.pumpX2('9200', 1);   // 预算立刻不够
    assert.equal(r.blocked, 'budget', JSON.stringify(r));
    assert.notEqual(r.done, true, JSON.stringify(r));
  } finally { restore(); }
});

await test('pumpX2：混合容器（total 含子目录卡片）差数能被子目录解释掉 ⇒ 不许假拦 window-cap', async () => {
  // total 含子目录卡片（现场 3361：5 张图 + 9 支子目录 / total 14）。H.parse 只切 file-clickable-area，
  // seen 数不到子目录卡片，拿 tot 直接比会把这类目录永远判成「没扫完」。
  // 这里用 100 项 / 窗口 10 / 每步 10 + 90 支子目录：扫到 70 张就用尽 maxWin，差数 30 能被子目录解释掉。
  const sc = capScene({ tot: 100, win: 10, step: 10, folders: 90 });
  try {
    const r = await H.pumpX2('9200', 120000);
    assert.equal(r.swept, 70, '跨窗去重应数到 70 张：' + JSON.stringify(r));
    assert.equal(r.blocked, null, '差数 30 <= 子目录 90，应算覆盖：' + JSON.stringify(r));
    assert.equal(r.clean, true, JSON.stringify(r));
    assert.equal(r.done, true, JSON.stringify(r));
  } finally { restore(); }
});

console.log(`\nwindow_cap: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);