import { describe, expect, it, vi } from "vitest";

/**
 * ⚠️ **必须切断这条 import 边**（同 `admin-user-api.test.ts` / `interaction-api.test.ts`）：
 * `@/api/admin-system` → `@/utils/http` → store → `@/router/index` → `@/plugins/i18n`，
 * i18n 在 `main.ts` 之外被加载时 vite 会把 `locales/en.yaml` 当 JS 解析并报错。
 *
 * 本文件测的是「请求发到哪、方法是什么、参数在 query 还是 body」这类**纯契约** ——
 * 写错不会在编译期报错，只在点了之后 404 / 403 / 静默不筛。
 */
vi.mock("@/utils/http", () => ({ http: { request: vi.fn() } }));

// ⚠️ 静态 import 即可：`vi.mock` 会被提升到文件顶部
import * as api from "@/api/admin-system";
import { http } from "@/utils/http";
import {
  getStatsOverview,
  getStatsTop,
  getStatsTrend,
  listConfigs,
  listOperationLogs,
  rebuildCounts,
  updateConfig
} from "@/api/admin-system";

const request = vi.mocked(http.request);

describe("admin-system API 契约（b08，前缀 /api/admin/system）", () => {
  it("配置列表：GET /configs", () => {
    listConfigs();

    expect(request).toHaveBeenCalledWith("get", "/api/admin/system/configs");
  });

  it("改配置：PUT /configs/:key，取值在 **body**（不进 URL / query）", () => {
    updateConfig("coin_per_yuan", 10);

    expect(request).toHaveBeenCalledWith(
      "put",
      "/api/admin/system/configs/coin_per_yuan",
      { data: { value: 10 } }
    );
  });

  it("布尔项直接传布尔（前端不要序列化成 `'true'` 字符串）", () => {
    updateConfig("register_enabled", false);

    expect(request).toHaveBeenCalledWith(
      "put",
      "/api/admin/system/configs/register_enabled",
      { data: { value: false } }
    );
  });

  it("操作日志：GET /logs，筛选与分页都在 query", () => {
    listOperationLogs({ page: 1, pageSize: 20, action: "UPDATE_CONFIG" });

    expect(request).toHaveBeenCalledWith("get", "/api/admin/system/logs", {
      params: { page: 1, pageSize: 20, action: "UPDATE_CONFIG" }
    });
  });

  it("看板：overview / trend / top 三条路径与参数", () => {
    getStatsOverview();
    expect(request).toHaveBeenLastCalledWith(
      "get",
      "/api/admin/system/stats/overview"
    );

    getStatsTrend({ metric: "play", days: 7 });
    expect(request).toHaveBeenLastCalledWith(
      "get",
      "/api/admin/system/stats/trend",
      { params: { metric: "play", days: 7 } }
    );

    getStatsTop({ metric: "play", limit: 10 });
    expect(request).toHaveBeenLastCalledWith(
      "get",
      "/api/admin/system/stats/top",
      { params: { metric: "play", limit: 10 } }
    );
  });

  it("重算计数是 **POST**（有副作用的写操作），`scope` 在 body", () => {
    rebuildCounts("all");

    expect(request).toHaveBeenCalledWith(
      "post",
      "/api/admin/system/stats/rebuild-counts",
      { data: { scope: "all" } }
    );
  });

  it("⚠️ 没有任何热搜词维护接口（MVP 不做，服务端也没有路由）", () => {
    // 若有人照着旧版 `b08` 文档把 `/hot-words` 加回来，服务端没有对应路由 → 必 404。
    // 这条断言让「又加回来了」在单测里就被发现。
    expect(Object.keys(api).filter(k => /hot|word/i.test(k))).toEqual([]);
  });
});

describe("对象存储 API 契约（b08，2026-10-13）", () => {
  it("当前生效配置：GET /storage", () => {
    api.getStorageInfo();

    expect(request).toHaveBeenCalledWith("get", "/api/admin/system/storage");
  });

  it("⚠️ 自检是 POST 且**无请求体**（有副作用：写并删探针对象）", () => {
    api.checkStorage();

    expect(request).toHaveBeenCalledWith(
      "post",
      "/api/admin/system/storage/check"
    );
  });
});
