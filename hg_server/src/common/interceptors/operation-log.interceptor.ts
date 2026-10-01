import {
  Injectable,
  Logger,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { tap, type Observable } from 'rxjs';

import { PrismaService } from '../../prisma/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { isAdminRequest, isHttpContext } from '../auth/request-end.js';
import {
  LOG_ACTION_KEY,
  type LogActionOptions,
} from '../decorators/log-action.decorator.js';

/**
 * 请求体里**一定**不能入库的字段（精确名单）。
 *
 * ⚠️ 名单是「防遗漏」的第一层，不是全部 —— 见下方 `SENSITIVE_PATTERN`。
 */
const SENSITIVE_KEYS = new Set([
  'password',
  'oldPassword',
  'newPassword',
  /**
   * ⚠️ `tmpSecretId` / `tmpSecretKey` / `sessionToken` 已随 STS 一起删掉
   * （上传改成预签名 PUT URL，见 `s01-upload` 6.2）。
   * ⚠️ 但这里**故意留着 `url`**：预签名 URL 的 query 里带着签名，
   * 目前拦截器只记请求体（不记响应），风险低；若哪天开始记响应，
   * 一个 `uploadUrl` 字段就会把可写授权写进**删不掉的**审计库。
   */
  'url',
  'uploadUrl',
  'secretId',
  'secretKey',
  'accessKeySecret',
]);

/**
 * ⚠️ **模式兜底**。精确名单只能覆盖已知字段名 —— 将来某个接口
 * 出现 `tempPassword` / `cdnAuthKey` / `accessToken` 时，明文就进审计库了，
 * 而审计日志是**只读历史，删不掉也改不了**。
 *
 * 所以按「名字里带这些词」再兜一层：宁可多打几个 `***`（无害），
 * 也不要漏一个真密钥（不可逆）。
 */
const SENSITIVE_PATTERN = /pass|secret|token|credential|api[-_]?key/i;

/** 字段名是否敏感 */
function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEYS.has(key) || SENSITIVE_PATTERN.test(key);
}

/**
 * 脱敏递归的深度上限。
 *
 * ⚠️ 超限时返回**占位符**而不是原值 —— 早期实现是 `return value`，
 * 结果是 `{a:{b:{c:{d:{password}}}}}` 这种深层结构里的密码**明文入库**。
 */
const MAX_DEPTH = 3;

/** 递归脱敏 */
function sanitize(value: unknown, depth = 0): unknown {
  // ⚠️ `undefined` 不能被序列化成 Prisma 的 Json —— GET 请求没有 body，
  //    直接透传会让写日志抛错。给 `@LogAction()` 标在无 body 的接口上时
  //    必须归一成 `{}`，否则审计静默失败（只留一条 error 日志）。
  if (value === undefined) return {};
  if (depth > MAX_DEPTH) return '[depth-limit]';
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((v) => sanitize(v, depth + 1));
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = isSensitiveKey(k) ? '***' : sanitize(v, depth + 1);
  }
  return out;
}

/**
 * 从控制器路径推导 `targetType`。
 *
 * `@Controller('admin/content')` → `content`
 * `@Controller('user/auth')`     → `auth`
 *
 * 去掉端前缀（`admin` / `user`）后取第一段 —— 端前缀对审计没有信息量。
 */
function deriveTargetType(context: ExecutionContext): string {
  const path = Reflect.getMetadata(PATH_METADATA, context.getClass()) as
    | string
    | string[]
    | undefined;

  const raw = Array.isArray(path) ? path[0] : path;
  if (!raw) return 'unknown';

  const segs = raw.split('/').filter(Boolean);
  const withoutEnd =
    segs[0] === 'admin' || segs[0] === 'user' ? segs.slice(1) : segs;

  return withoutEnd[0] ?? 'unknown';
}

/**
 * 操作审计拦截器。**只记录带 `@LogAction()` 的接口**。
 *
 * 不做「自动记录所有写操作」—— 自动推断的 action 是 URL 字符串，
 * 可读性差且无法区分同路径的不同语义。
 *
 * ⚠️ 三条硬约束（见 docs/s00-common.md 6.3）：
 *   1. 日志写失败**绝不能让业务请求失败**
 *   2. 必须脱敏（含深度限制）
 *   3. **「变更前后」不在这里做** —— 拦截器只有请求体，拿不到变更前的值。
 *      需要 before/after 的高危操作由 Service 显式写日志
 */
@Injectable()
export class OperationLogInterceptor implements NestInterceptor {
  private readonly logger = new Logger(OperationLogInterceptor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (!isHttpContext(context)) return next.handle();
    if (!isAdminRequest(context)) return next.handle();

    const opts = this.reflector.getAllAndOverride<LogActionOptions | undefined>(
      LOG_ACTION_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!opts) return next.handle();

    const req = context.switchToHttp().getRequest<Request>();

    // 成功与失败都记 —— 审计要能回答「谁尝试做了什么、结果如何」
    return next.handle().pipe(
      tap({
        next: () => this.write(req, opts, context, true),
        error: () => this.write(req, opts, context, false),
      }),
    );
  }

  /** fire-and-forget：写失败只记 error 日志，绝不影响业务响应 */
  private write(
    req: Request,
    opts: LogActionOptions,
    context: ExecutionContext,
    success: boolean,
  ): void {
    void this.doWrite(req, opts, context, success).catch((e: unknown) => {
      this.logger.error('写操作日志失败', e as Error);
    });
  }

  private async doWrite(
    req: Request,
    opts: LogActionOptions,
    context: ExecutionContext,
    success: boolean,
  ): Promise<void> {
    const admin = req.currentAdmin;
    if (!admin) return; // 未登录（如登录接口本身）不记

    const paramName = opts.targetIdParam ?? 'id';
    const rawId = (req.params as Record<string, string | undefined>)[paramName];
    const parsed = rawId === undefined ? Number.NaN : Number.parseInt(rawId, 10);

    await this.prisma.adminOperationLog.create({
      data: {
        adminUserId: admin.id,
        action: opts.action,
        // 缺省时从控制器路径推导，而不是写死 'unknown'
        targetType: opts.targetType ?? deriveTargetType(context),
        targetId: Number.isNaN(parsed) ? null : parsed,
        detail: {
          success,
          body: sanitize(req.body),
        } as Prisma.InputJsonValue,
        ip: req.ip ?? null,
      },
    });
  }
}
