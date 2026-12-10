import { http } from "@/utils/http";

/**
 * 后台账号管理（对接 `hg_server` 的 `b02-account`）。
 *
 * ⚠️ 路径都带 `/api` 前缀 —— 代理只转发 `/api`，mock 只拦裸路径
 * （见 `docs/server-integration.md` 第五节）。本模块**没有 mock**。
 *
 * 契约见 `hg_server/docs/b02-account.md`。
 */

export type AdminRole = "SUPER_ADMIN" | "ADMIN" | "CREATOR";
export type AccountStatus = "ACTIVE" | "DISABLED";

/** 列表项 / 详情的对外形状。**服务端不会返回 `passwordHash`**，这里也不要定义它 */
export interface AccountVo {
  id: number;
  username: string;
  nickname: string;
  role: AdminRole;
  status: AccountStatus;
  remark: string | null;
  /** 创建人 id（服务端没有关联关系，拿不到昵称） */
  createdBy: number | null;
  createdAt: string;
  lastLoginAt: string | null;
}

/**
 * ⚠️ **分页字段是 `page`，不是 `currentPage`。**
 *
 * 服务端 `pageResult()` 返回 `{list, total, page, pageSize}`，
 * 而模板既有的 `src/api/system.ts` 写的是 `currentPage`（那是照着 mock 抄的）。
 * 照抄会让分页器永远停在第一页且不报错。
 */
export interface AccountListData {
  list: AccountVo[];
  total: number;
  page: number;
  pageSize: number;
}

export interface AccountListResult {
  success: boolean;
  code?: number;
  message?: string;
  data?: AccountListData;
}

export interface AccountResult {
  success: boolean;
  code?: number;
  message?: string;
  data?: AccountVo;
}

export interface OkResult {
  success: boolean;
  code?: number;
  message?: string;
  data?: { ok: boolean };
}

/**
 * 创作者作品统计。
 *
 * ⚠️ 前四个桶**不是同一维度**：`onlineCount` 看 `shelfStatus`，
 * `pendingCount` / `rejectedCount` 看 `auditStatus`。三者之和不等于
 * `dramaCount` —— 一部已过审但下架的剧不属于任何桶。**不要画成饼图。**
 */
export interface CreatorStats {
  dramaCount: number;
  onlineCount: number;
  pendingCount: number;
  rejectedCount: number;
  totalEpisodes: number;
  totalPlayCount: number;
  /** 字节数 */
  totalVideoSize: number;
}

export interface CreatorStatsResult {
  success: boolean;
  code?: number;
  message?: string;
  data?: CreatorStats;
}

export interface ListParams {
  page?: number;
  pageSize?: number;
  /** 对 username 或 nickname 模糊匹配 */
  keyword?: string;
  status?: AccountStatus;
}

export interface CreateAccountPayload {
  username: string;
  password: string;
  nickname: string;
  remark?: string;
}

/** 编辑是**部分更新**，只传要改的字段 */
export interface UpdateAccountPayload {
  nickname?: string;
  remark?: string;
}

// ────────────────────────── 创作者 ──────────────────────────

export const getCreatorList = (params: ListParams) => {
  return http.request<AccountListResult>("get", "/api/admin/account/creators", {
    params
  });
};

export const createCreator = (data: CreateAccountPayload) => {
  return http.request<AccountResult>("post", "/api/admin/account/creators", {
    data
  });
};

export const updateCreator = (id: number, data: UpdateAccountPayload) => {
  return http.request<AccountResult>(
    "put",
    `/api/admin/account/creators/${id}`,
    { data }
  );
};

export const updateCreatorStatus = (id: number, status: AccountStatus) => {
  return http.request<OkResult>(
    "put",
    `/api/admin/account/creators/${id}/status`,
    { data: { status } }
  );
};

/** 重置密码。⚠️ **服务端不回显密码**，且**不会终止目标已登录的会话** */
export const resetCreatorPassword = (id: number, password: string) => {
  return http.request<OkResult>(
    "put",
    `/api/admin/account/creators/${id}/password`,
    { data: { password } }
  );
};

export const getCreatorStats = (id: number) => {
  return http.request<CreatorStatsResult>(
    "get",
    `/api/admin/account/creators/${id}/stats`
  );
};

// ────────────────────────── 管理员 ──────────────────────────

export const getAdminList = (params: ListParams) => {
  return http.request<AccountListResult>("get", "/api/admin/account/admins", {
    params
  });
};

export const createAdmin = (data: CreateAccountPayload) => {
  return http.request<AccountResult>("post", "/api/admin/account/admins", {
    data
  });
};

export const updateAdmin = (id: number, data: UpdateAccountPayload) => {
  return http.request<AccountResult>("put", `/api/admin/account/admins/${id}`, {
    data
  });
};

export const updateAdminStatus = (id: number, status: AccountStatus) => {
  return http.request<OkResult>(
    "put",
    `/api/admin/account/admins/${id}/status`,
    { data: { status } }
  );
};

export const resetAdminPassword = (id: number, password: string) => {
  return http.request<OkResult>(
    "put",
    `/api/admin/account/admins/${id}/password`,
    { data: { password } }
  );
};

// ────────────────────────── 共用 ──────────────────────────

/** 页面用 `kind` 区分两个命名空间，除「统计」外两者完全同构 */
export type AccountKind = "creator" | "admin";

export const accountApi = {
  creator: {
    list: getCreatorList,
    create: createCreator,
    update: updateCreator,
    updateStatus: updateCreatorStatus,
    resetPassword: resetCreatorPassword
  },
  admin: {
    list: getAdminList,
    create: createAdmin,
    update: updateAdmin,
    updateStatus: updateAdminStatus,
    resetPassword: resetAdminPassword
  }
} satisfies Record<AccountKind, unknown>;

/**
 * 错误码 → 是否应该绑定到表单字段上。
 *
 * 其余错误码统一走 `message` 弹提示。服务端的 `message` 已经写好了，
 * 前端**优先用它**，不要自己再编一套文案（会与服务端漂移）。
 */
export function fieldOfErrorCode(
  code?: number
): "username" | "password" | null {
  switch (code) {
    case 20302: // 该用户名已被占用
      return "username";
    case 20306: // 密码强度不足
      return "password";
    default:
      return null;
  }
}
