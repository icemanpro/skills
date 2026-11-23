// 文档覆盖回归：把「实测出来的规则必须写进手册」变成可失败的断言。
// 背景（2026-11-12 审计）：引擎与现场笔记里已经验证过的 17 条规则，有相当一部分只活在
// 一次性 cell / 会话记忆里，手册没写 ⇒ 下一个 agent（或下一次内核回收后的自己）会重犯：
//   窗口被遮挡仍提交（白烧 115–180s/目录还挤占配额）、运行中调 wait 把 cell 打断、
//   安定判据写成 all>=total（少图多子目录的目录永远判不安定）、欠账不销/乱销……
// 这些是机械可检的，所以用断言钉住，而不是靠「记得写」。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const SKILL = read('SKILL.md');
const DOM = read('references/dom-notes.md');
const RUN = read('references/runbooks.md');
const REC = read('references/recheck-recipe.md');
const README = read('README.md');
const LIB = read('scripts/synophotos_lib.mjs');
const ALL = SKILL + DOM + RUN + REC;

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); console.log('PASS  ' + name); pass++; }
  catch (e) { console.log('FAIL  ' + name + '\n      ' + String(e.message).split('\n')[0]); fail++; }
}

await test('A1 前台闸门：手册写明 visibilityState 与原生窗口遮挡，且给出可用的重启开关', () => {
  assert.ok(SKILL.includes('visibilityState'), 'SKILL.md 未写前台判据 visibilityState');
  assert.ok(ALL.includes('CalculateNativeWinOcclusion'), '未写 Chrome 原生窗口遮挡计算');
  assert.ok(RUN.includes('--disable-features=CalculateNativeWinOcclusion'), 'runbooks 未给实测有效的重启命令行');
  assert.ok(RUN.includes('tab-hidden'), 'runbooks 未写 tab-hidden 停机口径');
});

await test('A1 无效手段要写明无效（别让下一个 agent 再试一遍）', () => {
  assert.ok(DOM.includes('bringToFront'), 'dom-notes 未记 Page.bringToFront 这条路');
  assert.ok(DOM.includes('visibility.set(true)'), 'dom-notes 未记 SDK visibility 能力');
  assert.ok(/注册表[\s\S]{0,120}(不生效|无效)/.test(DOM + RUN), '未写明注册表策略实测不生效');
});

await test('A1 重启浏览器是人工动作：手册要写明不得自行重启（会关掉用户所有标签页）', () => {
  assert.ok(/(不得|不要|别)自行重启/.test(RUN),
    'runbooks 未禁止 agent 自行重启 Chrome —— 场景复测里 agent 明确说「我能否代跑重启，文档未覆盖」');
  assert.ok(/重启[\s\S]{0,200}(所有标签|全部标签|其它标签|其他标签)/.test(RUN),
    '未写明重启的代价：用户其它标签页/窗口会一起被关掉');
  assert.ok(/(最小化|挪开|移动)[\s\S]{0,80}(其它|其他)窗口/.test(RUN),
    '未写明也不许自行最小化/挪开用户的其它窗口来解遮挡');
  assert.ok(/(没回应|不回应|没回复)[\s\S]{0,160}(收尾|结束)/.test(RUN),
    '未写用户不回应时收尾回报、结束回合，别原地轮询 visibility');
});

await test('A2 cell 节奏：运行中调 wait 会打断 cell，收尾判定看日志新行', () => {
  assert.ok(RUN.includes('CAPABILITY_NOT_NEGOTIATED'), 'runbooks 未写 wait 的实测报错');
  assert.ok(RUN.includes('node_repl_wait'), 'runbooks 未写 wait 的正确时机');
  assert.ok(SKILL.includes('node_repl_wait'), 'SKILL.md 铁律摘要里缺 wait 时机');
  assert.ok(/jsonl[\s\S]{0,80}新行|新行[\s\S]{0,80}jsonl/.test(RUN), '未写「jsonl 出现含 stop 的新行 = 该格已收尾」');
});

await test('A2 收尾信号是「含 stop 的新行」：多根格中途也写 root 行，任何新行都算收尾会打断 cell', () => {
  const src = read('scripts/gap_runner.mjs');
  assert.ok(/results\.push\(rec\); log\(rec\);/.test(src), 'runner 不再逐根写日志了，本断言要跟着改');
  const cadence = RUN.split('## cell 节奏')[1].split('\n## ')[0];
  assert.ok(/stop/.test(cadence), 'cell 节奏节未把 wait 的触发信号限定为 stop 行');
  assert.ok(!/无条件成立/.test(cadence), 'cell 节奏节仍宣称「有新行=已收尾」无条件成立');
  assert.ok(/root[\s\S]{0,80}(中途|还在跑|仍继续|不是收尾)/.test(RUN), '未写明逐根 root 行是格子中途写的');
  assert.ok(!SKILL.includes('日志有新行 = 该格已收尾'), 'SKILL.md 仍写「任何新行=该格已收尾」');
  assert.ok(!README.includes('jsonl 出现新行 = 该格已收尾」无条件成立'), 'README 仍写「任何新行=已收尾」无条件成立');
});

await test('A2 外部中断不会有 stop 行：等待上限与 logErr 回退判据要写', () => {
  assert.ok(RUN.includes('logErr'), 'runbooks 未写日志写不进去（logErr）时收尾信号失效');
  assert.ok(/(被杀|中断|回合结束)[\s\S]{0,200}stop/.test(RUN), '未写外部中断（回合结束/运行中 wait/CDP 卡死）不会有 stop 行');
  assert.ok(/cellMs[\s\S]{0,160}(仍无|还没有|没出现|仍没有)/.test(RUN), '未给「等多久还没有 stop 行就按中断处置」的上限');
});

