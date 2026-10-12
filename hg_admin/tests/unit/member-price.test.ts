import { describe, expect, it } from "vitest";

import { memberPriceCoin } from "@/utils/member-price";

describe("memberPriceCoin（后台预览用，服务端才是权威）", () => {
  it("⚠️ 向下取整：15 × 9 折 = 13.5 → 13", () => {
    expect(memberPriceCoin(15, 9)).toBe(13);
  });

  it("38 × 9 折 = 34.2 → 34", () => {
    expect(memberPriceCoin(38, 9)).toBe(34);
  });

  it("10 折 = 原价", () => {
    expect(memberPriceCoin(15, 10)).toBe(15);
  });

  it("0 折 = 免费", () => {
    expect(memberPriceCoin(15, 0)).toBe(0);
  });

  it("折后不足 1 金币 → 0（会员免费）", () => {
    expect(memberPriceCoin(8, 1)).toBe(0);
  });
});
