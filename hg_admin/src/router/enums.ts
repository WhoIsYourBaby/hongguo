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
// ⚠️ 2026-10-02 起**全部演示模块已归档、不注册**（源码在 `src/router/demo/`），
//    本文件保留这些演示值，只为让归档源码能原样编译。
//
// 历史：模板原版的演示模块从 1 排起；加「账号管理」时把它插到最前（rank 1），
// 并把排在它**之后**的那批整体挪去了 100+（各 `modules/*.ts` 写的是标识符引用，
// 改这里就够）。而 frame(11) / permission(13) / system(14) / monitor(15) /
// tabs(16) 这五个在模板原版里就占着 11–16（12 曾是 nested 的槽位，它随演示模块
// 挪去了 110），account 是插到**它们前面**的，它们没跟着挪，于是留在了业务区间。

const home = 0, // 平台规定只有 home 路由的 rank 才能为 0
  // ── 业务模块 1–99 ──
  account = 1, // 后台账号管理（b02）
  content = 2, // 内容管理（b03）—— 仅 SUPER_ADMIN + CREATOR
  audit = 3, // 审核中心（b04）—— 仅 SUPER_ADMIN + ADMIN
  operation = 4, // 运营配置（b03 分类/标签/运营位）—— 仅 SUPER_ADMIN + ADMIN
  trade = 5, // 交易管理（b06 订单/统计/套餐只读）—— 仅 SUPER_ADMIN + ADMIN
  interaction = 6, // 评论与举报（b07）—— 仅 SUPER_ADMIN + ADMIN
  income = 7, // 创作者收入（b09 只读）—— SUPER_ADMIN + ADMIN + CREATOR（创作者只看自己）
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
  trade,
  interaction,
  income,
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
