import type {
  CurrentAdminEntity,
  CurrentUserEntity,
} from '../common/auth/current-actor.js';

/**
 * 把鉴权守卫注入的字段挂到 Express 的 Request 上。
 *
 * 用声明合并而不是到处 `as any` —— 控制器里 `req.currentUser` 有完整类型。
 *
 * ⚠️ 字段名必须与 `common/auth/request-end.ts` 及守卫里的赋值一致。
 * ⚠️ 类型里**没有 `passwordHash`** —— 见 `current-actor.ts` 的说明。
 */
declare global {
  namespace Express {
    interface Request {
      /** C 端当前用户。`@OptionalAuth()` 下未登录为 `null` */
      currentUser?: CurrentUserEntity | null;
      /** B 端当前管理员 */
      currentAdmin?: CurrentAdminEntity;
    }
  }
}

export {};
