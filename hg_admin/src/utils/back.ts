/**
 * 「返回」按钮的落点决策。
 *
 * 纯函数（字符串进、决策出），从 `views/account-settings/index.vue` 里
 * 拎出来的 —— 拎出来才测得了，也顺带把「**为什么不直接写 `router.go(-1)`**」
 * 记在一个能被测试钉住的地方。
 *
 * ## ⚠️ 只写 `router.go(-1)` 有两个「点了没反应」的死场景
 *
 * ### ① 历史里的上一条是 `/login`（用户报过的那个 bug）
 *
 * 回 `/login` → `router/index.ts` 的守卫发现「已登录却要进白名单」→
 * `toCorrectRoute()` 里 `next(_from.fullPath)` **原样弹回来**。用户看到的
 * 就是**完全没反应**（连地址栏都不变），再点几次也一样 —— 因为弹回来
 * 这一下把 `/login` 那条历史也顶掉了。
 *
 * 当时触发它的是：服务端下发 `mustChangePassword` 时，
 * `views/login/index.vue` 登录成功后直接 `push` 到
 * `/account-settings?tab=password`，于是上一条正是 `/login`。
 *
 * ⚠️ **那条自动跳转已于 2026-10-12 按产品要求去掉**（改成只弹一条 toast），
 * 所以这个场景**今天不再有必现路径**。但这条判据**继续留着**：登录处理器
 * 哪天再直接 `push` 本页（例如真做成强制改密），bug 会立刻原样复活。
 * 它是**兜底**，不是死代码 —— 别顺手删。
 *
 * ### ② 新标签页直达 / 刷新后
 *
 * 历史里压根没有上一条：`go(-1)` 要么什么都不做，要么
 * **把用户带出这个 SPA**（历史里还有别的站点时）。
 *
 * 两种情况下「返回」唯一有意义的落点都是**首页**。
 *
 * ## ⚠️ 判据为什么是 `history.state.back`
 *
 * vue-router 4 每次 `push` 都会把上一条的 `fullPath` 写进当前历史条目的
 * `state.back`（hash 模式下就是 `#` 后面那截，**含 query**），首条历史里
 * 是 `null`。它**比 `window.history.length` 可靠**：后者把别的站点、
 * 甚至别的标签页的历史也算进去，判断「能不能在这个 SPA 里回退」会误判。
 *
 * 它同时**是刷新后仍在的**（`history.state` 跟着历史条目走），所以
 * 「刷新一下再点返回」也照样能落到首页。
 */

/**
 * 首页。
 *
 * `router/modules/home.ts` 里 `/` 会 redirect 到 `/welcome` ——
 * 与 403/404/500 三个错误页的「返回首页」（`router.push("/")`）同一落点。
 *
 * ⚠️ 不要换成 `getTopMenu(true).path`：那个函数会顺带往标签栏里
 * `push` 一条 tag，菜单还没初始化时（例如刷新后直达本页）还会**抛异常**，
 * 而这里要的是一个**任何时刻都安全**的兜底地址。
 */
export const HOME_PATH = "/";

/**
 * 登录页。
 *
 * ⚠️ 已登录时它**不可达**：守卫会把 `next()` 换成 `next(_from.fullPath)`。
 * 所以「返回登录页」=「什么都不发生」，必须换成首页。
 */
const LOGIN_PATH = "/login";

export type BackDecision =
  /** 历史里有可用的上一条 —— 走 `router.go(-1)` */
  | { type: "history" }
  /** 回退没有意义 —— 走 `router.push(path)` */
  | { type: "push"; path: string };

/**
 * 决定「返回」按钮该回退还是该跳首页。
 *
 * @param previous 上一条路由的 `fullPath`，即 `history.state.back`
 *   （`router.options.history.state.back`）。**声明成 `unknown` 是有意的**：
 *   这个值来自 `history.state`，类型上只是个 `HistoryStateValue`，
 *   非字符串（`null`、数组、数字）一律按「没有上一条」处理。
 * @param home 兜底地址，默认 {@link HOME_PATH}
 * @returns `{type:"history"}` 表示调用方该 `router.go(-1)`；
 *   `{type:"push", path}` 表示该 `router.push(path)`
 */
export function resolveBack(
  previous: unknown,
  home: string = HOME_PATH
): BackDecision {
  /** `fullPath` 可能带 query / hash，只取 path 部分比对 */
  const path = typeof previous === "string" ? previous.split(/[?#]/)[0] : "";
  if (!path || path === LOGIN_PATH) return { type: "push", path: home };
  return { type: "history" };
}
