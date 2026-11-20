// 「列表一次只装 100 条」—— 装载上限 + 降序换窗，与预览尺寸无关。
// 现场取证（2026-11-20，目录 27242 / 109 项，只读复现，零提交）：
//   页面自己报「109 个项目」，但列表只装载最前面 100 条：medium 下 sh 钉死 2456、scrollTop 写到 1673 被夹回；
//   small 下 sh 1438、夹在 655 —— **两种尺寸都只装 100 条**（27235 / 28507 同形状）。
//   ⇒ 旧归因「pumpX2 只在 total>120 时抬 medium，所以 82–120 项的目录被钉死」**不成立**：
//     台账 19 支 window-cap 目录里 10 支 total>120（入口尺寸闸本来就为它们抬了 medium），照样卡在 100 条；
//     强制 medium 的第 12、13 格 sent 202 / 0，turnaround 也不是尺寸带来的。
//   真正管用的杠杆是**排序方向**：升序装最旧 100 条（id 473964–474063，缺的 9 条不在内），
//   降序装最新 100 条（id 473973–474072，缺的 9 条全在内）⇒ 一轮就提交完。
//   离线对账吻合：19 支 window-cap 里 11 支「从未提交过的条目数」正好 = 条目总数 − 100，且都是 id 最大的那一截。
// 引擎里两处让这招用不上（本套钉的就是它们）：
//   ① synophotos_lib.mjs:1450 —— 窗口推不动且**当前窗口没有坏图**时直接 break，
//      判据只有 `tot <= ps.length || w > 1`，不查跨窗去重覆盖 ⇒ 前 100 条转好之后每轮都从这里收工，
//      切尺寸 / 换排序两条解钉路一次都不走 ⇒ 永远 window-cap、零提交。
//      用 27242 实测滚动序列（st 0→703→1406→1673 夹住）走一遍，得到的正是台账那组数：
//      windowsSeen 4 / win 73 / swept 100 / sent 0。
//   ② synophotos_lib.mjs:245 —— unstickList 的成功判据是「sh 或 n 有没有变大」。
//      降序只是把同样 100 条换成另一头，两者都不变 ⇒ ok:false，:1468 于是丢弃这次其实有用的换序。
//      实测返回 clicked:'clicked' 但 ok:false / grew:false，而装载 id 区间确实换了。
// 判据：装载上限造成的覆盖不足必须走解钉（切 medium / 换排序），换序成功要按**窗口身份**认，
//   真扫完 / 一屏装得下 / 差数能被子目录解释掉的目录口径不变，解钉失败仍如实 stuck-window。
import assert from 'node:assert/strict';

await import('./synophotos_lib.mjs?t=' + Date.now());
const H = globalThis.__H, L = globalThis.__LED;

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); console.log('PASS  ' + name); pass++; }
  catch (e) { console.log('FAIL  ' + name + '\n      ' + String(e.message).split('\n')[0]); fail++; }
}

const NAMES = ['G', 'PW', 'sleep', 'goto', 'snap', 'parse', 'sizeSmall', 'sizeMedium', 'pageDown', 'waitRender',
  'clearSel', 'dialogGate', 'selBrokenIds', 'selSpan3', 'selTap', 'selFill', 'checkedIdx', 'selCount2',
  'genPreview2', 'unstickList', 'listProbe', 'st', 'drain'];
const ORIG = {};
NAMES.forEach((k) => { ORIG[k] = H[k]; });
function restore() { Object.assign(H, ORIG); }

