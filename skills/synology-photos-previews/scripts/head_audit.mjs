// 单目录「全目录结论」审计：API 分页取全部条目 → 页内一次逐项 HEAD（sm + xl）。
// 装载后只定义 globalThis.__headAudit，**不自动跑**：
//   await import('file:///<本 skill 目录>/scripts/head_audit.mjs');
//   nodeRepl.write(JSON.stringify(await globalThis.__headAudit('6000')));            // 只读，不写台账
//   nodeRepl.write(JSON.stringify(await globalThis.__headAudit('6000', {write:true})));// 落 L.headAudit[id] + persist
// 为什么不能只看页面：DOM 的 bad=0 / loaded>=all / drain:converted 都只覆盖渲染窗口（实测 81–198 张），
// 82 项 / 窗口 81 的目录照样漏判（7979 窗外那条 HEAD sm 连测 3 次 404）。
// 通过判据 = smBad/xlBad/errs/other/nock 全为 0 且 n === 目录条目数；元数据 thumbnail.sm:"ready" 不可信。
// 分页/去重/URL/并发的判据由 scripts/test_head_audit.mjs 钉住（8 例）。
// 整棵树批量审计（页内递归枚举 + 分格游标）见 references/recheck-recipe.md，别在 node 侧逐目录调本函数。
//
// 2026-11-13：实现搬进库里的 H.headAudit —— 引擎的 head-clean 逃生（提交被拦但 HEAD 四零，
// 实测目录 4902）要用同一个结论，两处各写一遍分页/去重/判据必然走偏。这里只保留兼容入口，
// cell 模板与手册里的 globalThis.__headAudit 照旧可用。
globalThis.__headAudit = async function (id, opts) {
  var H = globalThis.__H;
  if (!H || typeof H.headAudit !== 'function') return { ok: false, id: String(id), err: 'LIB_NOT_LOADED' };
  return H.headAudit(id, opts);
};
