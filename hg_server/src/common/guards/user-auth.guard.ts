import {
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';

import { PrismaService } from '../../prisma/prisma.service.js';
import { BizException } from '../exceptions/biz.exception.js';
import { EC } from '../constants/error-code.js';
import { JwtKeyService } from '../auth/jwt-key.service.js';
import {
  IS_OPTIONAL_AUTH_KEY,
  IS_PUBLIC_KEY,
} from '../decorators/auth.decorators.js';
import type { UserJwtPayload } from '../auth/jwt-payload.js';
import { isAdminRequest, isHttpContext, parseAuthHeader } from '../auth/request-end.js';

/**
 * C 端鉴权守卫（`JWT_SECRET_C`）。全局注册。
 *
 * 执行顺序（与 docs/s00-common.md 第四节一致）：
 *   ① 非 HTTP 上下文 → 放过
 *   ② 不是 C 端路径   → 放过（交给 AdminAuthGuard）
 *   ③ @Public()      → 放过
 *   ④ 无 Authorization 且 @OptionalAuth() → 注入 null，放过
 *   ⑤ **有 Authorization 但格式错误 → 20003**（不降级匿名）
 *   ⑥ 验签失败 / type 不匹配 → 20003
 *   ⑦ **回查数据库**校验 status → 20004
 *   ⑧ 注入 req.currentUser（**不含 passwordHash**）
 *
 * ⑦ 是刻意的：无状态 JWT 的 payload 在签发时就固定了，
 * 若只信 token，被封禁的用户还能继续用 7 天。
 */
@Injectable()
export class UserAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    private readonly keys: JwtKeyService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // ① 非 HTTP（定时任务等）没有「端」的概念
    if (!isHttpContext(context)) return true;

    // ② 不是我的端
    if (isAdminRequest(context)) return true;

    const req = context.switchToHttp().getRequest<Request>();

    // ③ 公开接口
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const auth = parseAuthHeader(req.headers.authorization);

    // ⑤ ⚠️ 有头但格式错误 —— 一律拒绝，**不降级为匿名**
    //    契约见 s00-common 3.2：否则用户带着损坏的 token 会看到
    //    「界面显示已登录、内容全是锁」
    if (auth.kind === 'malformed') {
      throw new BizException(EC.UNAUTHORIZED);
    }

    // ④ 可选登录且根本没带 token → 匿名放行
    if (auth.kind === 'absent') {
      const optional = this.reflector.getAllAndOverride<boolean>(
        IS_OPTIONAL_AUTH_KEY,
        [context.getHandler(), context.getClass()],
      );
      if (optional) {
        req.currentUser = null;
        return true;
      }
      throw new BizException(EC.UNAUTHORIZED);
    }

    // ⑥ 验签
    let payload: UserJwtPayload;
    try {
      payload = await this.jwt.verifyAsync<UserJwtPayload>(auth.token, {
        secret: this.keys.userSecret,
      });
    } catch {
      throw new BizException(EC.UNAUTHORIZED);
    }

    // 防密钥配错：C 端 token 的 type 必须是 'user'
    if (payload.type !== 'user') throw new BizException(EC.UNAUTHORIZED);

    // ⑦ 回查数据库。**omit passwordHash** —— 见 current-actor.ts
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      omit: { passwordHash: true },
    });
    if (!user) throw new BizException(EC.UNAUTHORIZED);
    if (user.status === 'DISABLED') throw new BizException(EC.USER_DISABLED);

    // ⑧ 注入
    req.currentUser = user;
    return true;
  }
}
