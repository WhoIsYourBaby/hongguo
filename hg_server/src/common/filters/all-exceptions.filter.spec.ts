import {
  BadRequestException,
  ForbiddenException,
  InternalServerErrorException,
  NotFoundException,
  PayloadTooLargeException,
  UnauthorizedException,
  type ArgumentsHost,
} from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import { describe, expect, it } from 'vitest';

import { AllExceptionsFilter } from './all-exceptions.filter.js';
import { BizException } from '../exceptions/biz.exception.js';
import { EC } from '../constants/error-code.js';

interface Captured {
  status: number;
  body: { code: number; message: string; data: unknown };
}

/** 造一个最小的 ArgumentsHost，捕获过滤器写出的状态码与响应体 */
function run(exception: unknown): Captured {
  const captured: Partial<Captured> = {};
  const response = {
    status(code: number) {
      captured.status = code;
      return this;
    },
    json(body: Captured['body']) {
      captured.body = body;
      return this;
    },
  };
  const host = {
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => ({ method: 'GET', originalUrl: '/api/x' }),
    }),
  } as unknown as ArgumentsHost;

  new AllExceptionsFilter().catch(exception, host);
  return captured as Captured;
}

/**
 * 这张表就是 `docs/s00-common.md` 的「HTTP 状态码策略」。
 *
 * 两个方向都不能错：
 *   - **业务失败返回 HTTP 200**（客户端只读响应体 `code`）
 *   - **框架级拒绝保留语义化状态码**、**未捕获异常返回 5xx**
 *     —— 否则靠 HTTP 状态码告警的监控会漏掉崩溃
 */
describe('AllExceptionsFilter 状态码与错误码契约', () => {
  it('BizException → HTTP 200 + 自带错误码 + data 透传', () => {
    const r = run(new BizException(EC.BAD_CREDENTIALS));
    expect(r.status).toBe(200);
    expect(r.body.code).toBe(EC.BAD_CREDENTIALS);
    expect(r.body.data).toBeNull();
  });

  it('BizException 的 message / data 都能带出去', () => {
    const r = run(new BizException(EC.WEAK_PASSWORD, '密码强度不足', { a: 1 }));
    expect(r.status).toBe(200);
    expect(r.body.code).toBe(EC.WEAK_PASSWORD);
    expect(r.body.message).toBe('密码强度不足');
    expect(r.body.data).toEqual({ a: 1 });
  });

  /**
   * ⚠️ 限流必须映射成 20006。
   *
   * 落到兜底的 90001「系统繁忙」的话，客户端无法区分
   * 「请求太频繁，等一下再试」和「服务挂了」，前者会让用户白等，
   * 后者会让用户流失。同时限流是高频事件，按 error 记日志会被
   * 低成本刷爆日志（这里断言 HTTP 429 保留，方便网关层直接限流）。
   */
  it('ThrottlerException → HTTP 429 + 20006（不是 90001）', () => {
    const r = run(new ThrottlerException());
    expect(r.status).toBe(429);
    expect(r.body.code).toBe(EC.TOO_MANY_REQUESTS);
    expect(r.body.code).not.toBe(EC.INTERNAL_ERROR);
  });

  it('参数校验失败 → HTTP 400 + 10001 + 明细放在 data', () => {
    const r = run(
      new BadRequestException({
        message: ['username 不能为空'],
        error: 'Bad Request',
        statusCode: 400,
      }),
    );
    expect(r.status).toBe(400);
    expect(r.body.code).toBe(EC.INVALID_PARAM);
    expect(r.body.data).toEqual(['username 不能为空']);
  });

  it('路由不存在 → HTTP 404 + 10002（不是「系统繁忙」）', () => {
    const r = run(new NotFoundException());
    expect(r.status).toBe(404);
    expect(r.body.code).toBe(EC.NOT_FOUND);
  });

  it('其余 4xx 保留状态码，归为「参数不合法」而不是故障', () => {
    const r = run(new PayloadTooLargeException());
    expect(r.status).toBe(413);
    expect(r.body.code).toBe(EC.INVALID_PARAM);
  });

  it('框架抛的 401/403 → HTTP 200 + 对应业务码', () => {
    const u = run(new UnauthorizedException());
    expect(u.status).toBe(200);
    expect(u.body.code).toBe(EC.UNAUTHORIZED);

    const f = run(new ForbiddenException());
    expect(f.status).toBe(200);
    expect(f.body.code).toBe(EC.FORBIDDEN);
  });

  it('未捕获异常 → **HTTP 500** + 90001，且不泄露原始信息', () => {
    const r = run(new Error('connect ECONNREFUSED 10.0.0.5:3306 表 user 不存在'));
    expect(r.status).toBe(500);
    expect(r.body.code).toBe(EC.INTERNAL_ERROR);
    expect(r.body.message).not.toContain('ECONNREFUSED');
    expect(r.body.message).not.toContain('user');
  });

  it('非 Error 值被抛出时也能兜住', () => {
    const r = run('一个字符串');
    expect(r.status).toBe(500);
    expect(r.body.code).toBe(EC.INTERNAL_ERROR);
  });

  it('HttpException 5xx 也返回 500 而不是 200', () => {
    const r = run(new InternalServerErrorException());
    expect(r.status).toBe(500);
    expect(r.body.code).toBe(EC.INTERNAL_ERROR);
  });
});
