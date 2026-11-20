// 「只提交真正选中的那几张」—— 选中完整性回归。
// 现场证据（2026-11-12，目录 2372 / 2367 / 2383，补跑到「点工用工单」一带）：
//   needDrain 从 3 涨到 24，全是 drain:stalled + {all:3, loaded:1, bad:2}。
//   手工复现：H.selSpan3(0,2) 返回 selected:1（Shift 区间在坏图卡片上没吃满），
//   而旧 pumpX2 把「候选下标 [f0..last] 里的坏图」当成「已提交」记进 subm/runDone 并 sent += 3，
//   于是那 2 张从未进转换队列的卡片在同一目录里被永久跳过（badNew 会把它们滤掉）。
//   对照实验：同一目录改成逐张 H.selTap(1)+H.selTap(2) → 选中数 2 → 工具条提交 →
//   15s 内 64218/64219 的 cache_key 都变了、bad=0 loaded=3。
// 所以这里钉两件事：① 区间没吃满时逐张补点（H.selFill / H.checkedIdx）；
//                   ② sent / subm / runDone / stuckIds 只认「页面确认选中」的卡片。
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

await test('H.checkedIdx / H.selFill 必须存在（区间没吃满时靠它们补齐）', () => {
  assert.equal(typeof H.checkedIdx, 'function', 'H.checkedIdx 未实现');
  assert.equal(typeof H.selFill, 'function', 'H.selFill 未实现');
});

/* ---------- 2. checkedIdx 的页面侧判读（真的跑一遍源码，不只看返回码） ---------- */

await test('checkedIdx：只回报「卡片内 checked」的下标，窗外下标不算', async () => {
  const gridSel = '[data-testid="file-clickable-area"]';
  const cards = [0, 1, 2, 3].map((i) => ({
    i,
    checked: i === 1 || i === 3,
    querySelector(sel) {
      if (sel === '.synofoto-selectable-wrapper.checked') return this.checked ? {} : null;
      return null;
    }
  }));
  globalThis.document = {
    querySelectorAll(sel) { return sel === gridSel ? cards : []; }
  };
  globalThis.window = {};
  const calls = [];
  H.G = (fn) => fn();
  H.PW = () => ({
    locator: () => ({
      evaluate: async (src) => {
        calls.push('evaluate');
        const make = new Function('window', 'document', 'return ' + src);
        return await make(globalThis.window, globalThis.document)();
      }
    })
  });
  try {
    const on = await H.checkedIdx([0, 1, 2, 3, 9]);
    assert.deepEqual(on, [1, 3], 'checked 判读错了：' + JSON.stringify(on));
    assert.ok(calls.length >= 1, '没有走页面读取');
  } finally {
    restore();
    delete globalThis.document; delete globalThis.window;
  }
});

/* ---------- 3. selFill：补齐 / 已选满不放水 ---------- */

await test('selFill：区间只吃到首张时，逐张补点其余候选并回报真正选中数', async () => {
  const checked = new Set([1]);        // selSpan3 只把首张点上了
  const taps = [];
  H.G = (fn) => fn();
  H.sleep = async () => {};
  H.selTap = async (i) => { taps.push(i); checked.add(i); return true; };
  H.checkedIdx = async (idxs) => idxs.filter((i) => checked.has(i));
  try {
    const n = await H.selFill([1, 2, 3], 1);
    assert.equal(n, 3, '补齐后的选中数不对：' + n);
    assert.deepEqual(taps, [2, 3], '补点下标不对（已选中的不该再点）：' + JSON.stringify(taps));
  } finally { restore(); }
});

await test('selFill：区间一次吃满时一张都不许多点（select-button 是开关）', async () => {
  const checked = new Set([4, 5, 6]);
  const taps = [];
  H.G = (fn) => fn();
  H.sleep = async () => {};
  H.selTap = async (i) => { taps.push(i); return true; };
  H.checkedIdx = async (idxs) => idxs.filter((i) => checked.has(i));
  try {
    const n = await H.selFill([4, 5, 6], 3);
    assert.equal(n, 3);
    assert.equal(taps.length, 0, '已经选满了还去逐张点：' + JSON.stringify(taps));
  } finally { restore(); }
});

