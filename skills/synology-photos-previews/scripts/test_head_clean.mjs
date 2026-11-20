// 「页面说还坏，HEAD 说全绿」的逃生判据（2026-11-13 实测目录 4902）。
// 现场：游标根 2752 的子目录 4902（total=1）报 `sel 1 bad=1 win=1 → gp {"ok":false,"reason":"no-menu"}`
//       ⇒ res2={blocked:'gp-no-menu', sent:0, clean:false} ⇒ processTree 每格返回 SUBMIT_BLOCKED，
//       16 个缺口根卡在 4902 再也推不动。
// 证据（全部只读取回）：
//   · 基线审计 recheck-2025-20261112.json：4902 = {total:1, smBad:["82859"], xlBad:[], nock:0} —— 确实缺过。
//   · 事后 __headAudit('4902') = {n:1, nock:0, smBad:[], xlBad:[], other:[], errs:[], ok:true}；
//     卡片自身 src 的 HEAD 实测 200，broken:false，cache_key 已换新（82859_1794503374）。
// 结论：**早前那批提交其实生效了**（扩展排队转换），而卡片的 `broken` class 是转换完成前的陈旧读数。
// DOM 判据只看得到这个陈旧读数，于是引擎对着「已经修好」的目录反复提交、反复被拦。
// 判据（都是可检的）：
//   ① 逐项 HEAD 原语必须在库里（H.headAudit），head_audit.mjs 只委托 —— 否则引擎用不到，两处判据还会走偏；
//   ② 零提交 + 页面仍坏 + HEAD 四零 ⇒ 按 head-clean 放行（不是 SUBMIT_BLOCKED），并留下可报告的单列证据；
//   ③ HEAD 只要有一项不绿（smBad/xlBad/other/errs/nock）或探针抛错 ⇒ 照旧拦，绝不借「大概修好了」标干净；
//   ④ 只在会被拦的那条路上花审计：sent>0 的正常目录一张都不许多测；
//   ⑤ HEAD 是全目录结论（API 分页 + 逐条实测），所以能销 needDrain 欠账；DOM 的窗口内 clean 不能（另一条回归钉着）。
import assert from 'node:assert/strict';

await import('./synophotos_lib.mjs?t=' + Date.now());
const H = globalThis.__H, L = globalThis.__LED;

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); console.log('PASS  ' + name); pass++; }
  catch (e) { console.log('FAIL  ' + name + '\n      ' + String(e.message).split('\n')[0]); fail++; }
}

const ORIG = {};
function keep(k) { if (!(k in ORIG)) ORIG[k] = H[k]; }
function restore() { Object.assign(H, ORIG); }

const GREEN = { id: '4112', n: 1, nock: 0, types: { live: 1 }, smBad: [], xlBad: [], other: [], errs: [], ok: true };
function stubSd(r, headRep, headCalls) {
  ['goto', 'pumpX2', 'drain', 'spaceDrain', 'persist', 'headAudit'].forEach(keep);
  H.goto = async () => {};
  H.persist = async () => true;
  H.spaceDrain = async () => ({});
  H.drain = async () => ({ reason: 'converted', loaded: 16, all: 16, bad: 0, waited: 9000 });
  H.pumpX2 = async () => Object.assign({ id: '4112' }, r);
  H.headAudit = async (id) => { headCalls.push(String(id)); if (headRep instanceof Error) throw headRep; return headRep; };
  L.needDrain = {}; L.res2 = {}; L.retry = {}; L.tr = []; L.headAudit = {};
}

/* ---------- ① 原语归属 ---------- */

await test('H.headAudit 必须在库里（引擎的逃生判据要用，不能只活在一次性脚本）', () => {
  assert.equal(typeof H.headAudit, 'function', 'H.headAudit 未实现');
});

await test('head_audit.mjs 的 __headAudit 必须走库实现（分页/去重/HEAD 判据只准一份）', async () => {
  await import('./head_audit.mjs?t=' + Date.now());
  assert.equal(typeof globalThis.__headAudit, 'function', 'cell 模板依赖的 globalThis.__headAudit 入口没了');
  const calls = [];
  keep('headAudit');
  H.headAudit = async (id, opts) => { calls.push([String(id), opts]); return { id: String(id), ok: true, n: 3 }; };
  try {
    const rep = await globalThis.__headAudit('6000', { write: true, tag: 'x' });
    assert.deepEqual(calls, [['6000', { write: true, tag: 'x' }]], '__headAudit 没把活儿交给 H.headAudit（两处判据会走偏）');
    assert.equal(rep.ok, true, '委托必须原样回传库实现的报告');
  } finally { restore(); }
});

