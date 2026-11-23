// 按条目 id 强选进引擎：nosrc-window 的目录在修复轮里自动提交，不再每次手工跑配方。
// 现场取证（2026-11-23，29957/29958，dom-notes 陷阱 40）：窗口读数 {all:81, bad:0, loaded:0, nosrc:81,
//   total:439}，逐项 HEAD smBad 439 / xlBad 439。按 broken 过滤的 selBrokenIds 一张都选不到 ⇒
//   pumpX2 恒 sent:0（小目录还会假 clean/done）。手工配方是「按 id 强选 + 本窗贪心 + 工具条提交」，
//   实测 need.slice(0,80) 只命中 10 张（页面排序与 API takentime 不同源），改本窗贪心后一次选满 90。
// 这里钉住的语义：
//   ① selNeedIds 去掉 broken 过滤，但保留「只点目标 id / 已 checked 绝不再点 / 不滚动 / cap 贪心」；
//   ② forceSubmit 的每条护栏：hidden 零动作、skipped 不碰、HEAD 测不了停机、need 空不重提（配额）、
//      进目录重试、danger 弹窗零点击、配额整批驳回不重提、受理只认「选中清零」、选不到不造 stuckIds；
//   ③ 记账只按真正受理的那批（subm/totSent/needDrain/forceStat/tr/persist）；
//   ④ repairPass 只在 blocked==='nosrc-window' 时强选，判定仍只认逐项 HEAD（四零才 done、仍缺不 strike）；
//   ⑤ 零转换保护：整目录已提交且缺口两轮零下降 ⇒ paused:'force-zero' 停机问用户，
//      引擎绝不自动写 skipped、绝不写 p2.done（丢弃决定是用户的，见陷阱 41）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); console.log('PASS  ' + name); pass++; }
  catch (e) { console.log('FAIL  ' + name + '\n      ' + String(e.message).split('\n')[0]); fail++; }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'syno-force-'));
const ledger = path.join(dir, 'ledger-test.json').replace(/\\/g, '/');
fs.writeFileSync(ledger, JSON.stringify({
  at: new Date().toISOString(), tag: 't', host: 'test', totSent: 0, folders: {}, res2: {}, subm: {},
  stuckIds: {}, vQueue: [], pendingSamples: [], aud: {}, retry: {}, treeStack: [], vDone: {},
  needDrain: {}, p2: { done: {} }
}));
globalThis.__CFG = { host: 'test', ledger: ledger, app: 'SYNO.Foto.AppInstance', space: 'shared_space', rootFolder: '1' };
await import('./synophotos_lib.mjs?t=' + Date.now());
const H = globalThis.__H, L = globalThis.__LED;

const NAMES = ['G', 'PW', 'sleep', 'goto', 'st', 'snap', 'parse', 'pageDown', 'foregroundGate',
  'dialogGate', 'dialogOpen', 'dismissDialog', 'selNeedIds', 'selCount2', 'genToolbar',
  'headAudit', 'persist', 'pumpX2', 'forceSubmit'];
const ORIG = {};
NAMES.forEach((k) => { ORIG[k] = H[k]; });
function restore() { Object.assign(H, ORIG); }

function headOf(n, smBad, xlBad) {
  smBad = smBad || []; xlBad = xlBad || [];
  return { id: '9500', n: n, total: n, pages: 1, nock: 0, videos: 0, types: {}, smBad: smBad, xlBad: xlBad, other: [], errs: [], ok: n > 0 && smBad.length === 0 && xlBad.length === 0 };
}
const winIds = (k, n) => Array.from({ length: n }, (_, i) => 'n' + (k * 81 + i));

/* ---------- 1. 原语存在 ---------- */

await test('H.selNeedIds 与 H.forceSubmit 必须存在（按 id 强选进引擎）', () => {
  assert.equal(typeof H.selNeedIds, 'function', 'H.selNeedIds 未实现');
  assert.equal(typeof H.forceSubmit, 'function', 'H.forceSubmit 未实现');
});

/* ---------- 2. selNeedIds 页面侧判读（真跑源码） ---------- */

