import { PATH_METADATA } from '@nestjs/common/constants';
import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { firstValueFrom, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { OperationLogInterceptor } from './operation-log.interceptor.js';
import { LOG_ACTION_KEY, type LogActionOptions } from '../decorators/log-action.decorator.js';

interface LogRow {
  adminUserId: number;
  action: string;
  targetType: string;
  targetId: number | null;
  detail: { success: boolean; body: unknown };
  ip: string | null;
}

/**
 * 跑一次拦截器并把写库参数捞出来。
 *
 * 写日志是 fire-and-forget（`void this.doWrite(...)`），所以这里要等
 * 微任务排空 —— 直接断言会稳定地看到「还没写」。
 */
async function run(opts: {
  body?: unknown;
  params?: Record<string, string>;
  logAction?: LogActionOptions;
  controllerPath?: string;
  url?: string;
  admin?: { id: number } | undefined;
  fail?: boolean;
}): Promise<{ rows: LogRow[]; create: ReturnType<typeof vi.fn> }> {
  const rows: LogRow[] = [];
  const create = vi.fn(async ({ data }: { data: LogRow }) => {
    rows.push(data);
  });

  const req = {
    body: opts.body ?? {},
    params: opts.params ?? {},
    ip: '10.1.2.3',
    // `admin: undefined` 表示未登录；不传则默认是已登录的管理员
    currentAdmin: 'admin' in opts ? opts.admin : { id: 1 },
    originalUrl: opts.url ?? '/api/admin/content/dramas',
    url: opts.url ?? '/api/admin/content/dramas',
  };

  // ⚠️ 类必须**只创建一次** —— 内联在 getClass() 里的话每次调用都是新类，
  //    defineMetadata 挂上去的路径在拦截器再取时就丢了（表现为 targetType='unknown'）
  class FakeController {}
  Reflect.defineMetadata(
    PATH_METADATA,
    opts.controllerPath ?? 'admin/content',
    FakeController,
  );

  const context = {
    getType: () => 'http',
    getHandler: () => 'handler',
    getClass: () => FakeController,
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;

  const reflector = {
    getAllAndOverride: (key: string) =>
      key === LOG_ACTION_KEY ? opts.logAction : undefined,
  } as unknown as Reflector;

  const interceptor = new OperationLogInterceptor(
    { adminOperationLog: { create } } as never,
    reflector,
  );

  const next: CallHandler = {
    handle: () => (opts.fail ? throwError(() => new Error('业务失败')) : of({ ok: true })),
  };

  await firstValueFrom(interceptor.intercept(context, next)).catch(() => undefined);
  // 排空 fire-and-forget 的微任务
  await new Promise((r) => setImmediate(r));

  return { rows, create };
}

/**
 * `detail.body` 会进审计库、被运营和排查问题的人看到。
 *
 * ⚠️ 密码与云密钥一旦明文入库，就等于**永久泄露** ——
 *    审计日志是只读历史，删不掉也改不了。
 */
describe('OperationLogInterceptor 脱敏', () => {
  it('顶层敏感字段被替换成 ***', async () => {
    const { rows } = await run({
      logAction: { action: 'CHANGE_OWN_PASSWORD' },
      body: { oldPassword: 'old-secret', newPassword: 'new-secret' },
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]!.detail.body).toEqual({
      oldPassword: '***',
      newPassword: '***',
    });
  });

  it('嵌套结构里的敏感字段也被替换', async () => {
    const { rows } = await run({
      logAction: { action: 'UPDATE_STS' },
      body: { creds: { secretId: 'AKIDxxx', tmpSecretKey: 'KEYyyy' }, name: '正常值' },
    });

    expect(rows[0]!.detail.body).toEqual({
      creds: { secretId: '***', tmpSecretKey: '***' },
      name: '正常值',
    });
  });

  /**
   * ⚠️ 这条守的是一个**实测存在过的漏洞**：早期实现超深时 `return value`，
   *    于是 `{a:{b:{c:{d:{password}}}}}` 这种结构里的密码明文入库。
   *    超限必须返回占位符，绝不能返回原值。
   */
  it('超过深度上限的整棵子树被替换为占位符，不泄露原值', async () => {
    const { rows } = await run({
      logAction: { action: 'DEEP' },
      body: { a: { b: { c: { d: { password: '深层密码' } } } } },
    });

    const dumped = JSON.stringify(rows[0]!.detail.body);
    expect(dumped).not.toContain('深层密码');
    expect(dumped).toContain('[depth-limit]');
  });

  it('数组也会脱敏，且长度被截断', async () => {
    const { rows } = await run({
      logAction: { action: 'BULK' },
      body: { items: Array.from({ length: 200 }, (_, i) => ({ password: `p${i}` })) },
    });

    const body = rows[0]!.detail.body as { items: unknown[] };
    expect(body.items).toHaveLength(50); // 防单条日志过大撑爆 JSON 列
    expect(body.items[0]).toEqual({ password: '***' });
  });

  it('null / 基本类型原样保留', async () => {
    const { rows } = await run({
      logAction: { action: 'X' },
      body: { a: null, b: 1, c: 'str', d: true },
    });
    expect(rows[0]!.detail.body).toEqual({ a: null, b: 1, c: 'str', d: true });
  });
});

describe('OperationLogInterceptor 记录行为', () => {
  it('成功与失败都记录（审计要能回答「谁尝试了什么、结果如何」）', async () => {
    const ok = await run({ logAction: { action: 'A' } });
    expect(ok.rows[0]!.detail.success).toBe(true);

    const failed = await run({ logAction: { action: 'A' }, fail: true });
    expect(failed.rows[0]!.detail.success).toBe(false);
  });

  /**
   * ⚠️ 写日志失败**绝不能让业务请求失败**（`s00-common` 6.3）。
   *    审计是旁路，不是业务的一部分。
   */
  it('写库失败时业务仍然成功', async () => {
    const create = vi.fn(async () => {
      throw new Error('审计表挂了');
    });
    const req = {
      body: {},
      params: {},
      ip: null,
      currentAdmin: { id: 1 },
      originalUrl: '/api/admin/content/dramas',
      url: '/api/admin/content/dramas',
    };
    class FakeController {}
    const context = {
      getType: () => 'http',
      getHandler: () => 'handler',
      getClass: () => FakeController,
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;
    const reflector = {
      getAllAndOverride: () => ({ action: 'A' }),
    } as unknown as Reflector;

    const interceptor = new OperationLogInterceptor(
      { adminOperationLog: { create } } as never,
      reflector,
    );

    await expect(
      firstValueFrom(interceptor.intercept(context, { handle: () => of('业务结果') })),
    ).resolves.toBe('业务结果');
    await new Promise((r) => setImmediate(r));
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('未登录（如登录接口本身）不记录', async () => {
    const { create } = await run({ logAction: { action: 'LOGIN' }, admin: undefined });
    expect(create).not.toHaveBeenCalled();
  });

  it('未标 @LogAction() 的接口不记录', async () => {
    const { create } = await run({ logAction: undefined });
    expect(create).not.toHaveBeenCalled();
  });

  it('C 端路径不记录（审计只覆盖后台）', async () => {
    const { create } = await run({
      logAction: { action: 'A' },
      url: '/api/user/account/profile',
    });
    expect(create).not.toHaveBeenCalled();
  });

  /**
   * `targetType` 缺省时从控制器路径推导并**去掉端前缀** ——
   * 早期实现写死 `'unknown'`，审计记录无法按对象类型筛选。
   */
  it('targetType 从控制器路径推导并去掉端前缀', async () => {
    const a = await run({ logAction: { action: 'A' }, controllerPath: 'admin/content' });
    expect(a.rows[0]!.targetType).toBe('content');

    const b = await run({ logAction: { action: 'A' }, controllerPath: 'admin/audit' });
    expect(b.rows[0]!.targetType).toBe('audit');

    // 显式声明优先
    const c = await run({
      logAction: { action: 'A', targetType: 'drama' },
      controllerPath: 'admin/content',
    });
    expect(c.rows[0]!.targetType).toBe('drama');
  });

  it('targetId 取自目标参数名，缺失时为 null 而不是 NaN', async () => {
    const a = await run({
      logAction: { action: 'A', targetIdParam: 'dramaId' },
      params: { dramaId: '42' },
    });
    expect(a.rows[0]!.targetId).toBe(42);

    const b = await run({ logAction: { action: 'A' }, params: {} });
    expect(b.rows[0]!.targetId).toBeNull();
  });
});
