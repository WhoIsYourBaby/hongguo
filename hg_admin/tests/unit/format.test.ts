import { describe, expect, it } from "vitest";

import { fmtYuan } from "@/utils/format";

/**
 * 金额格式化（`utils/format.ts` 的 `fmtYuan`）。
 *
 * ## 为什么值得单独钉住
 *
 * 这个函数 2026-10-12 从 `views/trade/_shared/format.ts` 上提到 `utils/`，
 * 因为 `b09` 的创作者收入页也要用它。它是**唯一**把「分」变成人眼可读金额的地方 ——
 * 一旦某次「顺手优化」成 `(cents / 100).toFixed(2)`，元与分的对应关系就变成
 * 一个需要推理的问题（浮点 + 二进制取整），而错误只会表现为**差一分**。
 *
 * ⚠️ 另一个必须钉住的是**负号**：`-1` 分必须渲染成 `-¥0.01` 而不是 `¥-0.01`
 * 或 `¥0.01` —— 退款/调整场景下符号写错是财务级事故。
 */
describe("fmtYuan · 分 → 元", () => {
  it("整数与零头都精确：10000 分 = ¥100.00、1234 分 = ¥12.34", () => {
    expect(fmtYuan(10000)).toBe("¥100.00");
    expect(fmtYuan(1234)).toBe("¥12.34");
    expect(fmtYuan(0)).toBe("¥0.00");
  });

  it("「分」位永远两位：5 → ¥0.05、50 → ¥0.50（不是 ¥0.5）", () => {
    expect(fmtYuan(5)).toBe("¥0.05");
    expect(fmtYuan(50)).toBe("¥0.50");
    expect(fmtYuan(1)).toBe("¥0.01");
  });

  it("⚠️ 负数：符号在最前（`-¥0.01`），不是 `¥-0.01`，也不能丢掉", () => {
    expect(fmtYuan(-1)).toBe("-¥0.01");
    expect(fmtYuan(-1234)).toBe("-¥12.34");
  });

  it("空值 → `—`（不是空白、不是 ¥0.00）", () => {
    // `s00-common` §8.1：空值要给可读占位。「0 元」和「没有这个数」是两件事
    expect(fmtYuan(null)).toBe("—");
    expect(fmtYuan(undefined)).toBe("—");
  });

  it("⚠️ 非整数输入先四舍五入到「分」，绝不渲染出 `¥0.12.9` 这类畸形串", () => {
    // 这是**防串味**：上游若把「元」（12.9）当「分」传进来，不取整会拼出
    // `¥0.12.9`（`12.9 % 100` = `12.9`）。取整后至少是个合法金额，
    // 错得可见、可查。对契约内的整数输入，取整是恒等变换。
    expect(fmtYuan(12.9)).toBe("¥0.13");
    expect(fmtYuan(1234.4)).toBe("¥12.34");
    expect(fmtYuan(1234.6)).toBe("¥12.35");
  });
});
