import { describe, expect, it } from "vitest";

import {
  AUDIT_STATUS,
  ENABLED_STATUS,
  MEDIA_STATUS,
  dictOf,
  toOptions
} from "@/views/content/_shared/dict";

/**
 * `dictOf` / `toOptions` —— 枚举 → 展示文案的单一入口。
 *
 * ## 为什么这个值得测
 *
 * `dictOf` 的存在理由**只有一个**：服务端加了新枚举成员而前端字典没跟上时，
 * 不要整页白屏。所以这里最要紧的一条不是「认识的键返回中文」，
 * 而是「**不认识的键不抛异常**」。
 *
 * 直接写 `DICTS[kind][value].label` 的话，`undefined.label` 会抛进渲染函数，
 * Vue 把整棵子树卸载掉 —— 运营看到的是**白屏**，而不是「有个不认识的状态」。
 */
describe("dictOf", () => {
  it("认识的枚举值 → 返回中文与颜色", () => {
    expect(dictOf(AUDIT_STATUS, "PENDING")).toEqual({
      label: "待审核",
      type: "warning"
    });
    expect(dictOf(MEDIA_STATUS, "READY")).toEqual({
      label: "已就绪",
      type: "success"
    });
  });

  it("⚠️ 不认识的枚举值 → 退回原文，且**绝不抛异常**", () => {
    // 模拟「服务端加了 SUSPENDED，前端字典还没跟上」
    expect(dictOf(AUDIT_STATUS, "SUSPENDED")).toEqual({
      label: "SUSPENDED",
      type: "info"
    });

    // 这条看着跟上面重复，但它把**意图**钉死了：
    // 这个函数存在的全部意义就是「不抛」。哪天有人图省事改成直接索引，
    // 上面的 toEqual 也许还能过（如果返回值碰巧一样），这条一定红。
    expect(() => dictOf(AUDIT_STATUS, "SUSPENDED")).not.toThrow();
  });

  it("空字符串也走兜底（后端字段为 null 时前端常传 `?? ''`）", () => {
    expect(() => dictOf(AUDIT_STATUS, "")).not.toThrow();
    expect(dictOf(AUDIT_STATUS, "")).toEqual({ label: "", type: "info" });
  });
});

describe("toOptions", () => {
  it("把字典转成 el-select 的 options，**保持枚举声明顺序**", () => {
    expect(toOptions(ENABLED_STATUS)).toEqual([
      { label: "启用", value: "ENABLED" },
      { label: "禁用", value: "DISABLED" }
    ]);
  });

  it("⚠️ 每个字典的 key 集合互相不串（防止复制粘贴时漏改）", () => {
    // 抄一份字典改内容是很常见的操作，漏改 key 会让两个状态下拉长得一样。
    // 这条断言不检查文案，只检查**键集合**确实是各自的那一份。
    const keysOf = (d: object) => Object.keys(d).sort();

    expect(keysOf(AUDIT_STATUS)).toEqual([
      "APPROVED",
      "DRAFT",
      "PENDING",
      "REJECTED"
    ]);
    expect(keysOf(MEDIA_STATUS)).toEqual([
      "INVALID",
      "PENDING",
      "READY",
      "UPLOADING"
    ]);
    expect(keysOf(ENABLED_STATUS)).toEqual(["DISABLED", "ENABLED"]);
  });
});