// 假活 DOM：卡片 id 写在 innerHTML 的 file-draggable-zone-<id> 上；nosrc 态 = 既无 broken 也无 loaded。
function domScene(cards) {
  const clicks = [], scrolled = [];
  const gridSel = '[data-testid="file-clickable-area"]';
  const mk = (id, broken, checked) => ({
    id, broken, checked,
    innerHTML: 'file-draggable-zone-' + id,
    querySelector(sel) {
      if (sel === '.synofoto-item-image-broken') return this.broken ? {} : null;
      if (sel === '.synofoto-selectable-wrapper.checked') return this.checked ? {} : null;
      if (sel === '.synofoto-selectable-wrapper') return { className: this.checked ? 'synofoto-selectable-wrapper checked' : 'synofoto-selectable-wrapper' };
      if (sel === 'button[data-testid="select-button"]') return { click: () => { this.checked = true; clicks.push(id); } };
      return null;
    },
    scrollIntoViewIfNeeded: () => { scrolled.push(id); },
  });
  const list = cards.map((c) => mk(c.id, !!c.broken, !!c.checked));
  globalThis.document = { querySelectorAll: (sel) => (sel === gridSel ? list : []) };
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
  return { clicks, scrolled };
}

await test('selNeedIds：nosrc 卡片（没挂 broken）也要点 —— 只点目标 id，非目标不碰，绝不滚动', async () => {
  // 6 张全 nosrc（无 broken）：目标 [11,14,12,10]，12 已选中；13/15 不在目标里。
  const s = domScene([{ id: '10' }, { id: '11' }, { id: '12', checked: true }, { id: '13' }, { id: '14' }, { id: '15' }]);
  try {
    const r = await H.selNeedIds(['11', '14', '12', '10'], 90);
    assert.deepEqual(s.clicks.slice().sort(), ['10', '11', '14'],
      'nosrc 卡片没被点上（broken 过滤还在）或点了非目标：' + JSON.stringify(s.clicks));
    assert.equal(s.scrolled.length, 0, '强选原语滚动了虚拟列表：' + JSON.stringify(s.scrolled));
    assert.deepEqual((r.clicked || []).map(String).sort(), ['10', '11', '12', '14'], '回报的选中 id 不对：' + JSON.stringify(r));
    assert.equal(r.n, 4, 'n 与 clicked 不一致：' + JSON.stringify(r));
  } finally { restore(); delete globalThis.document; delete globalThis.window; }
});

await test('selNeedIds：本窗贪心选满 cap 就停（不许超选挤占 120 空间配额）', async () => {
  const ids = Array.from({ length: 8 }, (_, i) => String(100 + i));   // 真实条目 id 是数字（正则按 \d+ 取）
  const s = domScene(ids.map((id) => ({ id: id })));
  try {
    const r = await H.selNeedIds(ids, 3);
    assert.equal(r.n, 3, 'cap 没生效：' + JSON.stringify(r));
    assert.deepEqual(s.clicks, ['100', '101', '102'], '不是按 DOM 顺序贪心选满就停：' + JSON.stringify(s.clicks));
  } finally { restore(); delete globalThis.document; delete globalThis.window; }
});

await test('selNeedIds：已 checked 的卡片绝不再点（select-button 是开关），但仍算选中', async () => {
  const s = domScene([{ id: '200', checked: true }, { id: '201', checked: true }, { id: '202', checked: true }]);
  try {
    const r = await H.selNeedIds(['200', '201', '202'], 90);
    assert.deepEqual(s.clicks, [], '对已选中的卡片又点了一次（会取消选中）：' + JSON.stringify(s.clicks));
    assert.equal(r.n, 3, '已选中的没算进 clicked：' + JSON.stringify(r));
  } finally { restore(); delete globalThis.document; delete globalThis.window; }
});

await test('selNeedIds：桥抛错/读不到 ⇒ 退回空集，不向外抛', async () => {
  H.G = (fn) => fn();
  H.PW = () => ({ locator: () => ({ evaluate: async () => { throw new Error('bridge down'); } }) });
  try {
    const r = await H.selNeedIds(['a', 'b'], 90);
    assert.deepEqual(r, { clicked: [], n: 0 }, '抛错时没退空集：' + JSON.stringify(r));
    const e = await H.selNeedIds([], 90);
    assert.deepEqual(e, { clicked: [], n: 0 }, '空目标不该花桥往返：' + JSON.stringify(e));
  } finally { restore(); }
});

