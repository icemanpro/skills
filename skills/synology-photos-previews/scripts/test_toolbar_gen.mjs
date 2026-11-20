// 「生成预览」快路径的提交确认。
//
// 判据口径（2026-11-13 重写，务必读完再改引擎）：
//   提交成功与否只能由**同一把尺子量两头** —— 点按钮前后各读一次 H.selBroken()，
//   它只数「当前选中的卡片里还剩几张坏图」。降了、或降到 0（且确实选中了东西），才算成功。
//   旧判据拿**全页** brokenCount 去比**快照口径**的本批候选数 idxs.length，两套计数不同源：
//   实测 6863 DOM 187 张卡片 / 139 张坏（含目录封面与没选中的卡片），本批候选 30 张确实提交成功
//   （提交后全页 139→109，正好少 30），但 `109 < 30` 永远不成立 ⇒ 判成没提交 ⇒ 退右键慢路 ⇒
//   菜单又打不开 ⇒ `gp-no-menu` + `sent:0` + 整格 `SUBMIT_BLOCKED`
//   （实测 4730 / 4762 / 4796 / 4835 / 6863，事后逐项 HEAD 全绿 —— 提交其实都成功了）。
import assert from 'node:assert/strict';

await import('./synophotos_lib.mjs?t=' + Date.now());
const H = globalThis.__H;

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); console.log('PASS  ' + name); pass++; }
  catch (e) { console.log('FAIL  ' + name + '\n      ' + String(e.message).split('\n')[0]); fail++; }
}

const NAMES = ['G', 'PW', 'grid', 'sleep', 'brokenCount', 'selBroken', 'dialogOpen', 'dismissDialog',
  'menuInfo', 'clickGen', 'genToolbar', 'selCount2', 'dialogGate', 'dismissMenu'];
const ORIG = {};
NAMES.forEach((k) => { ORIG[k] = H[k]; });
function restore() { Object.assign(H, ORIG); delete globalThis.document; }

const psOf = (n) => Array.from({ length: n }, (_, i) => ({ idx: i, id: 1000 + i, broken: true, checked: true }));
const CB = (checked, bad) => ({ checked: checked, checkedBroken: bad });

// 读数序列按调用顺序消耗，用完就重复最后一个（模拟「稳定在这一档」）。
// page 只给慢路径（右键）用；快路若碰它，测试会因 badReads()>0 直接红。
function scene({ toolbar = 'clicked', sel = [CB(30, 30), CB(30, 0)], page = [139, 109],
  menuOpen = true, hasGen = true, dialog = false, lateDialog = false } = {}) {
  const log = [];
  let si = 0, pi = 0, di = 0;
  H.G = (fn) => fn();
  H.sleep = async (ms) => { log.push('sleep' + ms); };
  H.PW = () => ({
    locator: () => ({ evaluate: async () => ({}) }),
    getByRole: () => ({ first: () => ({ click: async () => { log.push('pw-menu-btn'); } }) })
  });
  H.grid = () => ({ nth: () => ({ scrollIntoViewIfNeeded: async () => {}, click: async (o) => { if (o && o.button === 'right') log.push('rightclick'); } }) });
  H.genToolbar = async () => { log.push('toolbar:' + toolbar); return toolbar; };
  H.selBroken = async () => {
    const v = sel[Math.min(si, sel.length - 1)]; si++;
    log.push(v === null ? 'sb-null' : 'sb' + v.checked + '-' + v.checkedBroken);
    return v;
  };
  H.brokenCount = async () => { const v = page[Math.min(pi, page.length - 1)]; pi++; log.push('bad' + v); return v; };
  H.dialogOpen = async () => { log.push('dialog'); const v = lateDialog ? (di++ > 0) : dialog; return v; };
  H.dismissDialog = async () => { log.push('dismiss'); };
  H.menuInfo = async () => { log.push('menu'); return { open: menuOpen, hasGen: hasGen }; };
  H.clickGen = async () => { log.push('clickGen'); return 'clicked'; };
  H.selCount2 = async () => 30;
  H.dialogGate = async () => ({ ok: true });
  H.dismissMenu = async () => { log.push('dismissMenu'); };
  return {
    log,
    selReads: () => log.filter((x) => /^sb/.test(x)).length,
    badReads: () => log.filter((x) => /^bad\d+$/.test(x)).length
  };
}

/* ---------- 1. 原语存在性 ---------- */

await test('H.selBroken 必须存在（提交确认的唯一尺子）', () => {
  assert.equal(typeof H.selBroken, 'function', 'H.selBroken 未实现');
});