/* ---------- 4. pumpX2：提交完整性 ---------- */

// 假页面：N 张全坏。rangeWorks=true 时 Shift 区间一次选满；
// 否则区间只选中首张（现场实测行为），补齐与否交给真实 H.selFill。
// tapWorks=false 表示除首张外那些卡片的 select-button 点不动（真页面上会出现这种卡片）。
// failFirst / failAlways 复刻 2026-11-13 目录 6863 的形状：大批转换进行中卡片 DOM 持续重挂，
// 区间这一次连锚点都点空（返回 0）—— 旧代码据此把整窗 109 条一次性写成 unselectable 假阳性，
// 而手工紧接着就能点上（selTap(1) true）。判 stuck 的最低门槛必须是「这张卡片逐张试过还不认」。
function pumpScene({ rangeWorks = false, tapWorks = true, failFirst = false, failAlways = false, genNoCand = null } = {}) {
  const N = 3;
  const ids = ['a1', 'a2', 'a3'];
  const checked = new Set();
  const converted = new Set();
  const log = { taps: [], gen: [], span: [] };
  let spanCalls = 0;
  L.folders = { '9002': { id: '9002', name: '测试目录', total: N } };
  L.res2 = {}; L.vDone = {}; L.subm = {}; L.stuckIds = {}; L.tr = []; L.totSent = 0; L.pendingSamples = [];
  H.G = (fn) => fn();
  H.sleep = async () => {};
  H.goto = async () => {};
  H.snap = async () => 'snap';
  H.parse = () => ids.map((id) => ({ id, broken: !converted.has(id), checked: checked.has(id), loaded: converted.has(id) }));
  H.sizeSmall = async () => {};
  H.sizeMedium = async () => {};
  H.pageDown = async () => {};
  H.clearSel = async () => { checked.clear(); };
  H.dialogGate = async () => ({ ok: true, kind: 'none', texts: [] });
  H.selSpan3 = async (f, l) => {
    log.span.push([f, l]); spanCalls++;
    if (failAlways) return 0;
    if (failFirst && spanCalls === 1) return 0;          // 第一次点空，重试就正常
    if (rangeWorks) { for (let i = f; i <= l; i++) checked.add(i); return l - f + 1; }
    // 区间的首张同样走 select-button：首张点得动就返回 1，点不动就整批 0
    if (f === 0 || tapWorks) { checked.add(f); return 1; }
    return 0;
  };
  // 直选原语（pumpX2 现用）：按 id 只选坏图，不过选。失败模式与旧 selSpan3 同口径，
  // 以便沿用「没选满⇒selFill 补齐」「一次点空⇒重试」「逐张定论」这些提交完整性不变量。
  H.selBrokenIds = async (candIds) => {
    log.span.push(candIds.slice()); spanCalls++;
    if (failAlways) return { clicked: [], n: 0 };
    if (failFirst && spanCalls === 1) return { clicked: [], n: 0 };
    const take = rangeWorks ? candIds : candIds.slice(0, 1);   // 没选满时只选中首张（模拟部分按钮没响应）
    const clicked = [];
    take.forEach((id) => { const i = ids.indexOf(id); if (i === 0 || tapWorks) { checked.add(i); clicked.push(id); } });
    return { clicked, n: clicked.length };
  };
  H.selTap = async (i) => {
    log.taps.push(i);
    if (!tapWorks && i !== 0) return false;
    checked.add(i);
    return true;
  };
  H.checkedIdx = async (idxs) => idxs.filter((i) => checked.has(i));
  H.selCount2 = async () => checked.size;
  let genCalls = 0;
  H.genPreview2 = async () => {
    genCalls++;
    // no-cand 的真实形状：卡片明明在页面上，递进 genPreview2 的那份却一张都不被认成选中
    //（上一次提交刚清空选中 / DOM 正在重挂）。现场证据：2026-11-13 目录 6867
    // 「sel 1 bad=10 → fill 1/10 → gp {ok:false,reason:'no-cand'}」，旧代码据此硬拦整目录。
    if (genNoCand === 'always' || (genNoCand === 'once' && genCalls === 1)) {
      log.gen.push('no-cand:' + checked.size);
      return { ok: false, reason: 'no-cand' };
    }
    log.gen.push(checked.size);           // 提交那一刻页面真正选中了几张
    ids.forEach((id, i) => { if (checked.has(i)) { converted.add(id); } });
    return { ok: true, via: 'toolbar', dialog: false };
  };
  return { log, ids, checked, converted };
}

