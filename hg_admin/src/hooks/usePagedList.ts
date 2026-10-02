import { reactive, ref, shallowRef, onMounted } from "vue";
import { useRoute, useRouter } from "vue-router";

import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import type { ApiResult, PageData, PageQuery } from "@/api/types";

/**
 * 列表页的状态机 —— 筛选 + 分页 + 加载 + 错误分流。
 *
 * ⚠️ **抽取源是 `views/account/components/AccountTable.vue:46-102`**，
 * 那里的每一行都是有理由的（见下面的注释），不要「简化」掉任何一条。
 *
 * ## 为什么抽这个、而不抽一个通用表格组件
 *
 * 6+ 个列表页的差异全在「筛选字段 / 行操作 / 非 CRUD 流程」上 ——
 * 一个通用表格组件要 15+ props，而且**每次加一个动作都要改公共组件**
 * （回归面 = 全部列表页）。
 *
 * 真正重复的只有这段状态机，以及：
 * · `utils/http-error.ts` 的错误文案
 * · `views/content/_shared/dict.ts` 的状态字典
 * · `utils/capability.ts` 的按钮能力表
 */

export interface UsePagedListOptions<T, Q extends PageQuery> {
  /** 拉数据的函数（通常是 `api/xxx.ts` 里的 `listXxx`） */
  fetcher: (query: Q) => Promise<ApiResult<PageData<T>>>;
  /** 初始筛选值。`onReset()` 会恢复成它，所以**要包含 `page`/`pageSize`** */
  initialQuery: Q;
  /** 业务失败且服务端没给 message 时的兜底文案 */
  fallbackMessage?: string;
  /** 是否在 `onMounted` 时自动拉一次。默认 `true` */
  immediate?: boolean;
  /**
   * 把筛选与分页**写进 URL query**，刷新（F5）后回到原来的位置。
   *
   * ⚠️ **默认关**。开启会改 URL，是**行为变化**，所以由调用方显式选择 ——
   * 批 1 的三个页面先不动，避免「顺手加个功能」把已验证的页面改出回归。
   *
   * 为什么值得做：运营在几十页的剧库里翻到第 7 页，按一下 F5 就回第 1 页，
   * 而 URL 里什么都没有、连分享给同事都做不到。
   */
  syncQueryToUrl?: boolean;
  /**
   * URL 上读回来的值**要转成数字**的键。
   *
   * ⚠️ 必须显式列 —— `query` 是字符串，而 `el-select` 的 `:value` 是数字，
   * 不转的话「分类筛选」在刷新后会**显示为空**（值还在，只是选不中）。
   * 只有那些**默认值是 `undefined`** 的键（如 `categoryId`）推断不出来，所以要手写。
   */
  numberKeys?: string[];
}