/* ---------- 2. 快路判据：只看选中的坏图数 ---------- */

await test('选中的坏图从 30 降到 0：算工具条提交成功，且不读全页坏图数（6863 的形状）', async () => {
  const s = scene({ toolbar: 'clicked', page: [139, 109, 109, 109], sel: [CB(30, 30), CB(30, 0)] });
  try {
    const r = await H.genPreview2(psOf(30));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.via, 'toolbar', '选中坏图清零就是提交成功的证据：' + JSON.stringify(s.log));
    assert.equal(s.log.indexOf('rightclick'), -1, '确认了就不该退右键：' + JSON.stringify(s.log));
    assert.equal(s.badReads(), 0, '快路不许读全页坏图数（混口径的根源）：' + JSON.stringify(s.log));
  } finally { restore(); }
});

await test('全页坏图仍远高于候选数、选中部分已清零：照样算成功（口径不许回退到候选数）', async () => {
  // 本批候选 3 张（psOf(3)），全页 139 张坏 —— 旧判据 `139 < 3` 恒假，正是事故形状。
  const s = scene({ toolbar: 'clicked', page: [139, 139], sel: [CB(3, 3), CB(3, 0)] });
  try {
    const r = await H.genPreview2(psOf(3));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.via, 'toolbar', JSON.stringify(s.log));
    assert.equal(s.badReads(), 0, JSON.stringify(s.log));
  } finally { restore(); }
});

await test('选中坏图数在两次读数之间下降（没到 0）：同样算成功', async () => {
  const s = scene({ toolbar: 'clicked', sel: [CB(30, 30), CB(30, 12)] });
  try {
    const r = await H.genPreview2(psOf(30));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.via, 'toolbar', JSON.stringify(s.log));
    assert.ok(String(r.confirmed || '').length > 0, '要回报靠哪一次读数确认：' + JSON.stringify(r));
  } finally { restore(); }
});

await test('broken 会迟到 ~4s：基线没降就在确认预算内复读，降下来才算数', async () => {
  // 实测曲线（2026-11-13，目录 6868 选 56 张点工具条后逐 ~800ms 复读）：
  //   [13ms 56] [844 56] [1668 56] [2492 56] [3313 56] [4163 **0**]
  // 所以只读一次必然误判；预算用尽仍不降才退回右键。
  const s = scene({ toolbar: 'clicked', sel: [CB(30, 30), CB(30, 30), CB(30, 30), CB(30, 2)] });
  try {
    const r = await H.genPreview2(psOf(30));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.via, 'toolbar', JSON.stringify(s.log));
    assert.equal(s.log.indexOf('rightclick'), -1, JSON.stringify(s.log));
    assert.equal(s.selReads(), 4, '该一路复读到降下来：' + JSON.stringify(s.log));
    assert.ok(s.log.some((x) => /^sleep\d+$/.test(x)), '复读之间要真的等：' + JSON.stringify(s.log));
  } finally { restore(); }
});

await test('基线就选中了卡片但一张都不坏（快照口径滞后）：再读仍是 0 才算成功', async () => {
  // 快照说坏、页面说不坏 —— 页面是更新的证据：这批没东西要提交，放行让上层排空复检。
  const s = scene({ toolbar: 'clicked', sel: [CB(29, 0), CB(29, 0)] });
  try {
    const r = await H.genPreview2(psOf(29));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.via, 'toolbar', JSON.stringify(s.log));
  } finally { restore(); }
});

/* ---------- 3. 没有证据时绝不空口确认 ---------- */

await test('4848 形状：点了工具条、没有配额弹窗、页面承认的选中被清空 ⇒ 算提交（不再退右键重复提交）', async () => {
  // 实测（2026-11-13，游标根 2752 的 4848/4849/4850/4851）：genToolbar 返回 clicked，
  // 之后 selBroken 五连读全是 {checked:0, checkedBroken:0}（提交会清空选中），预算用尽后右键菜单
  // 当然打不开 ⇒ 旧代码记 blocked:'gp-no-menu' + sent:0 + SUBMIT_BLOCKED，而 19s 后这些条目的
  // cache_key 全换了、HEAD 四零 —— 提交其实生效了，只是被判成没提交，整条游标每目录白多花一格。
  // 判据要求「点击前页面承认选中（checkedIdx 留下的候选非空）+ 点击后每一次读数都是 checked:0」，
  // 最终结果仍由排空(drain) 与逐项 HEAD 判定，这里只负责别再把它当「零提交」。
  const s = scene({ toolbar: 'clicked', sel: [CB(0, 0), CB(0, 0), CB(0, 0), CB(0, 0), CB(0, 0)] });
  try {
    const r = await H.genPreview2(psOf(15));
    assert.equal(r.ok, true, '选中被清空就是提交的页面签名：' + JSON.stringify(r));
    assert.equal(r.via, 'toolbar', JSON.stringify(s.log));
    assert.equal(r.confirmed, 'selection-cleared', JSON.stringify(r));
    assert.equal(s.log.indexOf('rightclick'), -1, '已按提交处理就不该再退右键重提一遍：' + JSON.stringify(s.log));
  } finally { restore(); }
});

