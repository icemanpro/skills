// 「pageDown 静默失效」—— 虚拟列表推进手段回归。
// 现场取证（2026-11-15，目录 6863 / 332 项，只读对照实验，零提交，同一支目录两组 A/B）：
//   A 组 sizeMedium → goto → pageDown：{n:81,sh:2526,st:0} → {n:117,sh:6970,st:685}  **能推进**
//   B 组 goto → sizeMedium → pageDown：{n:81,sh:2526,st:0} → {n:81,sh:2526,st:0}    **一步都不动**
//     紧接着写 .synofoto-list-scroll.scrollTop += 1500 ⇒ {n:135,sh:6970,st:1500}（分页加载）
//     再按 PageDown ⇒ {n:135,sh:6970,st:2185}（又能用了）；此时 activeElement 是 DIV.synofoto-list-scroll
// 根因：H.pageDown 只做 body.press('PageDown')。键盘按键只在焦点恰好落在滚动容器里时才推进；
//   H.thumbSize 末尾那次 body.press('Escape') 会把焦点挪走，于是 goto 之后再调 sizeMedium，
//   后续 PageDown 静默失效 ⇒ pumpX2 首窗推不动 ⇒ 覆盖闸如实报 stuck-window ⇒ 零推进。
//   实测 6 支目录（6863/6298/5007/6854/6857/6291）tr 签名完全一致：
//   size-medium {"win":81,"changed":false} → unstick {"ok":false,"grew":false}。
// 判据：推进一律**写 scrollTop**（两种焦点状态下都有效，且实测就是它触发分页加载）；
//   步长必须**有界**（约一个视口），不许 scrollTop=scrollHeight 一口气拖到底 —— 那会跳过中段窗口，
//   而实测「最尾部可能全好、缺口在中段」（6867 底部 135 张 bad0，缺的在中段）。
//   容器不存在时退回键盘；evaluate 抛错不许把整轮扫崩。
import assert from 'node:assert/strict';
import vm from 'node:vm';

await import('./synophotos_lib.mjs?t=' + Date.now());
const H = globalThis.__H;

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); console.log('PASS  ' + name); pass++; }
  catch (e) { console.log('FAIL  ' + name + '\n      ' + String(e.message).split('\n')[0]); fail++; }
}

const ORIG = { G: H.G, PW: H.PW, sleep: H.sleep };
function restore() { Object.assign(H, ORIG); }

// 假页面：一个 .synofoto-list-scroll 容器 + 记录键盘按键。
// evaluate 的源码**真的被执行**（在只含假 document 的 vm 沙箱里，拿不到 Node 全局），
// 所以测的是实现行为，不是 mock 调用次数。
function fakePage(opts) {
  const o = opts || {};
  const el = o.noContainer ? null : {
    scrollTop: o.scrollTop == null ? 0 : o.scrollTop,
    scrollHeight: o.scrollHeight == null ? 2526 : o.scrollHeight,
    clientHeight: o.clientHeight == null ? 783 : o.clientHeight
  };
  const doc = { querySelector: (sel) => (sel === '.synofoto-list-scroll' ? el : null) };
  const log = [];
  const pw = {
    locator: (sel) => ({
      press: async (k) => { log.push('press:' + k); if (o.keyScrolls && el) el.scrollTop += 685; },
      evaluate: async (src) => {
        log.push('evaluate');
        if (o.evalThrows) throw new Error('bridge gone');
        const fn = vm.runInNewContext('(' + src + ')', { document: doc }, { timeout: 2000 });
        return fn();
      }
    })
  };
  H.G = (fn) => fn();
  H.PW = () => pw;
  H.sleep = async () => { log.push('sleep'); };
  return { el, log };
}

/* ---------- 1. 键盘失效时仍必须推进（这是本轮 6 支目录零推进的直接原因） ---------- */

await test('H.pageDown：键盘 PageDown 一步都不动时，仍必须靠写 scrollTop 推进', async () => {
  const { el, log } = fakePage({ keyScrolls: false });
  try {
    await H.pageDown();
    assert.ok(el.scrollTop > 0, '焦点不在滚动容器时 pageDown 静默失效（scrollTop 仍为 0）；log=' + JSON.stringify(log));
  } finally { restore(); }
});

await test('H.pageDown：不许只按键盘就返回（旧实现正是如此）', async () => {
  const { el, log } = fakePage({ keyScrolls: false });
  try {
    await H.pageDown();
    assert.ok(log.indexOf('evaluate') >= 0, '没有对滚动容器做任何写入：' + JSON.stringify(log));
    assert.ok(el.scrollTop > 0, 'scrollTop 没被推进');
  } finally { restore(); }
});

/* ---------- 2. 步长有界：逐窗扫，不许一口气拖到底 ---------- */

await test('H.pageDown：一次只推进约一个视口，绝不跳到 scrollHeight（会跳过中段缺口）', async () => {
  const { el } = fakePage({ scrollHeight: 20302, clientHeight: 783 });
  try {
    await H.pageDown();
    assert.ok(el.scrollTop > 0, '没推进');
    assert.ok(el.scrollTop <= 783, '步长超过一个视口：' + el.scrollTop);
    assert.ok(el.scrollTop < 20302 - 783, '一口气拖到底了：' + el.scrollTop);
  } finally { restore(); }
});

await test('H.pageDown：步长随视口自适应（视口 1200 时步长应明显大于视口 783 时）', async () => {
  const a = fakePage({ clientHeight: 783, scrollHeight: 40000 });
  let sa;
  try { await H.pageDown(); sa = a.el.scrollTop; } finally { restore(); }
  const b = fakePage({ clientHeight: 1200, scrollHeight: 40000 });
  let sb;
  try { await H.pageDown(); sb = b.el.scrollTop; } finally { restore(); }
  assert.ok(sb > sa, '步长没随视口变大：783→' + sa + ' / 1200→' + sb);
});

await test('H.pageDown：连按三次单调推进（逐窗扫的前提）', async () => {
  const { el } = fakePage({ scrollHeight: 40000, clientHeight: 783 });
  try {
    const seen = [];
    for (let i = 0; i < 3; i++) { await H.pageDown(); seen.push(el.scrollTop); }
    assert.ok(seen[0] < seen[1] && seen[1] < seen[2], '不是单调推进：' + JSON.stringify(seen));
    assert.ok(seen[2] < 40000 - 783, '三次就拖到底了：' + JSON.stringify(seen));
  } finally { restore(); }
});

/* ---------- 3. 退化路径：容器缺失 / 桥抛错 ---------- */

await test('H.pageDown：没有 .synofoto-list-scroll 时退回键盘 PageDown', async () => {
  const { log } = fakePage({ noContainer: true });
  try {
    await H.pageDown();
    assert.ok(log.indexOf('press:PageDown') >= 0, '容器缺失时没退回键盘：' + JSON.stringify(log));
  } finally { restore(); }
});

await test('H.pageDown：evaluate 抛错时不许把整轮扫崩（退回键盘，不向外抛）', async () => {
  const { log } = fakePage({ evalThrows: true });
  try {
    await H.pageDown();   // 不许抛
    assert.ok(log.indexOf('press:PageDown') >= 0, '抛错后没退回键盘：' + JSON.stringify(log));
  } finally { restore(); }
});

await test('H.pageDown：推进后仍要 sleep 等虚拟列表挂载（否则下一窗读到旧卡片）', async () => {
  const { log } = fakePage({});
  try {
    await H.pageDown();
    assert.ok(log.indexOf('sleep') >= 0, '没有等待挂载：' + JSON.stringify(log));
  } finally { restore(); }
});

console.log(`\nscroll_step: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);