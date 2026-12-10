/**
 * 查询参数的整形工具。
 *
 * 这些是**纯函数**（对象进、新对象出），从 `usePagedList` 里拎出来的 ——
 * 拎出来才测得了：`usePagedList` 是个 composable，顶层就 import 了
 * `vue` / `vue-router` / `element-plus`，为了测一个循环去 mock 那一堆不划算。
 *
 * 顺带也是条纪律：**逻辑一旦不依赖框架，就不该待在框架代码里。**
 */

/**
 * 去掉**空值**，返回一个新对象。
 *
 * ## ⚠️ 不清会 400，而且症状很难联想到这里
 *
 * `el-input` 的 `clearable` 在清空时 emit 的是**空串**（不是 `undefined`），
 * `v-model.number` 也拦不住这条路径 —— element-plus 的 clear 直接
 * `emit(UPDATE_MODEL_EVENT, "")`。
 *
 * 空串被 `qs` 序列化成 `dramaId=`，而服务端的 `ValidationPipe` 开了
 * `enableImplicitConversion` —— `""` 会被转成数字 **`0`**，于是
 * `@Min(1)` 判定失败 → HTTP 400「请求参数不合法」。
 *
 * 结果：运营清空筛选框点「查询」，拿到的是报错 toast 且列表被清空。
 *
 * ## ⚠️ 判据是「三个特定的空值」，不是「falsy」
 *
 * 写成 `if (!v) continue` 会**顺手把 `0` 和 `false` 也丢掉**，而它们是合法值：
 *
 * - `page`/`pageSize` 一般不会是 0，但 `sort`、`categoryId` 之类的业务筛选可能是
 * - `false` 更是常见（「只看未上架」这类开关）
 *
 * 丢掉的后果是「筛选条件静默失效」—— 用户选了「0」，请求里却没有这个参数，
 * 服务端按不筛处理，返回全量。**没有任何报错，只是结果不对。**
 *
 * ⚠️ 泛型约束是 `T extends object` 而不是 `Record<string, unknown>` ——
 * 后者要求索引签名，而 `PageQuery` 这类接口没有，会编译不过。
 *
 * @param source 通常是 `usePagedList` 里那个响应式的 `query`
 * @returns 浅拷贝；**不改 `source`**（它还要驱动表单和 URL）
 */
export function pruneEmpty<T extends object>(source: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(source)) {
    if (v === undefined || v === null || v === "") continue;
    out[k] = v;
  }
  return out as Partial<T>;
}

/** URL 上带值的形态：`vue-router` 的 query 是 `string | null | string[]` */
export type UrlQuery = Record<string, unknown>;

export interface UrlCoercionKeys {
  /**
   * 要转成**数字**的键。
   *
   * ⚠️ 必须显式列 —— URL 里全是字符串，而 `el-select` 的 `:value` 是数字，
   * 不转的话「分类筛选」在刷新后会**显示为空**（值还在，只是选不中）。
   * 只有默认值是 `undefined` 的键（如 `categoryId`）推断不出来，所以要手写。
   */
  numberKeys?: readonly string[];
  /**
   * 要转成**布尔**的键。
   *
   * ⚠️ **不能靠 `numberKeys` 顶替** —— `?isVip=false` 读回来是字符串
   * `"false"`，它是**非空字符串，truthy**。不转的后果：
   * ① 下拉框选项的 `:value` 是布尔 `false`，字符串 `"false"` **选不中**
   * → 框里显示为空、但列表确实筛过了；② 任何在**前端**判
   * `if (query.isVip)` 的地方都会走错分支。
   *
   * 症状与 `numberKeys` 那条一样：**刷新之后筛选框显示为空**。
   */
  booleanKeys?: readonly string[];
}

/**
 * 从 URL query 恢复筛选值 —— **URL 优先**，URL 上没有的键保持 `initial` 的原值。
 *
 * 从 `usePagedList` 里拎出来的（同 `pruneEmpty` 的理由）：它是个纯函数，
 * 拎出来才测得了 —— `usePagedList` 顶层就 import 了 `vue` / `vue-router`，
 * 为了测一个循环去 mock 那一堆不划算。
 *
 * ## ⚠️ 只认 `initial` 里**声明过的键**
 *
 * 否则 URL 上随便挂个 `?foo=1` 都会被塞进请求参数发给服务端。
 *
 * ## ⚠️ 坏输入一律**丢弃**（退回默认值），不是报错也不是原样透传
 *
 * `?dramaId=abc` 若原样透传，`qs` 会序列化成 `dramaId=NaN`，服务端
 * `enableImplicitConversion` 转不成整数 → HTTP 400；而且**刷新也修不好**
 * （URL 里还是那个脏值）。布尔同理：`?isVip=abc` 丢弃后退回 `undefined`（不筛）。
 *
 * @param initial 页面声明的初始筛选（含 `page`/`pageSize`）
 * @param urlQuery 通常是 `route.query`
 * @returns 新对象；**不改 `initial`**
 */
export function restoreQueryFromUrl<T extends object>(
  initial: T,
  urlQuery: UrlQuery,
  keys: UrlCoercionKeys = {}
): T {
  const out = { ...initial } as Record<string, unknown>;
  const numKeys = new Set(keys.numberKeys ?? []);
  const boolKeys = new Set(keys.booleanKeys ?? []);

  for (const k of Object.keys(initial)) {
    const raw = urlQuery[k];
    if (raw === undefined) continue;
    const v = Array.isArray(raw) ? raw[0] : raw;
    if (typeof v !== "string" || v === "") continue;

    // ⚠️ 布尔键**排在数字键之前**判：`typeof initial[k] === "number"` 那条
    //    兜底对布尔不成立（默认值是 `undefined`，推不出类型）
    if (boolKeys.has(k)) {
      if (v === "true") out[k] = true;
      else if (v === "false") out[k] = false;
      // 非法值丢弃 → 保持 initial 的默认值（通常是 undefined = 不筛）
      continue;
    }

    const isNum = numKeys.has(k) || typeof initial[k as keyof T] === "number";
    if (isNum) {
      const n = Number(v);
      if (!Number.isFinite(n)) continue;
      out[k] = n;
    } else {
      // 其余保持字符串（枚举值本来就是字符串）
      out[k] = v;
    }
  }

  return out as T;
}