await test('清空签名 + 配额弹窗：仍按整批驳回处理，不算提交', async () => {
  const s = scene({ toolbar: 'clicked', dialog: true, sel: [CB(0, 0), CB(0, 0)] });
  try {
    const r = await H.genPreview2(psOf(15));
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.equal(r.dialog, true, JSON.stringify(s.log));
    assert.equal(s.log.indexOf('rightclick'), -1, JSON.stringify(s.log));
  } finally { restore(); }
});

await test('读数里有一次 checked>0（选中没清空）：不是清空签名，仍退回右键', async () => {
  const s = scene({ toolbar: 'clicked', sel: [CB(0, 0), CB(15, 15), CB(15, 15), CB(15, 15), CB(15, 15)] });
  try {
    const r = await H.genPreview2(psOf(15));
    assert.equal(s.log.indexOf('rightclick') >= 0, true, '选中还在却没下降，不能凭别的读数放行：' + JSON.stringify(s.log));
    assert.notEqual(r.confirmed, 'selection-cleared', JSON.stringify(r));
  } finally { restore(); }
});

await test('探针读不到（null）：零坏图不算证据，退回右键', async () => {
  const s = scene({ toolbar: 'clicked', sel: [null, null, null, null] });
  try {
    const r = await H.genPreview2(psOf(3));
    assert.equal(r.via, 'menu', JSON.stringify(s.log));
    assert.ok(s.log.indexOf('rightclick') >= 0, JSON.stringify(s.log));
  } finally { restore(); }
});

await test('选中的坏图一次都没少：确认预算用尽后退回右键（不能空转）', async () => {
  const s = scene({ toolbar: 'clicked', page: [139, 109, 30],
    sel: [CB(30, 30), CB(30, 30), CB(30, 30), CB(30, 30)] });
  try {
    const r = await H.genPreview2(psOf(30));
    assert.equal(r.ok, true);
    assert.equal(r.via, 'menu', JSON.stringify(s.log));
    assert.ok(s.log.indexOf('rightclick') >= 0, JSON.stringify(s.log));
  } finally { restore(); }
});

await test('工具条没有该按钮：一次确认读数都不花，直接退回右键', async () => {
  const s = scene({ toolbar: 'no-btn', sel: [CB(30, 30)], page: [30, 5] });
  try {
    const r = await H.genPreview2(psOf(3));
    assert.equal(r.ok, true);
    assert.equal(r.via, 'menu');
    assert.equal(s.selReads(), 0, '按钮不存在时不该花确认往返：' + JSON.stringify(s.log));
    assert.ok(s.log.indexOf('rightclick') >= 0 && s.log.indexOf('clickGen') >= 0, JSON.stringify(s.log));
  } finally { restore(); }
});

/* ---------- 4. 配额弹窗两条路 ---------- */

await test('工具条点击后弹「确定」＝配额拒绝：点掉弹窗并上报，不再重试右键', async () => {
  const s = scene({ toolbar: 'clicked', dialog: true, sel: [CB(30, 30), CB(30, 30)] });
  try {
    const r = await H.genPreview2(psOf(3));
    assert.equal(r.ok, false);
    assert.equal(r.dialog, true);
    assert.ok(s.log.indexOf('dismiss') >= 0, JSON.stringify(s.log));
    assert.equal(s.log.indexOf('rightclick'), -1, '配额拒绝不该再用右键重提一遍');
  } finally { restore(); }
});

await test('确认预算用尽后先看弹窗：配额晚一拍出现时也绝不退右键重提', async () => {
  const s = scene({ toolbar: 'clicked', lateDialog: true, sel: [CB(30, 30), CB(30, 30), CB(30, 30), CB(30, 30)] });
  try {
    const r = await H.genPreview2(psOf(30));
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.equal(r.dialog, true, JSON.stringify(s.log));
    assert.equal(s.log.indexOf('rightclick'), -1, JSON.stringify(s.log));
  } finally { restore(); }
});

