// 完整版菜单比较多，将 rank 抽离出来，在此方便维护
//
// ⚠️ **rank 是菜单排序键，会被 `src/router/utils.ts` 的 `ascending()` 消费。**
//    `rank === 0` 被首页独占（`handRank` 会把非 Home 的 0 重新编号），
//    所以业务模块从 1 开始排。
//
// 区间约定：
//   0      首页（固定，不可占用）
//   1–99   红果的业务模块
//   100+   vue-pure-admin 模板自带的演示模块
//
// 演示模块排在业务模块之后，但仍然可访问 —— 「账号管理」要排在最前面，
// 而它们原本占满了 1–12，把数值整体挪到 100+ 是最小改动
// （`router/modules/*.ts` 里写的是标识符引用，改这里就够了）。

const home = 0, // 平台规定只有 home 路由的 rank 才能为 0
  // ── 业务模块 1–99 ──
  account = 1, // 后台账号管理（b02）
  content = 2, // 内容管理（b03）—— 仅 SUPER_ADMIN + CREATOR
  audit = 3, // 审核中心（b04）—— 仅 SUPER_ADMIN + ADMIN
  operation = 4, // 运营配置（b03 分类/标签/运营位）—— 仅 SUPER_ADMIN + ADMIN
  frame = 11,
  permission = 13,
  system = 14,
  monitor = 15,
  tabs = 16,
  // ── 模板演示模块 100+ ──
  chatai = 100,
  vueflow = 101,
  ganttastic = 102,
  components = 103,
  able = 104,
  table = 105,
  form = 106,
  list = 107,
  result = 108,
  error = 109,
  nested = 110,
  about = 111,
  codemirror = 112,
  markdown = 113,
  editor = 114,
  flowchart = 115,
  formdesign = 116,
  board = 117,
  ppt = 118,
  mind = 119,
  guide = 120,
  menuoverflow = 121;

export {
  home,
  account,
  content,
  audit,
  operation,
  chatai,
  vueflow,
  ganttastic,
  components,
  able,
  table,
  form,
  list,
  result,
  error,
  frame,
  nested,
  permission,
  system,
  monitor,
  tabs,
  about,
  codemirror,
  markdown,
  editor,
  flowchart,
  formdesign,
  board,
  ppt,
  mind,
  guide,
  menuoverflow
};