export function usePagedList<T, Q extends PageQuery>(
  opts: UsePagedListOptions<T, Q>
) {
  const loading = ref(false);
  const total = ref(0);

  /**
   * ⚠️ 用 `shallowRef` 而不是 `ref<T[]>` —— 泛型 `T` 在 `ref` 里会被
   * `UnwrapRef` 递归展开，对含 `Date`/嵌套泛型的 VO 会产出难以阅读的类型错误。
   * 列表整体替换（不做深层响应式）正是我们想要的语义。
   */
  const list = shallowRef<T[]>([]);

  const router = useRouter();
  const route = useRoute();

  /**
   * 初始值：**URL 优先**（刷新恢复），URL 上没有的键才用 `initialQuery`。
   *
   * ⚠️ 只认 `initialQuery` 里**声明过的键** —— 否则 URL 上随便挂个 `?foo=1`
   * 都会被塞进请求参数发给服务端。
   */
  const initial = { ...opts.initialQuery } as Q;
  if (opts.syncQueryToUrl) {
    const numKeys = new Set(opts.numberKeys ?? []);
    for (const k of Object.keys(initial)) {
      const raw = route.query[k];
      if (raw === undefined) continue;
      const v = Array.isArray(raw) ? raw[0] : raw;
      if (typeof v !== "string" || v === "") continue;
      // 数字键转数字；其余保持字符串（枚举值本来就是字符串）
      const isNum = numKeys.has(k) || typeof initial[k] === "number";
      if (isNum) {
        /**
         * ⚠️ **转不出数字就丢弃，别把 `NaN` 塞进 query。**
         *
         * `?dramaId=abc` 会被 `Number("abc")` 变成 `NaN`，`qs` 序列化成
         * `dramaId=NaN`，服务端 `enableImplicitConversion` 转不成整数 →
         * HTTP 400「请求参数不合法」。症状是「手输一个 URL / 改一下地址栏
         * 就整页报错」，而且**刷新也修不好**（URL 里还是那个脏值）。
         *
         * 丢弃之后它会退回 `initialQuery` 的默认值（通常是 `undefined`），
         * 页面照常可用 —— 这是「坏输入不该让整页不可用」。
         */
        const n = Number(v);
        if (!Number.isFinite(n)) continue;
        (initial as Record<string, unknown>)[k] = n;
      } else {
        (initial as Record<string, unknown>)[k] = v;
      }
    }
  }

  const query = reactive(initial) as Q;

  /** 把当前筛选写回 URL。空的键不写，保持 URL 干净 */
  function syncUrl() {
    if (!opts.syncQueryToUrl) return;
    const q: Record<string, string> = {};
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null || v === "") continue;
      q[k] = String(v);
    }
    // `replace` 而不是 `push` —— 翻页不该在浏览器历史里堆出一串记录
    router.replace({ query: q });
  }

  /**
   * 去掉**空值**再发请求。
   *
   * ⚠️ **不清会 400，而且症状很难联想到这里。** `el-input` 的 `clearable`
   * 在清空时 emit 的是**空串**（不是 `undefined`），`v-model.number` 也拦不住
   * 这条路径（`element-plus` 的 clear 直接 `emit(UPDATE_MODEL_EVENT, "")`）。
   * 空串被 `qs` 序列化成 `dramaId=`，而服务端的 `ValidationPipe` 开了
   * `enableImplicitConversion` —— `""` 会被转成数字 **`0`**，于是
   * `@Min(1)` 判定失败 → HTTP 400「请求参数不合法」。
   *
   * 结果：运营清空筛选框点「查询」，拿到的是报错 toast 且列表被清空。
   *
   * ⚠️ 放在这里而不是每个页面自己清 —— 所有列表请求都过这个函数，
   * 一次修全站；散在各页必然漏。
   *
   * ⚠️ 传下去的是**浅拷贝**，不动 `query` 本身（它还要驱动表单和 URL）。
   */
  function prunedQuery(): Q {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(query)) {
      // `""` 是这里唯一的真凶，`undefined`/`null` 顺带清掉
      if (v === undefined || v === null || v === "") continue;
      out[k] = v;
    }
    return out as Q;
  }

  /**
   * 请求序号 —— **只有最新那次的结果才允许写回**。
   *
   * ⚠️ **不加这个，迟到的响应会覆盖新列表。** 实测：在 `?level=drama` 点「按集」
   * （把该请求扣住 2.5 秒），60ms 后点回「按剧」（立即返回）—— 结果是 tab 和列
   * 都是「按剧」，**表格里却是按集响应里的数据**，分页 total 也跟着错。
   *
   * 触发窗口 ≈ 一次响应时延内点两下，生产网络下不难碰到；连点两次「查询」
   * 同样能触发。**这是 7 个列表页共有的问题**（hook 层），不是某一个页面的。
   *
   * ⚠️ 用序号而不是 `AbortController`：被丢弃的响应仍然要**正常走完**
   * `finally`（它不该把 `loading` 关掉——那时可能已有更新的请求在飞），
   * 所以判据放在「写回之前」，而不是取消请求。
   */
  let reqSeq = 0;

  async function fetchList() {
    const seq = ++reqSeq;
    loading.value = true;
    try {
      const res = await opts.fetcher(prunedQuery());

      // ⚠️ **写回前先验号**：在我 await 期间又发了新请求，我这份就是废的
      if (seq !== reqSeq) return;

      if (res?.success && res.data) {
        list.value = res.data.list;
        total.value = res.data.total;

        /**
         * ⚠️ **服务端返回的是 `page`，不是 `currentPage`。**
         *
         * 模板既有的页面（`views/system/user/utils/hook.tsx`）读的是
         * `data.currentPage` —— 那是照着 mock 的响应抄的。
         * 照抄到这里，分页器会永远停在第一页，而且**不报任何错**。
         *
         * 另外服务端对 `page`/`pageSize` 是**夹取**的（越界不报错），
         * 所以要把服务端规范化后的值写回 query，否则组件状态与
         * 实际生效的值会不一致。
         */
        query.page = res.data.page;
        query.pageSize = res.data.pageSize;
        // 写回后再同步 URL，否则 URL 上留的是**请求前**的越界值
        // （服务端会夹取，例如 page=999 实际按最后一页处理）
        syncUrl();
      } else {
        // 业务失败（20102 无权限 / 20408 分类被引用 等）—— 服务端 message 可直接展示
        list.value = [];
        total.value = 0;
        message(res?.message || opts.fallbackMessage || "加载失败", {
          type: "error"
        });
      }
    } catch (error: unknown) {
      // ⚠️ **过期请求的失败同样要丢掉** —— 否则切走之后弹出一个
      //    属于上一个筛选的错误 toast，用户完全无法理解
      if (seq !== reqSeq) return;
      // ⚠️ 框架级失败走 HTTP 错误，**不进上面的分支**，必须单独接住
      list.value = [];
      total.value = 0;
      message(httpErrorMessage(error), { type: "error" });
    } finally {
      // ⚠️ 只在**还是最新请求**时关 loading。否则先发的那条先回来会把
      //    loading 关掉，而用户眼前那次请求其实还在飞。
      if (seq === reqSeq) loading.value = false;
    }
  }

  /** 换筛选条件要回第一页，否则可能停在空页 */
  function onSearch() {
    query.page = 1;
    return fetchList();
  }

  /** 恢复初始筛选（**保留 `pageSize`** —— 用户调过的每页条数不该被重置） */
  function onReset() {
    const pageSize = query.pageSize;
    Object.assign(query, opts.initialQuery, { page: 1, pageSize });
    return fetchList();
  }

  if (opts.immediate !== false) onMounted(fetchList);

  return { loading, list, total, query, fetchList, onSearch, onReset };
}
