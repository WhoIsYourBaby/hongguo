/**
 * 与服务端 `hg_server` 的公共响应契约。
 *
 * ⚠️ **这些形状是服务端的单一事实来源**，不要在每个 api 文件里重定义
 * （`admin-account.ts` 里那套 `XxxListResult` 就是这样重了 3 次）。
 */

/**
 * 统一响应信封。
 *
 * ⚠️ `success` **不在服务端的响应体里** —— 它是
 * `src/utils/http/index.ts` 的响应拦截器用 `code === 0` 算出来加挂的。
 * 所以拿到的对象同时有 `code`（原始）和 `success`（派生的）。
 *
 * ⚠️ **业务失败也是 HTTP 200**：服务端把 `{code, message}` 放在 200 的响应体里。
 * 只有在框架层失败（400 参数校验、429 限流、5xx）时才走 HTTP 错误 ——
 * 两条路都要接（见 `src/utils/http-error.ts`）。
 */
export interface ApiResult<T = null> {
  success: boolean;
  /** 业务码。成功恒为 0；失败时见 `hg_server` 的 `EC` */
  code?: number;
  /** ⚠️ 失败时**直接展示服务端文案**，不要自己编 —— 服务端的分工是「码给程序、文案给人」 */
  message?: string;
  data?: T;
}

/**
 * 页码分页的响应体（服务端 `PageResult<T>`）。
 *
 * ⚠️ **字段是 `page`，不是 `currentPage`。**
 * 模板既有的页面（`views/system/user/utils/hook.tsx`）读的是 `data.currentPage`
 * —— 那是照着 mock 响应抄的。照抄过来分页器会永远停在第一页，**且不报任何错**。
 */
export interface PageData<T> {
  list: T[];
  total: number;
  page: number;
  pageSize: number;
}

export type PageResult<T> = ApiResult<PageData<T>>;

/**
 * 页码分页的**请求**参数（服务端 `PageQueryDto`）。
 *
 * ⚠️ 服务端对这两个是**夹取而不是报错**：`pageSize=999` 按 100 处理、
 * `page=0` 按 1 处理。所以不用担心传越界值。
 */
export interface PageQuery {
  page?: number;
  pageSize?: number;
}

/** 列表页的初始筛选值（各页面自己扩展） */
export interface ListQuery extends PageQuery {
  [key: string]: unknown;
}
