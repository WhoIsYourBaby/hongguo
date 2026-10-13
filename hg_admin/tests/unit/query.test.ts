import { describe, expect, it } from "vitest";

import { pruneEmpty, restoreQueryFromUrl } from "@/utils/query";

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

/**
 * `restoreQueryFromUrl` —— 从 URL 恢复筛选值（F5 后回到原来的筛选与页码）。
 *
 * ## 为什么要有布尔键（`booleanKeys`）
 *
 * URL 里只有字符串：`?isVip=false` 读回来是 **`"false"`（非空字符串，truthy）**。
 * 不转成布尔的话：
 *
 * 1. `el-select` 的选项 `:value` 是布尔 `false`，而 `query.isVip` 是字符串
 *    `"false"` → **选不中**：下拉框显示为空，但列表确实被筛过了；
 * 2. 任何在前端判 `if (query.isVip)` 的地方都会因为 truthy 走错分支。
 *
 * 症状与 `numberKeys` 那条一模一样 —— **刷新之后筛选框显示为空**，
 * 而值其实"在"，只是类型不对。
 *
 * ⚠️ `numberKeys` 顶替不了它：`typeof initial[k] === "number"` 那条兜底
 * 对布尔不成立（默认值是 `undefined`，推不出类型）。
 */
describe("restoreQueryFromUrl · 布尔键", () => {
  const initial = {
    page: 1,
    pageSize: 20,
    keyword: undefined as string | undefined,
    isVip: undefined as boolean | undefined
  };

  it('⚠️ `?isVip=false` → 布尔 `false`（不是字符串 `"false"`）', () => {
    const q = restoreQueryFromUrl(
      initial,
      { isVip: "false" },
      {
        booleanKeys: ["isVip"]
      }
    );
    expect(q.isVip).toBe(false);
    // 显式断言类型 —— 字符串 "false" 是 truthy，这正是这个 bug 的根源
    expect(typeof q.isVip).toBe("boolean");
  });

  it("`?isVip=true` → 布尔 `true`", () => {
    expect(
      restoreQueryFromUrl(
        initial,
        { isVip: "true" },
        { booleanKeys: ["isVip"] }
      ).isVip
    ).toBe(true);
  });

  it("⚠️ 非法值（`?isVip=abc`）丢弃 → 退回默认的 `undefined`（= 不筛）", () => {
    expect(
      restoreQueryFromUrl(initial, { isVip: "abc" }, { booleanKeys: ["isVip"] })
        .isVip
    ).toBeUndefined();
  });

  it("⚠️ 没列进 `booleanKeys` 就**不转**（保持字符串）—— 守住「必须显式声明」", () => {
    // 这条是反向守卫：如果哪天有人把 booleanKeys 去掉、改成"自动推断"，
    // 它会红，提醒他先想清楚怎么从 undefined 推断出布尔
    expect(restoreQueryFromUrl(initial, { isVip: "false" }).isVip).toBe(
      "false"
    );
  });

  it("空串（清空筛选后的 URL）不覆盖默认值", () => {
    expect(
      restoreQueryFromUrl(initial, { isVip: "" }, { booleanKeys: ["isVip"] })
        .isVip
    ).toBeUndefined();
  });

  it("数组形态（`?isVip=false&isVip=true`）取第一个", () => {
    expect(
      restoreQueryFromUrl(
        initial,
        { isVip: ["false", "true"] },
        {
          booleanKeys: ["isVip"]
        }
      ).isVip
    ).toBe(false);
  });
});

describe("restoreQueryFromUrl · 数字键与字符串键", () => {
  const initial = {
    page: 1,
    pageSize: 20,
    categoryId: undefined as number | undefined,
    status: undefined as string | undefined
  };

  it("`page` / `pageSize` 自动转数字（默认值就是数字，不用列 numberKeys）", () => {
    const q = restoreQueryFromUrl(initial, { page: "3", pageSize: "50" });
    expect(q.page).toBe(3);
    expect(q.pageSize).toBe(50);
  });

  it("⚠️ 默认值是 `undefined` 的数字键**必须显式列** `numberKeys`", () => {
    expect(
      restoreQueryFromUrl(
        initial,
        { categoryId: "7" },
        {
          numberKeys: ["categoryId"]
        }
      ).categoryId
    ).toBe(7);
  });

  it("⚠️ 转不出数字就丢弃，绝不把 `NaN` 塞进 query（会 400，且刷新修不好）", () => {
    const q = restoreQueryFromUrl(
      initial,
      { page: "abc", categoryId: "xyz" },
      {
        numberKeys: ["categoryId"]
      }
    );
    expect(q.page).toBe(1); // 退回默认值
    expect(q.categoryId).toBeUndefined();
  });

  it("枚举值是字符串，原样保留", () => {
    expect(restoreQueryFromUrl(initial, { status: "ACTIVE" }).status).toBe(
      "ACTIVE"
    );
  });

  it("⚠️ 只认 `initial` 里声明过的键（URL 上挂 `?foo=1` 不会被塞进请求）", () => {
    const q = restoreQueryFromUrl(initial, { foo: "1", page: "2" }) as Record<
      string,
      unknown
    >;
    expect(q).not.toHaveProperty("foo");
    expect(q.page).toBe(2);
  });

  it("URL 上没有的键 → 保持 `initial` 的原值", () => {
    const q = restoreQueryFromUrl({ ...initial, status: "DISABLED" }, {});
    expect(q.status).toBe("DISABLED");
  });

  it("⚠️ 不改原对象（它还要驱动表单）", () => {
    const src = { page: 1, isVip: undefined as boolean | undefined };
    const out = restoreQueryFromUrl(
      src,
      { isVip: "true" },
      {
        booleanKeys: ["isVip"]
      }
    );
    expect(src.isVip).toBeUndefined(); // 原对象纹丝不动
    expect(out).not.toBe(src);
    expect(out.isVip).toBe(true);
  });
});