// 假页面：tot 条条目，但列表**一次只装 cap 条**（实测 100，与预览尺寸无关）。
// 装哪 cap 条由排序决定：asc = 最旧 cap 条，desc = 最新 cap 条。
// 视口只画 win 张，pageDown 在已装载的那 cap 条里推进 step 张、到底夹住（实测 st 1673 后不再动）。
// 坏图 = id 最大的 badN 条（升序永远装不到的那一截）。
function mountScene(o) {
  const tot = o.tot == null ? 109 : o.tot;
  const win = o.win == null ? 73 : o.win;
  const step = o.step == null ? 27 : o.step;
  const badN = o.badN == null ? 9 : o.badN;
  const folders = o.folders || 0;
  const descWorks = o.descWorks !== false;      // 降序能不能把装载窗口换成另一头
  const ascWorks = o.ascWorks !== false;        // 升序能不能换回来（页面已是降序时唯一的杠杆）
  const dirReadable = o.dirReadable !== false;  // 排序菜单读不读得出当前方向
  const badAt = o.badAt || 'tail';              // 坏图在哪一头：tail=id 最大（升序装不到）、head=id 最小（降序装不到）
  const sizeLev = !!o.sizeLev;                  // 切 medium 能不能抬高装载上限（陷阱 34 的真情形）
  let cap = o.cap == null ? 100 : o.cap;
  const ids = Array.from({ length: tot }, (_, i) => String(473964 + i));
  const bad = new Set(badAt === 'head' ? ids.slice(0, badN) : ids.slice(Math.max(0, tot - badN)));
  const submitted = {};
  // 排序方向**跨 reload 保留**：H.goto 之后页面可能本来就是降序（2026-11-20 实测 first=474072）。
  let phase = o.startPhase === 'desc' ? 'desc' : 'asc', off = 0;
  const calls = { small: 0, medium: 0, openSort: 0, clickDesc: 0, clickAsc: 0, readDir: 0, st: 0, unstick: 0 };
  const mounted = () => (phase === 'asc' ? ids.slice(0, cap) : ids.slice(Math.max(0, tot - cap)));
  const view = () => { const m = mounted(); return m.slice(off, off + win); };
  const maxOff = () => Math.max(0, mounted().length - win);

  L.folders = { '27242': { id: '27242', name: '现场目录', total: tot } };
  L.res2 = {}; L.vDone = {}; L.subm = {}; L.stuckIds = {}; L.tr = []; L.totSent = 0;
  L.pendingSamples = []; L.aud = {}; L.needDrain = {};
  H.G = (fn) => fn();
  H.sleep = async () => {};
  H.goto = async () => {};
  H.snap = async () => 'snap';
  H.parse = () => view().map((id) => {
    const isBad = bad.has(id) && !submitted[id];
    return { id, broken: isBad, checked: false, loaded: !isBad };
  });
  H.sizeSmall = async () => { calls.small++; };
  H.sizeMedium = async () => { calls.medium++; if (sizeLev) cap = tot; };
  H.pageDown = async () => { off = Math.min(off + step, maxOff()); };
  // 探针回报**窗口身份**（首尾卡片 id）：降序换窗时 n/sh 一模一样，只有 id 区间变了。
  H.listProbe = async () => {
    const v = view(), m = mounted();
    return { n: v.length, sh: Math.round(m.length * 24.56), st: Math.round(off * 26),
      first: v.length ? v[0] : null, last: v.length ? v[v.length - 1] : null };
  };
  H.st = async () => { calls.st++; const v = view(); return { all: v.length, bad: 0, loaded: v.length, folders, total: tot }; };
  H.waitRender = async () => ({ ok: true, st: { all: win, bad: 0, loaded: win, folders: 0 } });
  H.clearSel = async () => {};
  H.dialogGate = async () => ({ ok: true, kind: 'none', texts: [] });
  H.selBrokenIds = async (candIds) => ({ n: (candIds || []).length });
  H.selSpan3 = async (f0, last) => last - f0 + 1;
  H.selTap = async () => true;
  H.selFill = async (c) => c.length;
  H.checkedIdx = async (cand) => cand.slice();
  H.selCount2 = async () => 0;
  H.genPreview2 = async (gps) => {
    (gps || []).forEach((p) => { if (p && p.broken && p.id) submitted[p.id] = 1; });
    return { ok: true, via: 'toolbar', dialog: false };
  };
  H.drain = async () => ({ reason: 'converted', loaded: win, all: win, bad: 0, waited: 0 });
  // unstickList 的**判定逻辑保持真实**（probe/grew/changed/ok 都是库里的代码），
  // 只把两次点击与 sleep 换成假的：本套要钉的正是「换窗成功怎么认」，不是点击本身。
  const realUnstick = ORIG.unstickList;
  H.unstickList = (opts) => {
    calls.unstick++;
    return realUnstick(Object.assign({
      openSort: async () => { calls.openSort++; return true; },
      readDir: async () => { calls.readDir++; return dirReadable ? phase : null; },
      // 点**已经是当前方向**的那一项是空操作（实测：已降序再点降序，窗口一动不动）
      clickDesc: async () => { calls.clickDesc++; if (descWorks && phase !== 'desc') { phase = 'desc'; off = 0; } return 'clicked'; },
      clickAsc: async () => { calls.clickAsc++; if (ascWorks && phase !== 'asc') { phase = 'asc'; off = 0; } return 'clicked'; },
      sleep: async () => {}
    }, opts || {}));
  };
  return { calls, submitted, getPhase: () => phase, ids };
}

/* ---------- 1. 现场形状：前 100 条转好之后，不许从「窗口干净」直接收工 ---------- */

