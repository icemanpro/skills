// 「按 id 直选坏图，不区间过选、不滚动」—— selBrokenIds 原语 + pumpX2 过选回归。
// 现场取证（2026-11-15，2025 树 6867/6291 修复）：selSpan3(f0,last) 是 Shift 区间选择，
//   坏图非连续时把首末坏图之间的好图也一起选中（22 张坏图选成 72 张），连带提交挤占 120 空间配额。
//   现有测试全用连续坏图（test_sel_shift badFrom=20/badN=26 连续、test_sel_integrity 3 张全坏），
//   所以从没暴露过选。下标失效那一半已由 task #42 的重映射修好（test_sel_shift/E40），本套只钉过选。
// 判据：① selBrokenIds 只点「目标 id 里仍坏且未选中」的卡片，一次 evaluate、绝不滚动虚拟列表；
//       ② pumpX2 提交那一刻页面选中的必须恰好是坏图，不许区间过选连带好图。
import assert from 'node:assert/strict';

await import('./synophotos_lib.mjs?t=' + Date.now());
const H = globalThis.__H, L = globalThis.__LED;

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); console.log('PASS  ' + name); pass++; }
  catch (e) { console.log('FAIL  ' + name + '\n      ' + String(e.message).split('\n')[0]); fail++; }
}

const NAMES = ['G', 'PW', 'sleep', 'goto', 'snap', 'parse', 'sizeSmall', 'sizeMedium', 'pageDown',
  'clearSel', 'dialogGate', 'selSpan3', 'selBrokenIds', 'selTap', 'selFill', 'checkedIdx', 'selCount2', 'genPreview2'];
const ORIG = {};
NAMES.forEach((k) => { ORIG[k] = H[k]; });
function restore() { Object.assign(H, ORIG); }

/* ---------- 1. 原语存在性 ---------- */

await test('H.selBrokenIds 必须存在（按 id 直选坏图的原语）', () => {
  assert.equal(typeof H.selBrokenIds, 'function', 'H.selBrokenIds 未实现');
});

/* ---------- 2. 原语页面侧判读（真跑源码，不只看返回码） ---------- */

await test('selBrokenIds：只点「目标里仍坏且未选中」的卡，好图/已选/非目标不碰，绝不滚动', async () => {
  // 活 DOM 6 张：id 10..15；坏图 11,14；12 已选中；10,13,15 是好图。
  // 目标 ids=[11,14,12,10]：11/14 该点，12 已选（不再点但算选中），10 是好图（不碰）。
  const gridSel = '[data-testid="file-clickable-area"]';
  const clicks = [], scrolled = [];
  const mk = (id, broken, checked) => ({
    id, broken, checked,
    innerHTML: 'file-draggable-zone-' + id,
    querySelector(sel) {
      if (sel === '.synofoto-item-image-broken') return this.broken ? {} : null;
      if (sel === '.synofoto-selectable-wrapper.checked') return this.checked ? {} : null;
      if (sel === 'button[data-testid="select-button"]') return { click: () => { this.checked = true; clicks.push(id); } };
      return null;
    },
    scrollIntoViewIfNeeded: () => { scrolled.push(id); },
  });
  const cards = [mk('10', false, false), mk('11', true, false), mk('12', true, true),
    mk('13', false, false), mk('14', true, false), mk('15', false, false)];
  globalThis.document = { querySelectorAll: (sel) => (sel === gridSel ? cards : []) };
  globalThis.window = {};
  H.G = (fn) => fn();
  H.PW = () => ({
    locator: () => ({
      evaluate: async (src) => {
        const make = new Function('window', 'document', 'return ' + src);
        return await make(globalThis.window, globalThis.document)();
      }
    })
  });
  try {
    const r = await H.selBrokenIds(['11', '14', '12', '10']);
    assert.deepEqual(clicks.slice().sort(), ['11', '14'], '点错了卡片（好图/已选/非目标不该点）：' + JSON.stringify(clicks));
    assert.equal(scrolled.length, 0, '直选原语滚动了虚拟列表（下标会失效）：' + JSON.stringify(scrolled));
    const clicked = ((r && r.clicked) || []).map(String).sort();
    assert.deepEqual(clicked, ['11', '12', '14'], '回报的选中 id 不对（12 已选也该算选中）：' + JSON.stringify(clicked));
    assert.equal(r.n, 3, 'n 与 clicked 不一致：' + JSON.stringify(r));
  } finally { restore(); delete globalThis.document; delete globalThis.window; }
});