/* ---------- 3. forceSubmit 编排（stub 页面模型，断言落在真实动作与记账上） ---------- */

function forceScene(o) {
  o = o || {};
  const calls = { gate: [], head: [], goto: [], st: [], sel: [], page: 0, toolbar: 0, count: [], persist: [], dismiss: 0, dialogGate: 0, pump: [] };
  const windows = o.windows || [winIds(0, 81)];
  let wi = 0, quotaOpen = false;
  const checked = new Set();
  const total = o.total == null ? 439 : o.total;
  L.folders = o.folders || { '9500': { id: '9500', name: 'nosrc 目录', total: total } };
  L.subm = o.subm || {}; L.skipped = o.skipped || {}; L.stuckIds = o.stuckIds || {};
  L.needDrain = o.needDrain || {}; L.forceStat = o.forceStat || {}; L.repairStat = o.repairStat || {};
  L.res2 = {}; L.vDone = {}; L.tr = []; L.totSent = o.totSent || 0; L.pendingSamples = [];
  L.p2 = { done: o.done || {} }; L.retry = o.retry || {};
  H.sleep = async () => {};
  H.foregroundGate = async (x) => { calls.gate.push((x || {}).waitMs); return { ok: !o.hidden, vis: o.hidden ? 'hidden' : 'visible', waited: 0, polls: 1 }; };
  H.headAudit = async (id) => {
    calls.head.push(String(id));
    const h = o.head === undefined ? headOf(total, winIds(0, 81).concat(winIds(1, 81))) : o.head;
    return typeof h === 'function' ? h(calls.head.length) : h;
  };
  H.goto = async (id) => { calls.goto.push(String(id)); };
  H.st = async () => {
    calls.st.push(1);
    if (o.stSeq) return o.stSeq[Math.min(calls.st.length - 1, o.stSeq.length - 1)];
    return { all: windows[wi].length, bad: 0, loaded: 0, nosrc: windows[wi].length, checked: 0, folders: 0, total: total, emptyView: false };
  };
  H.snap = async () => JSON.stringify(windows[wi]);
  H.parse = (s) => JSON.parse(s).map((id) => ({ id: id, broken: false, loaded: false, noSrc: true, checked: checked.has(id) }));
  H.pageDown = async () => { calls.page++; if (!o.stuckScroll) wi = Math.min(wi + 1, windows.length - 1); };
  H.dialogGate = async () => {
    calls.dialogGate++;
    return o.dialog ? { ok: false, kind: o.dialog, texts: ['在删除之前启用回收站'] } : { ok: true, kind: 'none', texts: [] };
  };
  H.dialogOpen = async () => quotaOpen;
  H.dismissDialog = async () => { calls.dismiss++; quotaOpen = false; return { kind: 'quota', clicked: true }; };
  H.selNeedIds = async (need, cap) => {
    calls.sel.push({ need: (need || []).length, cap: cap });
    const t = new Set((need || []).map(String));
    const out = [];
    const lim = cap == null ? 90 : cap;
    for (const id of windows[wi]) {
      if (!t.has(id)) continue;
      if (checked.has(id)) { out.push(id); continue; }
      if (o.unselectable) continue;
      checked.add(id); out.push(id);
      if (out.length >= lim) break;
    }
    return { clicked: out, n: out.length };
  };
  H.genToolbar = async () => {
    calls.toolbar++;
    if (o.noBtn) return 'no-btn';
    if (o.quotaAfter) { quotaOpen = true; return 'clicked'; }
    checked.clear();                       // 受理签名：提交清空页面选中集合
    return 'clicked';
  };
  H.selCount2 = async () => { const n = o.keepChecked ? 5 : checked.size; calls.count.push(n); return n; };
  H.persist = async (tag) => { calls.persist.push(tag); return true; };
  H.pumpX2 = async (id, budgetMs) => {
    calls.pump.push({ id: String(id), budgetMs: budgetMs });
    const p = (o.pumps || {})[String(id)];
    return Object.assign({ id: String(id), sent: 0, batches: 0, quota: 0, blocked: null, clean: false, done: false, win: 81 }, p || {});
  };
  return calls;
}

