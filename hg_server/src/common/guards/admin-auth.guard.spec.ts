import { JwtService } from '@nestjs/jwt';
import type { ExecutionContext } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { AdminAuthGuard } from './admin-auth.guard.js';
import { BizException } from '../exceptions/biz.exception.js';
import { EC } from '../constants/error-code.js';
import { IS_PUBLIC_KEY } from '../decorators/auth.decorators.js';
import type { AdminJwtPayload } from '../auth/jwt-payload.js';

interface FakeAdmin {
  id: number;
  username: string;
  role: string;
  status: string;
}

/** 由 token 的 sub 决定回查结果，用来区分「用户不存在」和「角色已变」 */
function makeGuard(opts: {
  admin?: FakeAdmin | null;
  verify?: (token: string) => Promise<AdminJwtPayload>;
  publicRoute?: boolean;
}): { guard: AdminAuthGuard; findUnique: ReturnType<typeof vi.fn> } {
  const findUnique = vi.fn(async () => opts.admin ?? null);
  const jwt = {
    verifyAsync: vi.fn(opts.verify ?? (async () => ({ sub: 1, type: 'admin' }))),
  } as unknown as JwtService;
  const reflector = {
    getAllAndOverride: (key: string) =>
      key === IS_PUBLIC_KEY ? opts.publicRoute : undefined,
  };
  const guard = new AdminAuthGuard(
    jwt,
    { adminUser: { findUnique } } as never,
    { userSecret: 'c', adminSecret: 'b', playlistSecret: 'p' } as never,
    reflector as never,
  );
  return { guard, findUnique };
}

function makeContext(opts: {
  url?: string;
  authorization?: string;
  type?: string;
}): { context: ExecutionContext; req: Record<string, unknown> } {
  const headers: Record<string, string> = {};
  if (opts.authorization !== undefined) headers.authorization = opts.authorization;

  const req: Record<string, unknown> = {
    headers,
    originalUrl: opts.url ?? '/api/admin/auth/me',
    url: opts.url ?? '/api/admin/auth/me',
  };

  const context = {
    getType: () => opts.type ?? 'http',
    getHandler: () => 'handler',
    getClass: () => 'class',
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;

  return { context, req };
}

async function expectBiz(promise: Promise<unknown>, code: number): Promise<void> {
  await expect(promise).rejects.toBeInstanceOf(BizException);
  await promise.catch((e: BizException) => expect(e.code).toBe(code));
}

describe('AdminAuthGuard', () => {
  it('非 HTTP 上下文放过', async () => {
    const { context } = makeContext({ type: 'rpc' });
    const { guard } = makeGuard({});
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it('C 端路径交给 UserAuthGuard，本守卫放过', async () => {
    const { context } = makeContext({ url: '/api/user/auth/login' });
    const { guard } = makeGuard({});
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it('@Public() 的后台接口（登录）放过', async () => {
    const { context } = makeContext({});
    const { guard } = makeGuard({ publicRoute: true });
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  /**
   * ⚠️ 这条是本次修复的核心回归断言。
   *
   * Express 5 路由大小写不敏感，`/api/Admin/auth/logout` 会命中后台控制器。
   * 端判定若大小写敏感，这个请求会被判为「非 B 端」→ 本守卫直接 return true
   * → 落到 UserAuthGuard 用 **C 端密钥**验签 → 任意注册用户的 token 通过。
   * 实测复现过：`/api/Admin/auth/logout` + C 端 token 返回 `{"code":0}`。
   */
  it('大小写变体的后台路径仍受 B 端守卫管辖', async () => {
    for (const url of [
      '/api/Admin/auth/me',
      '/API/ADMIN/auth/me',
      '/Api/Admin/Auth/Me',
    ]) {
      const { context } = makeContext({ url }); // 注意：没有任何 Authorization 头
      const { guard } = makeGuard({});
      await expectBiz(guard.canActivate(context), EC.UNAUTHORIZED);
    }
  });

  it('后台接口没有匿名场景：absent 与 malformed 都是 20003', async () => {
    for (const authorization of [undefined, '', 'Basic abc', 'Bearer', 'abc']) {
      const { context } = makeContext({ authorization });
      const { guard } = makeGuard({});
      await expectBiz(guard.canActivate(context), EC.UNAUTHORIZED);
    }
  });

  it('C 端 token（type=user）打后台 → 20003', async () => {
    const { context } = makeContext({ authorization: 'Bearer c-token' });
    const { guard } = makeGuard({
      verify: async () => ({ sub: 1, type: 'user' }) as unknown as AdminJwtPayload,
    });
    await expectBiz(guard.canActivate(context), EC.UNAUTHORIZED);
  });

  it('验签失败 → 20003', async () => {
    const { context } = makeContext({ authorization: 'Bearer x' });
    const { guard } = makeGuard({
      verify: async () => {
        throw new Error('invalid signature');
      },
    });
    await expectBiz(guard.canActivate(context), EC.UNAUTHORIZED);
  });

  it('管理员不存在 → 20003', async () => {
    const { context } = makeContext({ authorization: 'Bearer x' });
    const { guard } = makeGuard({ admin: null });
    await expectBiz(guard.canActivate(context), EC.UNAUTHORIZED);
  });

  it('管理员被禁用 → 20103，即使 token 有效', async () => {
    const { context } = makeContext({ authorization: 'Bearer x' });
    const { guard } = makeGuard({
      admin: { id: 1, username: 'a', role: 'ADMIN', status: 'DISABLED' },
    });
    await expectBiz(guard.canActivate(context), EC.ADMIN_DISABLED);
  });

  /**
   * 角色必须以**数据库**为准，而不是 token 里的 `role`。
   *
   * 否则超管被降级为普通管理员后，他手里的旧 token 在 7 天内
   * 仍然是超管 —— 降级操作看起来「没生效」。
   */
  it('注入的是回查得到的角色，不是 token 里的角色', async () => {
    const { context, req } = makeContext({ authorization: 'Bearer x' });
    const { guard, findUnique } = makeGuard({
      admin: { id: 9, username: 'a', role: 'AUDITOR', status: 'ACTIVE' },
      // token 自称 SUPER_ADMIN —— 库里已降级为 AUDITOR
      verify: async () => ({ sub: 9, type: 'admin', role: 'SUPER_ADMIN' }),
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect((req['currentAdmin'] as FakeAdmin).role).toBe('AUDITOR');
    expect(findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ omit: { passwordHash: true } }),
    );
  });
});
