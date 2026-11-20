// H.repairPass：修复轮（提交一轮 → 逐项 HEAD 拿整目录真值 → 按 HEAD 判定）。
// 为什么另起一个循环，而不是继续用 p2Pass 啃这批大目录（2026-11-13 实测 6867/6291/6298）：
//   p2Pass 的「干净/仍坏」结论来自 DOM（安定闸门 + H.audit 深度扫）。而 broken 是**瞬时**状态：
//   提交出去、还在队列里排的条目同样显示坏。于是 905 项目录 6867 每格都要先烧 2 次全目录滚动扫描
//   （实测一格 deep=11 次），却依旧判「仍坏」⇒ retry++ ⇒ 第 6 次写 p2.done=2「六次仍坏」，
//   而它只是**还在转换**。一格 433s 只提交出去 124 张（有效速率 0.29 张/秒，不到转换硬下限的六成）。
//   HEAD 是整目录地面真值（905 条 ≈ 20s），且能算出「这一格到底少了几张」，所以判定权交给 HEAD。
// 这里钉住的五条语义：
//   ① green（HEAD 四零）才写 p2.done=1 并销 needDrain；
//   ② 仍缺**不计 strike、不写 p2.done=2**（转换是异步的，下一格再看），只在 L.repairStat 里推进计数；
//   ③ headAudit 报错（803/NOT_JSON 一类）= 人工停机点，立刻收尾，绝不把「测不了」当「已修好」；
//   ④ 全程不碰 H.audit / H.stSettled（DOM 结论不再参与判定）；
//   ⑤ 探针「没返回结果」按测不了停机，不能当成「目录 0 条目」登记（n===0 才是空目录）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); console.log('PASS  ' + name); pass++; }
  catch (e) { console.log('FAIL  ' + name + '\n      ' + String(e.message).split('\n')[0]); fail++; }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'syno-repairpass-'));
const ledger = path.join(dir, 'ledger-test.json').replace(/\\/g, '/');
fs.writeFileSync(ledger, JSON.stringify({
  at: new Date().toISOString(), tag: 't', host: 'test', totSent: 0, folders: {}, res2: {}, subm: {},
  stuckIds: {}, vQueue: [], pendingSamples: [], aud: {}, retry: {}, treeStack: [], vDone: {},
  needDrain: {}, p2: { done: {} }
}));
globalThis.__CFG = { host: 'test', ledger: ledger, app: 'SYNO.Foto.AppInstance', space: 'shared_space', rootFolder: '1' };
await import('./synophotos_lib.mjs?t=' + Date.now());
const H = globalThis.__H, L = globalThis.__LED;

const NAMES = ['pumpX2', 'headAudit', 'persist', 'audit', 'stSettled', 'goto', 'foregroundGate', 'sleep'];
const ORIG = {};
NAMES.forEach((k) => { ORIG[k] = H[k]; });
function restore() { Object.assign(H, ORIG); }

// headOf(id, smBad, n) —— 一份「整目录 HEAD」结果
function headOf(n, smBad, xlBad) {
  smBad = smBad || []; xlBad = xlBad || [];
  return { id: 'x', n: n, total: n, pages: 1, nock: 0, videos: 0, types: {}, smBad: smBad, xlBad: xlBad, other: [], errs: [], ok: n > 0 && smBad.length === 0 && xlBad.length === 0 };
}
// 假引擎：pumps/head[id] 决定该目录两次调用的答复；audit/stSettled 一旦被抓就记下来
function scene(o) {
  o = o || {};
  const calls = { pump: [], head: [], audit: [], settle: [], persist: [], gate: [] };
  L.folders = o.folders || {};
  L.p2 = { done: o.done || {} }; L.retry = o.retry || {}; L.needDrain = o.needDrain || {};
  L.res2 = {}; L.vDone = {}; L.repairStat = {}; L.subm = o.subm || {};
  H.audit = async (id) => { calls.audit.push(String(id)); return { swept: 0, broken: 0, videos: 0 }; };
  H.stSettled = async () => { calls.settle.push(1); return { settled: true, st: { all: 0, bad: 0, loaded: 0, total: 0, folders: 0 } }; };
  H.goto = async () => {};
  H.sleep = async () => {};
  H.foregroundGate = async (x) => { calls.gate.push((x || {}).waitMs); const seq = o.gateSeq; const ok = seq ? (calls.gate.length <= seq) : !o.hidden; return { ok: ok, vis: ok ? 'visible' : 'hidden', waited: 0, polls: 1 }; };
  H.persist = async (tag) => { calls.persist.push(tag); return true; };
  H.pumpX2 = async (id, budgetMs) => {
    const k = String(id);
    calls.pump.push({ id: k, budgetMs: budgetMs });
    const p = (o.pumps || {})[k];
    if (p && p.throw) throw new Error(p.throw);
    return Object.assign({ id: k, sent: 0, batches: 0, quota: 0, blocked: null, done: true, win: 0 }, p || {});
  };
  H.headAudit = async (id) => {
    const k = String(id);
    calls.head.push(k);
    const h = (o.heads || {})[k];
    if (!h) throw new Error('测试没给 ' + k + ' 的 HEAD 结果');
    return typeof h === 'function' ? h(calls.head.filter(x => x === k).length) : h;
  };
  return calls;
}

