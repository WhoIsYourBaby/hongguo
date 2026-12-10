import { describe, expect, it, vi } from "vitest";

/**
 * ⚠️ **必须切断这条 import 边**（理由见 `tests/unit/interaction-api.test.ts`
 * 与 `vitest.config.ts`）：`@/api/admin-user` → `@/utils/http` → store →
 * `@/router/index` → `@/plugins/i18n`，i18n 在 `main.ts` 之外被加载时
 * vite 会把 `locales/en.yaml` 当 JS 解析并报 `Parse failure`。
 *
 * 本文件测的是「请求发到哪、带了什么 body」这类**纯契约**，
 * mock 掉 http 即可，不需要把 app 的插件表搬进测试环境。
 */
vi.mock("@/utils/http", () => ({ http: { request: vi.fn() } }));

// ⚠️ 静态 import 即可：`vi.mock` 会被提升到文件顶部
import { http } from "@/utils/http";
import { resetUserPassword, updateUserStatus } from "@/api/admin-user";

const request = vi.mocked(http.request);

/**
 * `b05-user` 与 `b02-account` 是**两张表、两个前缀、两个权限串**，
 * 但页面在同一个菜单分组里（`/account/users` vs `/account/creators`）。
 *
 * 这里守的就是这类**不会在编译期报错、只在点了之后才 404 / 403** 的错误：
 *
 * | 写错 | 症状 |
 * |---|---|
 * | 前缀写成 `/api/admin/account/...` | 走到 b02 的控制器 → `21202` 变 `20303`，或直接 404 |
 * | 路径少写 `/password` | 404 |
 * | 方法用 `post` | 404（服务端是 `@Put`） |
 * | 密码放进 URL/query | 会被写进访问日志、浏览器历史与 `Referer` |
 */
describe("admin-user API 契约（b05，前缀 /api/admin/user）", () => {
  it("重置密码：PUT /api/admin/user/users/:id/password，密码在 body", () => {
    resetUserPassword(7, "hg-2026-pwd");

    expect(request).toHaveBeenCalledWith(
      "put",
      "/api/admin/user/users/7/password",
      { data: { password: "hg-2026-pwd" } }
    );
  });

  it("⚠️ 密码**不得**出现在 URL 或 query 里（访问日志 / 历史记录会留痕）", () => {
    resetUserPassword(7, "hg-2026-pwd");

    const [method, url, options] = request.mock.calls[0] as unknown as [
      string,
      string,
      { params?: unknown }
    ];
    expect(method).toBe("put");
    expect(url).not.toContain("hg-2026-pwd");
    expect(options?.params).toBeUndefined();
  });

  it("封禁/解封：PUT /api/admin/user/users/:id/status（前缀不是 account）", () => {
    updateUserStatus(7, "DISABLED");

    expect(request).toHaveBeenCalledWith(
      "put",
      "/api/admin/user/users/7/status",
      { data: { status: "DISABLED" } }
    );
  });

  it("⚠️ 两条写接口都在 `/api/admin/user` 前缀下（写错前缀会落到 b02 的控制器）", () => {
    resetUserPassword(1, "hg-2026-pwd");
    updateUserStatus(1, "ACTIVE");

    for (const [, url] of request.mock.calls as unknown as [string, string][]) {
      expect(url.startsWith("/api/admin/user/")).toBe(true);
      expect(url).not.toContain("/api/admin/account/");
    }
  });
});
