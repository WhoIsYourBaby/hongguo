import { describe, expect, it, vi } from "vitest";

/**
 * ⚠️ **必须切断 `@/api/audit` 这条边，否则整个 app 会被拖进来。**
 *
 * 链条：`review.ts` → `@/api/audit` → `@/utils/http`
 * → `@/store/modules/user`（做 401 登出）→ `@/store/utils` → `@/router/index`
 * → `getHistoryMode(import.meta.env.VITE_ROUTER_HISTORY)` →
 * `createWebHashHistory("")` —— **那一步要 DOM，而这里是 `node` 环境**。
 *
 * 也就是说：测一个纯字符串函数，会顺带启动路由、i18n、element-plus。
 *
 * ## 为什么这里用 mock，而 `pruneEmpty` 是抽出去
 *
 * 两者情况不同，别照搬：
 *
 * | | 能不能 import | 怎么办 |
 * |---|---|---|
 * | `prunedQuery` | **不能** —— 它是 composable 内部的闭包 | 抽成纯函数（`@/utils/query`） |
 * | `reviewResultText` | **能** —— 已经是独立导出的纯函数 | **mock 掉重的那条边** |
 *
 * 后者的兄弟导入（`useReview` 要用的 http / message）确实是这个模块的一部分，
 * 为了测试方便去拆一个内聚的模块是本末倒置。切断一条 import 边就够了。
 */
vi.mock("@/api/audit", () => ({
  // `review.ts` 只从这里取这一个值；`ReviewAction` 是 type-only，编译后消失
  reviewEpisodes: vi.fn()
}));

// ⚠️ 用**静态** import 即可：vitest 会把 `vi.mock` 调用提升到文件顶部，
//    所以这里拿到的已经是 mock 过的版本，不需要 `await import` 那套花活。
import { reviewResultText } from "@/views/audit/_shared/review";

/**
 * `reviewResultText` —— 审核结果的可读文案。
 *
 * ## 它存在的理由：`skipped > 0` **不是失败**
 *
 * 服务端刻意把 `processed` / `skipped` 两个计数**分开返回**，就是为了让前端
 * 能说出「18 集通过，2 集已被他人处理」这种准确的话，而不是含糊的
 * 「部分失败」。弹错类型（用 error 而不是 warning）会让审核员以为整批都没成。
 *
 * ## ⚠️ 这里**没有**「全部被抢先」那条分支，那是刻意的
 *
 * 我第一版写过一条「`processed === 0` → N 集已被他人处理，本次没有可审的集」，
 * 后来发现是**死代码**：**全部**目标集都已被处理时，服务端**直接抛 `20502`**
 * （`admin-audit.service.ts` 的预检与行锁，两处都 `throw`），
 * 根本不会返回 `{processed:0, skipped:N}`。
 *
 * 所以下面那条 `processed = 0` 的用例**测的不是可达路径**，而是：
 * **万一哪天服务端改成返回而不是抛，这里的输出至少不难看**。
 * 我把这条注释放这儿，免得下一个人看到它以为那条路是活的。
 */
describe("reviewResultText", () => {
  it("没人被抢先 → 只说处理了几集", () => {
    expect(reviewResultText(3, 0, "approve")).toBe("3 集已通过");
    expect(reviewResultText(1, 0, "reject")).toBe("1 集已驳回");
  });

  it("⚠️ 有人被抢先 → **两个数都要说**（这是服务端分开返回计数的全部意义）", () => {
    expect(reviewResultText(18, 2, "approve")).toBe(
      "18 集已通过，2 集已被他人处理"
    );
    expect(reviewResultText(1, 2, "reject")).toBe(
      "1 集已驳回，2 集已被他人处理"
    );
  });

  it("⚠️ 措辞是「已被他人处理」而不是「失败」 —— 这不是错误", () => {
    const text = reviewResultText(5, 1, "approve");
    expect(text).toContain("已被他人处理");
    expect(text).not.toContain("失败");
    expect(text).not.toContain("错误");
  });

  it("通过 / 驳回用词要分开（别把 reject 写成「通过」）", () => {
    expect(reviewResultText(2, 0, "approve")).toContain("通过");
    expect(reviewResultText(2, 0, "reject")).toContain("驳回");
    expect(reviewResultText(2, 0, "reject")).not.toContain("通过");
  });

  it("⚠️ `processed = 0` 今天不可达（服务端抛 20502），但输出不该难看", () => {
    // 见文件头注释：这条不是可达路径的断言，是「万一服务端改了」的兜底
    expect(reviewResultText(0, 5, "approve")).toBe(
      "0 集已通过，5 集已被他人处理"
    );
  });
});