/* ---------- 0. 入口存在 ---------- */

await test('H.repairPass 必须存在（提交一轮 + HEAD 判定的修复轮）', () => {
  assert.equal(typeof H.repairPass, 'function', 'H.repairPass 未实现');
});

/* ---------- 1. green 才登记 ---------- */

await test('HEAD 四零 ⇒ p2.done=1、销 needDrain、retry 归 0', async () => {
  const c = scene({
    folders: { '7001': { id: '7001', name: '干净目录', total: 10 } },
    needDrain: { '7001': { total: 10, sent: 10, at: 1 } },
    retry: { '7001': 4 },
    heads: { '7001': headOf(10, [], []) },
    pumps: { '7001': { sent: 10 } }
  });
  try {
    const rep = await H.repairPass({ ids: ['7001'], deadline: Date.now() + 400000 });
    assert.equal(rep.green, 1, JSON.stringify(rep));
    assert.equal(L.p2.done['7001'], 1, 'HEAD 全绿却没登记');
    assert.equal(L.needDrain['7001'], undefined, '债没销：' + JSON.stringify(L.needDrain));
    assert.equal(L.retry['7001'], 0, 'retry 没归零');
    assert.deepEqual(c.audit, [], '还去跑 DOM 深度扫：' + JSON.stringify(c.audit));
    assert.deepEqual(c.settle, [], '还去过安定闸门');
    assert.ok(c.persist.length >= 1, '收尾没落盘');
  } finally { restore(); }
});

/* ---------- 2. 仍缺：只推进计数，不打失败 ---------- */

await test('仍缺但数量在降 ⇒ 记 resolved，不写 p2.done、不 strike、欠账保留', async () => {
  const c = scene({
    folders: { '7002': { id: '7002', name: '转换中目录', total: 40 } },
    heads: { '7002': headOf(40, ['a', 'b', 'c', 'd', 'e']) },
    pumps: { '7002': { sent: 40 } }
  });
  L.repairStat['7002'] = { tries: 1, smBad: 8, xlBad: 0, at: new Date().toISOString() };
  try {
    const rep = await H.repairPass({ ids: ['7002'], deadline: Date.now() + 400000 });
    assert.equal(rep.dirty, 1, JSON.stringify(rep));
    assert.equal(rep.resolved, 3, '8→5 应算修好 3 张：' + rep.resolved);
    assert.equal(L.p2.done['7002'], undefined, '还缺就登记完成了（假干净）');
    assert.notEqual(L.p2.done['7002'], 2, '写了「六次仍坏」');
    assert.equal(L.retry['7002'], undefined, '打了 strike：' + JSON.stringify(L.retry));
    assert.equal(L.needDrain['7002'].sent, 40, '欠账没留下：' + JSON.stringify(L.needDrain));
    assert.equal(L.repairStat['7002'].tries, 2, 'tries 没推进：' + JSON.stringify(L.repairStat['7002']));
    assert.equal(L.repairStat['7002'].smBad, 5);
    assert.deepEqual(c.audit, [], '还是跑了深度扫');
  } finally { restore(); }
});