/* ---------- ②③ 逃生判据 ---------- */

await test('零提交 + 页面仍坏 + HEAD 四零 ⇒ 按 head-clean 放行（不再 SUBMIT_BLOCKED）', async () => {
  const calls = [];
  stubSd({ sent: 0, blocked: 'gp-no-menu', clean: false, done: false, stillBadWindow: 1, win: 1 }, GREEN, calls);
  try {
    const res = await H.submitAndDrain({ id: '4112', path: 'p' }, 1, Date.now() + 500000, 'enter');
    assert.equal(res.pause, null, 'HEAD 已四零却仍拦着不放（4902 就是这样卡死 16 个缺口根的）');
    assert.equal(res.headClean, true, '放行得写明证据来自逐项 HEAD');
    assert.deepEqual(calls, ['4112']);
  } finally { restore(); }
});

await test('HEAD 仍有缺（smBad）⇒ 照旧 SUBMIT_BLOCKED，绝不借「大概修好了」标干净', async () => {
  const calls = [];
  stubSd({ sent: 0, blocked: 'gp-no-menu', clean: false, stillBadWindow: 1 },
    Object.assign({}, GREEN, { smBad: ['82859'], ok: false }), calls);
  try {
    const res = await H.submitAndDrain({ id: '4112', path: 'p' }, 1, Date.now() + 500000, 'enter');
    assert.equal(res.pause, 'SUBMIT_BLOCKED');
    assert.notEqual(res.headClean, true, 'HEAD 没四零却被当干净');
  } finally { restore(); }
});

await test('HEAD 测不了（nock>0）⇒ 照旧拦：没 cache_key 就是没证据', async () => {
  const calls = [];
  stubSd({ sent: 0, blocked: 'sel-fail', clean: false }, Object.assign({}, GREEN, { nock: 2, ok: false }), calls);
  try {
    const res = await H.submitAndDrain({ id: '4112', path: 'p' }, 40, Date.now() + 500000, 'enter');
    assert.equal(res.pause, 'SUBMIT_BLOCKED');
    assert.notEqual(res.headClean, true);
  } finally { restore(); }
});

await test('HEAD 空目录（n=0）不算四零：目录封面坏图是另一类缺陷，别混进 head-clean', async () => {
  const calls = [];
  stubSd({ sent: 0, blocked: 'gp-no-menu', clean: false },
    Object.assign({}, GREEN, { n: 0, types: {}, ok: false }), calls);
  try {
    const res = await H.submitAndDrain({ id: '4112', path: 'p' }, 1, Date.now() + 500000, 'enter');
    assert.equal(res.pause, 'SUBMIT_BLOCKED');
    assert.notEqual(res.headClean, true);
  } finally { restore(); }
});

await test('HEAD 探针抛错 ⇒ 照旧拦，不因为「测过」就放行', async () => {
  const calls = [];
  stubSd({ sent: 0, blocked: 'gp-no-menu', clean: false }, new Error('ITEMS_API 803'), calls);
  try {
    const res = await H.submitAndDrain({ id: '4112', path: 'p' }, 1, Date.now() + 500000, 'enter');
    assert.equal(res.pause, 'SUBMIT_BLOCKED');
    assert.notEqual(res.headClean, true);
  } finally { restore(); }
});

/* ---------- ③b 被拦时也要留证据（否则离线只能靠猜） ---------- */
// 现场（2026-11-13 游标根 2752 / 目录 4845）：某格 SUBMIT_BLOCKED，res2 只有 blocked:'gp-no-menu'、
// sent:0，几分钟后只读复测 HEAD 四零、DOM bad=0。台账里既没有 L.headAudit['4845'] 也没有拒绝原因，
// 于是「HEAD 当时真缺数（转换没排完）」「探针返回非 JSON」「逃生没装载」三种解释分不开。
// 判据：逃生花过审计却没放行 ⇒ 必须把「为什么没放行」记进 res2[id].headDecline（只存计数，不存 id 清单）。

