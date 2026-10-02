import { http } from "@/utils/http";
import { decodeJwtExpires } from "@/utils/auth";
import type { ApiResult } from "./types";

/**
 * ⚠️ **本文件里的路径都带 `/api` 前缀**，其余业务模块（`system.ts` 等）
 * 暂时还没有 —— 它们仍由 mock 提供，直连的是裸路径。
 *
 * 原因：`vite.config.ts` 的代理只转发 `/api` 开头的请求，而 mock 插件
 * 拦截的是裸路径。所以**每迁移一个模块，就给它加上 `/api` 前缀并删掉
 * 对应的 mock 文件**，两边不会互相干扰，可以一个模块一个模块地搬。
 */

/** 服务端 `AdminVo`（`hg_server/src/modules/admin/auth/admin-auth.service.ts`） */
type AdminVo = {
  id: number;
  username: string;
  nickname: string;
  avatar: string | null;
  role: string;
};

/**
 * `GET /api/admin/auth/me` 的返回。
 *
 * ⚠️ `menus`（前端动态路由）**服务端暂不返回** —— 见
 * `hg_server/docs/b01-auth.md`。菜单目前由 `src/router/async-routes.ts`
 * 的本地静态表提供。
 */
type AdminMeVo = AdminVo & {
  /** 按钮级权限。**超管的通配符已在服务端展开**，前端不用再处理 `*` */
  permissions: Array<string>;
  /** 还在用初始密码 —— 服务端由 `passwordChangedAt IS NULL` 推导 */
  mustChangePassword: boolean;
};

type LoginVo = {
  token: string;
  admin: AdminVo;
};

export type UserResult = {
  success: boolean;
  /**
   * 服务端错误码（`hg_server` 的 `EC`）。
   *
   * ⚠️ **失败时才有意义**，成功时为 `0`。登录页据此区分
   * 「20101 账号或密码错误」和「20103 账号已被禁用」。
   */
  code?: number;
  /** 服务端文案。失败时直接展示给用户，比前端自己编一句更准确 */
  message?: string;
  /**
   * ⚠️ **失败时服务端返回 `data: null`**，所以这里是可空的。
   * 调用方必须先判 `success` / 判空再解引用。
   */
  data: {
    /** 头像 */
    avatar: string;
    /** 用户名 */
    username: string;
    /** 昵称 */
    nickname: string;
    /** 当前登录用户的角色 */
    roles: Array<string>;
    /** 按钮级别权限 */
    permissions: Array<string>;
    /** `token` */
    accessToken: string;
    /**
     * 用于调用刷新`accessToken`的接口时所需的`token`。
     *
     * ⚠️ **服务端没有后台刷新接口，这里恒为空串** —— 保留字段是因为
     * `setToken` / `DataInfo` 的类型依赖它。token 失效靠服务端回
     * `20003` 触发登出，不是靠刷新。
     */
    refreshToken: string;
    /** `accessToken`的过期时间（**毫秒时间戳**，从 JWT 的 `exp` 解出） */
    expires: number;
    /** 服务端下发的标志：还在用初始密码，应引导改密 */
    mustChangePassword?: boolean;
  } | null;
};

export type UserInfo = {
  /** 头像 */
  avatar: string;
  /** 用户名 */
  username: string;
  /** 昵称 */
  nickname: string;
  /** 邮箱 */
  email: string;
  /** 联系电话 */
  phone: string;
  /** 简介 */
  description: string;
};

export type UserInfoResult = {
  success: boolean;
  data: UserInfo;
};

type ResultTable = {
  success: boolean;
  data?: {
    /** 列表数据 */
    list: Array<any>;
    /** 总条目数 */
    total?: number;
    /** 每页显示条目个数 */
    pageSize?: number;
    /**
     * 当前页码。
     *
     * ⚠️ **服务端返回的字段名是 `page`，不是 `currentPage`**（见
     * `docs/server-integration.md` 的「分页字段名」一节）。
     * 这里必须跟着服务端走，否则迁移到真实接口后分页器会永远停在第一页，
     * 而且**不报任何错**。
     */
    page?: number;
  };
};

/**
 * 登录。
 *
 * 服务端 `POST /api/admin/auth/login` **只返回 token 和账号基本信息**，
 * 而前端要的 `roles` / `permissions` 在 `/auth/me` 里。所以这里登录成功后
 * 紧接着拉一次 `/auth/me`，把两边拼成 `setToken` 期望的形状 ——
 * 这样**登录页和 store 都不用改**。
 *
 * 两次调用之间 token 还没进 storage，所以 `/auth/me` 必须显式带
 * `Authorization` 头（请求拦截器此时拿不到）。
 */