/* ---------- 3. pumpX2：坏图非连续时不许区间过选 ---------- */

// 假页面：10 张 c0..c9，坏图只有 c2/c7（非连续，中间夹着好图 c3..c6）。
// 同时 mock 旧原语 selSpan3（Shift 区间，连带好图）与新原语 selBrokenIds（按 id 只选坏图），
// 断言落在「提交那一刻页面真正选中了哪些卡」这个真实结果上，与 pumpX2 调哪个原语无关。
function overSelScene() {
  const ids = Array.from({ length: 10 }, (_, i) => 'c' + i);
  const bad = new Set(['c2', 'c7']);
  const checked = new Set();
  const submitted = new Set();
  let genChecked = null;
  L.folders = { '9400': { id: '9400', name: '过选', total: 10 } };
  L.res2 = {}; L.vDone = {}; L.subm = {}; L.stuckIds = {}; L.tr = []; L.totSent = 0; L.pendingSamples = [];
  H.G = (fn) => fn(); H.sleep = async () => {}; H.goto = async () => {}; H.snap = async () => 'snap';
  H.parse = () => ids.map((id) => ({ id, broken: bad.has(id) && !submitted.has(id), checked: checked.has(id), loaded: !bad.has(id) || submitted.has(id) }));
  H.sizeSmall = async () => {}; H.sizeMedium = async () => {}; H.pageDown = async () => {};
  H.clearSel = async () => { checked.clear(); };
  H.dialogGate = async () => ({ ok: true, kind: 'none', texts: [] });
  // 旧原语：Shift 区间 f0..last，把中间的好图也选中（现场过选根因）
  H.selSpan3 = async (f0, last) => { for (let i = f0; i <= last; i++) checked.add(ids[i]); return checked.size; };
  // 新原语：按 id 只选坏图，不过选、不滚动
  H.selBrokenIds = async (candIds) => {
    const clicked = [];
    candIds.forEach((id) => { if (bad.has(id) && !submitted.has(id)) { checked.add(id); clicked.push(id); } });
    return { clicked, n: clicked.length };
  };
  H.selTap = async (i) => { checked.add(ids[i]); return true; };
  H.selFill = async (cand) => { cand.forEach((i) => checked.add(ids[i])); return cand.length; };
  H.checkedIdx = async (idxs) => (idxs || []).filter((i) => checked.has(ids[i]));
  H.selCount2 = async () => checked.size;
  H.genPreview2 = async (gps) => {
    genChecked = [...checked].sort();   // 提交那一刻页面真正选中的卡片（工具条会把这些全提交出去）
    const idxs = []; (gps || []).forEach((p, k) => { if (p && p.broken && p.id) idxs.push(k); });
    if (!idxs.length) return { ok: false, reason: 'no-cand' };
    idxs.forEach((k) => { const p = gps[k]; if (p && p.id) { submitted.add(p.id); checked.delete(p.id); } });
    return { ok: true, via: 'toolbar', dialog: false };
  };
  return { getGenChecked: () => genChecked, submitted };
}

await test('pumpX2：坏图非连续（c2/c7）⇒ 提交那一刻页面只选中坏图，不许区间过选连带好图 c3..c6', async () => {
  const s = overSelScene();
  try {
    const r = await H.pumpX2('9400', 120000);
    assert.equal(r.sent, 2, '该提交 2 张坏图：' + JSON.stringify(r));
    assert.deepEqual(s.getGenChecked(), ['c2', 'c7'],
      '提交时页面选中的不是恰好坏图（区间过选连带了好图，会挤占配额）：' + JSON.stringify(s.getGenChecked()));
    assert.equal(s.submitted.size, 2, '真正转换的卡片数不对：' + JSON.stringify([...s.submitted]));
  } finally { restore(); }
});

console.log(`\nsel_broken_ids: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);