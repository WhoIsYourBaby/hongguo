import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * Tailwind 工具类 vs Element Plus 的**级联分层**约束。
 *
 * ## ⚠️ 这份测试守的是一个「静默失效」
 *
 * CSS 级联里有一条反直觉的规则：
 *
 * > **未分层的普通声明，永远压过任何 `@layer` 里的声明 —— 比较时直接跳过优先级。**
 *
 * 而 `element-plus/dist/index.css` 就是未分层的（我们无法给它套层，又不能把它
 * 放进低层：`reset.scss` 里的 `button/input` 元素选择器一旦赢过 EP 的类选择器，
 * 表单控件会当场崩掉）。
 *
 * EP 给**每个表单控件**都写了 `width: 100%`（`.el-select { width: var(--el-select-width) }`
 * 等）。于是只要 utilities 被塞进 `@layer utilities`（Tailwind v4 的默认写法），
 * `class="w-[130px]"` 这类工具类就**永远输**，且**不报任何错**：
 *
 * | 元素 | 失效后的实际宽度 | 症状 |
 * |---|---|---|
 * | `el-select` | 44px（只剩一个箭头） | **选中的值被 `overflow: hidden` 裁掉 —— 「选了但框里看不到」** |
 * | `el-input` | ~173px（内容固有宽度） | 搜索框宽度与设计不符 |
 * | `el-alert.mb-3` | `margin-bottom: 0` | 间距丢了 |
 *
 * 这不是推演：举报/评论/屏蔽词/审核日志/内容/运营/账号/交易各页的筛选栏全是这个症状，
 * 用户报的就是「状态、目标类型下拉框选不中值」。
 *
 * ## 正确写法（两份文件必须同时成立）
 *
 * 1. `src/style/tailwind.css`：utilities **不放进 `@layer`**（保持未分层）；
 * 2. `src/main.ts`：`element-plus/dist/index.css` 排在 `./style/tailwind.css` **之前**
 *    —— 同为未分层时**后导入者胜**，且工具类的优先级 ≥ EP 的单类选择器。
 *
 * 两条缺一不可，所以这里一起钉住。改这两行不会报错、类型检查也过，
 * 只会让全站筛选栏悄悄塌掉 —— 那正是要在这里守住的理由。
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

describe("Tailwind utilities 与 Element Plus 的级联顺序", () => {
  // ⚠️ 先去掉注释：文件顶部的说明里**故意**举了 `layer(utilities)` 的反例，
  //    不剥注释的话正则先命中注释里的那一处，测试会假红（已经踩过一次）。
  const tailwind = read("src/style/tailwind.css").replace(/\/\*[\s\S]*?\*\//g, "");
  const main = read("src/main.ts");

  it("tailwind.css 的 utilities 必须**未分层**", () => {
    const m = tailwind.match(/@import\s+"tailwindcss\/utilities\.css"([^;]*);/);
    expect(m, "找不到 utilities 的 @import").not.toBeNull();

    // 允许写成 `@import "tailwindcss/utilities.css";`（尾部无内容）
    const suffix = m![1].trim();
    expect(suffix).not.toContain("layer");
    expect(suffix).toBe("");
  });

  it("main.ts 的样式导入顺序被钉住（项目样式 → EP → tailwind）", () => {
    const order = [
      "./style/reset.scss",
      "./style/index.scss",
      "element-plus/dist/index.css",
      "./style/tailwind.css"
    ].map(spec => {
      const at = main.indexOf(`import "${spec}"`);
      expect(at, `main.ts 里找不到 import "${spec}"`).toBeGreaterThan(-1);
      return { spec, at };
    });

    for (let i = 1; i < order.length; i++) {
      expect(
        order[i - 1].at,
        `${order[i - 1].spec} 必须排在 ${order[i].spec} 之前`
      ).toBeLessThan(order[i].at);
    }
  });
});
