import { describe, expect, it } from "vitest";

import {
  SCOPE_HINT,
  TOP_METRICS,
  TREND_METRICS,
  isEditableType,
  metricOption,
  overviewValueText,
  scopeHint,
  topValueText,
  trendValueText
} from "@/views/system/_shared/dict";

/**
 * b08 看板的**展示字典**（纯函数，无 store / 无请求）。
 *
 * 守的是两条最容易错、且**错了不会报错**的规则：
 * 1. `null` = 「该角色无权看」，必须渲染成 `—` —— `?? 0` 会变成「收入是 0」；
 * 2. 金额字段单位是**分**，展示必须换算（服务端从不给浮点元）。
 */
describe("b08 看板展示字典", () => {
  it("⚠️ `null` → `—`（无权看），`0` → `0`（真的是 0）", () => {
    expect(overviewValueText(null)).toBe("—");
    expect(overviewValueText(0)).toBe("0");
  });

  it("金额字段（分）→ 元", () => {
    expect(overviewValueText(4_800_000, "cent")).toBe("¥48000.00");
    expect(overviewValueText(null, "cent")).toBe("—");
  });

  it("付费率（0–1 的小数）→ 百分比，保留两位", () => {
    expect(overviewValueText(0.0403, "rate")).toBe("4.03%");
    expect(overviewValueText(0, "rate")).toBe("0.00%");
  });

  it("趋势：只有 `revenue` 是钱", () => {
    expect(trendValueText("revenue", 12345)).toBe("¥123.45");
    expect(trendValueText("play", 12345)).toBe("12345");
  });

  it("榜单：单位由服务端的 `unit` 决定，不靠指标名猜", () => {
    expect(topValueText("cent", 3000)).toBe("¥30.00");
    expect(topValueText("count", 3000)).toBe("3000");
  });

  it("未登记类型不可编辑（后端会返回 21502）", () => {
    expect(isEditableType("unknown")).toBe(false);
    expect(isEditableType("int")).toBe(true);
    expect(isEditableType("bool")).toBe(true);
  });

  it("指标字典里查得到中文说明；收入类标记为金额", () => {
    expect(metricOption(TREND_METRICS, "revenue")?.money).toBe(true);
    expect(metricOption(TOP_METRICS, "favorite")?.money).toBeUndefined();
    expect(metricOption(TREND_METRICS, "play")?.label).toContain("播放");
  });

  it("数据范围文案说明「哪些看不到」—— 这是 ADMIN 那档的关键提示", () => {
    expect(scopeHint("AUDIT")).toContain("不含用户与资金");
    expect(scopeHint("OWN")).toContain("仅我名下作品");
    expect(scopeHint(undefined)).toBe("");
    expect(Object.keys(SCOPE_HINT)).toHaveLength(3);
  });
});