export const getLogin = async (data?: object) => {
  const res = await http.request<{ code: number; data: LoginVo }>(
    "post",
    "/api/admin/auth/login",
    { data }
  );

  // 登录失败（20101 账号或密码错误 / 20103 账号被禁用）——
  // 原样返回，登录页按 `success === false` 弹提示
  if (!res || res.code !== 0 || !res.data?.token) {
    return res as unknown as UserResult;
  }

  const { token } = res.data;

  const me = await http.request<{
    code: number;
    message?: string;
    data: AdminMeVo;
  }>("get", "/api/admin/auth/me", {
    headers: { Authorization: `Bearer ${token}` }
  });

  // /auth/me 失败时不能当成登录成功往下走 —— 没有 roles/permissions
  // 的会话进到路由守卫会被踢去 403，不如在这里就报失败。
  // 形状与失败路径保持一致（`data: null` + 文案），调用方不用做特殊判断
  if (!me || me.code !== 0 || !me.data) {
    return {
      code: me?.code ?? 500,
      message: me?.message,
      success: false,
      data: null
    } as unknown as UserResult;
  }

  return {
    code: 0,
    success: true,
    data: {
      accessToken: token,
      refreshToken: "",
      // ⚠️ 传**毫秒时间戳**。`setToken` 里是 `new Date(data.expires).getTime()`，
      //    传数字会被当成毫秒正确解析，传日期字符串也行。
      expires: decodeJwtExpires(token) ?? 0,
      avatar: me.data.avatar ?? "",
      username: me.data.username,
      nickname: me.data.nickname,
      // 服务端是单角色（`AdminRole` 枚举），前端统一按数组处理
      roles: [me.data.role],
      permissions: me.data.permissions ?? [],
      mustChangePassword: me.data.mustChangePassword
    }
  } as unknown as UserResult;
};

/**
 * 账户设置-个人信息。
 *
 * ⚠️ 重新指向 `/auth/me` —— 服务端没有独立的 `/mine` 接口。
 * `email` / `phone` / `description` 服务端 `admin_user` 表里暂不存，
 * 恒为空串（个人的**账号资料展示**，不是权限相关字段）。
 */
export const getMine = async (data?: object) => {
  const res = await http.request<{ code: number; data: AdminMeVo }>(
    "get",
    "/api/admin/auth/me",
    { data }
  );

  /**
   * ⚠️ **失败时也要返回一个形状完整的 `data`，不能省掉。**
   *
   * `src/views/account-settings/index.vue` 的写法是
   * `getMine().then(res => { userInfo.value = res.data })`，
   * 模板里直接读 `userInfo.avatar` / `userInfo.nickname`。
   * 这里若返回一个没有 `data` 的对象，`userInfo.value` 会变成 `undefined`，
   * 模板渲染时抛 TypeError → **整个页面白屏**。
   *
   * 触发的场景很常见：用户在「账户设置」页停留到 token 过期，
   * `/me` 回 20003 → 拦截器触发登出跳转，**同时**这个页面崩溃。
   *
   * 服务端契约要求所有响应都是 `{code, message, data}`，
   * 所以这里给空对象而不是 `undefined`，让页面至少能正常渲染出空资料。
   */
  if (!res || res.code !== 0 || !res.data) {
    return {
      code: res?.code ?? 500,
      success: false,
      data: {
        avatar: "",
        username: "",
        nickname: "",
        email: "",
        phone: "",
        description: ""
      }
    } as UserInfoResult;
  }

  return {
    code: 0,
    success: true,
    data: {
      avatar: res.data.avatar ?? "",
      username: res.data.username,
      nickname: res.data.nickname,
      email: "",
      phone: "",
      description: ""
    }
  } as unknown as UserInfoResult;
};

/*
 * ⚠️ **没有 `logoutApi`** —— 服务端的 `POST /api/admin/auth/logout`
 * 是**空实现**（无状态 JWT 无法真正失效），调它只是白跑一次网络。
 * 登出就是本地清理（见 store 的 `logOut`）。
 * 等 M2 上了 token 黑名单，这个接口才有真实语义，届时再补。
 */

/** 账户设置-个人安全日志（服务端未实现，仍由 mock 提供） */
export const getMineLogs = (data?: object) => {
  return http.request<ResultTable>("get", "/mine-logs", { data });
};

// ────────────────────────── 改密（b01-auth）──────────────────────────

export interface ChangePasswordBody {
  oldPassword: string;
  newPassword: string;
}

/**
 * 改**自己**的密码（超管重置他人密码走 `b02-account`）。
 *
 * ## ⚠️ 三个错误码都要接，且要展示服务端文案
 *
 * | 码 | 文案 | 什么时候 |
 * |---|---|---|
 * | `20104` | 原密码不正确 | `oldPassword` 对不上 |
 * | `20105` | 新密码不能与原密码相同 | |
 * | `20106` | 密码强度不足 | **文案由服务端给出具体原因**（见下） |
 *
 * ⚠️ **`20106` 的具体原因不要在前端重写。** 服务端用的是
 * `common/constants/password-policy.ts` 的 `checkPassword`，返回
 * `too_short` / `all_digits` / `too_long_bytes` 三种，各自有文案
 * （「密码至少 8 位」「密码不能全是数字」「密码过长（含多字节字符时请缩短）」）。
 *
 * 前端**可以**做同样的预检以减少一次往返，但**必须把服务端的 message
 * 原样展示** —— 两边的判据一旦漂移，只有服务端那句是真的。
 *
 * ⚠️ 强度校验**刻意不放进 DTO**（服务端注释写明）：放进去会被
 * `ValidationPipe` 拦成通用的 `10001`，拿不到「密码至少 8 位」这种可操作提示。
 *
 * 成功后服务端会写 `passwordChangedAt`，`mustChangePassword` 随之变 false。
 */
export const changePassword = (data: ChangePasswordBody) =>
  http.request<ApiResult>("put", "/api/admin/auth/password", { data });