await test('pumpX2：109 项只装 100（升序装最旧 100 全干净、翻页夹住）⇒ 不许 clean/done，必须去试解钉', async () => {
  const sc = mountScene({ tot: 109, cap: 100, win: 73, step: 27, badN: 9, descWorks: false });
  try {
    const r = await H.pumpX2('27242', 600000);
    assert.equal(r.swept, 100, '跨窗去重应只看到装载的 100 条：' + JSON.stringify(r));
    assert.ok(!(r.clean && r.done), '只覆盖 100/109 却 clean+done（台账里那组假干净）：' + JSON.stringify(r));
    assert.ok(r.blocked, '覆盖不足却没记 blocked：' + JSON.stringify(r));
    assert.equal(r.sent, 0, '缺的 9 条根本没进过窗口，不该有提交：' + r.sent);
    assert.ok(sc.calls.medium >= 1 || sc.calls.unstick >= 1,
      '窗口干净就收工，两条解钉路一次都没走：' + JSON.stringify(sc.calls));
  } finally { restore(); }
});

await test('pumpX2：同形状但视口一屏装下 100（第一窗就推不动）⇒ 同样不许 clean/done', async () => {
  const sc = mountScene({ tot: 109, cap: 100, win: 100, step: 27, badN: 9, descWorks: false });
  try {
    const r = await H.pumpX2('27242', 600000);
    assert.equal(r.swept, 100, JSON.stringify(r));
    assert.ok(!(r.clean && r.done), 'w=1 也不许假干净：' + JSON.stringify(r));
    assert.equal(r.blocked, 'stuck-window', '解钉都失败仍要如实 stuck-window：' + JSON.stringify(r));
    assert.notEqual(r.done, true, JSON.stringify(r));
  } finally { restore(); }
});

/* ---------- 2. 降序换窗：n/sh 不变、只有装载的 id 区间变了，必须认成功并提交尾部 ---------- */

await test('pumpX2：降序把装载窗口换成最新 100 条（高度/卡片数不变）⇒ 必须提交尾部 9 条（现场 27242）', async () => {
  const sc = mountScene({ tot: 109, cap: 100, win: 73, step: 27, badN: 9, descWorks: true });
  try {
    const r = await H.pumpX2('27242', 600000);
    assert.ok(sc.calls.clickDesc >= 1, '根本没去点降序：' + JSON.stringify(sc.calls));
    assert.ok(r.sent >= 9, '降序把缺的 9 条拉进窗口却一张没提交：' + JSON.stringify({ sent: r.sent, blocked: r.blocked, swept: r.swept }));
    assert.equal(r.blocked, null, '换窗成功仍记 blocked：' + JSON.stringify(r));
    assert.equal(r.done, true, JSON.stringify(r));
    assert.ok(r.swept >= 109, 'asc+desc 去重后应看满 109 条：' + r.swept);
    sc.ids.slice(100).forEach((id) => assert.ok(sc.submitted[id], '尾部 ' + id + ' 没提交'));
  } finally { restore(); }
});

await test('pumpX2：切 medium 真能抬高装载上限时（陷阱 34 的真情形）⇒ 仍靠 medium+翻页扫到尾部，不许只认降序', async () => {
  const sc = mountScene({ tot: 109, cap: 100, win: 73, step: 27, badN: 9, descWorks: false, sizeLev: true });
  try {
    const r = await H.pumpX2('27242', 600000);
    assert.ok(sc.calls.medium >= 1, '没试切 medium：' + JSON.stringify(sc.calls));
    assert.ok(r.sent >= 9, 'medium 解钉后尾部 9 张没提交：' + JSON.stringify({ sent: r.sent, blocked: r.blocked }));
    assert.equal(r.blocked, null, JSON.stringify(r));
    assert.equal(r.done, true, JSON.stringify(r));
  } finally { restore(); }
});

/* ---------- 3. 不许误伤：真扫完 / 一屏装得下 / 混合容器口径不变 ---------- */

await test('pumpX2：100 项一屏装得下且全干净 ⇒ 仍 1 窗 clean/done，一次解钉都不许多花', async () => {
  const sc = mountScene({ tot: 100, cap: 100, win: 100, step: 27, badN: 0 });
  try {
    const r = await H.pumpX2('27242', 120000);
    assert.equal(r.windowsSeen, 1, JSON.stringify(r));
    assert.equal(r.clean, true, JSON.stringify(r));
    assert.equal(r.done, true, JSON.stringify(r));
    assert.equal(r.blocked, null, JSON.stringify(r));
    assert.equal(sc.calls.medium, 0, '一屏装得下却去切尺寸：' + JSON.stringify(sc.calls));
    assert.equal(sc.calls.unstick, 0, '一屏装得下却去换排序：' + JSON.stringify(sc.calls));
    assert.equal(sc.calls.st, 0, '干净路径不许多花 H.st 往返：' + sc.calls.st);
  } finally { restore(); }
});

