// 「覆盖不足绝不报 clean/done」—— pumpX2 窗口覆盖闸回归。
// 现场取证（2026-11-14，目录 6867/6291/6854，repairPass 连续 5 轮零推进）：
//   905 项目录 6867，HEAD 实测缺 497。pumpX2 进去首窗只渲染 100 张、bad=0（尾部 805 张根本没加载），
//   pageDown 推不动（虚拟列表 scrollHeight 卡死 1508），旧代码在
//   `key(p2)===key(ps) && badOf(p2)===0` 分支直接 break 且 blocked=null ⇒
//   rec({done:!blocked=true, clean:true, windowsSeen:1, win:100})。
//   于是「只看了 100/905、一张没提交」被报成「干净、完成」，repairPass 每轮 sent:0 零推进。
// 判据：第一窗就推不动且 tot>win ⇒ 尾部没看到，必须 blocked:'stuck-window'、done:false。
//   只有「整目录就在这一窗里」(tot<=win) 或「跨窗去重已扫满页项数」(seen>=tot) 才允许干净收工
//   （2026-11-20 起；旧判据「翻过多窗」(w>1) 已删，见 test_mount_cap.mjs / dom-notes 陷阱 39）。
import assert from 'node:assert/strict';

await import('./synophotos_lib.mjs?t=' + Date.now());
const H = globalThis.__H, L = globalThis.__LED;

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); console.log('PASS  ' + name); pass++; }
  catch (e) { console.log('FAIL  ' + name + '\n      ' + String(e.message).split('\n')[0]); fail++; }
}

const NAMES = ['G', 'PW', 'sleep', 'goto', 'snap', 'parse', 'sizeSmall', 'sizeMedium', 'pageDown', 'waitRender',
  'clearSel', 'dialogGate', 'selSpan3', 'selTap', 'selFill', 'checkedIdx', 'selCount2', 'genPreview2', 'unstickList'];
const ORIG = {};
NAMES.forEach((k) => { ORIG[k] = H[k]; });
function restore() { Object.assign(H, ORIG); }

// 假页面：每页 win 张全干净（loaded、bad=0）。pages>1 时 pageDown 翻到下一页；
// 翻到最后一页后再 pageDown 返回同一页（key 相同 ⇒ 推不动）。stuckFirst=true 时第一页就推不动。
function coverScene({ tot, win, pages = 1, stuckFirst = false }) {
  const mk = (p) => Array.from({ length: win }, (_, i) => 'p' + p + '_' + i);
  const pageIds = Array.from({ length: pages }, (_, p) => mk(p));
  let page = 0;
  L.folders = { '9100': { id: '9100', name: '大目录', total: tot } };
  L.res2 = {}; L.vDone = {}; L.subm = {}; L.stuckIds = {}; L.tr = []; L.totSent = 0; L.pendingSamples = [];
  H.G = (fn) => fn();
  H.sleep = async () => {};
  H.goto = async () => {};
  H.snap = async () => 'snap';
  H.parse = () => pageIds[Math.min(page, pageIds.length - 1)].map((id) => ({ id, broken: false, checked: false, loaded: true }));
  H.sizeSmall = async () => {};
  H.sizeMedium = async () => {};   // 大目录改调 medium（small 会钉死虚拟列表）；本套只验覆盖闸，尺寸当无操作
  H.waitRender = async () => ({ ok: true, st: { all: win, bad: 0, loaded: win, folders: 0 } });
  H.pageDown = async () => { if (!stuckFirst || page > 0) page = Math.min(page + 1, pageIds.length - 1); };
  H.clearSel = async () => {};
  H.dialogGate = async () => ({ ok: true, kind: 'none', texts: [] });
  H.selSpan3 = async () => 0;
  H.selTap = async () => false;
  H.selFill = async (c) => 0;
  H.checkedIdx = async () => [];
  H.selCount2 = async () => 0;
  H.genPreview2 = async () => ({ ok: true, via: 'toolbar', dialog: false });
  H.unstickList = async () => ({ ok: false, grew: false });   // 本套只验覆盖闸：重建救不回时仍须 stuck-window
  return { getPage: () => page };
}

/* ---------- 1. 缺陷复现：首窗干净 + 推不动 + 覆盖不足 ⇒ 不许报 clean/done ---------- */

await test('pumpX2：905 项目录首窗只 100 张全干净、pageDown 推不动 ⇒ 必须 stuck-window/done:false（旧代码假 clean/done）', async () => {
  coverScene({ tot: 905, win: 100, pages: 1, stuckFirst: true });
  try {
    const r = await H.pumpX2('9100', 120000);
    assert.equal(r.windowsSeen, 1, '只看了第一窗：' + JSON.stringify(r));
    assert.equal(r.sent, 0, JSON.stringify(r));
    assert.notEqual(r.done, true, '只覆盖 100/905、一张没提交却报 done（假干净）：' + JSON.stringify(r));
    assert.equal(r.blocked, 'stuck-window', '覆盖不足没如实记 stuck-window：' + JSON.stringify(r));
    assert.ok(!(r.clean && r.done), 'clean+done 同时成立 = 假完成：' + JSON.stringify(r));
  } finally { restore(); }
});

/* ---------- 2. 不许误伤：翻过多窗扫到尾部、整目录干净 ⇒ 仍判 done ---------- */

await test('pumpX2：200 项目录翻两窗扫完、全干净、尾部推不动 ⇒ 合法 done（seen>=tot 已覆盖）', async () => {
  coverScene({ tot: 200, win: 100, pages: 2 });
  try {
    const r = await H.pumpX2('9100', 120000);
    assert.ok(r.windowsSeen >= 2, '没翻到第二窗：' + JSON.stringify(r));
    assert.equal(r.sent, 0, JSON.stringify(r));
    assert.equal(r.done, true, '扫完整目录却误判 stuck-window：' + JSON.stringify(r));
    assert.equal(r.blocked, null, JSON.stringify(r));
  } finally { restore(); }
});

/* ---------- 3. 不许误伤：整目录就在首窗里（tot<=win）⇒ 合法 done ---------- */

await test('pumpX2：50 项目录首窗 100 张装得下、全干净 ⇒ 合法 done（tot<=win 早退）', async () => {
  coverScene({ tot: 50, win: 100, pages: 1, stuckFirst: true });
  try {
    const r = await H.pumpX2('9100', 120000);
    assert.equal(r.sent, 0, JSON.stringify(r));
    assert.equal(r.done, true, '整目录装得下却误判：' + JSON.stringify(r));
    assert.equal(r.clean, true, JSON.stringify(r));
  } finally { restore(); }
});

console.log(`\npump_coverage: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);