await test('仍缺且一张没少 ⇒ 同样不 strike、不标 2（6867 那种「还在排队」不能判死）', async () => {
  const c = scene({
    folders: { '7003': { id: '7003', name: '排队目录', total: 905 } },
    heads: { '7003': headOf(905, new Array(793).fill('x')) },
    pumps: { '7003': { sent: 0, blocked: 'gp-no-menu' } }
  });
  L.repairStat['7003'] = { tries: 6, smBad: 793, xlBad: 0, at: new Date().toISOString() };
  L.p2.done['7003'] = 2;                        // 旧的「六次仍坏」假死标记
  try {
    const rep = await H.repairPass({ ids: ['7003'], deadline: Date.now() + 400000 });
    assert.equal(rep.dirty, 1, JSON.stringify(rep));
    assert.equal(rep.resolved, 0);
    assert.equal(L.p2.done['7003'], undefined, 'p2.done=2 挡着，以后永远不会再修这个目录');
    assert.equal(L.retry['7003'], undefined, '一张没少就 strike：' + JSON.stringify(L.retry));
    assert.ok(L.needDrain['7003'], '没提交出去也不留欠账，下一格就找不到它了');
  } finally { restore(); }
});

/* ---------- 3. HEAD 测不了 = 停机 ---------- */

await test('headAudit 报错（803/NOT_JSON）⇒ 记 err 并收尾，不许把「测不了」当「已修好」', async () => {
  const c = scene({
    folders: { '7004': { id: '7004', name: '掉登录', total: 10 }, '7005': { id: '7005', name: '后面的', total: 10 } },
    heads: { '7004': { ok: false, err: 'ITEMS_API', code: 803, n: 0, smBad: [], xlBad: [] }, '7005': headOf(10) },
    pumps: { '7004': { sent: 10 }, '7005': { sent: 10 } }
  });
  try {
    const rep = await H.repairPass({ ids: ['7004', '7005'], deadline: Date.now() + 400000 });
    assert.equal(rep.errs.length, 1, JSON.stringify(rep.errs));
    assert.equal(rep.green, 0, '接口报错却判成修好了');
    assert.equal(L.p2.done['7004'], undefined, '测不了却登记完成');
    assert.equal(c.pump.length, 1, '停机后还继续下一个目录：' + JSON.stringify(c.pump));
    assert.ok(rep.left >= 1, '没报剩余目录数：' + rep.left);
  } finally { restore(); }
});

/* ---------- 4. 预算与续跑 ---------- */

await test('本格预算不够一轮（pump+HEAD）⇒ 一个目录都不碰，只报 left', async () => {
  const c = scene({
    folders: { '7006': { id: '7006', name: '大目录', total: 900 } },
    heads: { '7006': headOf(900) }, pumps: { '7006': { sent: 100 } }
  });
  try {
    const rep = await H.repairPass({ ids: ['7006'], deadline: Date.now() + 60000, pumpMs: 150000 });
    assert.equal(rep.seen, 0, JSON.stringify(rep));
    assert.equal(c.pump.length, 0, '时间不够还开跑：会开着脏目录越线');
    assert.equal(rep.left, 1);
    assert.equal(rep.paused, 'budget', JSON.stringify(rep));
  } finally { restore(); }
});

await test('已按 HEAD 登记过（p2.done=1）的目录跳过，不重复提交', async () => {
  const c = scene({
    folders: { '7007': { id: '7007', name: '已修', total: 10 }, '7008': { id: '7008', name: '待修', total: 10 } },
    done: { '7007': 1 },
    heads: { '7008': headOf(10) }, pumps: { '7008': { sent: 10 } }
  });
  try {
    const rep = await H.repairPass({ ids: ['7007', '7008'], deadline: Date.now() + 400000 });
    assert.equal(rep.skipped, 1, JSON.stringify(rep));
    assert.deepEqual(c.pump.map(x => x.id), ['7008'], '重复跑了已登记的目录');
    assert.equal(rep.left, 0, '收尾 left 应为 0：' + rep.left);
  } finally { restore(); }
});

await test('页面不可见 ⇒ 一张都不提交，直接收尾', async () => {
  const c = scene({ hidden: true, folders: { '7009': { id: '7009', name: 'x', total: 10 } }, heads: { '7009': headOf(10) }, pumps: { '7009': { sent: 10 } } });
  try {
    const rep = await H.repairPass({ ids: ['7009'], deadline: Date.now() + 400000 });
    assert.equal(rep.paused, 'tab-hidden', JSON.stringify(rep));
    assert.equal(c.pump.length, 0, '隐藏页面还提交（整批 stalled 白烧配额）');
  } finally { restore(); }
});

