import {
  Catch,
  HttpException,
  HttpStatus,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Request, Response } from 'express';

import { BizException } from '../exceptions/biz.exception.js';
import { EC } from '../constants/error-code.js';
import { isPrismaError } from '../prisma-error.js';
import { readAppEnv } from '../env.js';

interface ErrorBody {
  code: number;
  message: string;
  data: unknown;
}

interface Handled {
  body: ErrorBody;
  /** 响应的 HTTP 状态码 */
  status: number;
  /** 日志级别。`none` 表示不记（高频且无价值） */
  log: 'none' | 'warn' | 'error';
}

/**
 * 从 400 的响应体里取出**字段级**明细。
 *
 * 优先用 `validationExceptionFactory` 挂的 `fields`（`{ 字段: [文案] }`，
 * 客户端能直接定位到输入框）。拿不到时退回 Nest 默认的 `message` 数组 ——
 * 例如守卫或别处直接 `throw new BadRequestException('xxx')`，
 * 那种情况没有字段信息，但至少别把错误吞掉。
 */
function extractValidationDetails(resp: unknown): unknown {
  if (typeof resp !== 'object' || resp === null) return null;

  const record = resp as { fields?: unknown; message?: unknown };
  if (record.fields !== undefined) return record.fields;
  return record.message ?? null;
}

/**
 * 全局异常过滤器。把所有异常转成统一的 `{ code, message, data }`。
 *
 * ## HTTP 状态码策略
 *
 * | 来源 | HTTP | code |
 * |---|---|---|
 * | `BizException`（业务失败） | **200** | 异常自带的 code |
 * | 参数校验失败 | 400 | `10001` |
 * | 限流 | **429** | `20006` |
 * | 路由/方法不存在 | 404 / 405 | `10002` |
 * | 框架抛的 401/403 | 200 | `20003` / `20102` |
 * | Prisma 已知错误 | **500** | `90002` / `90001` |
 * | 未捕获异常 | **500** | `90001` |
 *
 * 「业务失败也返回 200」是刻意的（客户端只需判断响应体的 `code`）。
 * 但**框架级的拒绝保留语义化的状态码**（400/404/429），
 * **未捕获异常返回 5xx** —— 否则依赖 HTTP 状态码告警的监控会漏掉崩溃。
 *
 * ⚠️ **生产环境绝不把原始异常信息返回给客户端**（会泄露表结构、SQL、文件路径）。
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();

    const handled = this.classify(exception, req);

    if (handled.log === 'error') {
      this.logger.error(
        `${req.method} ${req.originalUrl} → ${handled.body.code}`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    } else if (handled.log === 'warn') {
      this.logger.warn(
        `${req.method} ${req.originalUrl} → ${handled.body.code} ${handled.body.message}`,
      );
    }

    res.status(handled.status).json(handled.body);
  }

  private classify(exception: unknown, req: Request): Handled {
    // ① 业务异常 —— 原样输出，HTTP 200
    if (exception instanceof BizException) {
      return {
        body: {
          code: exception.code,
          message: exception.message,
          data: exception.data ?? null,
        },
        status: HttpStatus.OK,
        log: 'none', // 业务失败是常态，不记日志
      };
    }

    if (exception instanceof HttpException) {
      return this.classifyHttpException(exception);
    }

    // ② Prisma 已知错误
    if (isPrismaError(exception)) {
      // P2002 应当由各模块显式捕获转成业务码；落到这里说明漏处理了
      if (exception.code === 'P2002') {
        this.logger.error(
          `${req.method} ${req.originalUrl} 出现未处理的唯一约束冲突（应改用业务错误码）`,
          exception.message,
        );
        return {
          body: { code: EC.INTERNAL_ERROR, message: '操作失败，请稍后重试', data: null },
          status: HttpStatus.INTERNAL_SERVER_ERROR,
          // 上面已经记过一条带表名的 error 了，这里不要再记一遍
          log: 'none',
        };
      }
      return {
        body: { code: EC.DATABASE_ERROR, message: '数据库操作异常', data: null },
        status: HttpStatus.INTERNAL_SERVER_ERROR,
        log: 'error',
      };
    }

    // ③ 兜底：未捕获异常 → **5xx**
    return {
      body: { code: EC.INTERNAL_ERROR, message: '系统繁忙，请稍后重试', data: null },
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      log: 'error',
    };
  }

  private classifyHttpException(exception: HttpException): Handled {
    const status = exception.getStatus();

    // 参数校验失败（ValidationPipe）
    if (status === HttpStatus.BAD_REQUEST) {
      const resp = exception.getResponse();
      const details = extractValidationDetails(resp);
      return {
        body: { code: EC.INVALID_PARAM, message: '请求参数不合法', data: details },
        status: HttpStatus.BAD_REQUEST,
        log: 'none',
      };
    }

    // ⚠️ 限流 —— 必须映射成 20006，不能落进 90001「系统繁忙」：
    //    客户端要能区分「请求太频繁」（等待重试）与「系统故障」，
    //    而且限流是高危攻击下的高频事件，记 error 会被低成本刷爆日志。
    if (status === HttpStatus.TOO_MANY_REQUESTS) {
      return {
        body: {
          code: EC.TOO_MANY_REQUESTS,
          message: '操作过于频繁，请稍后再试',
          data: null,
        },
        status: HttpStatus.TOO_MANY_REQUESTS,
        log: 'warn',
      };
    }

    // 路由不存在 —— 不是系统故障
    if (status === HttpStatus.NOT_FOUND) {
      return {
        body: { code: EC.NOT_FOUND, message: '接口不存在', data: null },
        status: HttpStatus.NOT_FOUND,
        log: 'none',
      };
    }
    if (status === HttpStatus.METHOD_NOT_ALLOWED) {
      return {
        body: { code: EC.NOT_FOUND, message: '请求方法不被支持', data: null },
        status: HttpStatus.METHOD_NOT_ALLOWED,
        log: 'none',
      };
    }

    // 框架抛的 401/403（守卫用的是 BizException，这里是遗漏时的兜底）
    if (status === HttpStatus.UNAUTHORIZED) {
      return {
        body: { code: EC.UNAUTHORIZED, message: '未登录或登录已过期', data: null },
        status: HttpStatus.OK,
        log: 'none',
      };
    }
    if (status === HttpStatus.FORBIDDEN) {
      return {
        body: { code: EC.FORBIDDEN, message: '无权限执行此操作', data: null },
        status: HttpStatus.OK,
        log: 'none',
      };
    }

    // 其余 4xx（413 载荷过大 / 415 媒体类型不支持 / 431 头过大 等）
    // —— 归为「请求参数不合法」，**不能按系统故障记 error**
    if (status >= 400 && status < 500) {
      return {
        body: { code: EC.INVALID_PARAM, message: '请求参数不合法', data: null },
        status,
        log: 'warn',
      };
    }

    return {
      body: {
        code: EC.INTERNAL_ERROR,
        message: readAppEnv() === 'development'
          ? exception.message
          : '系统繁忙，请稍后重试',
        data: null,
      },
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      log: 'error',
    };
  }
}
