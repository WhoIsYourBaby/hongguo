import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';

import { RolesGuard } from './roles.guard.js';
import { BizException } from '../exceptions/biz.exception.js';
import { EC } from '../constants/error-code.js';
import { REQUIRE_ROLE_KEY } from '../decorators/require-role.decorator.js';

function makeGuard(required: string[] | undefined): RolesGuard {
  const reflector = {
    getAllAndOverride: (key: string) =>
      key === REQUIRE_ROLE_KEY ? required : undefined,
  } as unknown as Reflector;
  return new RolesGuard(reflector);
}

function makeContext(opts: {
  url?: string;
  type?: string;
  role?: string;
}): ExecutionContext {
  // ⚠️ 默认必须是 B 端路径 —— `isAdminRequest` 对非 B 端一律放过，
  //    用 C 端路径做默认值会让所有角色断言「通过」，测试形同虚设
  const req: Record<string, unknown> = {
    originalUrl: opts.url ?? '/api/admin/content/dramas',
    url: opts.url ?? '/api/admin/content/dramas',
  };
  if (opts.role !== undefined) {
    req['currentAdmin'] = { id: 1, role: opts.role };
  }
  return {
    getType: () => opts.type ?? 'http',
    getHandler: () => 'handler',
    getClass: () => 'class',
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

/**
 * `RolesGuard.canActivate` 是**同步**的（纯读内存，没有 IO），
 * 所以这里不能用 `.rejects` —— 要手动接住同步抛出的异常。
 */
function expectBiz(fn: () => unknown, code: number): void {
  let thrown: unknown;
  try {
    fn();
  } catch (e) {
    thrown = e;
  }
  expect(thrown, '应当抛出 BizException').toBeInstanceOf(BizException);
  expect((thrown as BizException).code).toBe(code);
}

describe('RolesGuard', () => {
  it('非 HTTP 上下文放过（定时任务没有角色概念）', () => {
    const guard = makeGuard(['SUPER_ADMIN']);
    expect(guard.canActivate(makeContext({ type: 'rpc' }))).toBe(true);
  });

  it('C 端路径不校验角色', async () => {
    const guard = makeGuard(['SUPER_ADMIN']);
    expect(guard.canActivate(makeContext({ url: '/api/user/x' }))).toBe(true);
  });

  it('未声明 @RequireRole() → 任何已登录管理员都放过', () => {
    expect(makeGuard(undefined).canActivate(makeContext({}))).toBe(true);
    expect(makeGuard([]).canActivate(makeContext({}))).toBe(true);
  });

  it('角色匹配 → 通过（OR 语义：满足任一即可）', () => {
    const guard = makeGuard(['SUPER_ADMIN', 'ADMIN']);
    expect(guard.canActivate(makeContext({ role: 'ADMIN' }))).toBe(true);
    expect(guard.canActivate(makeContext({ role: 'SUPER_ADMIN' }))).toBe(true);
  });

  it('角色不匹配 → 20102', async () => {
    const guard = makeGuard(['SUPER_ADMIN']);
    expectBiz(() => guard.canActivate(makeContext({ role: 'AUDITOR' })), EC.FORBIDDEN);
  });

  /**
   * 「既 @Public() 又 @RequireRole()」是配置错误。
   *
   * 此时 AdminAuthGuard 放过了、没注入 currentAdmin，若这里默认放过，
   * 接口会**完全裸奔**。必须显式拒绝并让开发者从日志里看到。
   */
  it('要求角色但守卫没注入 currentAdmin → 20003（不是静默放过）', async () => {
    const guard = makeGuard(['SUPER_ADMIN']);
    expectBiz(() => guard.canActivate(makeContext({})), EC.UNAUTHORIZED);
  });
});