await test('一格跑 6 分钟：每个目录前都要重过前台闸，中途被遮挡立即收尾（不再提交下一个）', async () => {
  // gateSeq=2 ⇒ 进门一次 + 第一个目录前一次放行，第二个目录前已被遮挡
  const c = scene({
    gateSeq: 2,
    folders: { '7013': { id: '7013', name: '先跑', total: 10 }, '7014': { id: '7014', name: '被挡', total: 10 } },
    heads: { '7013': headOf(10, ['a']), '7014': headOf(10) },
    pumps: { '7013': { sent: 10 }, '7014': { sent: 10 } }
  });
  try {
    const rep = await H.repairPass({ ids: ['7013', '7014'], deadline: Date.now() + 400000 });
    assert.deepEqual(c.pump.map(x => x.id), ['7013'], '被遮挡后还提交下一个目录：' + JSON.stringify(c.pump));
    assert.equal(rep.paused, 'tab-hidden', JSON.stringify(rep));
    assert.equal(L.p2.done['7014'], undefined, '没跑的目录不该有标记');
    assert.ok(rep.left >= 1, '被遮挡收尾也要报剩余目录数：' + rep.left);
  } finally { restore(); }
});

/* ---------- 5. 空目录口径 ---------- */

await test('HEAD 数到 0 条直属条目 ⇒ 判 empty 并登记（纯容器不该永远挂着）', async () => {
  const c = scene({
    folders: { '7010': { id: '7010', name: '纯容器', total: 12 } },
    heads: { '7010': { ok: false, n: 0, total: 12, pages: 1, nock: 0, smBad: [], xlBad: [], other: [], errs: [] } },
    pumps: { '7010': { sent: 0 } }
  });
  try {
    const rep = await H.repairPass({ ids: ['7010'], deadline: Date.now() + 400000 });
    assert.equal(rep.empty, 1, JSON.stringify(rep));
    assert.equal(L.p2.done['7010'], 1, '整目录 0 条目却没登记');
  } finally { restore(); }
});

await test('HEAD 压根没返回结果（桥断了/探针挂了）⇒ 停机回报，绝不按「空目录」登记', async () => {
  const c = scene({
    folders: { '7011': { id: '7011', name: '测不到', total: 30 }, '7012': { id: '7012', name: '后面的', total: 10 } },
    heads: { '7011': () => null, '7012': headOf(10) },
    pumps: { '7011': { sent: 30 }, '7012': { sent: 10 } }
  });
  try {
    const rep = await H.repairPass({ ids: ['7011', '7012'], deadline: Date.now() + 400000 });
    assert.equal(L.p2.done['7011'], undefined, '测不到却登记完成（假干净）');
    assert.equal(rep.empty, 0, '把「没有结果」当成「0 条目」：' + JSON.stringify(rep));
    assert.equal(c.pump.length, 1, '停机后还继续下一个目录：' + JSON.stringify(c.pump));
    assert.ok(rep.errs.length >= 1, '没留下测不到的证据：' + JSON.stringify(rep.errs));
    assert.ok(rep.left >= 1, '没报剩余目录数：' + rep.left);
  } finally { restore(); }
});

/* ---------- 6. needDrain 护栏：整目录已提交只 HEAD 复验，不空跑 pumpX2 ---------- */
// 背景（2026-11-14 实测 2025 修复队列）：队首压着 6 支「已整目录提交、只等转换」的 needDrain
// 目录（6052/6433/4334/4438/4685/4324，subm 覆盖 total）。旧 repairPass 只跳 p2.done===1、不跳
// needDrain，每格对它们先空跑一遍 pumpX2（窗口里已无 broken 卡片，选不到东西，白烧导航+选择预算），
// 迟迟推进不到后面 120 支从没提交的目录（7.15/7.19/7.20-赵和平 tries:0 一直排着）。
// 判据用跨轮累计、随台账落盘的 L.subm[id]（已提交条目 id 表）：subm 数 >= needDrain.total（HEAD 直属
// 条目数）才算「整目录已提交」⇒ 只 HEAD 复验；部分提交（subm < total）仍照常 pump，绝不漏修。

