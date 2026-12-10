import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * ⚠️ **必须切断这条 import 边**（同 `admin-system-api.test.ts`）：
 * `@/api/content` → `@/utils/http` → store → `@/router/index` → `@/plugins/i18n`，
 * i18n 在 `main.ts` 之外被加载时，vite 会把 `locales/en.yaml` 当 JS 解析并报
 * `Parse failure: Expected ';', '}' or <eof>`。
 *
 * 本文件只测**纯契约**：`vipFreeEpisodeCount`（VIP 免费截止集数，2026-10 三档定价）
 * 这类字段写错位置（进 query / URL）或写丢 `0` 都**不会在编译期报错**，
 * 只会在点了之后表现为「改了但没保存 / 关不掉」。
 */
vi.mock("@/utils/http", () => ({ http: { request: vi.fn() } }));

// ⚠️ 静态 import 即可：`vi.mock` 会被提升到文件顶部
import { createDrama, dramaFieldOfErrorCode, updateDrama } from "@/api/content";
import { http } from "@/utils/http";

const request = vi.mocked(http.request);

beforeEach(() => {
  request.mockClear();
});

describe("vipFreeEpisodeCount 的请求契约", () => {
  it("建剧：字段在 body 的 data 里，不进 URL / query", () => {
    createDrama({ title: "三档定价", vipFreeEpisodeCount: 4 });

    expect(request).toHaveBeenCalledWith("post", "/api/admin/content/dramas", {
      data: { title: "三档定价", vipFreeEpisodeCount: 4 }
    });
  });

  it("编辑：`0`（关闭）必须原样提交，不能被 falsy 判断吞掉", () => {
    updateDrama(37, { vipFreeEpisodeCount: 0 });

    expect(request).toHaveBeenCalledWith(
      "put",
      "/api/admin/content/dramas/37",
      { data: { vipFreeEpisodeCount: 0 } }
    );
  });
});

describe("dramaFieldOfErrorCode 对 VIP 免费集数错误码的绑定", () => {
  it("20425（VIP 免费集数超过总集数）唯一指向 vipFreeEpisodeCount", () => {
    expect(dramaFieldOfErrorCode(20425)).toBe("vipFreeEpisodeCount");
  });

  it("20406（免费集数超过总集数）仍指向 freeEpisodeCount —— 两个码不能混", () => {
    expect(dramaFieldOfErrorCode(20406)).toBe("freeEpisodeCount");
  });

  it("20411 有意不绑定：一个码覆盖定价/会员折扣/VIP 免费集数三个锁定字段", () => {
    expect(dramaFieldOfErrorCode(20411)).toBeNull();
  });
});
