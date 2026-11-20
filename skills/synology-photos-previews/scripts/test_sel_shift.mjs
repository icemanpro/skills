// 选择后窗口被滚走 ⇒ 选择前的快照下标失效（2026-11-15 实测 6298，只读取证零提交）。
// pumpX2 现用 selBrokenIds 按 id 直选（本身不滚动），但转换中 DOM 重挂仍可能把虚拟窗口滚走，
// 故「重拍快照认选中」的重映射作为**防御**保留；本套用模拟滚走验证这道防御仍救得回。
//
// 现场硬数字：旧 selSpan3 前后 scrollTop 2109 → 3940（滚了 1831px）、快照首卡片 id 变了；
// 页面承认选中 63 张（selCount2=63、活 DOM .synofoto-selectable-wrapper.checked=63，下标 4..66），
// 而 checkedIdx(选择前的坏图下标 76..102) 返回 []。
// pumpX2 旧代码拿这个空 on 把**每张**卡片写成 broken:false ⇒ genPreview2 的纯数组检查
// 零桥往返立刻返回 {ok:false,reason:'no-cand'}（tr 里 sel 与 gp 只隔 7ms）⇒ sent:0。
// 旧 maxWin/覆盖闸漏洞再把它写成 clean:true/done:true（dom-notes 陷阱 36/37）。
//
// 判据：选择之后必须**重拍快照**、在**新窗口**里问页面承认选中哪些下标，不许沿用选择前的 cand。
import assert from 'node:assert/strict';
await import('./synophotos_lib.mjs?t=' + Date.now());
const H = globalThis.__H, L = globalThis.__LED;

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); pass++; console.log('PASS  ' + name); }
  catch (e) { fail++; console.log('FAIL  ' + name + '\n      ' + (e && e.message || e)); }
}

const NAMES = ['G', 'PW', 'sleep', 'goto', 'snap', 'parse', 'sizeSmall', 'sizeMedium', 'pageDown', 'waitRender',
  'clearSel', 'dialogGate', 'selSpan3', 'selBrokenIds', 'selTap', 'selFill', 'checkedIdx', 'selCount2', 'genPreview2',
  'unstickList', 'listProbe', 'st'];
const ORIG = {};
NAMES.forEach((k) => { ORIG[k] = H[k]; });
function restore() { Object.assign(H, ORIG); }

