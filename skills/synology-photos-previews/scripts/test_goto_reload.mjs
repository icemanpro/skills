// 「进目录必须整页重载 + 关掉开着的菜单」—— 导航可靠性回归（H.goto）。
// 现场取证（2026-11-14，目录 6867/6291/6854，repairPass 连续零推进的根因）：
//   H.goto 走 hash 路由（tab.goto(base#/folder/id)），不重载文档。SPA 目录视图已挂载时，
//   hash 导航复用旧视图 ⇒ 虚拟列表只 fetch 首 100 张、list-root 高度卡死 1508px、scrollHeight 不增长，
//   pageDown/scrollTop/wheel/scrollIntoView 全都加载不出尾部（905 项目录的 497 张缺失全在尾部）。
//   更隐蔽：开着的工具条菜单（排序/账户/添加）会让列表暂停初始化 —— 6291 排序菜单开着时连 reload 都卡死，
//   Escape 关掉菜单后再 reload 才正常（n=143→198→231，bad 43→87→150→188 逐窗暴露）。
//   对照：整页 reload 后 6867/6854 列表正常分页、尾部坏图可达。
// 所以 H.goto 必须：① 导航到目标目录；② 先 Escape 关掉开着的菜单/弹窗；③ 整页 reload 重新初始化视图。
import assert from 'node:assert/strict';

await import('./synophotos_lib.mjs?t=' + Date.now());
const H = globalThis.__H;

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); console.log('PASS  ' + name); pass++; }
  catch (e) { console.log('FAIL  ' + name + '\n      ' + String(e.message).split('\n')[0]); fail++; }
}

const ORIG = { G: H.G, PW: H.PW, nav: H.nav, sleep: H.sleep, goto: H.goto };
const origTab = globalThis.__tab;
function restore() { Object.assign(H, ORIG); globalThis.__tab = origTab; }

function navScene() {
  const seq = [];
  H.nav = async (id) => { seq.push('nav:' + id); };
  H.sleep = async () => {};
  H.G = (fn) => fn();
  H.PW = () => ({ locator: (sel) => ({ press: async (k) => { seq.push('press:' + sel + ':' + k); } }) });
  globalThis.__tab = { reload: async () => { seq.push('reload'); } };
  return seq;
}

await test('H.goto：导航到目标目录后必须整页 reload（hash 导航会把虚拟列表卡在首 100 张）', async () => {
  const seq = navScene();
  try {
    await H.goto('6867');
    assert.ok(seq.includes('nav:6867'), '没导航到目标目录：' + JSON.stringify(seq));
    assert.ok(seq.includes('reload'), '没整页重载 ⇒ 复用旧 SPA 视图、尾部加载不出来：' + JSON.stringify(seq));
  } finally { restore(); }
});

await test('H.goto：reload 之前先 Escape 关掉开着的菜单/弹窗（开着的排序菜单会让列表暂停初始化）', async () => {
  const seq = navScene();
  try {
    await H.goto('6291');
    const ri = seq.indexOf('reload');
    assert.ok(ri >= 0, '没 reload：' + JSON.stringify(seq));
    const escBefore = seq.slice(0, ri).filter((x) => x.startsWith('press:') && x.endsWith(':Escape')).length;
    assert.ok(escBefore >= 1, 'reload 前没 Escape 关菜单（6291 排序菜单开着时 reload 仍卡死）：' + JSON.stringify(seq));
  } finally { restore(); }
});

await test('H.goto：reload 之后复关一次 Escape 并留足渲染等待（重载后页面要重新挂瓦片）', async () => {
  const seq = navScene();
  let sleeps = 0;
  H.sleep = async (ms) => { sleeps += (ms || 0); };
  try {
    await H.goto('6854');
    const ri = seq.indexOf('reload');
    const escAfter = seq.slice(ri + 1).filter((x) => x.endsWith(':Escape')).length;
    assert.ok(escAfter >= 1, 'reload 后没复关 Escape：' + JSON.stringify(seq));
    assert.ok(sleeps >= 3000, 'reload 后渲染等待不足（瓦片还没挂就判读）：' + sleeps);
  } finally { restore(); }
});

console.log(`\ngoto_reload: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);