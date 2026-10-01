import { http } from "@/utils/http";
import type { ApiResult, PageQuery, PageResult } from "./types";
import type { BannerPosition, EnabledStatus, LinkType } from "./enums";

/**
 * 运营位（`b03-content` 批 3）。
 *
 * 与后端 `admin-banner.controller.ts` 一一对应（4 条路由）。
 *
 * ## ⚠️ 三条容易踩的业务规则
 *
 * 1. **`linkType` 与 `linkValue` 是一对**，服务端会校验一致性（`20421`）：
 *    `NONE` 时 `linkValue` 必须为空、`DRAMA` 时必须指向**存在**的剧、
 *    `URL` 时必须是 `http(s)://`。表单要联动 —— 选 `NONE` 就清空输入框，
 *    别让用户填完了才被告知不合法。
 * 2. **`linkType` 改成 `NONE` 时服务端会自动清空 `linkValue`** ——
 *    所以「把带链接的 banner 改成纯图片」只需传 `linkType: 'NONE'` 一个字段。
 * 3. **图片必须是桶内 `banner/xxx.jpg`**（外域地址会被拒），
 *    且**服务端真的会去问 COS 这个对象在不在**。
 */

// ────────────────────────── 类型 ──────────────────────────

export interface BannerVo {
  id: number;
  title: string;
  /** ⚠️ **桶内相对路径**（`banner/xxx.jpg`），不是可访问的 URL */
  image: string;
  position: BannerPosition;
  linkType: LinkType;
  linkValue: string | null;
  sort: number;
  status: EnabledStatus;
  /** ⚠️ ISO **字符串**；`null` = 立即生效 */
  startAt: string | null;
  /** `null` = 长期有效 */
  endAt: string | null;
  createdAt: string;
}

export interface ListBannersQuery extends PageQuery {
  position?: BannerPosition;
  status?: EnabledStatus;
  linkType?: LinkType;
}

export interface CreateBannerPayload {
  title: string;
  image: string;
  position: BannerPosition;
  linkType?: LinkType;
  linkValue?: string;
  sort?: number;
  status?: EnabledStatus;
  startAt?: string;
  endAt?: string;
}

/**
 * ⚠️ **部分更新**：只传要改的字段。
 *
 * `linkType: 'NONE'` 会**自动清空** `linkValue`（服务端特判）——
 * 「把带链接的 banner 改成纯图片」只需传这一个字段。
 */
export type UpdateBannerPayload = Partial<CreateBannerPayload>;

// ────────────────────────── 接口 ──────────────────────────

/**
 * ⚠️ **不带 `status` 时返回全部**（含已过期、已禁用）—— 管理端要看全量排期，
 * 否则运营改不了一个已经过期的 banner。
 */
export const listBanners = (params: ListBannersQuery) =>
  http.request<PageResult<BannerVo>>("get", "/api/admin/content/banners", {
    params
  });

export const createBanner = (data: CreateBannerPayload) =>
  http.request<ApiResult<BannerVo>>("post", "/api/admin/content/banners", {
    data
  });

export const updateBanner = (id: number, data: UpdateBannerPayload) =>
  http.request<ApiResult<BannerVo>>("put", `/api/admin/content/banners/${id}`, {
    data
  });

/** 删除运营位。**没有引用保护** —— 它不被任何表引用 */
export const deleteBanner = (id: number) =>
  http.request<ApiResult>("delete", `/api/admin/content/banners/${id}`);

// ────────────────────────── 错误码 → 表单字段 ──────────────────────────

export function bannerFieldOfErrorCode(code?: number): string | null {
  switch (code) {
    // 跳转配置不合法（linkType 与 linkValue 不匹配）
    case 20421:
      return "linkValue";
    // 结束时间必须晚于开始时间
    case 20422:
      return "endAt";
    // 图片不可用（格式不对 / 对象不存在）
    case 20423:
      return "image";
    default:
      return null;
  }
}