await test('整目录已提交的 needDrain 目录（subm 覆盖 total）⇒ 只 HEAD 复验，不再 pumpX2', async () => {
  const sub = {}; for (let i = 0; i < 22; i++) sub['it' + i] = 1;
  const c = scene({
    folders: { '7020': { id: '7020', name: '已提交等转换', total: 22 } },
    needDrain: { '7020': { total: 22, sent: 22, at: 1, why: 'repair-dirty' } },
    subm: { '7020': sub },
    heads: { '7020': headOf(22, ['a', 'b', 'c']) },   // 还在转换，仍缺 3
    pumps: { '7020': { sent: 0 } }
  });
  try {
    const rep = await H.repairPass({ ids: ['7020'], deadline: Date.now() + 400000 });
    assert.deepEqual(c.pump.map(x => x.id), [], '整目录已提交还空跑 pumpX2（白烧导航+选择预算）：' + JSON.stringify(c.pump));
    assert.deepEqual(c.head, ['7020'], '没做 HEAD 复验');
    assert.equal(rep.headOnly, 1, '没报 headOnly 计数：' + JSON.stringify(rep));
    assert.equal(L.p2.done['7020'], undefined, '仍缺却登记完成');
    assert.ok(L.needDrain['7020'], '仍缺要留着欠账等转换');
    assert.equal(L.retry['7020'], undefined, '打了 strike');
  } finally { restore(); }
});

await test('整目录已提交的 needDrain 目录转换完成（HEAD 四零）⇒ 标 done 销债，全程不 pump', async () => {
  const sub = {}; for (let i = 0; i < 22; i++) sub['it' + i] = 1;
  const c = scene({
    folders: { '7021': { id: '7021', name: '转好了', total: 22 } },
    needDrain: { '7021': { total: 22, sent: 22, at: 1, why: 'repair-dirty' } },
    subm: { '7021': sub },
    heads: { '7021': headOf(22, [], []) },
    pumps: { '7021': { sent: 0 } }
  });
  try {
    const rep = await H.repairPass({ ids: ['7021'], deadline: Date.now() + 400000 });
    assert.equal(rep.green, 1, JSON.stringify(rep));
    assert.equal(L.p2.done['7021'], 1, '转好了却没登记');
    assert.equal(L.needDrain['7021'], undefined, '债没销');
    assert.deepEqual(c.pump.map(x => x.id), [], '转好的目录还去 pump');
  } finally { restore(); }
});

await test('部分提交的 needDrain 目录（subm < total）⇒ 仍照常 pumpX2 补提交，绝不漏修', async () => {
  const sub = {}; for (let i = 0; i < 10; i++) sub['it' + i] = 1;   // 只提交了 10/40
  const c = scene({
    folders: { '7022': { id: '7022', name: '大目录部分提交', total: 40 } },
    needDrain: { '7022': { total: 40, sent: 10, at: 1, why: 'repair-dirty' } },
    subm: { '7022': sub },
    heads: { '7022': headOf(40, new Array(30).fill('x')) },
    pumps: { '7022': { sent: 15 } }
  });
  try {
    const rep = await H.repairPass({ ids: ['7022'], deadline: Date.now() + 400000 });
    assert.deepEqual(c.pump.map(x => x.id), ['7022'], '部分提交却不补 pump ⇒ 剩下的永远漏修：' + JSON.stringify(c.pump));
    assert.equal(rep.headOnly, 0, '部分提交被误判成 headOnly');
    assert.equal(rep.sent, 15, '补提交的量没记');
  } finally { restore(); }
});

await test('从没提交的目录（无 needDrain）⇒ 照常 pumpX2，不受护栏影响', async () => {
  const c = scene({
    folders: { '7023': { id: '7023', name: '从未提交', total: 19 } },
    heads: { '7023': headOf(19, new Array(19).fill('x')) },
    pumps: { '7023': { sent: 19 } }
  });
  try {
    const rep = await H.repairPass({ ids: ['7023'], deadline: Date.now() + 400000 });
    assert.deepEqual(c.pump.map(x => x.id), ['7023'], '从未提交的目录必须 pump');
    assert.equal(rep.headOnly, 0);
    assert.equal(rep.sent, 19);
  } finally { restore(); }
});

