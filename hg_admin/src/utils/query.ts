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
