import { http } from "@/utils/http";
import type { ApiResult, PageQuery, PageResult } from "./types";
import type { EnabledStatus } from "./enums";

/**
 * 分类 / 标签（`b03-content` 批 3）。
 *
 * 与后端 `admin-taxonomy.controller.ts` **一一对应**（8 条路由）——
 * 一个前端文件 ↔ 一个后端 controller，这样核对是机械的。
 *
 * ## ⚠️ 两类最容易误判的业务规则
 *
 * 1. **被引用就不能删**（`20408`）—— `dramaCount > 0` 时删除必然失败。
 *    服务端**提前把 `dramaCount` 给了**，所以列表页应该在按钮上就置灰，
 *    而不是让运营点一次、失败一次。
 * 2. **删不掉的正确出路是「禁用」**（`status = DISABLED`）——
 *    已上线剧的 `categoryId` 不可编辑，引用**不会随时间消失**。
 *    UI 上要把这条路指出来，否则运营会以为分类永远下不了线。
 */

// ────────────────────────── 类型 ──────────────────────────

export interface CategoryVo {
  id: number;
  name: string;
  icon: string | null;
  sort: number;
  status: EnabledStatus;
  /**
   * 引用该分类的剧数。
   *
   * ⚠️ **`> 0` 就意味着删不掉**（`20408`）—— 列表页据此置灰删除按钮，
   * 运营点删除前就知道结果。
   */
  dramaCount: number;
  /** ⚠️ JSON 里是 ISO **字符串**，不是 Date */
  createdAt: string;
}

export interface TagVo {
  id: number;
  name: string;
  sort: number;
  status: EnabledStatus;
  /** 引用该标签的剧数。`> 0` 即删不掉（`20408`） */
  dramaCount: number;
  createdAt: string;
}

export interface ListTaxonomyQuery extends PageQuery {
  /** 对 `name` 模糊匹配 */
  keyword?: string;
  status?: EnabledStatus;
}

export interface CreateCategoryPayload {
  name: string;
  icon?: string;
  sort?: number;
  status?: EnabledStatus;
}

export type UpdateCategoryPayload = Partial<CreateCategoryPayload>;

export interface CreateTagPayload {
  name: string;
  sort?: number;
  status?: EnabledStatus;
}

export type UpdateTagPayload = Partial<CreateTagPayload>;

// ────────────────────────── 分类 ──────────────────────────

/**
 * ⚠️ **不带 `status` 时返回全部**（含 `DISABLED`）—— 这是管理端，
 * 运营要能看到并重新启用被禁用的项。
 */
export const listCategories = (params: ListTaxonomyQuery) =>
  http.request<PageResult<CategoryVo>>("get", "/api/admin/content/categories", {
    params
  });

export const createCategory = (data: CreateCategoryPayload) =>
  http.request<ApiResult<CategoryVo>>("post", "/api/admin/content/categories", {
    data
  });

export const updateCategory = (id: number, data: UpdateCategoryPayload) =>
  http.request<ApiResult<CategoryVo>>(
    "put",
    `/api/admin/content/categories/${id}`,
    { data }
  );

/**
 * 删除分类。被引用 → `20408`。
 *
 * ⚠️ **拒绝是有意为之**：`drama.category_id` 是 `SET NULL`，数据库其实
 * **允许**删并**静默清空**剧的分类 —— 那些剧会因此提交不了审核。
 * 所以服务端显式拦下来，UI 不要试图绕过（比如先清空剧的分类再删）。
 */
export const deleteCategory = (id: number) =>
  http.request<ApiResult>("delete", `/api/admin/content/categories/${id}`);

// ────────────────────────── 标签 ──────────────────────────

export const listTags = (params: ListTaxonomyQuery) =>
  http.request<PageResult<TagVo>>("get", "/api/admin/content/tags", { params });

export const createTag = (data: CreateTagPayload) =>
  http.request<ApiResult<TagVo>>("post", "/api/admin/content/tags", { data });

export const updateTag = (id: number, data: UpdateTagPayload) =>
  http.request<ApiResult<TagVo>>("put", `/api/admin/content/tags/${id}`, {
    data
  });

/** 删除标签。被引用 → `20408`（**不是 500** —— 服务端把 `P2003` 翻译过了） */
export const deleteTag = (id: number) =>
  http.request<ApiResult>("delete", `/api/admin/content/tags/${id}`);

// ────────────────────────── 错误码 → 表单字段 ──────────────────────────

/**
 * 把业务码绑到表单字段上，让 `el-form-item` 直接标红。
 *
 * ⚠️ 只有**码能唯一确定字段**时才做映射，其余一律用服务端的 `message`
 * （它的分工就是「文案给人看」）。硬猜字段会让用户看到
 * 一个标错位置的红色提示，比不标还糟。
 */
export function taxonomyFieldOfErrorCode(code?: number): string | null {
  switch (code) {
    // 重名 —— 服务端查的是 `name`
    case 20419:
      return "name";
    default:
      return null;
  }
}
