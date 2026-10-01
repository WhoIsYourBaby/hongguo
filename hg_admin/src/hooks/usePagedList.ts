import { reactive, ref, shallowRef, onMounted } from "vue";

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

  const query = reactive({ ...opts.initialQuery }) as Q;

  async function fetchList() {
    loading.value = true;
    try {
      const res = await opts.fetcher(query as Q);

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
      } else {
        // 业务失败（20102 无权限 / 20408 分类被引用 等）—— 服务端 message 可直接展示
        list.value = [];
        total.value = 0;
        message(res?.message || opts.fallbackMessage || "加载失败", {
          type: "error"
        });
      }
    } catch (error: unknown) {
      // ⚠️ 框架级失败走 HTTP 错误，**不进上面的分支**，必须单独接住
      list.value = [];
      total.value = 0;
      message(httpErrorMessage(error), { type: "error" });
    } finally {
      loading.value = false;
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
