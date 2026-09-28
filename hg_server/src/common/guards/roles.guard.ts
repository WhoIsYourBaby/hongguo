import {
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';

import type { AdminRole } from '../../generated/prisma/enums.js';
import { BizException } from '../exceptions/biz.exception.js';
import { EC } from '../constants/error-code.js';
import { REQUIRE_ROLE_KEY } from '../decorators/require-role.decorator.js';
import { isAdminRequest, isHttpContext } from '../auth/request-end.js';

/**
 * 角色守卫（**仅 B 端**）。全局注册，必须排在 `AdminAuthGuard` 之后。
 *
 * 没标 `@RequireRole()` 的接口直接放过 —— 只有显式声明才校验。
 *
 * ⚠️ 判断用的是 `AdminAuthGuard` **回查数据库**得到的 `admin.role`，
 *    不是 token 里的 role。角色被降级后立即生效。
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    // ⚠️ 非 HTTP 上下文（如未来加定时任务/微服务传输层）直接放过。
    //    必须**显式**判断：`isAdminRequest` 对非 HTTP 也返回 false，
    //    但那是「恰好」而不是「有意」—— 一旦它的实现改了，这里会静默 fail-open。
    if (!isHttpContext(context)) return true;

    if (!isAdminRequest(context)) return true;

    const required = this.reflector.getAllAndOverride<AdminRole[]>(
      REQUIRE_ROLE_KEY,
      [context.getHandler(), context.getClass()],
    );
    // 没声明要求 → 任何已登录管理员都能访问
    if (!required || required.length === 0) return true;

    const admin = context.switchToHttp().getRequest<Request>().currentAdmin;

    // 走到这里还没注入，说明 AdminAuthGuard 放过了（如 @Public）——
    // 一个既公开又要求角色的接口是配置错误
    if (!admin) throw new BizException(EC.UNAUTHORIZED);

    // OR 语义：满足任一即通过
    if (!required.includes(admin.role)) {
      throw new BizException(EC.FORBIDDEN);
    }
    return true;
  }
}