await test('needDrain 在但 subm 不够数（旧台账/撤销补的债）⇒ 仍 pump，不跳过', async () => {
  const c = scene({
    folders: { '7024': { id: '7024', name: '有债无提交记录', total: 20 } },
    needDrain: { '7024': { total: 20, sent: 20, at: 1, why: 'revoke' } },
    subm: {},   // subm 没记录
    heads: { '7024': headOf(20, new Array(20).fill('x')) },
    pumps: { '7024': { sent: 20 } }
  });
  try {
    const rep = await H.repairPass({ ids: ['7024'], deadline: Date.now() + 400000 });
    assert.deepEqual(c.pump.map(x => x.id), ['7024'], 'subm 不够数却跳过 pump ⇒ 漏修');
    assert.equal(rep.headOnly, 0);
  } finally { restore(); }
});

/* ---------- 7. headOnly 不受 pumpMs 预算闸（2026-11-14 修复）---------- */
// 缺陷：预算闸 `if (room < pumpMs) return finish('budget')` 跑在 headOnly 判定之前，
// 于是「整目录已提交、只该做廉价 HEAD 复验」的目录照样被 pumpMs 闸拦下。短 deadline 纯 HEAD
// 复验/登记（如 deadline+60s，room=15s<pumpMs）会 paused:'budget'/seen:0，一张 HEAD 都没跑，
// 抵消护栏省预算的初衷（实测 B 登记格被迫改用 deadline+200s 才成功）。
// 修法：headOnly 判定移到闸前；headOnly 不 pump，只需 HEAD 预留排得下（room>=0）即放行。

await test('headOnly 目录在紧预算下（room<pumpMs 但 room>=0）仍只 HEAD 复验/登记，不被 pumpMs 预算闸误停', async () => {
  const sub = {}; for (let i = 0; i < 22; i++) sub['it' + i] = 1;
  const c = scene({
    folders: { '7025': { id: '7025', name: '已提交转好了', total: 22 } },
    needDrain: { '7025': { total: 22, sent: 22, at: 1, why: 'repair-dirty' } },
    subm: { '7025': sub },
    heads: { '7025': headOf(22, [], []) },
    pumps: { '7025': { sent: 0 } }
  });
  try {
    // deadline 60s、headReserve 默认 45s ⇒ room=15s：够 HEAD，但 < pumpMs(150s)。
    const rep = await H.repairPass({ ids: ['7025'], deadline: Date.now() + 60000, pumpMs: 150000 });
    assert.notEqual(rep.paused, 'budget', 'headOnly 被 pumpMs 预算闸误停：' + JSON.stringify(rep));
    assert.equal(rep.seen, 1, 'headOnly 没跑 HEAD：' + JSON.stringify(rep));
    assert.equal(rep.headOnly, 1, JSON.stringify(rep));
    assert.equal(rep.green, 1, '转好了却没登记：' + JSON.stringify(rep));
    assert.deepEqual(c.pump.map(x => x.id), [], 'headOnly 还去 pump');
    assert.deepEqual(c.head, ['7025'], '没做 HEAD 复验');
    assert.equal(L.p2.done['7025'], 1, 'HEAD 四零却没标 done');
    assert.equal(L.needDrain['7025'], undefined, '债没销');
  } finally { restore(); }
});

await test('headOnly 目录连 HEAD 预留都排不下（room<0）⇒ 仍 budget 收尾，不越线', async () => {
  const sub = {}; for (let i = 0; i < 22; i++) sub['it' + i] = 1;
  const c = scene({
    folders: { '7026': { id: '7026', name: '已提交但没时间 HEAD', total: 22 } },
    needDrain: { '7026': { total: 22, sent: 22, at: 1, why: 'repair-dirty' } },
    subm: { '7026': sub },
    heads: { '7026': headOf(22, [], []) },
    pumps: { '7026': { sent: 0 } }
  });
  try {
    // deadline 30s < headReserve 45s ⇒ room=-15s：连 HEAD 都排不下，必须 budget 收尾。
    const rep = await H.repairPass({ ids: ['7026'], deadline: Date.now() + 30000, pumpMs: 150000 });
    assert.equal(rep.paused, 'budget', 'room<0 还开跑：' + JSON.stringify(rep));
    assert.equal(rep.seen, 0, JSON.stringify(rep));
    assert.deepEqual(c.head, [], '没时间还跑 HEAD');
    assert.equal(L.p2.done['7026'], undefined, '没 HEAD 却标 done');
  } finally { restore(); }
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
