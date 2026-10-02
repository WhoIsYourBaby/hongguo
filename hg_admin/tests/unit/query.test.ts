import { describe, expect, it } from "vitest";

import { pruneEmpty } from "@/utils/query";

/**
 * `pruneEmpty` —— 发请求前去掉空值。
 *
 * ## 这个函数为什么存在
 *
 * `el-input` 的 `clearable` 清空时 emit 的是**空串**（`v-model.number` 也拦不住，
 * element-plus 的 clear 直接 `emit(UPDATE_MODEL_EVENT, "")`）。空串被 `qs`
 * 序列化成 `dramaId=`，服务端 `enableImplicitConversion` 把它转成数字 **`0`**，
 * `@Min(1)` 判定失败 → **HTTP 400「请求参数不合法」**，且列表被清空。
 *
 * 所以「清空」这条路径必须有测试 —— 它是**真实发生过**的 bug，
 * 而且只在「填了值再点清除图标」时才出现，手写 URL 试不出来。
 */
describe("pruneEmpty", () => {
  it("⚠️ 空串被去掉（这是真凶：会被服务端转成 0 而触发 @Min(1)）", () => {
    expect(pruneEmpty({ page: 1, pageSize: 20, dramaId: "" })).toEqual({
      page: 1,
      pageSize: 20
    });
  });

  it("`undefined` / `null` 也去掉", () => {
    expect(pruneEmpty({ page: 1, action: undefined, auditorId: null })).toEqual(
      { page: 1 }
    );
  });

  it("⚠️⚠️ **`0` 必须保留** —— 判据是「三个特定空值」不是「falsy」", () => {
    /**
     * 写成 `if (!v) continue` 会顺手把 `0` 和 `false` 也丢掉。
     * 后果是**筛选条件静默失效**：用户选了「0」，请求里没有这个参数，
     * 服务端按「不筛」处理返回全量 —— **不报错，只是结果不对**。
     *
     * 这类 bug 比 400 更难查：400 至少有 toast。
     */
    expect(pruneEmpty({ sort: 0, page: 1 })).toEqual({ sort: 0, page: 1 });
  });

  it("⚠️⚠️ **`false` 必须保留**（布尔开关同理）", () => {
    expect(pruneEmpty({ onlyOffline: false, page: 1 })).toEqual({
      onlyOffline: false,
      page: 1
    });
  });

  it("空字符串以外的『看起来空』的值都保留", () => {
    // 这些都不是空值，不该被清掉
    expect(pruneEmpty({ a: "0", b: " ", c: [], d: {}, e: NaN })).toEqual({
      a: "0",
      b: " ",
      c: [],
      d: {},
      e: NaN
    });
  });

  it("⚠️ **不改原对象**（它还要驱动表单和 URL）", () => {
    const source = { page: 1, dramaId: "" };
    const out = pruneEmpty(source);

    expect(source).toEqual({ page: 1, dramaId: "" }); // 原对象纹丝不动
    expect(out).not.toBe(source); // 确实是新对象，不是同一个引用
    expect(out).toEqual({ page: 1 });
  });

  it("全空 → 返回空对象（不是 null/undefined，调用方直接展开即可）", () => {
    expect(pruneEmpty({ a: "", b: undefined, c: null })).toEqual({});
  });

  it("没有可去掉的键时，内容原样返回", () => {
    const q = { page: 2, pageSize: 50, level: "episode" };
    expect(pruneEmpty(q)).toEqual(q);
  });
});
