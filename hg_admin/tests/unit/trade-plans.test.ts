import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * ⚠️ **必须切断这条 import 边**（`vitest.config.ts` 里记录过的坑）：
 * `@/api/trade` → `@/utils/http` → store → `@/router/index` → `@/plugins/i18n`，
 * i18n 在 `main.ts` 之外被加载时 vite 会把 `locales/en.yaml` 当 JS 解析并报
 * `Parse failure: Expected ';', '}' or <eof>`。
 *
 * 本文件测的是「前端到底打哪个 method/path/body」—— mock 掉 http 即可
 * （与 `tests/unit/interaction-api.test.ts` 同一种修法：剪边，不搬插件表）。
 */
vi.mock("@/utils/http", () => ({ http: { request: vi.fn() } }));

import { http } from "@/utils/http";
import {
  createCoinPlan,
  createVipPlan,
  updateCoinPlanStatus,
  updateVipPlanStatus
} from "@/api/trade";

const request = vi.mocked(http.request);

/**
 * ## 这一组守的是**会静默失效 / 会越界的两条路径**
 *
 * 1. VIP 启停若打到 `PUT /vip-plans/:id`，服务端 `whitelist: true` 会把
 *    `status` 剥掉 → DTO 变 `{}` → `update` 用一个全 undefined 的 data
 *    执行成功 → 回 `{code:0}` 而**那一行没变**。页面弹「已停用」，
 *    刷新后仍是启用，任何功能用例都不会红。
 * 2. 金币档位若打到 `/coin-plans/:id/status` → 路由不存在 → 404 + `10002`。
 * 3. 本期**不做编辑**：本模块不得导出任何「改价 / 改天数」的函数。
 */
describe("套餐写接口的 method / path / body", () => {
  beforeEach(() => request.mockReset());

  it("⚠️ VIP 启停打 `/vip-plans/:id/status`（不是 `/vip-plans/:id`）", async () => {
    await updateVipPlanStatus(12, "DISABLED");
    expect(request).toHaveBeenCalledWith(
      "put",
      "/api/admin/trade/vip-plans/12/status",
      { data: { status: "DISABLED" } }
    );
  });

  it("⚠️ 金币启停打 `/coin-plans/:id`（没有 `/status` 路由），且 body 只有 status", async () => {
    await updateCoinPlanStatus(12, "DISABLED");
    expect(request).toHaveBeenCalledWith(
      "put",
      "/api/admin/trade/coin-plans/12",
      { data: { status: "DISABLED" } }
    );
  });

  it("新增 VIP 套餐：POST `/vip-plans`", async () => {
    await createVipPlan({
      name: "月卡",
      days: 30,
      priceCents: 990,
      sort: 0,
      status: "ENABLED"
    });
    expect(request).toHaveBeenCalledWith(
      "post",
      "/api/admin/trade/vip-plans",
      {
        data: {
          name: "月卡",
          days: 30,
          priceCents: 990,
          sort: 0,
          status: "ENABLED"
        }
      }
    );
  });

  it("新增金币档位：POST `/coin-plans`", async () => {
    await createCoinPlan({
      name: "100 金币",
      coinAmount: 100,
      bonusCoin: 0,
      priceCents: 600,
      sort: 0,
      status: "ENABLED"
    });
    expect(request).toHaveBeenCalledWith(
      "post",
      "/api/admin/trade/coin-plans",
      {
        data: {
          name: "100 金币",
          coinAmount: 100,
          bonusCoin: 0,
          priceCents: 600,
          sort: 0,
          status: "ENABLED"
        }
      }
    );
  });
});

/**
 * ⚠️ **范围断言**：本期只做「新增 + 启停」，编辑（改价 / 改天数）被明确排除。
 *
 * 服务端的 `PUT /vip-plans/:id` 与 `PUT /coin-plans/:id` 的编辑语义仍然存在，
 * 所以「顺手加一个 updateVipPlan」是**几乎没有摩擦力**的 —— 这条断言就是
 * 那道摩擦：先红，再让人回来读需求。
 */
describe("本期范围：不导出编辑（改价 / 改天数）函数", () => {
  it("trade.ts 的导出里没有 `updateVipPlan` / `updateCoinPlan`", async () => {
    const mod = await import("@/api/trade");
    expect(Object.keys(mod)).not.toContain("updateVipPlan");
    expect(Object.keys(mod)).not.toContain("updateCoinPlan");
  });

  it("金币启停的入参只有 `(id, status)` —— 传不了价格 / 金币数", () => {
    // 类型层面的护栏：多传第三个参数会被 TS 拒（此处用参数个数做运行时佐证）
    expect(updateCoinPlanStatus.length).toBe(2);
  });
});