await test('pumpX2：区间没吃满 ⇒ 先补齐再提交（提交时页面必须真的全选上）', async () => {
  const s = pumpScene({ rangeWorks: false, tapWorks: true });
  try {
    const r = await H.pumpX2('9002', 120000);
    assert.equal(r.sent, 3, '该提交 3 张：' + JSON.stringify(r));
    assert.deepEqual(s.log.gen, [3], 'genPreview2 提交时的选中数不对（漏提交）：' + JSON.stringify(s.log.gen));
    assert.deepEqual(s.log.taps, [1, 2], '补齐的逐张点选下标不对（已选中的不该再点）：' + JSON.stringify(s.log.taps));
    assert.equal(s.converted.size, 3, '有卡片没真正转换：' + JSON.stringify([...s.converted]));
    assert.equal(Object.keys(L.subm['9002'] || {}).length, 3, 'subm 记的张数与实际不符');
    assert.equal(L.totSent, 3, '累计提交数虚报：' + L.totSent);
    assert.equal(r.blocked, null, JSON.stringify(r));
  } finally { restore(); }
});

await test('pumpX2：点不动的卡片不许算「已提交」，要留在 stuckIds 里（旧代码虚报 sent）', async () => {
  const s = pumpScene({ rangeWorks: false, tapWorks: false });
  try {
    const r = await H.pumpX2('9002', 120000);
    assert.equal(r.sent, 1, '把没选中的 2 张也算成已提交：' + JSON.stringify(r));
    assert.equal(L.totSent, 1, '累计提交数虚报：' + L.totSent);
    assert.equal(Object.keys(L.subm['9002'] || {}).length, 1, 'subm 记了没选中的 id');
    assert.equal(Object.keys(L.stuckIds).length, 2, '选不中的两张没进 stuckIds：' + JSON.stringify(Object.keys(L.stuckIds)));
    assert.equal(r.done, false, '还有没提交出去的卡片却标了 done');
  } finally { restore(); }
});

await test('pumpX2：区间一次选满时不逐张补点（别把快路退化成 6.7s/张）', async () => {
  const s = pumpScene({ rangeWorks: true });
  try {
    const r = await H.pumpX2('9002', 120000);
    assert.equal(r.sent, 3, JSON.stringify(r));
    assert.equal(s.log.taps.length, 0, '多点了逐张补点：' + JSON.stringify(s.log.taps));
    assert.equal(s.log.gen[0], 3, '提交时选中数不对：' + JSON.stringify(s.log.gen));
  } finally { restore(); }
});

