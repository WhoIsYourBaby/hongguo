import { describe, expect, it } from "vitest";

import { HOME_PATH, resolveBack } from "@/utils/back";

/**
 * `resolveBack` —— 账号设置页左上角「返回」的落点。
 *
 * ## ⚠️ 这条测试守的是一个**用户报了「点了没反应」**的场景
 *
 * 历史里上一条是 `/login` 时，`router.go(-1)` 会回到登录页 —— 而守卫发现
 * 「已登录却要进白名单」又**原样弹回来**（`router/index.ts` 的
 * `toCorrectRoute`）。用户连点几次都不会有任何变化。
 *
 * ⚠️ 当年制造这条历史的正是登录处理器（`mustChangePassword` 时 `push` 到
 * `/account-settings?tab=password`）—— **那个自动跳转 2026-10-12 已按产品
 * 要求去掉**（改成只弹 toast），所以这里测的是一个**兜底分支**：留着的
 * 理由是它随时可能因「强制改密」之类的改动复活，见 `@/utils/back` 的注释。
 *
 * 纯函数能测的正是**判断本身**（回退 vs 跳首页）；
 * 「点下去到底换没换页面」是浏览器历史的行为，由
 * `tests/e2e/password.mjs` 的第四段（真点击）兜着 —— 不过它现在只能覆盖
 * 「整页直达、没有上一条」那一种历史了。
 */
describe("resolveBack", () => {
  it("⚠️⚠️ 上一条是登录页 → 跳首页（就是「返回点了没反应」那个 bug）", () => {
    expect(resolveBack("/login")).toEqual({
      type: "push",
      path: HOME_PATH
    });
  });

  it("⚠️ 登录页带 query 也认（判据只取 path 部分）", () => {
    expect(resolveBack("/login?redirect=%2Fwelcome")).toEqual({
      type: "push",
      path: HOME_PATH
    });
  });

  it("⚠️ 没有上一条（新标签页直达 / 刷新后）→ 跳首页，而不是 `go(-1)`", () => {
    // 后者要么没反应，要么把用户带出这个 SPA
    expect(resolveBack(null)).toEqual({ type: "push", path: HOME_PATH });
    expect(resolveBack(undefined)).toEqual({ type: "push", path: HOME_PATH });
    expect(resolveBack("")).toEqual({ type: "push", path: HOME_PATH });
  });

  it("⚠️ `history.state.back` 不是字符串时也当「没有上一条」（值是 `HistoryStateValue`）", () => {
    expect(resolveBack(["a"])).toEqual({ type: "push", path: HOME_PATH });
    expect(resolveBack(0)).toEqual({ type: "push", path: HOME_PATH });
    expect(resolveBack({ path: "/content" })).toEqual({
      type: "push",
      path: HOME_PATH
    });
  });

  it("正常的应用内上一条 → 老老实实回退", () => {
    expect(resolveBack("/welcome")).toEqual({ type: "history" });
    expect(resolveBack("/content/dramas?page=2")).toEqual({ type: "history" });
    // 带 hash 的路由：只剥掉 query / hash 再比对，不影响回退
    expect(resolveBack("/content/dramas/12/episodes#top")).toEqual({
      type: "history"
    });
  });

  it("不能把「前缀像 /login 的别的路由」误判成登录页", () => {
    // `/login-logs` 之类若真上线，回退它是合理的
    expect(resolveBack("/login-logs")).toEqual({ type: "history" });
  });

  it("兜底地址可覆盖（默认是 `HOME_PATH`）", () => {
    expect(resolveBack("/login", "/welcome")).toEqual({
      type: "push",
      path: "/welcome"
    });
  });
});
