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
import { IS_PUBLIC_KEY } from '../decorators/auth.decorators.js';
import type { AdminJwtPayload } from '../auth/jwt-payload.js';
import { isAdminRequest, isHttpContext, parseAuthHeader } from '../auth/request-end.js';

/**
 * B 端鉴权守卫（`JWT_SECRET_B`）。全局注册。
 *
 * 与 `UserAuthGuard` 对称，但**不支持 `@OptionalAuth()`** ——
 * 后台接口没有「匿名可用」的场景。
 *
 * ⚠️ **回查数据库拿到的 `role` 才是权威值**，token 里的 `role` 只用于展示。
 *    否则超管被降级为 ADMIN 后，他的旧 token 在 7 天内仍是超管。
 */
@Injectable()
export class AdminAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    private readonly keys: JwtKeyService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!isHttpContext(context)) return true;
    if (!isAdminRequest(context)) return true;

    const req = context.switchToHttp().getRequest<Request>();

    // 后台登录接口本身是公开的
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const auth = parseAuthHeader(req.headers.authorization);
    // 后台接口没有匿名场景，absent 与 malformed 一视同仁
    if (auth.kind !== 'bearer') throw new BizException(EC.UNAUTHORIZED);

    let payload: AdminJwtPayload;
    try {
      payload = await this.jwt.verifyAsync<AdminJwtPayload>(auth.token, {
        secret: this.keys.adminSecret,
      });
    } catch {
      throw new BizException(EC.UNAUTHORIZED);
    }

    if (payload.type !== 'admin') throw new BizException(EC.UNAUTHORIZED);

    // 回查数据库 —— status 与 role 都以库里的为准。**omit passwordHash**
    const admin = await this.prisma.adminUser.findUnique({
      where: { id: payload.sub },
      omit: { passwordHash: true },
    });
    if (!admin) throw new BizException(EC.UNAUTHORIZED);
    if (admin.status === 'DISABLED') throw new BizException(EC.ADMIN_DISABLED);

    req.currentAdmin = admin;
    return true;
  }
}