await test('pumpX2：区间一次点空（页面正在重挂）⇒ 重试一次就选满，不许把整窗判 unselectable', async () => {
  // 现场取证（2026-11-13，6863）：转换进行中 bad 197→66 期间 DOM 一直重挂，selSpan3 返回 0，
  // 旧代码立刻把 bi 全集（109 条）写成 stuckIds{why:'unselectable'} 并 blocked:'sel-fail'；
  // 紧接着手工 H.selTap(1) 就选中了 —— 一次点空证明不了任何一张卡片点不动。
  const s = pumpScene({ failFirst: true, tapWorks: true });
  try {
    const r = await H.pumpX2('9002', 120000);
    assert.ok(s.log.span.length >= 2, '一次点空就该重试：' + JSON.stringify(s.log.span));
    assert.equal(r.sent, 3, '重试选满后该把这 3 张提交出去：' + JSON.stringify(r));
    assert.equal(Object.keys(L.stuckIds).length, 0, '一次点空就造 stuck 假阳性：' + JSON.stringify(L.stuckIds));
    assert.equal(r.blocked, null, JSON.stringify(r));
  } finally { restore(); }
});

await test('pumpX2：区间两次都点空 ⇒ 先逐张定论（selFill 走一遍），点得动的照样提交', async () => {
  const s = pumpScene({ failAlways: true, tapWorks: true });
  try {
    const r = await H.pumpX2('9002', 120000);
    assert.ok([0, 1, 2].every((i) => s.log.taps.indexOf(i) >= 0), '没逐张试过就判 stuck：' + JSON.stringify(s.log.taps));
    assert.equal(r.sent, 3, '逐张点得动就该提交出去：' + JSON.stringify(r));
    assert.equal(Object.keys(L.stuckIds).length, 0, JSON.stringify(L.stuckIds));
  } finally { restore(); }
});

await test('pumpX2：逐张也点不动 ⇒ 只把本批试过还点不动的记 stuck，点得动的那张照样提交', async () => {
  const s = pumpScene({ failAlways: true, tapWorks: false });
  try {
    const r = await H.pumpX2('9002', 120000);
    assert.ok([0, 1, 2].every((i) => s.log.taps.indexOf(i) >= 0), '本批候选没逐张试过：' + JSON.stringify(s.log.taps));
    assert.equal(r.sent, 1, '第 0 张逐张点得动，该算已提交：' + JSON.stringify(r));
    assert.equal(Object.keys(L.stuckIds).length, 2, 'stuck 只能落在那两张真点不动的卡片上：' + JSON.stringify(L.stuckIds));
    assert.equal(r.done, false, '还有没提交出去的卡片却标 done');
  } finally { restore(); }
});

/* ---------- 5. gp no-cand：选中集合刚被清空 ≠ 这批提交不出去 ---------- */

await test('pumpX2：gp 返回 no-cand（选中刚被清空）⇒ 重拍快照重试，第二次成功就不该硬拦', async () => {
  const s = pumpScene({ rangeWorks: true, genNoCand: 'once' });
  try {
    const r = await H.pumpX2('9002', 120000);
    assert.equal(s.log.gen.length, 2, '没有重试：' + JSON.stringify(s.log.gen));
    assert.equal(r.sent, 3, '重试成功却没把 3 张提交出去：' + JSON.stringify(r));
    assert.equal(r.blocked, null, 'no-cand 之后仍当硬失败：' + r.blocked);
    assert.equal(Object.keys(L.stuckIds).length, 0, 'no-cand 造 stuck 假阳性：' + JSON.stringify(L.stuckIds));
  } finally { restore(); }
});

await test('pumpX2：连续 no-cand ⇒ 记 blocked:gp-no-cand 但别标 done、别造 stuck', async () => {
  const s = pumpScene({ rangeWorks: true, genNoCand: 'always' });
  try {
    const r = await H.pumpX2('9002', 120000);
    assert.ok(s.log.gen.length >= 2, '一次都没重试就直接收：' + JSON.stringify(s.log.gen));
    assert.equal(r.sent, 0, JSON.stringify(r));
    assert.equal(r.blocked, 'gp-no-cand', '失败原因没如实记下：' + r.blocked);
    assert.equal(r.done, false, '没提交出去却标 done');
    assert.equal(Object.keys(L.stuckIds).length, 0, '页面没承认选中不等于卡片点不动：' + JSON.stringify(L.stuckIds));
  } finally { restore(); }
});

console.log(`\nsel_integrity: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
