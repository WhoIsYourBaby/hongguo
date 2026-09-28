import { BadRequestException, type ArgumentsHost } from '@nestjs/common';
import type { ValidationError } from 'class-validator';
import { describe, expect, it } from 'vitest';

import { validationExceptionFactory } from './validation.factory.js';
import { AllExceptionsFilter } from '../filters/all-exceptions.filter.js';
import { EC } from '../constants/error-code.js';

function err(
  property: string,
  constraints?: Record<string, string>,
  children?: ValidationError[],
): ValidationError {
  return { property, constraints, children } as ValidationError;
}

/** 走一遍真实过滤器，拿到客户端最终会看到的响应体 */
function throughFilter(exception: unknown) {
  const captured: { status?: number; body?: Record<string, unknown> } = {};
  const response = {
    status(c: number) {
      captured.status = c;
      return this;
    },
    json(b: Record<string, unknown>) {
      captured.body = b;
      return this;
    },
  };
  const host = {
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => ({ method: 'POST', originalUrl: '/api/x' }),
    }),
  } as unknown as ArgumentsHost;

  new AllExceptionsFilter().catch(exception, host);
  return captured;
}

/**
 * 契约（`docs/s00-common.md` 5.3）：参数校验失败的 `data` 要带**字段级**明细。
 *
 * Nest 默认给 `{ message: string[], error, statusCode }` —— 一串没有字段名的
 * 文案。客户端拿不到「哪个输入框错了」，只能整体弹一个 toast，
 * 用户得自己逐个试。字段级明细让前端能把错误标在对应输入框上。
 */
describe('validationExceptionFactory', () => {
  it('拍平成 { 字段: [文案] }', () => {
    const exception = validationExceptionFactory([
      err('username', { isLength: '用户名长度需在 3–32 字符之间' }),
      err('password', { minLength: '密码太短', matches: '密码不能全是数字' }),
    ]);

    const { body } = throughFilter(exception);
    expect(body!['code']).toBe(EC.INVALID_PARAM);
    expect(body!['data']).toEqual({
      username: ['用户名长度需在 3–32 字符之间'],
      password: ['密码太短', '密码不能全是数字'],
    });
  });

  /**
   * ⚠️ 必须递归。嵌套 DTO（如 `c01` 登录的 `device`）的错误挂在
   * `children` 上，只看第一层会漏掉 —— 表现为「提交了非法嵌套字段
   * 却只收到一句没有字段信息的『请求参数不合法』」。
   */
  it('嵌套字段用 . 连接，能定位到具体输入框', () => {
    const exception = validationExceptionFactory([
      err('device', undefined, [
        err('deviceId', { isString: 'deviceId must be a string' }),
        err('platform', undefined, [
          err('length', { maxLength: 'platform 过长' }),
        ]),
      ]),
    ]);

    const { body } = throughFilter(exception);
    expect(body!['data']).toEqual({
      'device.deviceId': ['deviceId must be a string'],
      'device.platform.length': ['platform 过长'],
    });
  });

  it('多个字段同一字段的多条错误都保留', () => {
    const exception = validationExceptionFactory([
      err('a', { x: 'e1' }, [err('b', { y: 'e2' })]),
    ]);
    expect(throughFilter(exception).body!['data']).toEqual({
      a: ['e1'],
      'a.b': ['e2'],
    });
  });

  it('没有 constraints 的节点不产生空条目', () => {
    const exception = validationExceptionFactory([err('a', undefined, [])]);
    expect(throughFilter(exception).body!['data']).toEqual({});
  });

  it('仍然是 HTTP 400（参数错误不伪装成业务失败）', () => {
    const { status } = throughFilter(validationExceptionFactory([err('a', { x: 'e' })]));
    expect(status).toBe(400);
  });

  /**
   * 兜底路径：别处直接 `throw new BadRequestException('xxx')` 时没有 `fields`，
   * 过滤器要退回 Nest 默认的 `message`，**不能把错误吞成 null**。
   */
  it('没有 fields 时退回 message 数组', () => {
    const exception = new BadRequestException({ message: ['裸文案'], error: 'Bad Request' });

    const { body } = throughFilter(exception);
    expect(body!['data']).toEqual(['裸文案']);
  });
});