await test('pumpX2：混合容器（109 项里 9 支是子目录卡片、100 张照片全干净）⇒ 差数被子目录解释掉，不许假拦', async () => {
  const sc = mountScene({ tot: 109, cap: 100, win: 100, step: 27, badN: 0, folders: 9, descWorks: false });
  try {
    const r = await H.pumpX2('27242', 120000);
    assert.equal(r.swept, 100, JSON.stringify(r));
    assert.equal(r.blocked, null, '差数 9 <= 子目录 9，应算覆盖：' + JSON.stringify(r));
    assert.equal(r.clean, true, JSON.stringify(r));
    assert.equal(r.done, true, JSON.stringify(r));
    assert.ok(sc.calls.st <= 1, 'H.st 只准在失败路径上花一次（缓存复用）：' + sc.calls.st);
  } finally { restore(); }
});

/* ---------- 4. 方向感知：页面已是降序时，解钉必须切回升序（2026-11-20 现场局限） ----------
 * 排序方向跨 reload 保留：H.goto 之后页面可能本来就是降序（实测 listProbe.first=474072）。
 * 这时固定点「降序」是空操作 ⇒ unstick {ok:false,grew:false,changed:false} ⇒ stuck-window / swept 100 / sent 0，
 * 而缺的那一截（id 最小的那批）只在**升序**窗口里。 */

await test('pumpX2：进目录时已是降序、缺的 9 条只在升序窗口 ⇒ 必须切回升序并提交，不许再点降序', async () => {
  const sc = mountScene({ tot: 109, cap: 100, win: 73, step: 27, badN: 9, badAt: 'head', startPhase: 'desc' });
  try {
    const r = await H.pumpX2('27242', 600000);
    assert.ok(sc.calls.clickAsc >= 1, '已降序却没去点升序（解钉只会点降序 ⇒ 空操作）：' + JSON.stringify(sc.calls));
    assert.equal(sc.calls.clickDesc, 0, '对着已经是降序的页面又点了降序：' + JSON.stringify(sc.calls));
    assert.ok(r.sent >= 9, '升序把缺的 9 条拉进窗口却一张没提交：' + JSON.stringify({ sent: r.sent, blocked: r.blocked, swept: r.swept }));
    assert.equal(r.blocked, null, '换窗成功仍记 blocked：' + JSON.stringify(r));
    assert.equal(r.done, true, JSON.stringify(r));
    assert.ok(r.swept >= 109, 'desc+asc 去重后应看满 109 条：' + r.swept);
    sc.ids.slice(0, 9).forEach((id) => assert.ok(sc.submitted[id], '头部 ' + id + ' 没提交'));
  } finally { restore(); }
});

await test('pumpX2：已是降序且方向读不出来 ⇒ 退回点降序（空操作），仍如实 stuck-window，不许假干净', async () => {
  const sc = mountScene({ tot: 109, cap: 100, win: 100, step: 27, badN: 9, badAt: 'head', startPhase: 'desc', dirReadable: false });
  try {
    const r = await H.pumpX2('27242', 600000);
    assert.ok(sc.calls.readDir >= 1, '根本没去读当前方向：' + JSON.stringify(sc.calls));
    assert.equal(r.sent, 0, JSON.stringify(r));
    assert.equal(r.blocked, 'stuck-window', '读不到方向又没换窗，必须如实 stuck-window：' + JSON.stringify(r));
    assert.notEqual(r.done, true, JSON.stringify(r));
  } finally { restore(); }
});

await test('pumpX2：已是降序、点了升序但窗口没换（ascWorks:false）⇒ ok 仍按证据判，不许「点过了就算成功」', async () => {
  const sc = mountScene({ tot: 109, cap: 100, win: 100, step: 27, badN: 9, badAt: 'head', startPhase: 'desc', ascWorks: false });
  try {
    const r = await H.pumpX2('27242', 600000);
    assert.ok(sc.calls.clickAsc >= 1, '没去点升序：' + JSON.stringify(sc.calls));
    assert.equal(r.sent, 0, JSON.stringify(r));
    assert.equal(r.blocked, 'stuck-window', '点了但窗口没换却报成功：' + JSON.stringify(r));
    assert.notEqual(r.done, true, JSON.stringify(r));
  } finally { restore(); }
});

console.log(`\nmount_cap: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);