await test('HEAD 非四零被拦 ⇒ res2.headDecline 记下计数与时间（离线要能区分真缺数与探针挂了）', async () => {
  const calls = [];
  stubSd({ sent: 0, blocked: 'gp-no-menu', clean: false },
    Object.assign({}, GREEN, { n: 20, smBad: ['1', '2'], ok: false }), calls);
  try {
    const res = await H.submitAndDrain({ id: '4112', path: 'p' }, 20, Date.now() + 500000, 'enter');
    assert.equal(res.pause, 'SUBMIT_BLOCKED');
    const d = (L.res2['4112'] || {}).headDecline;
    assert.ok(d, '被拦却没留下任何原因，事后只能猜');
    assert.equal(d.why, 'head-not-green');
    assert.equal(d.smBad, 2, 'headDecline 要记缺数计数');
    assert.equal(d.n, 20);
    assert.ok(d.at, '要带时间戳，才能和排空时间线对上');
    assert.ok(!Array.isArray(d.smList), '别把条目 id 清单塞进台账（只存计数）');
  } finally { restore(); }
});

await test('HEAD 探针抛错被拦 ⇒ headDecline.why=probe-throw 并留下报错原文', async () => {
  const calls = [];
  stubSd({ sent: 0, blocked: 'gp-no-menu', clean: false }, new Error('ITEMS_API 803'), calls);
  try {
    const res = await H.submitAndDrain({ id: '4112', path: 'p' }, 1, Date.now() + 500000, 'enter');
    assert.equal(res.pause, 'SUBMIT_BLOCKED');
    const d = (L.res2['4112'] || {}).headDecline;
    assert.ok(d, '探针抛错也不能什么都不留');
    assert.equal(d.why, 'probe-throw');
    assert.match(String(d.err), /ITEMS_API/, '报错原文要留着，区分 803 掉登录与桥超时');
  } finally { restore(); }
});

await test('审计接口自己失败（返回 err 而非抛错）⇒ why 记 probe-<err>，别混进「测过了但不绿」', async () => {
  const calls = [];
  stubSd({ sent: 0, blocked: 'gp-no-menu', clean: false }, { id: '4112', ok: false, err: 'HEAD_NO_RESULT' }, calls);
  try {
    const res = await H.submitAndDrain({ id: '4112', path: 'p' }, 1, Date.now() + 500000, 'enter');
    assert.equal(res.pause, 'SUBMIT_BLOCKED');
    const d = (L.res2['4112'] || {}).headDecline;
    assert.equal(d.why, 'probe-HEAD_NO_RESULT', '桥返回非 JSON 与「HEAD 实测仍缺」是两件事，报告口径不同');
    assert.equal(d.smBad, undefined, '没测成就不许写缺数计数');
  } finally { restore(); }
});

await test('headDecline 只改判据不改语义：仍不销 needDrain、仍不标 headClean', async () => {
  const calls = [];
  stubSd({ sent: 0, blocked: 'gp-no-menu', clean: false },
    Object.assign({}, GREEN, { errs: ['boom'], ok: false }), calls);
  try {
    L.needDrain['4112'] = { total: 40, sent: 40 };
    const res = await H.submitAndDrain({ id: '4112', path: 'p' }, 40, Date.now() + 500000, 'enter');
    assert.equal(res.pause, 'SUBMIT_BLOCKED');
    assert.notEqual((L.res2['4112'] || {}).headClean, true, 'HEAD 还报错却当干净');
    assert.ok(L.needDrain['4112'], '被拦却销了欠账，下一格就再没人管这批');
  } finally { restore(); }
});

await test('弹窗拦住时不记 headDecline：逃生根本没跑，别留「测过但不绿」的假证据', async () => {
  const calls = [];
  stubSd({ sent: 0, blocked: 'dialog-blocking', clean: false }, GREEN, calls);
  try {
    const res = await H.submitAndDrain({ id: '4112', path: 'p' }, 1, Date.now() + 500000, 'enter');
    assert.equal(res.pause, 'SUBMIT_BLOCKED');
    assert.deepEqual(calls, []);
    assert.equal((L.res2['4112'] || {}).headDecline, undefined, '没跑审计却写了审计拒绝原因');
  } finally { restore(); }
});

/* ---------- ④⑤ 代价与销账 ---------- */