/* ---------- 5. H.selBroken 的页面侧读法（真的跑一遍源码） ---------- */

function fakeCards(specs) {
  // 复刻卡片 DOM：file-clickable-area 里带 .synofoto-selectable-wrapper.checked（选中），
  // 以及 [data-testid=item-image-status] 上的 synofoto-item-image-broken（坏图）。
  // 两处选择器都来自现网已验证的 H.bad / H.checkedIdx，本用例只是把它们合到同一次遍历里。
  return specs.map((sp) => ({
    querySelector(sel) {
      if (sel === '.synofoto-selectable-wrapper.checked') return sp.checked ? {} : null;
      if (sel === '[data-testid="item-image-status"].synofoto-item-image-broken') return sp.broken ? {} : null;
      return null;
    }
  }));
}

async function runSelBroken(specs) {
  globalThis.document = { querySelectorAll: (sel) => (sel === '[data-testid="file-clickable-area"]' ? fakeCards(specs) : []) };
  H.G = (fn) => fn();
  H.PW = () => ({ locator: () => ({ evaluate: (fn) => fn() }) });
  return await H.selBroken();
}

await test('selBroken：只统计选中的卡片，未选中的坏图不计入', async () => {
  try {
    const r = await runSelBroken([
      { checked: true, broken: true }, { checked: true, broken: false },
      { checked: false, broken: true }, { checked: false, broken: true }, { checked: false, broken: true }]);
    assert.deepEqual(r, { checked: 2, checkedBroken: 1 }, JSON.stringify(r));
  } finally { restore(); }
});

await test('selBroken：6863 的形状读出 30/30，不是全页的 139', async () => {
  try {
    const specs = [];
    for (let i = 0; i < 30; i++) specs.push({ checked: true, broken: true });
    for (let i = 0; i < 109; i++) specs.push({ checked: false, broken: true });
    for (let i = 0; i < 48; i++) specs.push({ checked: false, broken: false });
    const r = await runSelBroken(specs);
    assert.deepEqual(r, { checked: 30, checkedBroken: 30 }, JSON.stringify(r));
  } finally { restore(); }
});

await test('selBroken：一张没选中时是 0/0（上层据此拒判成功）', async () => {
  try {
    const r = await runSelBroken([{ checked: false, broken: true }, { checked: false, broken: true }]);
    assert.deepEqual(r, { checked: 0, checkedBroken: 0 }, JSON.stringify(r));
  } finally { restore(); }
});

await test('selBroken：读不到卡片结构时返回 null（上层不许拿 null 确认）', async () => {
  H.G = (fn) => fn();
  H.PW = () => ({ locator: () => ({ evaluate: async () => ({}) }) });
  try {
    assert.equal(await H.selBroken(), null);
  } finally { restore(); }
});

await test('selBroken：checkedBroken 大于 checked（结构读歪）也判为不可信', async () => {
  H.G = (fn) => fn();
  H.PW = () => ({ locator: () => ({ evaluate: async () => ({ checked: 2, checkedBroken: 5 }) }) });
  try {
    assert.equal(await H.selBroken(), null);
  } finally { restore(); }
});

/* ---------- 6. genToolbar 本身（防误点右键菜单里的同名按钮） ---------- */

await test('genToolbar 只点工具条那个按钮，绝不点右键菜单里的', async () => {
  const list = [b('删除'), b('生成预览', true), b('生成预览', false)];
  globalThis.document = { querySelectorAll: () => list };
  H.G = (fn) => fn();
  H.PW = () => ({ locator: () => ({ evaluate: (fn) => fn() }) });
  try {
    const r = await H.genToolbar();
    assert.equal(r, 'clicked');
    assert.equal(list[1].n, 0, '点了右键菜单里那个');
    assert.equal(list[2].n, 1);
  } finally { delete globalThis.document; restore(); }
});

await test('genToolbar：页面里没有该按钮时返回 no-btn', async () => {
  globalThis.document = { querySelectorAll: () => [b('删除')] };
  H.G = (fn) => fn();
  H.PW = () => ({ locator: () => ({ evaluate: (fn) => fn() }) });
  try {
    const r = await H.genToolbar();
    assert.equal(r, 'no-btn');
  } finally { delete globalThis.document; restore(); }
});

function b(text, inMenu) {
  const o = { textContent: text, n: 0, closest: () => (inMenu ? {} : null), click: () => { o.n++; } };
  return o;
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