await test('forceSubmit：页面 hidden ⇒ tab-hidden，零导航零点击（后台提交会整批 stalled）', async () => {
  const c = forceScene({ hidden: true });
  try {
    const r = await H.forceSubmit('9500');
    assert.equal(r.blocked, 'tab-hidden', JSON.stringify(r));
    assert.equal(r.sent, 0);
    assert.deepEqual(c.goto, [], 'hidden 还去导航');
    assert.equal(c.toolbar, 0, 'hidden 还点了生成预览');
    assert.deepEqual(c.sel, [], 'hidden 还去选卡片');
    assert.equal(L.totSent, 0, 'hidden 却记了提交');
  } finally { restore(); }
});

await test('forceSubmit：用户已决定跳过的目录（L.skipped）⇒ 一个动作都不做', async () => {
  const c = forceScene({ skipped: { '9500': { reason: 'nvr-nonstandard-video', by: 'user' } } });
  try {
    const r = await H.forceSubmit('9500');
    assert.equal(r.blocked, 'skipped', JSON.stringify(r));
    assert.deepEqual(c.goto, []); assert.equal(c.toolbar, 0); assert.deepEqual(c.head, [], '跳过目录还去跑 HEAD');
  } finally { restore(); }
});

await test('forceSubmit：HEAD 报错/没回话 ⇒ head-err 停机，绝不瞎选瞎提交', async () => {
  const c = forceScene({ head: { ok: false, err: 'ITEMS_API', code: 803, n: 0, smBad: [], xlBad: [] } });
  try {
    const r = await H.forceSubmit('9500');
    assert.equal(r.blocked, 'head-err', JSON.stringify(r));
    assert.equal(c.toolbar, 0); assert.deepEqual(c.goto, []);
  } finally { restore(); }
  const c2 = forceScene({ head: null });
  try {
    const r2 = await H.forceSubmit('9500');
    assert.equal(r2.blocked, 'head-err', '探针没回话被当成空目录：' + JSON.stringify(r2));
    assert.equal(c2.toolbar, 0);
  } finally { restore(); }
});

await test('forceSubmit：缺失清单剔掉已提交过的之后为空 ⇒ already-submitted，不重提（配额保护）', async () => {
  const need = winIds(0, 81);
  const sub = {}; need.forEach((x) => { sub[x] = 1; });
  const c = forceScene({ head: headOf(81, need), subm: { '9500': sub }, total: 81 });
  try {
    const r = await H.forceSubmit('9500');
    assert.equal(r.blocked, 'already-submitted', JSON.stringify(r));
    assert.equal(r.sent, 0);
    assert.equal(c.toolbar, 0, '已整目录提交还重提一遍（挤占 120 配额）');
    assert.deepEqual(c.goto, [], '没必要导航');
    assert.equal(L.totSent, 0);
  } finally { restore(); }
});

await test('forceSubmit：nosrc 窗口 81 张 ⇒ 强选受理 81 张，subm/totSent/needDrain/forceStat/tr/persist 全记账', async () => {
  const c = forceScene({ windows: [winIds(0, 81)], head: headOf(439, winIds(0, 81).concat(winIds(1, 81))) });
  try {
    const r = await H.forceSubmit('9500');
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.sent, 81, '受理张数不对：' + JSON.stringify(r));
    assert.equal(c.toolbar, 1, '工具条点了不止一次');
    assert.equal(Object.keys(L.subm['9500'] || {}).length, 81, 'subm 没按条目 id 记账：' + JSON.stringify(L.subm));
    assert.equal(L.totSent, 81, 'totSent 没推进');
    assert.ok(L.needDrain['9500'], '提交后没留排空欠账');
    assert.equal(L.forceStat['9500'].tries, 1, 'forceStat 没记 tries');
    assert.ok(c.persist.some((t) => t === 'force-9500'), '没落盘：' + JSON.stringify(c.persist));
    assert.ok(L.tr.some((x) => /^force /.test(x.m)), 'tr 没留 force 诊断行：' + JSON.stringify(L.tr));
    assert.ok(c.count.length >= 1, '没复读选中数就认受理');
    assert.ok(c.page <= 1, '单窗口还反复翻页：' + c.page);
  } finally { restore(); }
});