await test('提交成功的路径（sent>0）一张都不许多测：审计只花在会被拦的那条路上', async () => {
  const calls = [];
  stubSd({ sent: 16, blocked: null, clean: false }, GREEN, calls);
  try {
    const res = await H.submitAndDrain({ id: '4112', path: 'p' }, 16, Date.now() + 500000, 'enter');
    assert.equal(res.pause, null);
    assert.deepEqual(calls, [], '正常目录也跑了逐项 HEAD（每目录白加一趟审计）');
  } finally { restore(); }
});

await test('页面本来就干净（clean=true）也不跑 HEAD：DOM 已经给出结论就别加往返', async () => {
  const calls = [];
  stubSd({ sent: 0, clean: true, total: 16, win: 16 }, GREEN, calls);
  try {
    const res = await H.submitAndDrain({ id: '4112', path: 'p' }, 16, Date.now() + 500000, 'enter');
    assert.equal(res.pause, null);
    assert.deepEqual(calls, []);
  } finally { restore(); }
});

await test('head-clean 要销掉 needDrain 欠账：HEAD 是全目录结论，不是渲染窗口', async () => {
  const calls = [];
  stubSd({ sent: 0, blocked: 'quota', clean: false }, GREEN, calls);
  try {
    L.needDrain['4112'] = { total: 40, sent: 40 };
    const res = await H.submitAndDrain({ id: '4112', path: 'p' }, 40, Date.now() + 500000, 'enter');
    assert.equal(res.pause, null);
    assert.equal(L.needDrain['4112'], undefined, 'HEAD 四零却留着欠账，下一格还白排空一次');
  } finally { restore(); }
});

await test('head-clean 的证据要落进台账：res2 标 headClean，headAudit 留逐项结果（报告单列用）', async () => {
  const calls = [];
  stubSd({ sent: 0, blocked: 'gp-no-menu', clean: false }, GREEN, calls);
  try {
    await H.submitAndDrain({ id: '4112', path: 'p' }, 1, Date.now() + 500000, 'enter');
    assert.equal((L.res2['4112'] || {}).headClean, true, 'res2 没记录证据来源');
    assert.equal((L.headAudit['4112'] || {}).ok, true, '逐项 HEAD 结果没留在台账');
  } finally { restore(); }
});

/* ---------- 库级 H.headAudit 自己也要跑通（只替换浏览器边界） ---------- */

await test('H.headAudit：真实现跑通分页 + 页内 HEAD，四零才 ok', async () => {
  ['apiPost', 'synoToken', 'G', 'PW', 'persist'].forEach(keep);
  L.folders = { '6000': { id: '6000', name: '年/某目录', total: 2 } };
  L.headAudit = {};
  H.apiPost = async () => ({ data: { list: [
    { id: 1, type: 'photo', additional: { thumbnail: { cache_key: 'k1' } } },
    { id: 2, type: 'photo', additional: { thumbnail: { cache_key: 'k2' } } }
  ] } });
  H.synoToken = async () => 'TOK';
  H.persist = async () => true;
  H.G = (f) => f();
  H.PW = () => ({ locator: () => ({ evaluate: async () => JSON.stringify({ smBad: [], xlBad: [], other: [], errs: [] }) }) });
  try {
    const rep = await H.headAudit('6000', { write: true });
    assert.equal(rep.n, 2);
    assert.equal(rep.ok, true, '两档全 200、无 nock 却判不 ok');
    assert.equal(L.headAudit['6000'].ok, true, 'write:true 要落台账');
  } finally { restore(); }
});

await test('H.headAudit：仍有一档 404 ⇒ ok=false（head-clean 逃生不许放水）', async () => {
  ['apiPost', 'synoToken', 'G', 'PW', 'persist'].forEach(keep);
  L.folders = { '6000': { id: '6000', name: '年/某目录', total: 1 } };
  H.apiPost = async () => ({ data: { list: [{ id: 7, type: 'photo', additional: { thumbnail: { cache_key: 'k7' } } }] } });
  H.synoToken = async () => 'TOK';
  H.persist = async () => true;
  H.G = (f) => f();
  H.PW = () => ({ locator: () => ({ evaluate: async () => JSON.stringify({ smBad: ['7'], xlBad: [], other: [], errs: [] }) }) });
  try {
    const rep = await H.headAudit('6000');
    assert.equal(rep.ok, false, 'sm 还缺却判四零');
  } finally { restore(); }
});

/* ---------- 第三层：processTree 的游标必须能推过去 ---------- */