// 假页面：tot 张条目、窗口 win 张、坏图 badFrom..badFrom+badN-1。
// shift > 0 模拟 selSpan3 的 scrollIntoViewIfNeeded 把窗口滚走：选择后 off += shift，
// 于是「选择前的下标」与「选择后的活 DOM」不再同源 —— 与现场 st 2109→3940 同签名。
function shiftScene({ tot = 300, win = 100, badFrom = 20, badN = 26, shift = 30 }) {
  const ids = Array.from({ length: tot }, (_, i) => 'i' + i);
  const bad = new Set(); for (let i = 0; i < badN; i++) bad.add(ids[badFrom + i]);   // 按 id 记，别拿下标比字符串
  let off = 0;
  const checked = new Set();      // 按 id 记，跨窗口滚动后仍认得出来
  const submitted = new Set();
  const calls = { span: 0, checkedIdx: [], gen: 0 };
  L.folders = { '9300': { id: '9300', name: '滚动错位', total: tot } };
  L.res2 = {}; L.vDone = {}; L.subm = {}; L.stuckIds = {}; L.tr = []; L.totSent = 0;
  L.pendingSamples = []; L.aud = {}; L.needDrain = {};
  H.G = (fn) => fn(); H.sleep = async () => {}; H.goto = async () => {}; H.snap = async () => 'snap';
  const windowIds = () => ids.slice(off, off + win);
  H.parse = () => windowIds().map((id) => ({
    id, broken: bad.has(id) && !submitted.has(id), checked: checked.has(id), loaded: !bad.has(id) || submitted.has(id),
  }));
  H.sizeSmall = async () => {}; H.sizeMedium = async () => {};
  H.listProbe = async () => ({ n: win, sh: tot * 28, st: off * 28 });
  H.st = async () => ({ all: win, bad: 0, loaded: win, folders: 0, total: tot });
  H.pageDown = async () => { off = Math.min(off + 27, Math.max(0, tot - win)); };
  H.waitRender = async () => ({ ok: true, st: { all: win, bad: badN, loaded: win, folders: 0 } });
  H.clearSel = async () => { checked.clear(); };
  H.dialogGate = async () => ({ ok: true, kind: 'none', texts: [] });
  // 选择：把首末坏图之间的卡片都选中，然后**滚动窗口**（现场就是这一步把下标弄失效的）
  H.selSpan3 = async (f0, last) => {
    calls.span++;
    const w = windowIds();
    for (let i = f0; i <= last && i < w.length; i++) checked.add(w[i]);
    const n = checked.size;
    off = Math.min(off + shift, Math.max(0, tot - win));   // scrollIntoViewIfNeeded 的副作用
    return n;
  };
  // 直选原语（pumpX2 现用）：按 id 只选坏图，不过选。selBrokenIds 本身不滚动，但这里仍模拟 shift
  // 把窗口滚走，验证「重拍快照认选中」这道**防御**在窗口被页面重挂滚走时仍能救回（保留下标保护）。
  H.selBrokenIds = async (candIds) => {
    calls.span++;
    const w = windowIds();
    const clicked = [];
    candIds.forEach((id) => { if (bad.has(id) && w.indexOf(id) >= 0 && !submitted.has(id)) { checked.add(id); clicked.push(id); } });
    off = Math.min(off + shift, Math.max(0, tot - win));   // 模拟页面重挂把窗口滚走（防御性测试）
    return { clicked, n: clicked.length };
  };
  H.selTap = async () => true;
  H.selFill = async (c) => c.length;
  // 页面口径：只认**当前活 DOM**里那些下标上真的 checked 的卡片
  H.checkedIdx = async (idxs) => {
    calls.checkedIdx.push((idxs || []).slice());
    const w = windowIds();
    return (idxs || []).filter((i) => w[i] != null && checked.has(w[i]));
  };
  H.selCount2 = async () => checked.size;
  H.genPreview2 = async (gps) => {
    calls.gen++;
    const idxs = [];
    (gps || []).forEach((p, k) => { if (p && p.broken && p.id) idxs.push(k); });
    if (!idxs.length) (gps || []).forEach((p, k) => { if (p && p.checked) idxs.push(k); });
    if (!idxs.length) return { ok: false, reason: 'no-cand' };   // 纯数组检查，零往返（现场 7ms）
    idxs.forEach((k) => { const p = gps[k]; if (p && p.id) { submitted.add(p.id); checked.delete(p.id); } });
    return { ok: true, via: 'toolbar', dialog: false };
  };
  H.unstickList = async () => ({ ok: false, grew: false });
  return { calls, submitted, getOff: () => off };
}

await test('pumpX2：选择后窗口被滚走使选择前下标失效 ⇒ 必须重拍快照按新窗口认选中并提交，不许假 no-cand/sent:0', async () => {
  const sc = shiftScene({ shift: 30 });
  try {
    const r = await H.pumpX2('9300', 120000);
    assert.ok(r.sent > 0, '选择明明成功（页面承认选中）却零提交：' + JSON.stringify(r));
    assert.notEqual(r.blocked, 'gp-no-cand', '把「下标错位」误判成「这批提交不出去」：' + JSON.stringify(r));
    assert.ok(sc.submitted.size > 0, '一张都没提交进去');
    // 必须在**新窗口**里重新问页面承认选中哪些下标，而不是沿用选择前那 26 个 cand
    assert.ok(sc.calls.checkedIdx.length >= 1, '一次都没问页面：' + JSON.stringify(sc.calls.checkedIdx));
    const lastAsk = sc.calls.checkedIdx[sc.calls.checkedIdx.length - 1];
    assert.ok(lastAsk.length > 26, '仍在用选择前的坏图下标（26 个）问页面，没按新窗口全扫：' + lastAsk.length);
  } finally { restore(); }
});

await test('pumpX2：选择不滚动（shift 0）时口径不变，仍照常提交（回归保护）', async () => {
  const sc = shiftScene({ shift: 0 });
  try {
    const r = await H.pumpX2('9300', 120000);
    assert.ok(r.sent > 0, JSON.stringify(r));
    assert.notEqual(r.blocked, 'gp-no-cand', JSON.stringify(r));
    assert.equal(sc.submitted.size, 26, '应把 26 张坏图全提交：' + sc.submitted.size);
  } finally { restore(); }
});

console.log(`\nsel_shift: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);