await test('forceSubmit：本窗贪心，不许按 API 顺序切前 N 条（need 前 80 只命中 10 张）⇒ 跨窗选满 cap 90', async () => {
  // need = 70 条不在任何窗口里的 id + 窗口里的 id（页面排序与 API takentime 不同源，现场实测）
  const foreign = Array.from({ length: 70 }, (_, i) => 'f' + i);
  const need = foreign.concat(winIds(0, 81), winIds(1, 81), winIds(2, 81), winIds(3, 81), winIds(4, 45));
  assert.equal(need.slice(0, 80).filter((x) => x[0] === 'n').length, 10, '测试前提：前 80 条只命中 10 张');
  const c = forceScene({ windows: [winIds(0, 81), winIds(1, 81), winIds(2, 81)], head: headOf(439, need) });
  try {
    const r = await H.forceSubmit('9500');
    assert.equal(r.sent, 90, '没选满 cap 90（按 need 前 N 条切就会只提交 10 张）：' + JSON.stringify(r));
    assert.equal(r.windows, 2, '跨窗累积不对：' + JSON.stringify(r));
    assert.equal(Object.keys(L.subm['9500']).length, 90);
    assert.ok(c.sel.every((x) => x.cap <= 90), 'cap 没随已选数递减：' + JSON.stringify(c.sel));
  } finally { restore(); }
});

await test('forceSubmit：进目录要重试（实测第 3 次才渲染）⇒ 仍照常强选提交', async () => {
  const zero = { all: 0, bad: 0, loaded: 0, nosrc: 0, checked: 0, folders: 0, total: null, emptyView: false };
  const full = { all: 81, bad: 0, loaded: 0, nosrc: 81, checked: 0, folders: 0, total: 439, emptyView: false };
  const c = forceScene({ stSeq: [zero, zero, full], windows: [winIds(0, 81)], head: headOf(439, winIds(0, 81)) });
  try {
    const r = await H.forceSubmit('9500');
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(c.goto.length, 3, '没重试到渲染出来：' + JSON.stringify(c.goto));
    assert.equal(r.sent, 81);
  } finally { restore(); }
});

await test('forceSubmit：5 次都读不到瓦片 ⇒ not-rendered，零点击（整站卡死是人工停机点）', async () => {
  const zero = { all: 0, bad: 0, loaded: 0, nosrc: 0, checked: 0, folders: 0, total: null, emptyView: false };
  const c = forceScene({ stSeq: [zero], windows: [winIds(0, 81)] });
  try {
    const r = await H.forceSubmit('9500');
    assert.equal(r.blocked, 'not-rendered', JSON.stringify(r));
    assert.equal(r.sent, 0);
    assert.equal(c.goto.length, 5, '重试次数不对：' + c.goto.length);
    assert.equal(c.toolbar, 0, '没渲染出来还点生成预览');
    assert.equal(L.totSent, 0);
  } finally { restore(); }
});

await test('forceSubmit：danger 弹窗 ⇒ dialog-blocking，选卡片与工具条一个都不点', async () => {
  const c = forceScene({ dialog: 'danger' });
  try {
    const r = await H.forceSubmit('9500');
    assert.equal(r.blocked, 'dialog-blocking', JSON.stringify(r));
    assert.equal(r.kind, 'danger');
    assert.deepEqual(c.sel, [], '危险弹窗挡着还去选卡片');
    assert.equal(c.toolbar, 0, '危险弹窗挡着还点了按钮');
    assert.equal(c.dismiss, 0, '点了危险弹窗的确定');
    assert.equal(L.totSent, 0);
  } finally { restore(); }
});

await test('forceSubmit：配额弹窗（整批驳回）⇒ quota，sent 0，不重提、不记提交', async () => {
  const c = forceScene({ quotaAfter: true });
  try {
    const r = await H.forceSubmit('9500');
    assert.equal(r.blocked, 'quota', JSON.stringify(r));
    assert.equal(r.sent, 0, '整批被驳回却记成已提交');
    assert.equal(c.toolbar, 1, '配额驳回后又提了一遍');
    assert.equal(c.dismiss, 1, '没关配额弹窗');
    assert.equal(L.totSent, 0);
    assert.equal(Object.keys(L.subm['9500'] || {}).length, 0, '被驳回还写 subm');
  } finally { restore(); }
});