function stubTree(o) {
  ['goto', 'waitRender', 'snap', 'st', 'persist', 'sleep', 'submitAndDrain', 'drainNode', 'apiPost', 'G',
    'pumpX2', 'drain', 'spaceDrain', 'headAudit'].forEach(keep);
  const st = { all: o.total, loaded: 0, bad: o.bad, nosrc: 0, folders: 0, total: o.total, checked: o.total, emptyView: false };
  let cur = String(o.id);
  const headCalls = [];
  H.G = (f) => f();
  globalThis.__tab = { url: async () => 'https://test/?launchApp=SYNO.Foto.AppInstance#/shared_space/folder/' + cur };
  H.goto = async (id) => { cur = String(id); };
  H.waitRender = async () => ({ ok: true, st: Object.assign({}, st), waited: 0 });
  H.snap = async () => '';
  H.st = async () => Object.assign({}, st);
  H.sleep = async () => {};
  H.persist = async () => true;
  H.apiPost = async () => ({ success: true, data: { list: [] } });   // 叶子：没有子目录
  H.drainNode = async () => ({ dr: { reason: 'converted' }, pause: null });
  H.spaceDrain = async () => ({});
  H.drain = async () => ({ reason: 'converted', loaded: 0, all: 0, bad: 0, waited: 1000 });
  H.pumpX2 = async () => Object.assign({ id: String(o.id), total: o.total, win: o.total }, o.pump);
  H.headAudit = async (id) => { headCalls.push(String(id)); return o.head; };
  L.__loadedAt = Date.now();
  L.treeStack = []; L.folders = {}; L.vDone = {}; L.needDrain = {}; L.res2 = {}; L.retry = {}; L.tr = []; L.headAudit = {};
  L.folders[String(o.id)] = { id: String(o.id), name: '点工用工单/5.19', total: o.total, kids: 0 };
  return { headCalls };
}

await test('4902 复现：脏叶子提交被拦但 HEAD 四零 ⇒ 目录按 head-clean 完成，游标继续（不再 SUBMIT_BLOCKED）', async () => {
  const s = stubTree({ id: '4902', total: 1, bad: 1, pump: { sent: 0, blocked: 'gp-no-menu', clean: false, stillBadWindow: 1 }, head: GREEN });
  try {
    const r = await H.processTree('4902', { path: '影像资料-2025年/武汉/统筹改造/点工用工单/5.19', deadline: Date.now() + 300000 });
    assert.notEqual(r && r.err, 'SUBMIT_BLOCKED', '已修好的目录把整条游标卡死：' + JSON.stringify(r));
    assert.equal((L.vDone['4902'] || {}).done, true, '没标完成，下一格还要重跑');
    assert.equal((L.vDone['4902'] || {}).via, 'head-clean', '完成来源要写明是逐项 HEAD，不是 DOM 窗口');
    assert.deepEqual(s.headCalls, ['4902']);
  } finally { restore(); }
});

await test('HEAD 仍有缺 ⇒ processTree 照旧 SUBMIT_BLOCKED，且不写 done（真没提交进去的别放行）', async () => {
  const s = stubTree({ id: '4902', total: 1, bad: 1, pump: { sent: 0, blocked: 'gp-no-menu', clean: false, stillBadWindow: 1 },
    head: Object.assign({}, GREEN, { smBad: ['82859'], ok: false }) });
  try {
    const r = await H.processTree('4902', { path: '影像资料-2025年/武汉/统筹改造/点工用工单/5.19', deadline: Date.now() + 300000 });
    assert.equal(r.err, 'SUBMIT_BLOCKED');
    assert.notEqual((L.vDone['4902'] || {}).done, true, 'HEAD 还缺却标了完成');
  } finally { restore(); }
});

await test('弹窗挡住（dialog-blocking）时不许借 HEAD 放行：人工停机点不能被自动化掉', async () => {
  const s = stubTree({ id: '4902', total: 1, bad: 1, pump: { sent: 0, blocked: 'dialog-blocking', clean: false }, head: GREEN });
  try {
    const r = await H.processTree('4902', { path: 'p', deadline: Date.now() + 300000 });
    assert.equal(r.err, 'SUBMIT_BLOCKED');
    assert.deepEqual(s.headCalls, [], '被弹窗拦住却还去跑 HEAD 逃生');
  } finally { restore(); }
});

console.log(`\nhead_clean: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