await test('D15 stack-other-root 判据 = 栈底不在本 plan；一格可推进多个根', () => {
  assert.ok(/if \(!hit\) return \{ err: 'stack-other-root'/.test(LIB), 'gapNextRoot 判据变了，文档断言要跟着改');
  assert.ok(/栈底[\s\S]{0,80}(不在本|不在计划|不属于本)/.test(RUN + REC), '未写明 stack-other-root 的判据是栈底不在本 plan');
  assert.ok(!SKILL.includes('一格一个根调'), 'SKILL.md 仍写「一格一个根」，与 runner 一格多根矛盾');
});

await test('A2 收尾信号口径全库一致：不许再教「任何新行 = 已收尾」（含 markdown 强调与脚本注释）', () => {
  const plain = (s) => s.replace(/[*`]/g, '');
  const runner = read('scripts/gap_runner.mjs');
  assert.ok(!/有没有新行/.test(runner), 'gap_runner 头注释仍教「看有没有新行」判收尾');
  assert.ok(!/(出现|等日志出现)\s*新行/.test(plain(SKILL)), 'SKILL.md 铁律 5 仍写「出现新行 = 已收尾」');
  assert.ok(!/等日志出现新行/.test(plain(README)), 'README 铁律 5 仍写「等日志出现新行」');
  assert.ok(/收尾信号[\s\S]{0,40}stop/.test(plain(SKILL)), 'SKILL.md 未把收尾信号写成 stop 行');
});

await test('A2 盯 stop 行的操作细节：Bash 单次 600s 上限 / 中断后收尸 / logErr 停机', () => {
  const cadence = RUN.split('## cell 节奏')[1].split('\n## ')[0];
  assert.ok(/600\s*s|600000/.test(cadence), 'cell 节奏节未写 Bash 单次上限 600s（盯 stop 行要分段发）');
  assert.ok(/(中断|被杀)[\s\S]{0,300}(wait 收|收尸|收掉)/.test(cadence), '未写中断后先 wait 收掉上一格再 ready');
  assert.ok(/logErr[\s\S]{0,240}(盘满|停机|别续发|别继续发)/.test(RUN), '未写 logErr 非 null 要停机回报（盘满时台账也写不进）');
});

await test('A3 CDP 整格卡死是人工停机点，不是重试能解决的', () => {
  assert.ok(ALL.includes('waited too long in queue'), '未记 CDP 队列卡死的报错原文');
  assert.ok(/卡死[\s\S]{0,200}(人工|刷新)/.test(ALL), '未写明只能人工刷新/重开标签页');
});

await test('B4 select-button 是开关：已选中再点会取消', () => {
  assert.ok(/select-button[\s\S]{0,200}开关/.test(DOM), 'dom-notes 未写 select-button 的开关语义');
});

await test('B5 shim 性能指纹与快原语：等待用本地 setTimeout，别用 waitForTimeout', () => {
  assert.ok(DOM.includes('waitForTimeout'), 'dom-notes 未记 waitForTimeout 的往返成本');
  assert.ok(DOM.includes('H.sleep'), 'dom-notes 未给本地等待替代');
  assert.ok(DOM.includes('selTap') && DOM.includes('evaluate'), '未记 evaluate 版快原语');
});

await test('B6 台账原子落盘与坏文件自愈要写进手册', () => {
  assert.ok(/\.tmp[\s\S]{0,120}rename/.test(DOM + SKILL), '未写 .tmp + rename 原子替换');
  assert.ok(DOM.includes('corrupt'), '未写 load 返回 corrupt 时的处置');
  assert.ok(/\.bak[\s\S]{0,160}(修|恢复|救)/.test(DOM + RUN), '未写 .bak 自愈/手工救回');
});

await test('B7 安定判据与引擎一致：all + folders >= total（不是 all >= total）', () => {
  assert.ok(LIB.includes('st.all + st.folders >= want'), '引擎判据变了，文档断言要跟着改');
  assert.ok(!SKILL.includes('`all >= total`'), 'SKILL.md 仍写旧的 all >= total 判据');
  assert.ok(/all\s*\+\s*(st\.)?folders/.test(SKILL), 'SKILL.md 未写含子目录卡片的安定判据');
});

await test('B8 欠账销账口径：只有证据盖住整目录才销，窗口内 clean 不算', () => {
  assert.ok(ALL.includes('debtPaid'), '未写 H.debtPaid 销账判据');
  assert.ok(/needDrain[\s\S]{0,400}(窗口|覆盖)/.test(DOM + SKILL), '未写「窗口内 clean 不销账」');
});

await test('C9 两类欠账的处置分别写清（重提排空 vs HEAD 四零后手工销账）', () => {
  assert.ok(REC.includes('needDrain'), 'recheck-recipe 未写欠账处置');
  assert.ok(/sel-fail[\s\S]{0,300}timeout|timeout[\s\S]{0,300}sel-fail/.test(REC), '未区分两类欠账');
  assert.ok(REC.includes('delete L.needDrain'), '未给手工销账的可跑代码');
});

await test('C10 目录封面坏图是另一类缺陷（扩展修不了，要单列）', () => {
  assert.ok(ALL.includes('synofoto-small-item-folder-item'), '未记目录封面坏图的选择器');
});

await test('C11 吞吐口径：转换速率与每目录耗时要有实测数字', () => {
  assert.ok(/张\/秒/.test(DOM + SKILL), '未记转换速率（张/秒）');
});

await test('C12 只剩门户标签时的恢复路径 + ready().ok 不认 adopted 的判读', () => {
  assert.ok(RUN.includes('门户标签'), 'runbooks 未写门户标签处置');
  assert.ok(RUN.includes('adopted'), 'runbooks 未写 adopted 分支可用');
  assert.ok(/ok:true[\s\S]{0,200}adopted|adopted[\s\S]{0,200}ok:true/.test(SKILL), 'SKILL.md 的启动判据与 dom-notes 冲突未解');
});

await test('C13 根目录 id 必须在树上核实，路径用 API 真名（可能含全角字符）', () => {
  assert.ok(SKILL.includes('全角'), 'SKILL.md 未提醒目录名可能含全角字符');
  assert.ok(/(核实|确认)[\s\S]{0,80}(根目录|rootId|根 id)/.test(SKILL + REC), '未写根 id 要核实、别猜');
});

await test('E18 弹窗护栏：手册写清「只关配额弹窗」，代码不许再全表扫确定按钮', () => {
  assert.ok(LIB.includes('H.classifyDialog'), '引擎里 classifyDialog 不见了 —— 护栏被删？');
  assert.ok(LIB.includes('H.dialogGate') && LIB.includes('H.dismissMenu'), '护栏原语 dialogGate / dismissMenu 缺失');
  assert.ok(!/var bs = document\.querySelectorAll\('button'\)[\s\S]{0,120}'确定'[\s\S]{0,60}\.click\(\)/.test(LIB),
    'dismissDialog 又退回「全表扫确定按钮并直接点」—— 那会点到删除确认框');
  assert.ok(/dialog-blocking/.test(SKILL), 'SKILL.md 的 SUBMIT_BLOCKED 枚举未含 dialog-blocking');
  assert.ok(/护栏/.test(SKILL), 'SKILL.md 未写弹窗护栏');
  assert.ok(/护栏/.test(DOM), 'dom-notes 未写弹窗护栏');
  assert.ok(/回收站/.test(DOM), 'dom-notes 未记 2026-11-12 的删除弹窗事故');
  assert.ok(RUN.includes('dialog-blocking'), 'runbooks 未写弹窗挡住时的停机处置');
});

await test('D14/D15/D16 三个可跑脚本随包发布，并在 Resources 里列名', () => {
  ['scripts/head_audit.mjs', 'scripts/gap_runner.mjs', 'scripts/gap_progress.cjs'].forEach((f) => {
    assert.ok(fs.existsSync(path.join(ROOT, f)), '缺脚本: ' + f);
    assert.ok(SKILL.includes(path.basename(f)), 'SKILL.md Resources 未列 ' + f);
  });
});

await test('D17 计划落独立 JSON：内核回收后能重建游标', () => {
  assert.ok(REC.includes('__plan'), 'recheck-recipe 未写 __plan 的落盘/重建');
  assert.ok(/plan[\s\S]{0,120}JSON/.test(REC), '未写计划要落独立 JSON');
});

await test('D15 runner 收尾口径：任何出口都写恰好一行 stop，停机原因与代码逐一对得上', () => {
  const src = read('scripts/gap_runner.mjs');
  const stops = Array.from(new Set(Array.from(src.matchAll(/stop:\s*'([A-Za-z_-]+)'/g)).map((m) => m[1])));
  assert.ok(stops.length >= 8, 'runner 的停机出口数变了，手册要跟着核对：' + stops.join(','));
  stops.forEach((s) => assert.ok(RUN.includes(s), 'runbooks 未写 runner 的停机原因 ' + s));
  assert.ok(!RUN.includes('all-roots-done'),
    'runbooks 写了代码里不存在的 stop:all-roots-done —— 等这个信号会永远等不到');
  assert.ok(/(任何|每个)[\s\S]{0,24}(出口|return)[\s\S]{0,60}一行/.test(RUN),
    'runbooks 未写「任何出口都写恰好一行 stop」，下一个 agent 只能猜格子收尾了没');
});

await test('D16 gap_progress 的 cells / lines / stops 语义要写进手册', () => {
  const src = read('scripts/gap_progress.cjs');
  ['cells:', 'lines:', 'stops:'].forEach((k) => assert.ok(src.includes(k), 'gap_progress 少了字段 ' + k));
  assert.ok(/cells[\s\S]{0,120}(格数|收尾)/.test(RUN + README), '未写 cells = 已收尾格数');
  assert.ok(/lines[\s\S]{0,80}行数/.test(RUN + README), '未写 lines = 日志行数');
});

await test('D15 Cell 4 只留 runner 入口：手贴的多根循环（无前台闸、无 jsonl）必须撤掉', () => {
  assert.ok(REC.includes('__gapRun'), 'recheck-recipe 未给 runner 入口');
  assert.ok(!REC.includes('all-roots-done'),
    'recheck-recipe 仍发 all-roots-done，与 runner 的 all-done 不是同一个信号');
  assert.ok(!/H\.processTree\(t\.id/.test(REC),
    'recheck-recipe 仍留着手贴的多根循环体：没有前台闸、没有逐根日志，照抄就会重犯遮挡白烧');
});

await test('E19 选中完整性：区间没吃满必须逐张补齐，且只认页面承认选中的卡片', () => {
  assert.ok(LIB.includes('H.selFill'), '引擎缺 H.selFill（区间没吃满时逐张补齐）');
  assert.ok(LIB.includes('H.checkedIdx'), '引擎缺 H.checkedIdx（页面侧回读选中下标）');
  assert.ok(/if \(got < cand\.length\)/.test(LIB), 'pumpX2 不再检查「区间没吃满」，漏提交会回来');
  assert.ok(!/ps\.forEach\(function \(p, ix\) \{ if \(p\.broken && p\.id && ix >= f0 && ix <= last/.test(LIB),
    'pumpX2 又退回按「候选下标区间」记已提交 —— 没选中的卡片会被 runDone 永久滤掉');
  assert.ok(fs.existsSync(path.join(HERE, 'test_sel_integrity.mjs')), '缺 scripts/test_sel_integrity.mjs');
  assert.ok(SKILL.includes('selFill'), 'SKILL.md 未写逐张补齐这条判据');
  assert.ok(/只选中首张/.test(SKILL + DOM), '手册未写「坏图卡片上 Shift 区间只选中首张」这条实测结论');
  assert.ok(/stalled[\s\S]{0,400}(补齐|漏提交|selFill)/.test(RUN), 'runbooks 未写「排空停在 loaded<all 的 stalled ⇒ 先怀疑漏提交」');
});

await test('E20 提交确认：broken 会晚于提交消失，没降要在轮询预算内复读再退回右键', () => {
  assert.ok(/H\.GEN_CONFIRM_MS\s*=\s*\d+/.test(LIB), '引擎缺 H.GEN_CONFIRM_MS（确认总预算）');
  assert.ok(/H\.GEN_POLL_MS\s*=\s*\d+/.test(LIB), '引擎缺 H.GEN_POLL_MS（复读间隔）');
  assert.ok(!/await H\.sleep\(H\.GEN_CONFIRM_MS\)/.test(LIB), '确认又退回「只多读一次」—— 实测 broken 到 ~4s 才消失，一次复读不够');
  assert.ok(LIB.includes('await H.sleep(H.GEN_POLL_MS)'), 'genPreview2 不再按预算轮询确认，gp-no-menu 假失败会回来');
  assert.ok(/confirmed:\s*'poll-/.test(LIB), '缺轮询确认成功的标记（第二节的取证要靠它）');
  assert.ok(SKILL.includes('gp-no-menu') && SKILL.includes('GEN_CONFIRM_MS'), 'SKILL.md 未写 gp-no-menu 的真相');
  assert.ok(/先 HEAD 再决定/.test(SKILL), 'SKILL.md 未写「见到 no-menu 先 HEAD 复验」的处置');
  assert.ok(/4163|~4s|4 ?s 才/.test(DOM), 'dom-notes 未记 broken 迟到 ~4s 这条实测曲线');
});

await test('E21 提交确认的尺子：只比「选中且仍坏」，绝不拿全页坏图数去比快照候选数', () => {
  assert.ok(/H\.selBroken\s*=/.test(LIB), '引擎缺 H.selBroken（选中卡片里的坏图数）');
  assert.ok(/H\.genConfirmed\s*=/.test(LIB), '引擎缺 H.genConfirmed（提交确认的纯判据）');
  assert.ok(/checkedBroken\s*>\s*r\.checked/.test(LIB), 'selBroken 缺自相矛盾读数的 null 闸');
  assert.ok(/\.synofoto-selectable-wrapper\.checked/.test(LIB), 'selBroken 要按页面承认选中的卡片来数');
  // 混口径的形状（6863：全页 139/109 vs 候选 30）一旦回来，gp-no-menu 假失败就回来
  assert.ok(!/H\.brokenCount\(\)[\s\S]{0,80}<\s*idxs\.length/.test(LIB),
    'genPreview2 又用「全页坏图数 < 快照候选数」判提交 —— 两套计数不同源，本批提交成功也过不了闸');
  assert.ok(/selBroken[\s\S]{0,600}genConfirmed/.test(LIB), '工具条确认没走 selBroken/genConfirmed');
  assert.ok(/同一把尺子|两头同源|不同源/.test(LIB), '引擎没写「判据两头必须同源」这条注释');
  assert.ok(/混.{0,6}口径|不同源/.test(SKILL + DOM), '手册未写「判据不许混用两套计数口径」');
  assert.ok(DOM.includes('139') && DOM.includes('187'), 'dom-notes 未记 6863 的实测形状（全页 139 坏 / 187 卡片）');
  assert.ok(/^22\./m.test(DOM), 'dom-notes 缺陷阱 22（gp-no-menu 假失败的根因）');
  assert.ok(/109\s*<\s*30|`109 < 30`/.test(DOM + SKILL), '手册未写「109 < 30 恒假」这条混口径的算式');
  assert.ok(/selBroken/.test(SKILL + DOM + RUN), '手册未写 H.selBroken 这个确认尺子');
});

await test('E22 stuck 的最低门槛：一次区间点空要重试并逐张定论，不许按整窗坏图数乱记', () => {
  assert.ok(/sel-retry/.test(LIB), 'pumpX2 缺「一次点空先重试一次」这条（重挂期会把整窗判成 unselectable）');
  assert.ok(!/bi\.forEach\(function \(ix\) \{ if \(ps\[ix\] && ps\[ix\]\.id\) L\.stuckIds/.test(LIB),
    'pumpX2 又按整窗坏图下标 bi 写 stuckIds —— 一次点空就造出上百条假阳性（实测 6863 一次写进 109 条）');
  assert.ok(/cand\.forEach\(function \(ix\) \{ if \(ps\[ix\] && ps\[ix\]\.id\) L\.stuckIds/.test(LIB),
    '判 stuck 的候选集要限定在「本批逐张试过的那些」');
  assert.ok(/if \(got < 1\)[\s\S]{0,600}blocked = 'sel-fail'/.test(LIB), '重试+补齐之后才允许 sel-fail');
  assert.ok(/逐张试过|逐张定论/.test(SKILL + DOM), '手册未写「判 stuck 前必须逐张试过」');
  assert.ok(/^23\./m.test(DOM), 'dom-notes 缺「一次区间点空造 stuck 假阳性」这条陷阱');
  assert.ok(/197\s*→\s*66|bad 197/.test(DOM + SKILL + RUN), '未记转换进行中 DOM 重挂的实测形状（6863：两次读数间 197→66）');
});

await test('E23 head-clean 逃生：提交被拦时必须用逐项 HEAD 判「陈旧 broken」，不许把游标卡死', () => {
  const HEADSCRIPT = read('scripts/head_audit.mjs');
  assert.ok(/H\.headAudit = async function/.test(LIB), '逐项 HEAD 原语没在库里（引擎用不到，两处判据还会走偏）');
  assert.ok(/__headAudit[\s\S]{0,200}H\.headAudit\(/.test(HEADSCRIPT), 'head_audit.mjs 还在自己实现一遍审计');
  assert.ok(!/FotoTeam\.Browse\.Item/.test(HEADSCRIPT), '脚本里又出现第二套分页实现（判据必须只有一份）');
  assert.ok(/headClean/.test(LIB), 'submitAndDrain 没有 head-clean 逃生（HEAD 四零仍判 SUBMIT_BLOCKED）');
  assert.ok(/blocked !== 'dialog-blocking'/.test(LIB), '弹窗挡住时不许借 HEAD 放行（那是人工停机点）');
  assert.ok(/if \(r\.blocked !== 'dialog-blocking'\)[\s\S]{0,1800}SUBMIT_BLOCKED/.test(LIB),
    'HEAD 逃生必须只走在「零提交且不干净」这一支，别给正常目录加审计往返');
  assert.ok(/delete L\.needDrain\[String\(node\.id\)\]/.test(LIB), 'head-clean 是全目录结论，欠账要销掉');
  assert.ok(/head-clean-/.test(LIB), 'head-clean 要落一次带来源的 persist 标记');
  // 被拦时也要留证据（2026-11-13 实测 4845：几分钟后 HEAD 四零，台账却说不出当时为什么拦）
  assert.ok(/headDecline/.test(LIB), 'HEAD 逃生没放行时没留下拒绝原因（真缺数 / 探针挂了 / 没装载 分不开）');
  assert.ok(/head-decline-/.test(LIB), 'headDecline 也要落一次带来源的 persist 标记');
  assert.ok(/probe-throw/.test(LIB) && /head-not-green/.test(LIB), '拒绝原因没分「抛错 / 接口报错 / 测过但不绿」三类');
  assert.ok(/headClean/.test(SKILL), 'SKILL 未写 head-clean 逃生口径');
  assert.ok(/headDecline/.test(SKILL), 'SKILL 未写「被拦时留下拒绝原因」的口径');
  assert.ok(/head-clean/.test(SKILL), 'SKILL 未写 head-clean 逃生口径');
  assert.ok(/4902/.test(SKILL + DOM + RUN), '未记 4902 这次实测（HEAD 全绿却被反复拦）');
  assert.ok(/^25\./m.test(DOM), 'dom-notes 缺「broken 是陈旧读数」这条陷阱');
  assert.ok(/陈旧/.test(DOM + SKILL + RUN), '未写明 broken class 可以是转换完成前的陈旧读数');
});

await test('E24 selection-cleared：工具条点击后「选中被清空」必须算已提交（否则每目录白烧一格），但弹窗优先', () => {
  assert.ok(/selection-cleared/.test(LIB), 'genPreview2 没有「选中被清空 ⇒ 已提交」这条签名（4848 一类会记成 sent:0 + SUBMIT_BLOCKED）');
  assert.ok(/clearedReads/.test(LIB) && /sawSelected/.test(LIB), '清空签名没同时统计「选中还在」的读数（拿部分证据放水）');
  assert.ok(/idxs\.length > 0 && clearedReads > 0 && sawSelected === 0/.test(LIB),
    '清空签名必须要求「本批是页面承认选中的」且「每一次读数都 checked:0」');
  assert.ok(/if \(await H\.dialogOpen\(\)\.catch\(\(\) => false\)\)[\s\S]{0,500}selection-cleared/.test(LIB),
    '配额弹窗检查要排在清空签名之前：整批被驳回时绝不能算提交');
  assert.ok(/selection-cleared/.test(SKILL), 'SKILL 未写 selection-cleared 口径');
  assert.ok(/4848/.test(SKILL + DOM + RUN), '未记 4848 这次实测（点了工具条、选中被清空、HEAD 随后四零）');
  assert.ok(/清空/.test(RUN), 'runbooks 的 gp-no-menu 一节未写「提交会清空选中」这条判据');
});

await test('E25 已否掉的两种「不用提交」解释要留在手册里（HEAD 不生成 / 浏览不生成）', () => {
  assert.ok(/^26\./m.test(DOM), 'dom-notes 缺「被拦后自己变干净」这条实测记录');
  assert.ok(/4198/.test(DOM) && /4196/.test(DOM), '未写下两个对照实验的目录号（结论没有出处）');
  assert.ok(/归因未定/.test(DOM), '未标明「生成发生了但归因未定」，容易被读成「不用提交也会好」');
  assert.ok(/nosrc/.test(DOM), '未记 4196 那批卡片是 nosrc（页面连请求都不发），与被拦的 4848 不同状态');
});

await test('未证实的推断不得写进手册（803=旧 token / ReactModal 常态 class）', () => {
  const docs = ALL + README;
  assert.ok(!docs.includes('ReactModal__Body--open'), '手册写入了未证实的 ReactModal 推断');
  assert.ok(!/803\s*=\s*旧/.test(docs), '手册写入了未证实的 803 归因');
});

await test('测试清单与实际文件一致（改引擎必须同步手册计数）', () => {
  const files = fs.readdirSync(HERE).filter((f) => /^test_.*\.mjs$/.test(f)).sort();
  assert.ok(SKILL.includes(files.length + ' 个 `test_*.mjs`'),
    'SKILL.md 的套数与实际不符：实际 ' + files.length + ' 套');
  files.forEach((f) => {
    const short = f.replace(/^test_/, '').replace(/\.mjs$/, '');
    assert.ok(SKILL.includes(short), 'SKILL.md 回归清单缺 ' + short);
  });
});

await test('README 与手册同口径：前台闸 / 五条铁律 / 新脚本 / 实测速率', () => {
  assert.ok(!README.includes('活跃标签页'), 'README 仍写「只在活跃标签页转换」（遮挡同样停机）');
  assert.ok(README.includes('visibilityState'), 'README 未写前台判据 visibilityState');
  assert.ok(!README.includes('三条铁律'), 'README 的铁律条数与 runbooks 不一致');
  assert.ok(README.includes('五条铁律'), 'README 未同步五条铁律');
  assert.ok(/张\/秒/.test(README), 'README 性能数据缺实测转换速率');
  ['head_audit.mjs', 'gap_runner.mjs', 'gap_progress.cjs'].forEach((f) => {
    assert.ok(README.includes(f), 'README 项目结构缺 ' + f);
  });
});

await test('README 的测试计数与 SKILL.md / 实际文件一致', () => {
  const files = fs.readdirSync(HERE).filter((f) => /^test_.*\.mjs$/.test(f));
  const m = SKILL.match(/全绿\s*\*\*(\d+)\s*例/);
  assert.ok(m, 'SKILL.md 未写全绿总例数，无法对账');
  assert.ok(new RegExp(files.length + '\\s*个测试文件').test(README),
    'README 套数与实际不符：实际 ' + files.length + ' 套');
  assert.ok(new RegExp(m[1] + '\\s*(例|个测试用例)').test(README),
    'README 总例数与 SKILL.md 不符：应为 ' + m[1]);
  // 手册数字必须等于**各套件用例数之和**，不是「SKILL 与 README 互相抄一致」就算对。
  // 2026-11-15 实测漏网：新增 scroll_step 8 例 + E38 1 例，手册却写成 406（应 407），
  // 两边一致所以旧断言全绿 —— 加这条把「和」也钉住。
  // 数法：行首的 `test(` / `await test(` 调用点（`function test(` 定义不算）。
  // 不能数自报的 "N passed"：所有套件都是 `${pass} passed` 模板，源码里没有字面数字；
  // 也不能在 doc_coverage 里跑子进程统计 —— 它会递归跑自己。
  let sum = 0;
  files.forEach((f) => {
    const txt = fs.readFileSync(path.join(HERE, f), 'utf8');
    const n = (txt.match(/^[ \t]*(?:await[ \t]+)?test\(/gm) || []).length;
    assert.ok(n > 0, f + ' 数不出用例（行首 test( 调用点），无法对账总例数');
    sum += n;
  });
  assert.equal(Number(m[1]), sum,
    'SKILL.md 总例数 ' + m[1] + ' ≠ 各套件用例之和 ' + sum + '（README 同口径，一起改）');
});

await test('E26 ready() 的接管判据必须认 adopted（kernel 回收后复用活动标签），不能只认 claimed/created', () => {
  assert.ok(/out\.boot\.claimed \|\| out\.boot\.created \|\| out\.boot\.adopted/.test(LIB),
    'ready().ok 漏认 adopted：boot 返回 {adopted} 时 __tab 已绑好却假报接管失败（实测 2026-11-13 装载 v7）');
  assert.ok(/adopted/.test(SKILL), 'SKILL 工作流第 1 步未写 ready() 认 adopted');
  assert.ok(/adopted/.test(README), 'README 启动规范未写 ready().ok 与 adopted 的口径');
});

await test('E27 no-cand 是瞬时读数：pumpX2 必须重拍快照重试，不许当场硬拦（假 p2.done=2 的来源）', () => {
  const SEL = read('scripts/test_sel_integrity.mjs');
  assert.ok(/gp\.reason === 'no-cand' && noCand < 2/.test(LIB), 'pumpX2 不再重试 no-cand —— 零提交硬拦会把「只是选中被清空」的目录判死');
  assert.ok(/var sent = 0,[^;]*noCand = 0/.test(LIB), 'noCand 没在函数顶部声明（重试计数每批都归零 = 死代码）');
  assert.ok(/no-cand retry/.test(LIB), 'no-cand 重试没留日志痕迹，现场无法区分「重试过仍失败」与「一次没试」');
  assert.ok(/blocked = 'gp-' \+ \(\(gp && gp\.reason\)/.test(LIB), '重试耗尽后仍要如实记 blocked（gp-no-cand），别静默吞掉');
  assert.ok(/if \(gp && gp\.reason === 'no-cand' && noCand < 2 && \(Date\.now\(\) - t0\) < budgetMs - /.test(LIB),
    'no-cand 重试没受预算约束 —— 会在格子越线时继续点选');
  assert.ok(/no-cand/.test(SEL), 'test_sel_integrity 没有 no-cand 的行为用例（只靠文档断言钉不住）');
  assert.ok(SKILL.includes('no-cand'), 'SKILL.md 未写 no-cand 的重试口径');
  assert.ok(/^27\./m.test(DOM), 'dom-notes 缺 27（no-cand 当场硬拦造出假「仍坏」）');
  assert.ok(/6867/.test(SKILL + DOM), '未记 6867 这次实测（no-cand 硬拦 → 六次 strike → p2.done=2）');
  assert.ok(/gp-no-cand/.test(RUN), 'runbooks 未写 gp-no-cand 的处置');
});

await test('E28 修复轮以逐项 HEAD 定论：repairPass 不跑 DOM 二轮、不涨 strike、测不到就停', () => {
  const i = LIB.indexOf('H.repairPass = async function');
  assert.ok(i > 0, '库里缺 H.repairPass（照 HEAD 清单补转换的修复轮）');
  const RP = LIB.slice(i, LIB.indexOf('H.pumpX2 = async function', i));
  assert.ok(RP.length > 800, 'repairPass 函数体没抓到，断言范围要改');
  assert.ok(!/H\.audit\(|H\.stSettled\(/.test(RP), '修复轮又去跑 DOM 深度扫/安定闸门（结论必须只来自 HEAD）');
  assert.ok(!/L\.retry\[id\]\s*(\+\+|\+=)/.test(RP), '修复轮又给「仍缺」打 strike —— 排队中的目录会被判成六次仍坏');
  assert.ok(/if \(!h\.n\)/.test(RP) && /rep\.empty\+\+/.test(RP), '纯容器（HEAD 数到 0 条）要有单独的 empty 口径');
  assert.ok(/NO_RESULT/.test(RP) && /return finish\('head-err'\)/.test(RP), '探针没回话必须停机，不能当空目录登记');
  assert.ok(/L\.repairStat\[id\]/.test(RP), '逐目录修复统计没落台账（推进量无法对账）');
  assert.ok(/var g2 = await H\.foregroundGate\(\{ waitMs: 0 \}\)/.test(RP),
    '修复轮只在进门查一次前台 —— 一格 6+ 分钟，中途被遮挡还在继续提交（白烧配额，实测 5007 drain loaded 0/100）');
  assert.ok(/每个目录前/.test(SKILL + RUN + DOM), '手册未写修复轮「每个目录前重过前台闸」');
  assert.ok(/5007/.test(DOM), 'dom-notes 未记 5007 那次「提交后 48s 一张都没转」的遮挡证据');
  assert.ok(fs.existsSync(path.join(HERE, 'test_repair_pass.mjs')), '缺 scripts/test_repair_pass.mjs');
  assert.ok(/repairPass/.test(SKILL), 'SKILL.md 未写修复轮入口 repairPass');
  assert.ok(/repairPass/.test(REC), 'recheck-recipe 的修复配方未指向 repairPass');
  assert.ok(/^28\./m.test(DOM), 'dom-notes 缺 28（DOM 二轮当修复判据的实测代价）');
  assert.ok(/433/.test(DOM + SKILL), '未记「一格 433s 只提交 124 张」这条实测代价');
});

await test('E29 零宽门户不许把开着的配额弹窗滤成 none（ancHidden 只认直接 overlay / 无 fixed 逃逸）', () => {
  const i = LIB.indexOf('H.dialogTexts = async function');
  assert.ok(i > 0, '库里缺 dialogTexts');
  const DT = LIB.slice(i, LIB.indexOf('H.visibleDialog = async function', i));
  assert.ok(/p === el\.parentElement \|\| !fixed/.test(DT),
    'ancHidden 仍把任意零尺寸 mask 祖先当隐藏 —— 开着的配额弹窗（fixed overlay + 零宽门户）会被滤成 none');
  assert.ok(/position === 'fixed'/.test(DT), 'ancHidden 没查 fixed 逃逸：零宽门户裁剪不到 fixed 的 overlay');
  assert.ok(/cs\.display === 'none' \|\| cs\.visibility === 'hidden' \|\| Number\(cs\.opacity\) === 0/.test(DT),
    'style 隐藏（display:none/visibility:hidden/opacity:0）的祖先照旧要算隐藏');
  const DG = read('scripts/test_dialog_guard.mjs');
  assert.ok(/synofoto-modal-with-mask/.test(DG), 'test_dialog_guard 缺零宽门户的假 DOM 场景');
  assert.ok(/开着的配额弹窗不能被零宽门户外壳滤掉/.test(DG), '缺「开着的配额弹窗必须被认出」的行为用例');
  assert.ok(/关着没卸载的用户菜单/.test(DG), '缺「0×0 static overlay 的关闭菜单仍要滤掉」的对照用例（否则关于注销会报 danger）');
  assert.ok(/^29\./m.test(DOM), 'dom-notes 缺 29（零宽门户滤掉开着的配额弹窗）');
  assert.ok(/synofoto-modal-with-mask/.test(SKILL + RUN), 'SKILL/runbooks 未写零宽门户这条实测');
});

await test('E30 hash 导航复用卡死的虚拟列表：H.goto 必须 Escape 关菜单 + 整页 reload（尾部坏图才加载得出）', () => {
  const i = LIB.indexOf('H.goto = async function');
  assert.ok(i > 0, '库里缺 H.goto');
  const GT = LIB.slice(i, LIB.indexOf('H.visibility = async function', i));
  assert.ok(GT.length > 200, 'H.goto 函数体没抓到，断言范围要改');
  const esc = GT.indexOf("press('Escape')"), rel = GT.indexOf('.reload()');
  assert.ok(rel >= 0, 'H.goto 不再整页 reload —— hash 导航复用旧 SPA 视图，虚拟列表卡在首 100 张，尾部坏图永远修不到（实测 6867/6291/6854）');
  assert.ok(/globalThis\.__tab\.reload\(\)/.test(GT), 'reload 必须走 __tab.reload()（整页重载），不是只改 hash');
  assert.ok(esc >= 0 && esc < rel, 'reload 前没先 Escape 关菜单 —— 开着的工具条菜单会让虚拟列表暂停初始化，连 reload 都卡死（实测 6291 排序菜单）');
  assert.ok(GT.lastIndexOf("press('Escape')") > rel, 'reload 后没补一次 Escape 收掉残留菜单/弹窗');
  assert.ok(fs.existsSync(path.join(HERE, 'test_goto_reload.mjs')), '缺 scripts/test_goto_reload.mjs');
  assert.ok(/^30\./m.test(DOM), 'dom-notes 缺 30（hash 导航卡死虚拟列表）');
  assert.ok(/reload/.test(SKILL) && /虚拟列表/.test(SKILL), 'SKILL.md 未写 goto 整页 reload 重新初始化虚拟列表这条');
  assert.ok(/reload/.test(RUN) && /虚拟列表/.test(RUN), 'runbooks 未写 goto reload 的处置');
  assert.ok(/6867|6291/.test(SKILL + DOM), '未记 6867/6291 这次「尾部坏图永远修不到」的实测');
});

await test('E31 覆盖不足不许报 clean/done：pumpX2 首窗推不动且 tot>win 必须记 stuck-window（覆盖闸）', () => {
  // 判据是**跨窗去重覆盖**，不是「翻过几窗」（2026-11-20 修正，见 E42）：列表一次只装 100 条，
  // 前 100 条转好之后 `w > 1` 恒真 ⇒ 每轮都从这里 break，切尺寸/换排序两条解钉路一次都不走 ⇒ 永远零提交。
  assert.ok(/cleanHere && coveredHere\) break/.test(LIB) && /seenHere >= tot/.test(LIB),
    'pumpX2 覆盖闸没了 —— 首窗推不动且 tot>win 时仍 break 报 clean/done，905 项目录首窗 100 张全干净就被判完成、repairPass 每轮 sent:0 零推进');
  assert.ok(!/\(tot <= ps\.length \|\| w > 1\)/.test(LIB),
    '不许退回「翻过几窗就算扫完」的旧判据（w>1）：装载上限 100 条时它恒真，27242 因此永远 window-cap、零提交');
  assert.ok(/\(tot - seenHere\) <= await foldersOnce\(\)/.test(LIB),
    '推不动那条出口没给混合容器留子目录豁免（必须与末尾覆盖闸同源、共用缓存读数）');
  assert.ok(/blocked = 'stuck-window'/.test(LIB), '覆盖不足没如实记 stuck-window（交上层/HEAD 定论，绝不标 done）');
  assert.ok(fs.existsSync(path.join(HERE, 'test_pump_coverage.mjs')), '缺 scripts/test_pump_coverage.mjs');
  const PC = read('scripts/test_pump_coverage.mjs');
  assert.ok(/stuck-window/.test(PC), 'test_pump_coverage 缺「首窗卡死记 stuck-window」的行为用例');
  assert.ok(/^31\./m.test(DOM), 'dom-notes 缺 31（覆盖不足却报 clean/done）');
  assert.ok(/stuck-window/.test(SKILL), 'SKILL.md 未写覆盖闸 stuck-window 这条');
  assert.ok(/stuck-window/.test(RUN), 'runbooks 未写 stuck-window 的处置');
});

await test('E32 卡死虚拟列表的排序重建 best-effort：H.unstickList 开排序点降序、增长或换窗才放行（ok = grew || changed），pumpX2 首窗卡死且 tot>win 自动调一次', () => {
  const i = LIB.indexOf('H.unstickList = async function');
  assert.ok(i > 0, '库里缺 H.unstickList —— reload 救不回已卡死的虚拟列表，尾部坏图永远修不到（实测 6867 reload 后仍 n100/sh1508）');
  const UL = LIB.slice(i, LIB.indexOf('H.grid =', i));
  assert.ok(/降序/.test(UL), 'H.unstickList 没点「降序」—— best-effort 探针须切排序试重建');
  assert.ok(/排序方式/.test(UL), 'H.unstickList 没开排序菜单');
  assert.ok(/after\.sh > before\.sh/.test(UL) && /after\.n > before\.n/.test(UL), 'unstickList 没以 scrollHeight/卡片数增长判 ok（会假报成功）');
  assert.ok(/await H\.unstickList\(\)/.test(LIB), 'pumpX2 没调 H.unstickList');
  assert.ok(/!unstuck && tot > ps\.length/.test(LIB), 'pumpX2 没在「首窗卡死且 tot>win」时只试一次 unstick');
  assert.ok(fs.existsSync(path.join(HERE, 'test_unstick_list.mjs')), '缺 scripts/test_unstick_list.mjs');
  const ULT = read('scripts/test_unstick_list.mjs');
  assert.ok(/stuck-window/.test(ULT) && /降序/.test(ULT), 'test_unstick_list 缺「重建后提交尾部 / 救不回仍 stuck-window」的行为用例');
  assert.ok(/^32\./m.test(DOM), 'dom-notes 缺 32（排序重建卡死虚拟列表）');
  assert.ok(/unstickList/.test(SKILL) && /降序/.test(SKILL), 'SKILL.md 未写 H.unstickList 排序重建这条');
  assert.ok(/unstickList/.test(RUN) && /降序/.test(RUN), 'runbooks 未写 unstickList 排序重建的处置');
});

await test('E33 可见性排查两处补漏：Git Bash 下 inline PowerShell 查询被 $var 展开报错（改 .ps1/-File）；flag 在仍 hidden 用 OS 层 IsIconic 复核最小化', () => {
  // ① Git Bash 坑：inline -Command 里的 $p/$_ 先被 bash 展开成空 → EmptyPipeElement
  assert.ok(/Git Bash/.test(RUN), 'runbooks 未写 Git Bash 下 inline PowerShell 查询的 $var 展开坑');
  assert.ok(/EmptyPipeElement/.test(RUN), 'runbooks 未记 Git Bash 展开 $var 后的实测报错 EmptyPipeElement');
  assert.ok(/\.ps1/.test(RUN) && /-File/.test(RUN), 'runbooks 未给 .ps1 + -File 的 Git Bash 替代写法');
  assert.ok(/[Bb]ash[\s\S]{0,80}展开/.test(RUN), 'runbooks 未说明 bash 先展开 $ 变量这个根因');
  // ② flag 在仍 hidden：OS 层 EnumWindows/IsIconic 复核是否最小化（谨慎，不写 getWindows 一定 stale）
  assert.ok(/EnumWindows/.test(RUN) && /IsIconic/.test(RUN), 'runbooks 未写 OS 层 EnumWindows/IsIconic 复核最小化');
  assert.ok(/最小化[\s\S]{0,160}(复核|确认|IsIconic)/.test(RUN), 'runbooks 未把 IsIconic 与「确认是否最小化」挂钩');
  assert.ok(!/getWindows[\s\S]{0,40}(一定|总是|必然)\s*(stale|漏|错)/.test(RUN), 'runbooks 把未证实的「getWindows 一定 stale」写成了事实');
});

await test('E34 needDrain 护栏：整目录已提交（subm 覆盖 total）只 HEAD 复验不空跑 pumpX2，部分提交仍 pump（防漏修）', () => {
  const i = LIB.indexOf('H.repairPass = async function');
  assert.ok(i > 0, '库里缺 H.repairPass');
  const RP = LIB.slice(i, LIB.indexOf('H.pumpX2 = async function', i));
  assert.ok(/headOnly/.test(RP), 'repairPass 没有 needDrain 护栏：整目录已提交还空跑 pumpX2，烧光预算挡住后面未提交的目录');
  assert.ok(/Object\.keys\(L\.subm\[id\] \|\| \{\}\)\.length >= nd\.total/.test(RP), '护栏判据不是「subm 累计条目数 >= needDrain.total（HEAD 直属条目数）」');
  assert.ok(/rep\.headOnly\+\+/.test(RP), 'headOnly 没计数（无法对账省了多少空跑）');
  const RT = read('scripts/test_repair_pass.mjs');
  assert.ok(/部分提交/.test(RT) && /headOnly/.test(RT), 'test_repair_pass 缺「整目录已提交只 HEAD / 部分提交仍 pump」的行为用例');
  assert.ok(/整目录已提交/.test(SKILL) && /headOnly/.test(SKILL), 'SKILL.md 未写 needDrain 护栏');
  assert.ok(/不空跑|不再空跑/.test(SKILL), 'SKILL.md 未写明整目录已提交不再空跑 pumpX2');
  assert.ok(/needDrain 护栏/.test(RUN), 'runbooks 未写 needDrain 护栏');
});

await test('E35 headOnly 不受 pumpMs 预算闸：整目录已提交只需 HEAD 预留排得下（room>=0）即放行，短 deadline 纯 HEAD 复验/登记不再误停 budget', () => {
  const i = LIB.indexOf('H.repairPass = async function');
  const RP = LIB.slice(i, LIB.indexOf('H.pumpX2 = async function', i));
  assert.ok(/room < \(headOnly \? 0 : pumpMs\)/.test(RP), '预算闸没有按 headOnly 分流：headOnly 不 pump 却仍被 pumpMs 闸拦下（短 deadline 纯 HEAD 复验误停 budget/seen:0）');
  assert.ok(RP.indexOf('var headOnly') < RP.indexOf("return finish('budget')"), 'headOnly 判定仍在预算闸之后：闸先 finish(budget) 就永远轮不到 headOnly 分流');
  const RT = read('scripts/test_repair_pass.mjs');
  assert.ok(/紧预算/.test(RT) && /headOnly/.test(RT), 'test_repair_pass 缺「headOnly 紧预算仍 HEAD 复验」的行为用例');
  assert.ok(/pumpMs 预算闸/.test(SKILL) && /room\s*>=\s*0/.test(SKILL), 'SKILL.md 未写 headOnly 不受 pumpMs 预算闸（只需 room>=0）');
  assert.ok(/pumpMs 预算闸/.test(RUN), 'runbooks 未写 headOnly 不受 pumpMs 预算闸');
});

await test('E36 程序化滚动不是「一律推不动」：只有卡死态（sh 钉死 1508）推不动，reload 重新初始化后写 scrollTop 能逐窗加载尾部；缺口可能在中段，必须逐窗扫', () => {
  const i = LIB.indexOf('H.listProbe = async function');
  assert.ok(i > 0, '库里缺 H.listProbe');
  const BLOCK = LIB.slice(LIB.lastIndexOf('/*', i), i);
  assert.ok(/卡死态/.test(BLOCK) && /scrollTop/.test(BLOCK),
    'LIB 注释仍把「滚动推不动」写成无条件结论，没区分卡死态与已重新初始化的列表');
  assert.ok(/1508/.test(BLOCK), 'LIB 注释没写卡死态判据数字 scrollHeight 1508');
  assert.ok(/程序化滚动/.test(DOM) && /卡死态/.test(DOM), 'dom-notes 未纠偏程序化滚动结论');
  assert.ok(/143→231/.test(DOM) && /4010→6512/.test(DOM),
    'dom-notes 缺实测数字（挂载 143→231、scrollHeight 4010→6512）');
  assert.ok(/中段/.test(DOM) && /逐窗扫/.test(DOM),
    'dom-notes 未写「最尾部可能全好、缺口在中段 ⇒ 必须逐窗扫」');
  assert.ok(!/架构性阻塞未解/.test(DOM),
    'dom-notes 仍留着已被实测推翻的「尾部架构性阻塞未解」结论');
  assert.ok(/程序化滚动/.test(SKILL) && /逐窗扫/.test(SKILL),
    'SKILL.md 未同步程序化滚动与逐窗扫口径');
  assert.ok(/scrollTop/.test(RUN) && /逐窗扫/.test(RUN),
    'runbooks 未给可跑的程序化滚动逐窗扫配方');
});

await test('E37 大目录钉死的根因是预览尺寸：small + 新鲜初始化钉死 sh1508、medium 能分页；pumpX2/audit 必须调 sizeMedium，解钉先于排序重建', () => {
  assert.ok(/H\.sizeMedium = async function/.test(LIB), '库里缺 H.sizeMedium');
  const i = LIB.indexOf('H.thumbSize = async function');
  assert.ok(i > 0, '库里缺 H.thumbSize');
  const BLOCK = LIB.slice(LIB.lastIndexOf('/*', i), i);
  assert.ok(/新鲜初始化/.test(BLOCK) && /已分页/.test(BLOCK),
    'LIB 注释没区分「新鲜初始化 + small 才钉死」与「已分页态切 small 不钉死」（后者是第一次 A/B 看错的原因）');
  assert.ok(/1508/.test(BLOCK) && /2526/.test(BLOCK) && /6970/.test(BLOCK),
    'LIB 注释缺实测数字：small 钉死 1508、medium 新鲜初始化 2526 → 滚动后 6970');
  const PX = LIB.slice(LIB.indexOf('H.pumpX2 = async function'), LIB.indexOf('H.workerX2 = async function'));
  assert.ok(/tot > 120 && win < 120\) \{ await H\.sizeMedium\(\)/.test(PX),
    'pumpX2 大目录分支仍调 sizeSmall —— 等于自己把需要逐窗扫的列表钉死');
  assert.ok(!/await H\.sizeSmall\(\)/.test(PX), 'pumpX2 里还留着 sizeSmall 调用');
  assert.ok(PX.indexOf("push('size-medium") < PX.indexOf('await H.unstickList()'),
    '解钉顺序错了：必须先试切 medium（实测有效）再退回排序重建（实测不可靠）');
  const AU = LIB.slice(LIB.indexOf('H.audit = async function'), LIB.indexOf('H.synoToken = async function'));
  assert.ok(/await H\.sizeMedium\(\)/.test(AU) && !/await H\.sizeSmall\(\)/.test(AU),
    'audit 大目录分支仍调 sizeSmall，只读复检的 swept 会永远停在首窗');
  assert.ok(/34\. \*\*/.test(DOM), 'dom-notes 缺陷阱 34（预览尺寸根因）');
  assert.ok(/新鲜初始化/.test(DOM) && /2526/.test(DOM) && /6970/.test(DOM),
    'dom-notes 陷阱 34 缺「新鲜初始化」限定与实测数字');
  assert.ok(/已分页/.test(DOM), 'dom-notes 未写「已分页态切 small 不钉死」这条反例');
  assert.ok(/medium/.test(SKILL) && /钉死/.test(SKILL),
    'SKILL.md 未把「进目录先调小预览尺寸」限定成「需要逐窗扫的大目录必须 medium」');
  assert.ok(/medium/.test(RUN) && /逐窗扫/.test(RUN), 'runbooks 逐窗扫配方未写尺寸前提');
  const ST = read('scripts/test_size_trap.mjs');
  assert.ok(/钉死/.test(ST) && /sizeMedium/.test(ST) && /stuck-window/.test(ST),
    'test_size_trap 缺行为用例（尺寸选择 / 解钉 / 覆盖闸不许削弱）');
});

await test('E38 pageDown 静默失效的根因是焦点/调用顺序：推进一律写有界 scrollTop，键盘只作退化路径', () => {
  const i = LIB.indexOf('H.pageDown = async function');
  assert.ok(i > 0, '库里缺 H.pageDown');
  const PD = LIB.slice(i, LIB.indexOf('/* ---------- 虚拟列表的两种状态', i));
  assert.ok(/s\.scrollTop = s\.scrollTop \+ step/.test(PD),
    'pageDown 仍只按键盘：焦点不在滚动容器时静默失效（实测 6 支目录零推进）');
  assert.ok(/clientHeight/.test(PD) && /Math\.max\(400/.test(PD),
    'pageDown 步长没有按视口取有界值');
  assert.ok(!/scrollTop = s?\.?scrollHeight/.test(PD),
    'pageDown 一口气拖到底了：会跳过中段窗口，而实测缺口常在中段');
  assert.ok(/press\('PageDown'\)/.test(PD), 'pageDown 丢了容器缺失/桥抛错时的键盘退化路径');
  const BLOCK = LIB.slice(LIB.lastIndexOf('/*', i), i);
  assert.ok(/顺序/.test(BLOCK) && /Escape/.test(BLOCK) && /焦点/.test(BLOCK),
    'LIB 注释没写根因是调用顺序（thumbSize 末尾 Escape 把焦点挪出滚动容器），而不是尺寸或目录');
  assert.ok(/2526/.test(BLOCK) && /6970/.test(BLOCK),
    'LIB 注释缺 A/B 实测数字（零推进 2526 vs 写入后分页 6970）');
  assert.ok(/35\. \*\*/.test(DOM), 'dom-notes 缺陷阱 35（pageDown 焦点根因）');
  assert.ok(/焦点/.test(DOM) && /顺序/.test(DOM),
    'dom-notes 仍把 PageDown 写成「按目录碰运气」，没给出焦点/顺序根因');
  assert.ok(!/有时能推进、有时一步都不动/.test(SKILL),
    'SKILL.md 仍留着已被 A/B 定根因的「PageDown 有时能推进有时不动」旧口径');
  assert.ok(/焦点/.test(SKILL) && /scrollTop/.test(SKILL),
    'SKILL.md 未同步「推进一律写 scrollTop、键盘只在焦点落在容器里才有效」');
  assert.ok(/clientHeight/.test(RUN) && /有界|一个视口/.test(RUN),
    'runbooks 逐窗扫配方未写有界步长（不许 scrollTop=scrollHeight）');
  const SS = read('scripts/test_scroll_step.mjs');
  assert.ok(/scrollTop/.test(SS) && /PageDown/.test(SS) && /沙箱/.test(SS),
    'test_scroll_step 缺行为用例（真实执行 evaluate 源码对假 DOM，不是断言 mock 调用）');
});

await test('E39 pumpX2 翻窗上限按实测步长标定，且 maxWin 用尽必须过覆盖闸（不许假 clean/done）', () => {
  const i = LIB.indexOf('H.pumpX2 = async function');
  assert.ok(i > 0, '库里缺 H.pumpX2');
  const PX = LIB.slice(i, LIB.indexOf('H.workerX2 = async function', i));
  // ① 跨窗去重数覆盖，不再只看最后一窗
  assert.ok(/var seen = \{\}/.test(PX) && /mark\(p2\)/.test(PX),
    'pumpX2 没有跨窗去重的 seen/mark：判「扫完没有」只看最后一窗就是假干净的来源');
  assert.ok(/swept: seenN/.test(PX), 'pumpX2 没把 swept 写进台账证据（事后对账要用）');
  // ② maxWin 按实测 ~27 张/步标定，不是按窗口容量 win*0.7
  assert.ok(!/win \* 0\.7/.test(PX),
    'maxWin 仍按 win*0.7≈57 张/步标定：pageDown 实测只推进 ~27 张，6298 因此算出 7 窗而实需 11');
  assert.ok(/Math\.ceil\(tot \/ 20\)/.test(PX), 'maxWin 没按保守 20 张/步重标');
  const CMT = PX.slice(PX.indexOf('var sent = 0'), PX.indexOf('for (; w <= maxWin'));
  assert.ok(/6298/.test(CMT) && /314/.test(CMT) && /27/.test(CMT),
    'maxWin 注释缺现场数字（6298：314 项 / 窗口 80，旧式 7 窗 vs 实需 11）');
  // ③ maxWin 用尽 / 窗口读空这两条出口必须过覆盖闸
  assert.ok(/blocked = 'window-cap'/.test(PX),
    'maxWin 用尽仍留 blocked=null：尾部没扫到也报 clean/done（trap 31 那道闸没守住的另一个出口）');
  assert.ok(/clean: \(sent === 0 && fin === 0 && covered && !nosrcWin\)/.test(PX),
    'clean 没把覆盖与 nosrc 第三态算进去：零提交 + 最后一窗干净 ≠ 全目录干净');
  // ④ total 含子目录卡片而 seen 只数图片瓦片 ⇒ 混合容器不许假拦
  assert.ok(/H\.st\(\)\)\.folders/.test(PX) && /tot - seenN <= fo/.test(PX),
    '覆盖闸没给混合容器留子目录豁免：3361（5 图 + 9 子目录 / total 14）会被永远判成没扫完');
  assert.ok(/window-cap/.test(LIB.slice(LIB.indexOf('H.workerX2 = async function'), LIB.indexOf('H.audit = async function'))),
    'workerX2 的 bad 分类没认 window-cap：新停机原因会被当成没事');
  assert.ok(/36\. \*\*/.test(DOM), 'dom-notes 缺陷阱 36（maxWin 标定 + 覆盖闸出口）');
  assert.ok(/window-cap/.test(SKILL), 'SKILL.md 未写 window-cap 这条停机原因');
  const WC = read('scripts/test_window_cap.mjs');
  assert.ok(/314/.test(WC) && /905/.test(WC) && /window-cap/.test(WC),
    'test_window_cap 缺现场形状用例（6298 的 314/80/27 与 6867 的 905/81/27）');
});

await test('E40 直选不滚动，但重拍快照认选中仍保留作防御（DOM 重挂滚走窗口时不许拿失效下标造假 no-cand）', () => {
  const i = LIB.indexOf('H.pumpX2 = async function');
  assert.ok(i > 0, '库里缺 H.pumpX2');
  const PX = LIB.slice(i, LIB.indexOf('H.workerX2 = async function', i));
  const s = PX.indexOf('var sel = await H.selBrokenIds');
  const c = PX.indexOf('var on = await H.checkedIdx');
  assert.ok(s > 0 && c > s, 'pumpX2 的选择→认选中顺序变了，E40 的切片失效');
  const BETWEEN = PX.slice(s, c);
  // ① 选择之后必须重拍快照，并按首尾卡片 id 判窗口有没有被滚走
  assert.ok(/H\.parse\(await H\.snap\(\)\)/.test(BETWEEN),
    '选择之后没有重拍快照：selBrokenIds 本身不滚动，但转换中 DOM 重挂仍可能把虚拟窗口滚走，选择前的下标随即失效');
  assert.ok(/shifted/.test(BETWEEN) && /ps0\[0\]\.id/.test(BETWEEN),
    '没有按首尾卡片 id 判「窗口动了没有」：动了还沿用旧 cand 就是 sent:0 的根因');
  // ② 窗口动了就在**新窗口**全扫认选中；探针没读数时退回空集，不许拿失效下标假装选中
  assert.ok(/var ask = shifted \? ps\.map/.test(PX),
    '窗口滚走后仍只问选择前那批 cand 下标（实测问 76..102 而选中的在 4..66 ⇒ []）');
  assert.ok(/on = shifted \? \[\] : cand/.test(PX),
    '窗口滚走且探针读不到时退回了 cand：没有证据宁可 no-cand 重试，也不许假装选中');
  // ③ 滚出窗外的原候选不是「点不动」，不许记 stuck（假阳性）
  assert.ok(/want\[String\(ps\[ix\]\.id\)\]/.test(PX),
    'stuck 判定没限定在「原候选 id 仍在新窗口里」：滚出窗外的会被误记 unselectable');
  // ④ 注释必须带现场硬数字，否则后人看不出这不是「选中丢失」
  const CMT = PX.slice(PX.lastIndexOf('if (got < 1) {', PX.indexOf('var ps0 = ps')), PX.indexOf('var ps0 = ps'));
  assert.ok(/6298/.test(CMT) && /2109/.test(CMT) && /3940/.test(CMT),
    'LIB 注释缺现场数字（6298：scrollTop 2109→3940、选中 63 张落在新窗口 4..66）');
  assert.ok(/37\. \*\*/.test(DOM), 'dom-notes 缺陷阱 37（选择滚动使快照下标失效）');
  assert.ok(/sel-shift/.test(SKILL) || /下标失效/.test(SKILL),
    'SKILL.md 未写「选择会滚走虚拟窗口、必须重拍快照认选中」这条判读规则');
  const SS = read('scripts/test_sel_shift.mjs');
  assert.ok(/shift/.test(SS) && /no-cand/.test(SS) && /checkedIdx/.test(SS),
    'test_sel_shift 缺现场形状用例（选择滚动后必须仍提交，且回归保护 shift=0 口径不变）');
});

await test('E41 坏图非连续时不许区间过选：pumpX2 用 selBrokenIds 按 id 直选（不滚动、不连带好图）', () => {
  // ① 直选原语必须在库里，且本身不滚动虚拟列表（滚动会让快照下标失效，见 E40）
  const j = LIB.indexOf('H.selBrokenIds = async function');
  assert.ok(j > 0, '库里缺 H.selBrokenIds 直选原语');
  const SB = LIB.slice(j, LIB.indexOf('H.genToolbar = async function', j));
  assert.ok(!/scrollIntoView/.test(SB), 'selBrokenIds 滚动了虚拟列表（直选必须不滚动，否则下标失效）');
  assert.ok(/synofoto-item-image-broken/.test(SB) && /select-button/.test(SB),
    'selBrokenIds 没按「坏图 + select-button」直选（好图不碰、已选中不再点）');
  // ② pumpX2 的选择必须走直选，不许退回 selSpan3 的 Shift 区间（区间会连带首末之间的好图）
  const i = LIB.indexOf('H.pumpX2 = async function');
  const PX = LIB.slice(i, LIB.indexOf('H.workerX2 = async function', i));
  assert.ok(/var sel = await H\.selBrokenIds/.test(PX), 'pumpX2 没用 selBrokenIds 直选');
  assert.ok(!/await H\.selSpan3\(/.test(PX),
    'pumpX2 仍用 selSpan3 区间选择（坏图非连续时会过选连带好图，挤占 120 配额）');
  // ③ 回归套必须钉住「非连续坏图」这个现场形状（连续坏图永远暴露不了过选）
  const SBI = read('scripts/test_sel_broken_ids.mjs');
  assert.ok(/c2/.test(SBI) && /c7/.test(SBI) && /过选/.test(SBI),
    'test_sel_broken_ids 缺非连续坏图过选用例（c2/c7 中间夹好图）');
  // ④ 手册必须把这条实测规则写下来
  assert.ok(/38\. \*\*/.test(DOM), 'dom-notes 缺陷阱 38（区间过选连带好图）');
  assert.ok(/过选|直选/.test(SKILL), 'SKILL.md 未写「按 id 直选坏图、不区间过选」这条判读规则');
});

await test('E42 列表一次只装 100 条（与预览尺寸无关）：降序换窗按窗口身份认，覆盖不足不许从「窗口干净」收工', () => {
  // ① listProbe 必须回报窗口首尾卡片 id —— id 写在 **class** 上，不是 data-testid（实测后者命中 0 个）
  const i = LIB.indexOf('H.listProbe = async function');
  assert.ok(i > 0, '库里缺 H.listProbe');
  const LP = LIB.slice(i, LIB.indexOf('H.unstickList = async function', i));
  assert.ok(/\[class\*="file-draggable-zone-"\]/.test(LP),
    'listProbe 没用 [class*="file-draggable-zone-"] 取卡片 id（data-testid 那条实测命中 0 个）');
  assert.ok(/first: f, last: l/.test(LP), 'listProbe 没回报窗口首尾 id：换序成功就没法认');
  // ② unstickList：ok = grew || changed。降序只是把同样 100 条换成另一头，sh/n 都不变，
  //    旧 growth-gate 判 ok:false ⇒ pumpX2 丢弃这次其实有用的换序（27242 缺的 9 条只在降序窗口里）
  const j = LIB.indexOf('H.unstickList = async function');
  const UL = LIB.slice(j, LIB.indexOf('H.grid =', j));
  assert.ok(/ok: grew \|\| changed/.test(UL) && /changed: changed/.test(UL),
    'unstickList 仍只按增长判 ok：装载上限下换窗不长高，有用的降序会被当失败丢弃');
  assert.ok(/after\.first != null && before\.first != null/.test(UL),
    'changed 没有「两边都读到 id」的前提：旧探针只回 {n,sh,st} 时会假报成功');
  assert.ok(/String\(after\.last\) !== String\(before\.last\)/.test(UL),
    'changed 只比首卡片 id：末卡片换了（窗口另一头）同样算换窗');
  const PX = LIB.slice(LIB.indexOf('H.pumpX2 = async function'), LIB.indexOf('H.workerX2 = async function'));
  assert.ok(/changed: u && u\.changed/.test(PX), 'pumpX2 的 unstick 日志没记 changed（离线分不清换窗与长高）');
  // ③ 手册必须把「装载上限与尺寸无关」和「降序才是杠杆」写下来，并把陷阱 34 的口径收窄
  assert.ok(/^39\./m.test(DOM), 'dom-notes 缺陷阱 39（装载上限 100 条 + 降序换窗）');
  assert.ok(/2456/.test(DOM) && /1438/.test(DOM),
    'dom-notes 缺实测数字：medium sh 2456 / small sh 1438 都只装 100 条');
  assert.ok(/473964/.test(DOM) && /473973/.test(DOM),
    'dom-notes 缺降序换窗的实测 id 区间（升序 473964–474063 / 降序 473973–474072）');
  const T34 = DOM.slice(DOM.indexOf('34. **'), DOM.indexOf('35. **'));
  assert.ok(/2026-11-20/.test(T34) && /39/.test(T34),
    'dom-notes 陷阱 34 未按 2026-11-20 实测收窄（仍写成所有大目录钉死的唯一真根因，应指向陷阱 39）');
  assert.ok(/与预览尺寸无关/.test(SKILL) && /降序/.test(SKILL),
    'SKILL.md 未写「一次只装 100 条、与预览尺寸无关，降序换窗才是杠杆」');
  assert.ok(/mount_cap/.test(SKILL), 'SKILL.md 回归清单缺 mount_cap');
  // ④ 回归套必须钉住现场形状（109 项 / 只装 100 / 缺的 9 条在 id 最大那一截）
  const MC = read('scripts/test_mount_cap.mjs');
  assert.ok(/27242/.test(MC) && /109/.test(MC) && /降序/.test(MC),
    'test_mount_cap 缺现场形状用例（27242：109 项只装 100、降序换窗后必须提交尾部 9 条）');
  assert.ok(/解钉/.test(MC) && /stuck-window/.test(MC),
    'test_mount_cap 缺「必须去试解钉 / 解钉失败仍如实 stuck-window」的行为用例');
});

await test('E43 解钉必须方向感知：排序方向跨 reload 保留，已降序时再点降序是空操作 ⇒ 先读当前方向再点相反那一项', () => {
  // ① 读方向的原语必须在库里，判据来自只读 A/B 取证的图标标记（选中项 upload-on-btn-icon / 另一项 empty-icon）
  const i = LIB.indexOf('H.sortDir = async function');
  assert.ok(i > 0, '库里缺 H.sortDir —— 读不出当前方向就只能固定点降序，已降序的页面永远解不了钉');
  const SD = LIB.slice(i, LIB.indexOf('H.unstickList = async function', i));
  assert.ok(/empty-icon/.test(SD) && /升序/.test(SD) && /降序/.test(SD),
    'H.sortDir 没按「选中项图标非 empty-icon」判当前方向（实测两项没有 aria-checked/aria-selected/role 可依赖）');
  assert.ok(/"asc"/.test(SD) && /"desc"/.test(SD) && /null/.test(SD),
    'H.sortDir 必须回 asc/desc/null：读不出时不许猜方向');
  // ② unstickList 先读方向再点**相反**那一项；读不出退回降序，且不拖垮整次解钉
  const j = LIB.indexOf('H.unstickList = async function');
  const UL = LIB.slice(j, LIB.indexOf('H.grid =', j));
  assert.ok(/readDir/.test(UL) && /clickAsc/.test(UL),
    'unstickList 仍固定点降序：页面已是降序时那是空操作，最旧那一截永远修不到');
  assert.ok(/dir === 'desc' \? 'asc' : 'desc'/.test(UL), 'unstickList 没按当前方向选相反那一项');
  assert.ok(/catch \(e\) \{ dir = null; \}/.test(UL),
    '方向探针抛错没被吞成 null：读方向失败会把本来能救回的一次解钉整体拖成 ok:false');
  assert.ok(/dir: dir, want: want/.test(UL), 'unstickList 没回报 dir/want（离线分不清当时哪个方向、点了哪一头）');
  const PX = LIB.slice(LIB.indexOf('H.pumpX2 = async function'), LIB.indexOf('H.workerX2 = async function'));
  assert.ok(/dir: u && u\.dir/.test(PX) && /want: u && u\.want/.test(PX), 'pumpX2 的 unstick 日志没记 dir/want');
  // ③ 手册必须写下标记取证与「已修」，不许再留「未改，待点头」的旧局限
  assert.ok(/upload-on-btn-icon/.test(DOM) && /H\.sortDir/.test(DOM) && /方向感知/.test(DOM),
    'dom-notes 陷阱 39 缺方向标记取证（upload-on-btn-icon / empty-icon）与 H.sortDir 的已修口径');
  assert.ok(!/未改，待点头/.test(DOM) && !/未改，待点头/.test(RUN),
    'dom-notes/runbooks 仍把方向盲写成「未改，待点头」的已知局限（已按 TDD 修）');
  assert.ok(/H\.sortDir/.test(SKILL) && /方向感知/.test(SKILL), 'SKILL.md 未写「解钉必须方向感知」这条');
  assert.ok(/升序/.test(RUN) && /方向/.test(RUN), 'runbooks 未写已降序时切回升序的处置');
  // ④ 回归套必须钉住「已降序」现场形状与读不出方向的退路
  const ULT = read('scripts/test_unstick_list.mjs');
  assert.ok(/H\.sortDir/.test(ULT) && /clickAsc/.test(ULT) && /upload-on-btn-icon/.test(ULT),
    'test_unstick_list 缺方向感知用例（sortDir 页内源码实跑 + 已降序必须点升序）');
  const MC = read('scripts/test_mount_cap.mjs');
  assert.ok(/startPhase/.test(MC) && /badAt/.test(MC) && /dirReadable/.test(MC),
    'test_mount_cap 缺「进目录已是降序 / 方向读不出 / 点了也不换窗」三种形状');
});

await test('E44 README 与引擎同口径：直选首选 / 装载上限 / 方向感知解钉 / 覆盖闸 / adopted 已认', () => {
  // ① 选择方式：区间 Shift 会过选 + 滚走虚拟窗口，README 不许再把它当推荐方式
  assert.ok(!/区间选择[^\n]*推荐/.test(README),
    'README 仍把「区间选择」当推荐方式（坏图非连续时会连带好图挤占 120 配额，且 scrollIntoView 滚走窗口使下标失效）');
  assert.ok(/首选[^\n]{0,40}selBrokenIds/.test(README),
    'README 未写首选 H.selBrokenIds 按 id 直选（不滚动、不过选）');
  // ② 核心概念必须写装载上限：一次只装 100 条、与预览尺寸无关、装哪一头由排序决定
  assert.ok(/装载上限/.test(README) && /100 条/.test(README) && /与预览尺寸无关/.test(README),
    'README 核心概念缺「列表一次只装 100 条、与预览尺寸无关」（陷阱 39），读者会以为切 medium 就能扫到尾部');
  // ③ 解钉必须方向感知，且覆盖不足不许 clean/done
  assert.ok(/H\.sortDir/.test(README) && /相反|另一个方向|升序↔降序/.test(README),
    'README 未写方向感知解钉（H.sortDir 读当前方向后点相反那一项）');
  assert.ok(/seen>=tot/.test(README) && /window-cap/.test(README) && /stuck-window/.test(README),
    'README 未写覆盖闸口径（跨窗去重 seen>=tot 才算扫完，否则 window-cap / stuck-window，不许 clean/done）');
  // ④ ready().ok 早已认 adopted（库 + boot_adopt 回归钉住），README/SKILL 不许再写成「判据漏项」
  assert.ok(!/adopted 不算 ok/.test(README),
    'README 仍写「adopted 不算 ok 是库的判据漏项」—— 库里 out.ok 已认 claimed||created||adopted');
  assert.ok(!(SKILL + README).includes('只认 `claimed || created`'),
    'SKILL/README 仍写 ready().ok 只认 claimed||created（与库和 boot_adopt 回归矛盾）');
  assert.ok(/三种归属/.test(README), 'README 启动规范未写 ready().ok 认三种归属（claimed/created/adopted）');
});

await test('E45 references 也不许把「ready().ok 不认 adopted」当现状（历史口径必须标注已修）', () => {
  // E26/E44 只钉了库与 SKILL/README，references 里还留着旧口径（陷阱 15、重启连带坑、
  // runbooks「只剩门户标签」），读者照它排查会去修一个不存在的故障。
  assert.ok(/out\.boot\.claimed \|\| out\.boot\.created \|\| out\.boot\.adopted/.test(LIB),
    '库里 out.ok 未认 adopted，E45 的前提失效');
  const stale = /不认 adopted|adopted 不算 ok|只认 `claimed \|\| created`|判定是 `claimed \|\| created`|ready\(\)\.ok=false|ready\(\)\.ok` 是 `false`/;
  const hist = /历史|曾|现已修|已修|boot_adopt/;
  [['SKILL.md', SKILL], ['README.md', README], ['dom-notes', DOM], ['runbooks', RUN], ['recheck-recipe', REC]]
    .forEach(([name, txt]) => {
      txt.split('\n').forEach((line, i) => {
        if (!/adopted/.test(line)) return;
        assert.ok(!stale.test(line) || hist.test(line),
          name + ' 第 ' + (i + 1) + ' 行仍把「ok 不认 adopted」当现状（须写成历史口径并注明已修 / boot_adopt 回归）：'
          + line.trim().slice(0, 80));
      });
    });
  assert.ok(/boot_adopt|现已修|已修/.test(DOM), 'dom-notes 未记 adopted 判据已修（只删旧句不留修正记录，读者无从对账）');
  assert.ok(/boot_adopt|现已修|已修/.test(RUN), 'runbooks 未记 adopted 判据已修');
});

await test('E46 nosrc 是第三态（既不 loaded 也不 broken）：按 broken 过滤的选择整目录空转，必须按 id 强选', () => {
  // ① 引擎现状锚点：selBrokenIds 仍按 broken 过滤 ⇒ nosrc 卡片它一张都选不到。
  //    文档必须写明这条局限 + 手工强选配方，别让人把 stuck-window 当成「页面拒绝提交」。
  const j = LIB.indexOf('H.selBrokenIds = async function');
  assert.ok(j > 0, '库里缺 H.selBrokenIds');
  const SB = LIB.slice(j, LIB.indexOf('H.genToolbar = async function', j));
  assert.ok(/synofoto-item-image-broken/.test(SB), 'selBrokenIds 的 broken 过滤变了，本断言要跟着改');
  // ② 现场读数与台账签名必须写进 dom-notes（陷阱 40）
  assert.ok(/^40\./m.test(DOM), 'dom-notes 缺陷阱 40（nosrc 第三态 ⇒ broken 过滤空转）');
  const T40 = DOM.slice(DOM.indexOf('40. **'), DOM.indexOf('41. **'));
  assert.ok(/nosrc:81/.test(T40) && /29957/.test(T40),
    '陷阱 40 缺现场读数 {all:81,bad:0,loaded:0,nosrc:81}（29957）');
  assert.ok(/stuck-window/.test(T40) && /sent:0/.test(T40),
    '陷阱 40 未写空转的台账签名（反复 stuck-window + sent:0，而 HEAD 仍全缺）');
  assert.ok(/强选|强制选中/.test(T40) && /genToolbar/.test(T40),
    '陷阱 40 未给「按条目 id 强选（绕过 broken 过滤）+ H.genToolbar 提交」的配方');
  assert.ok(/selection-cleared/.test(T40), '陷阱 40 未写强选提交被受理的签名（点击后选中清零）');
  // ③ 本窗贪心：页面排序与 API takentime 升序不同源，按批次前 N 条切会反复提交同样几张
  assert.ok(/贪心/.test(T40) && /takentime/.test(T40),
    '陷阱 40 未写「本窗贪心选（凡是还缺的就选，选满上限为止）」而不是按 takentime 切前 N 条');
  // ④ 进目录要重试：单次 not-rendered / {all:0,total:null} 不能当「目录空 / 不可达」
  assert.ok(/total:null/.test(T40) && /重试/.test(T40),
    '陷阱 40 未写大目录 H.goto 需重试（{all:0,total:null} 不是空目录）');
  // ⑤ SKILL / README 的坏图判定口径必须收窄到「nosrc 是第三态」
  const bullet = SKILL.split('\n').find((l) => l.startsWith('- 坏图判定：'));
  assert.ok(bullet && /nosrc/.test(bullet), 'SKILL.md 坏图判定那条未收窄（nosrc 第三态，指向陷阱 40）');
  assert.ok(/nosrc/.test(SKILL) && /强选|强制选中/.test(SKILL), 'SKILL.md 未写 nosrc 目录走按 id 强选');
  assert.ok(/nosrc/.test(README), 'README 核心概念/判读规则未写 nosrc 第三态');
});

await test('E47 出不了预览的两类文件（非标准 NVR 分段录像 / 0 字节原片）：记 skipped，不许伪造完成', () => {
  assert.ok(/^41\./m.test(DOM), 'dom-notes 缺陷阱 41（提交被受理但零转换：非标准容器与 0 字节原片）');
  const T41 = DOM.slice(DOM.indexOf('41. **'), DOM.indexOf('\n## ', DOM.indexOf('41. **')));
  assert.ok(/hiv/.test(T41) && /268435456/.test(T41),
    '陷阱 41 缺文件特征（hiv*.mp4 定长分段，每段 268435456 字节 = 256 MiB）');
  assert.ok(/nvr-nonstandard-video/.test(T41) && /zero-byte-original/.test(T41),
    '陷阱 41 缺两类跳过原因码（nvr-nonstandard-video / zero-byte-original）');
  assert.ok(/skipped/.test(T41) && /p2\.done=1/.test(T41),
    '陷阱 41 未写「记 skipped + 销排空欠账，不许写成 p2.done=1（那是谎报 HEAD 转绿）」');
  assert.ok(/按文件/.test(T41) && /不按目录 id/.test(T41),
    '陷阱 41 未写跳过规则按文件特征、不按目录 id 硬编码（其他年份同类文件同样跳过）');
  assert.ok(/28650/.test(T41) && /153\.7/.test(T41),
    '陷阱 41 缺反例对照（28650 的 153.7 MB 单视频能转绿 ⇒ 不是「文件大就一律不行」）');
  assert.ok(/横幅/.test(T41) && /空闲/.test(T41),
    '陷阱 41 未写「扩展横幅消失 = 队列空闲、没在处理它们」这条零转换判据');
  assert.ok(/fix-nvr-video/.test(ALL),
    '未交叉引用 fix-nvr-video（要先无损重封装成带 faststart/关键帧索引的标准 MP4 才可能出预览）');
  // 台账 schema 与报告口径
  const SCHEMA = DOM.slice(DOM.indexOf('## 台账 schema'));
  assert.ok(/skipped\[id\]/.test(SCHEMA), 'dom-notes 台账 schema 缺 skipped[id] 字段');
  assert.ok(/nvr-nonstandard-video/.test(SKILL) && /zero-byte-original/.test(SKILL) && /skipped/.test(SKILL),
    'SKILL.md 报告口径未单列这两类跳过（与 folder-cover-broken 并列，既不算失败也不算完成）');
  assert.ok(/nosrc/.test(RUN) && /skipped/.test(RUN), 'runbooks 未给 nosrc 目录与跳过记账的处置步骤');
});

await test('E48 全库不许再无条件宣称「坏图判定与条目类型无关 / 照片视频同一判定」', () => {
  // 2026-11-23 实测：非标准容器的视频卡片是 nosrc，既不 broken 也不 loaded，
  // 旧口径「与条目类型无关，视频同样能生成缩略图」会让下一个 agent 在 nosrc 目录里空转几小时。
  const narrow = /nosrc|陷阱 40|非标准/;
  [['SKILL.md', SKILL], ['README.md', README], ['dom-notes', DOM], ['runbooks', RUN], ['recheck-recipe', REC]]
    .forEach(([name, txt]) => {
      txt.split('\n').forEach((line, i) => {
        if (!/与条目类型无关|照片\/视频共用|照片和视频使用同一判定/.test(line)) return;
        assert.ok(narrow.test(line),
          name + ' 第 ' + (i + 1) + ' 行仍无条件宣称坏图判定与类型无关（须收窄并指向 nosrc 第三态 / 陷阱 40）：'
          + line.trim().slice(0, 60));
      });
    });
});

await test('E49 nosrc 判据进引擎：H.nosrcWindow / H.nosrcConfirm + blocked:nosrc-window（不许假干净、不许混进 stuck-window）', () => {
  // ① 纯函数判据在库里：整窗「无 broken + 无 loaded + 全 nosrc」才算，空窗/混合一律 false
  assert.ok(/H\.nosrcWindow = function/.test(LIB), '库里缺 H.nosrcWindow 纯函数判据');
  assert.ok(/p\.broken \|\| p\.loaded \|\| !p\.noSrc/.test(LIB),
    'nosrcWindow 没把「有 broken / 有 loaded / 非 nosrc」都排除（混合窗口会被误判）');
  // ② 必须复读确认：刚进目录的瞬时态同样全 nosrc，一次读数什么都证明不了
  assert.ok(/H\.nosrcConfirm = async function/.test(LIB) && /H\.NOSRC_SETTLE_MS/.test(LIB),
    '缺复读确认 H.nosrcConfirm / 安定拍常量 NOSRC_SETTLE_MS');
  const NC = LIB.slice(LIB.indexOf('H.nosrcConfirm = async function'), LIB.indexOf('/* ---------- 逐目录引擎'));
  assert.ok(/H\.parse\(await H\.snap\(\)\)/.test(NC) && /re-read-empty/.test(NC),
    'nosrcConfirm 没复读同一窗口，或复读读空时仍确认（没证据不许下结论）');
  // ③ pumpX2 三条出口都认 nosrc：小目录早退、推不动分支、末尾 clean
  const PX = LIB.slice(LIB.indexOf('H.pumpX2 = async function'), LIB.indexOf('H.workerX2 = async function'));
  assert.ok(/blocked: 'nosrc-window'/.test(PX) && /blocked = 'nosrc-window'/.test(PX),
    'pumpX2 没如实记 nosrc-window（小目录假干净 / 大目录混进 stuck-window）');
  assert.ok(/clean: \(sent === 0 && fin === 0 && covered && !nosrcWin\)/.test(PX),
    '末尾 clean 没排除 nosrc 窗口 ⇒ submitAndDrain 会把它当干净放行');
  assert.ok(PX.indexOf('nosrcCheck(p2)') > 0 && PX.indexOf('nosrcCheck(p2)') < PX.indexOf("blocked = 'stuck-window'"),
    'nosrc 判定排在解钉之后 ⇒ 对「没有 src 可挂」的窗口白烧切尺寸/换排序');
  // ④ workerX2 的 bad 分类认这个新停机原因
  assert.ok(/r\.blocked === 'nosrc-window'/.test(LIB), 'workerX2 没把 nosrc-window 当 bad');
  // ⑤ 回归文件钉住现场形状与两条「不许误伤」
  const NW = read('scripts/test_nosrc_window.mjs');
  assert.ok(/nosrcWindow\(winOf\(81/.test(NW) && /439/.test(NW),
    'test_nosrc_window 缺现场形状（81 张窗口 / 439 项目录）');
  assert.ok(/瞬时/.test(NW) && /混合/.test(NW) && /stuck-window/.test(NW),
    '缺「瞬时态复读后照常提交」「混合窗口仍 stuck-window」两条回归保护');
  // ⑥ 文档同口径：陷阱 40 不再把「引擎未改」当现状，三处手册都写新停机原因
  const T40 = DOM.slice(DOM.indexOf('40. **'), DOM.indexOf('41. **'));
  assert.ok(/nosrc-window/.test(T40) && /H\.nosrcWindow/.test(T40),
    '陷阱 40 未写引擎判据（H.nosrcWindow / nosrcConfirm）与新停机原因 nosrc-window');
  assert.ok(!/引擎现状（未改）/.test(T40), '陷阱 40 仍写「引擎现状（未改）」（判据已按 TDD 进库）');
  assert.ok(/nosrc-window/.test(SKILL) && /nosrc-window/.test(README) && /nosrc-window/.test(RUN),
    'SKILL / README / runbooks 未写 nosrc-window 的判读与处置');
});

await test('E50 按 id 强选进引擎：H.selNeedIds / H.forceSubmit 只在 repairPass 的 nosrc-window 上触发；零转换停机问用户', () => {
  // ① 强选原语：去掉 broken 过滤，但「只点目标 / 已选不再点 / 不滚动 / cap 贪心」一条不减
  assert.ok(/H\.selNeedIds = async function/.test(LIB), '库里缺 H.selNeedIds（nosrc 卡片按 broken 选一张都选不到）');
  const SN = LIB.slice(LIB.indexOf('H.selNeedIds = async function'), LIB.indexOf('H.genToolbar = async function'));
  assert.ok(!/synofoto-item-image-broken/.test(SN), 'selNeedIds 还带 broken 过滤 ⇒ nosrc 目录依旧零提交');
  assert.ok(SN.includes('file-draggable-zone-') && SN.includes('if (b && !on) b.click();'),
    'selNeedIds 不按条目 id 命中，或对已 checked 的卡片又点了一次（开关会取消选中）');
  assert.ok(SN.includes('if (clicked.length >= cap) break;'), 'selNeedIds 不是本窗贪心选满 cap 就停（超选挤占 120 配额）');
  assert.ok(!/scrollIntoView/.test(SN), '强选原语滚动了虚拟列表（快照下标会失效）');
  assert.ok(/H\.FORCE_CAP = 90/.test(LIB), '缺 cap 常量（必须 < 120 空间配额）');
  // ② forceSubmit 的护栏与受理判据
  assert.ok(/H\.forceSubmit = async function/.test(LIB), '库里缺 H.forceSubmit（nosrc 目录仍要手工跑配方）');
  const FS = LIB.slice(LIB.indexOf('H.forceSubmit = async function'), LIB.indexOf('/* ---------- 逐目录引擎'));
  ['tab-hidden', 'skipped', 'head-err', 'already-submitted', 'not-rendered', 'dialog-blocking',
    'force-no-sel', 'quota', 'force-unconfirmed', 'force-budget'].forEach((b) => {
    assert.ok(FS.includes("'" + b + "'"), 'forceSubmit 缺停机原因 ' + b);
  });
  assert.ok(/H\.foregroundGate\(\{ waitMs:/.test(FS), 'forceSubmit 没过前台闸（hidden 提交整批 stalled）');
  assert.ok(/L\.skipped && L\.skipped\[fid\]/.test(FS), '不认用户已决定跳过的目录');
  assert.ok(/H\.headAudit\(fid\)/.test(FS) && /h\.err/.test(FS), '缺失清单不是来自逐项 HEAD，或「测不了」没当停机');
  assert.ok(/need\.filter\(function \(x\) \{ return !sub0\[x\]; \}\)/.test(FS), '没剔掉已提交过的条目（重提挤占配额）');
  assert.ok(/H\.selNeedIds\(need, cap - sel\.length\)/.test(FS), '不是本窗贪心（cap 没随已选数递减）');
  assert.ok(!/need\.slice\(0/.test(FS), '按 API 顺序切前 N 条（页面排序不同源，实测只命中 10/80）');
  assert.ok(FS.indexOf('H.dialogGate()') > 0 && FS.indexOf('H.dialogGate()') < FS.indexOf('H.genToolbar()'),
    '点工具条前没过弹窗护栏（danger 弹窗是人工停机点）');
  assert.ok(/H\.dialogOpen\(\)/.test(FS) && FS.indexOf('H.dialogOpen()') < FS.indexOf('H.selCount2()'),
    '配额弹窗检查必须排在受理确认之前（整批驳回不算提交）');
  assert.ok(/H\.selCount2\(\)/.test(FS) && /cn === 0/.test(FS), '受理确认没走「点击后选中清零」');
  assert.ok(!/H\.selBroken\(/.test(FS), 'nosrc 态没有 broken 可数，selBroken 那把尺子恒 0，不能当受理证据');
  assert.ok(!/L\.stuckIds\[[^\]]*\] =/.test(FS), 'forceSubmit 造了 stuckIds（nosrc 不是「点不动」）');
  assert.ok(/L\.totSent = \(L\.totSent \|\| 0\) \+ sel\.length/.test(FS) && /L\.needDrain\[fid\]/.test(FS)
    && /L\.forceStat\[fid\]/.test(FS) && /H\.persist\('force-' \+ fid\)/.test(FS), '受理后的记账/欠账/落盘不全');
  // ③ 入口只在 repairPass：主扫描（pumpX2 / submitAndDrain）口径不许变
  const RP = LIB.slice(LIB.indexOf('H.repairPass = async function'), LIB.indexOf('/* ---------- nosrc 第三态判据'));
  assert.ok(/r\.blocked === 'nosrc-window'/.test(RP) && /H\.forceSubmit\(id/.test(RP),
    'repairPass 没在 nosrc-window 上自动强选');
  assert.ok(/fr\.h && !fr\.h\.err/.test(RP), '强选那次 HEAD 没被复用（重复审计白烧 ~20s）');
  const PX2 = LIB.slice(LIB.indexOf('H.pumpX2 = async function'), LIB.indexOf('H.workerX2 = async function'));
  assert.ok(!/forceSubmit|selNeedIds/.test(PX2), 'pumpX2 的选择候选被改成强选（主扫描仍按 broken 过滤）');
  const SD = LIB.slice(LIB.indexOf('H.submitAndDrain = async function'), LIB.indexOf('H.spaceDrain = async function'));
  assert.ok(!/forceSubmit/.test(SD), 'submitAndDrain 也去强选（主扫描仍应如实 SUBMIT_BLOCKED）');
  // ④ 零转换保护：停机问用户，绝不自动写 skipped / 伪造完成
  assert.ok(/zeroRounds >= 2/.test(RP) && /finish\('force-zero'\)/.test(RP), '缺「零转换两轮 ⇒ force-zero 停机」');
  assert.ok(/headOnly && prev\.smBad != null && got === 0/.test(RP),
    '零下降判据不是「整目录已提交 + 有上轮读数 + 本轮零推进」（首轮零下降不该停机）');
  assert.ok(!/L\.skipped\[[^\]]*\] =/.test(LIB), '引擎自己写 skipped（丢弃决定是用户的）');
  // ⑤ 回归文件钉住现场形状与护栏
  const FT = read('scripts/test_force_submit.mjs');
  assert.ok(/439/.test(FT) && /81/.test(FT) && /90/.test(FT), 'test_force_submit 缺现场形状（81 窗 / 439 项 / cap 90）');
  assert.ok(/本窗贪心/.test(FT) && /force-zero/.test(FT) && /force-unconfirmed/.test(FT) && /dialog-blocking/.test(FT),
    'test_force_submit 缺「本窗贪心 / 零转换停机 / 受理未确认 / 危险弹窗」回归');
  // ⑥ 文档同口径：陷阱 40 不再把强选当手工活，三处手册都写入口与停机处置
  const T40b = DOM.slice(DOM.indexOf('40. **'), DOM.indexOf('41. **'));
  assert.ok(!/强选仍要手工做/.test(T40b), '陷阱 40 仍写「强选仍要手工做」（已按 TDD 进引擎）');
  assert.ok(/H\.selNeedIds/.test(T40b) && /H\.forceSubmit/.test(T40b) && /repairPass/.test(T40b),
    '陷阱 40 未写引擎入口（repairPass）与两个新原语');
  assert.ok(/force-zero/.test(T40b) && /兜底/.test(T40b),
    '陷阱 40 未写零转换停机 force-zero，也没把手工配方留作兜底');
  assert.ok(/H\.forceSubmit/.test(SKILL) && /force-zero/.test(SKILL), 'SKILL 未写自动强选与 force-zero 停机');
  assert.ok(/强选/.test(README) && /force-zero/.test(README), 'README 未写自动强选与零转换停机');
  assert.ok(/force-zero/.test(RUN), 'runbooks 未给 force-zero 的处置（停机问用户；跳过/重封装都是用户侧动作）');
});

console.log(`\ndoc_coverage: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);