await test('forceSubmit：点击后选中没清零 ⇒ force-unconfirmed，不算已提交（不许凭 clicked 空口记账）', async () => {
  const c = forceScene({ keepChecked: true });
  try {
    const r = await H.forceSubmit('9500');
    assert.equal(r.blocked, 'force-unconfirmed', JSON.stringify(r));
    assert.equal(r.sent, 0);
    assert.ok(c.count.length >= 2, '只读一次就下结论（broken/选中都可能晚一拍）：' + JSON.stringify(c.count));
    assert.equal(L.totSent, 0);
    assert.equal(Object.keys(L.subm['9500'] || {}).length, 0);
    assert.equal(L.needDrain['9500'], undefined, '没受理却留了排空欠账');
  } finally { restore(); }
});

await test('forceSubmit：一张都选不到 ⇒ force-no-sel，不点工具条、不造 stuckIds（nosrc 不是「点不动」）', async () => {
  const c = forceScene({ unselectable: true });
  try {
    const r = await H.forceSubmit('9500');
    assert.equal(r.blocked, 'force-no-sel', JSON.stringify(r));
    assert.equal(r.sent, 0);
    assert.equal(c.toolbar, 0);
    assert.deepEqual(L.stuckIds, {}, '把 nosrc 记成 unselectable（几百条假阳性）：' + JSON.stringify(L.stuckIds));
  } finally { restore(); }
});

await test('forceSubmit：预算用尽 ⇒ force-budget，不点工具条（提交后没时间确认受理）', async () => {
  const c = forceScene({});
  try {
    const r = await H.forceSubmit('9500', { deadline: Date.now() - 1 });
    assert.equal(r.blocked, 'force-budget', JSON.stringify(r));
    assert.equal(r.sent, 0);
    assert.equal(c.toolbar, 0, '预算用尽还提交');
    assert.equal(L.totSent, 0);
  } finally { restore(); }
});

/* ---------- 4. repairPass 集成：只在 nosrc-window 时强选，判定仍只认 HEAD ---------- */

await test('repairPass：pumpX2 报 nosrc-window ⇒ 自动强选，复用那次 HEAD（不重复审计），仍缺不 strike 不标 done', async () => {
  const need = winIds(0, 81).concat(winIds(1, 81), winIds(2, 81), winIds(3, 81), winIds(4, 115));
  const c = forceScene({
    windows: [winIds(0, 81), winIds(1, 81), winIds(2, 81)],
    head: headOf(439, need),
    pumps: { '9500': { sent: 0, blocked: 'nosrc-window', nosrc: true } }
  });
  try {
    const rep = await H.repairPass({ ids: ['9500'], deadline: Date.now() + 400000 });
    assert.deepEqual(c.pump.map((x) => x.id), ['9500'], '没先走 pumpX2');
    assert.equal(c.toolbar, 1, 'nosrc-window 没触发自动强选：' + JSON.stringify(rep));
    assert.equal(rep.sent, 90, '强选受理量没进 rep.sent：' + JSON.stringify(rep));
    assert.deepEqual(c.head, ['9500'], '强选那次 HEAD 没被复用（重复审计白烧 20s）：' + JSON.stringify(c.head));
    assert.equal(rep.dirty, 1, JSON.stringify(rep));
    assert.equal(L.p2.done['9500'], undefined, '仍缺却登记完成');
    assert.equal(L.retry['9500'], undefined, '打了 strike');
    assert.ok(L.needDrain['9500'], '欠账没留');
    assert.equal(L.repairStat['9500'].sent, 90, 'repairStat 没记强选量');
    assert.equal(Object.keys(L.subm['9500']).length, 90);
    assert.notEqual(rep.paused, 'force-zero', '第一轮就停机');
  } finally { restore(); }
});

await test('repairPass：nosrc-window 但 HEAD 四零（DOM 陈旧）⇒ 不重提，直接 green 登记销债', async () => {
  const c = forceScene({
    total: 81, windows: [winIds(0, 81)], head: headOf(81, [], []),
    pumps: { '9500': { sent: 0, blocked: 'nosrc-window', nosrc: true } }
  });
  let forced = 0;
  const real = H.forceSubmit;
  H.forceSubmit = async function () { forced++; return real.apply(H, arguments); };
  try {
    const rep = await H.repairPass({ ids: ['9500'], deadline: Date.now() + 400000 });
    assert.equal(typeof real, 'function', 'H.forceSubmit 未实现');
    assert.equal(forced, 1, 'nosrc-window 没走强选入口');
    assert.equal(rep.green, 1, JSON.stringify(rep));
    assert.equal(L.p2.done['9500'], 1, 'HEAD 全绿却没登记');
    assert.equal(L.needDrain['9500'], undefined, '债没销');
    assert.equal(c.toolbar, 0, 'HEAD 全绿还重提一遍');
    assert.deepEqual(c.head, ['9500']);
  } finally { restore(); }
});

