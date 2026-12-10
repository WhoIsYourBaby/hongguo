import {
  SetMetadata,
  createParamDecorator,
  type ExecutionContext,
} from '@nestjs/common';
import type { Request } from 'express';

import type {
  CurrentAdminEntity,
  CurrentUserEntity,
} from '../auth/current-actor.js';
import { BizException } from '../exceptions/biz.exception.js';
import { EC } from '../constants/error-code.js';

/** 跳过鉴权。用于登录、注册、公开配置 */
export const IS_PUBLIC_KEY = 'auth:isPublic';
export const Public = (): MethodDecorator & ClassDecorator =>
  SetMetadata(IS_PUBLIC_KEY, true);

/**
 * 可选登录（**仅 C 端**）。
 *
 * - 无 `Authorization` 头 → 按匿名放行，`@CurrentUser()` 得到 `null`
 * - 有头但 token 无效/过期 → **拒绝（20003）**，不降级为匿名
 * - 有头且用户被禁用 → **拒绝（20004）**
 *
 * 无效 token 之所以要拒绝：否则用户带着过期 token 会看到
 * 「界面显示已登录、内容全是锁」，产生大量无意义客诉。
 * 拒绝是明确信号 —— 客户端收到 20003 就刷新 token 或跳登录页。
 */
export const IS_OPTIONAL_AUTH_KEY = 'auth:isOptional';
export const OptionalAuth = (): MethodDecorator & ClassDecorator =>
  SetMetadata(IS_OPTIONAL_AUTH_KEY, true);

/**
 * 注入当前 C 端用户（**不含 `passwordHash`**）。
 * `@OptionalAuth()` 下未登录时为 `null`。
 *
 * ⚠️ 与 `@CurrentAdmin()` 是**两个装饰器** —— User 和 AdminUser 是两张不同的表。
 */
export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): CurrentUserEntity | null =>
    ctx.switchToHttp().getRequest<Request>().currentUser ?? null,
);

/**
 * 注入当前 B 端管理员（**不含 `passwordHash`**）。
 * 与 `@CurrentUser()` 是**两个装饰器**。
 */
export const CurrentAdmin = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): CurrentAdminEntity => {
    const admin = ctx.switchToHttp().getRequest<Request>().currentAdmin;
    // 走到这里说明守卫没生效（如漏标导致 fail-open）。
    // ⚠️ 抛 BizException 而不是裸 Error —— 裸 Error 会变成 90001
    //    并打一条 error 堆栈，既污染监控又给攻击者低成本日志洪泛的向量。
    if (!admin) throw new BizException(EC.UNAUTHORIZED);
    return admin;
  },
);