await test('repairPass：别的 blocked（stuck-window）⇒ 不强选（改动面只限 nosrc 第三态）', async () => {
  const c = forceScene({ pumps: { '9500': { sent: 0, blocked: 'stuck-window' } }, head: headOf(439, winIds(0, 81)) });
  let forced = 0;
  const real = H.forceSubmit;
  H.forceSubmit = async function () { forced++; return real.apply(H, arguments); };
  try {
    const rep = await H.repairPass({ ids: ['9500'], deadline: Date.now() + 400000 });
    assert.equal(typeof real, 'function', 'H.forceSubmit 未实现');
    assert.equal(forced, 0, 'stuck-window 也去强选（会绕过覆盖闸/解钉口径）');
    assert.equal(c.toolbar, 0);
    assert.equal(rep.dirty, 1, JSON.stringify(rep));
    assert.equal(L.repairStat['9500'].blocked, 'stuck-window');
  } finally { restore(); }
});

await test('repairPass：整目录已提交且缺口两轮零下降 ⇒ paused force-zero 停机问用户，绝不自动写 skipped / p2.done', async () => {
  const sub = {}; winIds(0, 81).forEach((x) => { sub[x] = 1; });
  const c = forceScene({
    total: 81, windows: [winIds(0, 81)],
    needDrain: { '9500': { total: 81, sent: 81, at: 1, why: 'repair-dirty' } },
    subm: { '9500': sub },
    head: () => headOf(81, ['n0', 'n1', 'n2']),
    repairStat: { '9500': { tries: 1, smBad: 3, xlBad: 0, n: 81, at: new Date().toISOString() } },
    pumps: { '9500': { sent: 0, blocked: 'nosrc-window' } }
  });
  try {
    const r1 = await H.repairPass({ ids: ['9500'], deadline: Date.now() + 400000 });
    assert.notEqual(r1.paused, 'force-zero', '第一轮零下降就停机（转换本来就要等）：' + JSON.stringify(r1));
    assert.equal(L.forceStat['9500'].zeroRounds, 1, '没记零转换轮数：' + JSON.stringify(L.forceStat));
    assert.equal(c.toolbar, 0, '整目录已提交还去强选（headOnly 护栏）');
    const r2 = await H.repairPass({ ids: ['9500'], deadline: Date.now() + 400000 });
    assert.equal(r2.paused, 'force-zero', '两轮零转换不停机，会无限重提烧配额：' + JSON.stringify(r2));
    assert.ok(r2.zero && r2.zero[0] === '9500', '停机没报出是哪个目录：' + JSON.stringify(r2.zero));
    assert.deepEqual(L.skipped, {}, '引擎自己写了 skipped（丢弃决定是用户的）');
    assert.equal(L.p2.done['9500'], undefined, '零转换却伪造完成标记');
    assert.equal(L.retry['9500'], undefined, '打了 strike');
  } finally { restore(); }
});

await test('repairPass：强选撞 danger 弹窗 ⇒ 立即收尾 dialog-blocking，不碰下一个目录', async () => {
  const c = forceScene({
    dialog: 'danger',
    folders: { '9500': { id: '9500', name: 'nosrc', total: 439 }, '9501': { id: '9501', name: '后面的', total: 10 } },
    head: headOf(439, winIds(0, 81)),
    pumps: { '9500': { sent: 0, blocked: 'nosrc-window' }, '9501': { sent: 0, blocked: 'nosrc-window' } }
  });
  try {
    const rep = await H.repairPass({ ids: ['9500', '9501'], deadline: Date.now() + 400000 });
    assert.equal(rep.paused, 'dialog-blocking', JSON.stringify(rep));
    assert.deepEqual(c.pump.map((x) => x.id), ['9500'], '危险弹窗停机后还继续跑下一个目录');
    assert.equal(c.toolbar, 0);
  } finally { restore(); }
});

console.log(`\nforce_submit: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);