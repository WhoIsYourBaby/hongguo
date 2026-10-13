import type { ExecutionContext } from '@nestjs/common';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { EC } from '../../../common/constants/error-code.js';
import { LOG_ACTION_KEY } from '../../../common/decorators/log-action.decorator.js';
import { REQUIRE_ROLE_KEY } from '../../../common/decorators/require-role.decorator.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import { RolesGuard } from '../../../common/guards/roles.guard.js';
import type { AdminRole } from '../../../generated/prisma/enums.js';
import { AdminUserController } from './admin-user.controller.js';

/**
 * 控制器**结构**单测：角色元数据、路由方法、审计标注。
 *
 * 为什么值得单独测「元数据」而不是只跑 e2e：
 *
 * 1. **`RolesGuard` 是 fail-open 的** —— 没有 `@RequireRole` 元数据就放行。
 *    `b05-user` §一 是「**全模块仅 `SUPER_ADMIN`**」，而本模块能列出全体
 *    C 端用户、封禁他们、翻他们的订单与金币流水。类级装饰器一旦被人
 *    「顺手」删掉或改成逐方法标注又漏了一条，`ADMIN` / `CREATOR` 就能用
 *    这些接口 —— 而**任何功能用例都不会红**（接口照常 200）。
 *    这里用真 `RolesGuard` + 真 `Reflector` 直接跑守卫。
 * 2. **「有哪几条写接口」是结构约束** —— `b05` §一 明确了「不做新建用户、
 *    不做删除」，靠人工 review「有没有手滑加一个 POST/DELETE」不可靠。
 *    本模块的写**恰好是两条 `PUT`**：封禁/解封 与 重置密码（§5.11），
 *    新增第三条会让下面的计数断言变红。
 * 3. **查账不留痕、写操作必须留痕** —— `@LogAction` 加没加只看代码，
 *    这里钉住：只有 `PUT .../status` 与 `PUT .../password` 有，
 *    5 条只读都没有。
 */

/** 构造一个只够 `RolesGuard` 用的 HTTP 上下文 */
function contextFor(
  handler: unknown,
  cls: unknown,
  role: AdminRole,
): ExecutionContext {
  return {
    getType: () => 'http',
    getHandler: () => handler,
    getClass: () => cls,
    switchToHttp: () => ({
      getRequest: () => ({
        // 守卫靠 path 判「是不是 B 端」，必须给成 /api/admin/*
        path: '/api/admin/user/users',
        currentAdmin: { id: 99, role },
      }),
    }),
  } as unknown as ExecutionContext;
}

function expectForbidden(fn: () => boolean): void {
  let error: unknown = null;
  try {
    fn();
  } catch (e) {
    error = e;
  }
  expect(error, '应当被守卫拒绝').toBeInstanceOf(BizException);
  expect(error).toMatchObject({ code: EC.FORBIDDEN });
}

/** 控制器原型上的全部路由处理器（排除 constructor） */
function handlersOf(cls: object): Array<[string, unknown]> {
  return Object.getOwnPropertyNames(cls)
    .filter((name) => name !== 'constructor')
    .map(
      (name) =>
        [name, (cls as Record<string, unknown>)[name]] as [string, unknown],
    )
    .filter(
      ([, fn]) =>
        Reflect.getMetadata(PATH_METADATA, fn as object) !== undefined,
    );
}

const guard = new RolesGuard(new Reflector());
const proto = AdminUserController.prototype;
const handlers = handlersOf(proto);

/** `b05-user` §二 的接口清单，逐字对应 */
const ROUTES: Array<[RequestMethod, string]> = [
  [RequestMethod.GET, 'users'],
  [RequestMethod.GET, 'users/:id'],
  [RequestMethod.PUT, 'users/:id/status'],
  [RequestMethod.PUT, 'users/:id/password'],
  [RequestMethod.GET, 'users/:id/orders'],
  [RequestMethod.GET, 'users/:id/unlocks'],
  [RequestMethod.GET, 'users/:id/ledger'],
];

// ══════════════════════════ 导入形态（真实 500 的回归守卫）══════════════════════════

describe('AdminUser · DTO 必须是**值导入**（`import type` 会导致 HTTP 500）', () => {
  const source = readFileSync(
    fileURLToPath(new URL('./admin-user.controller.ts', import.meta.url)),
    'utf8',
  );

  /**
   * 收集所有**运行时会消失**的导入名 —— 两种写法都要抓：
   *
   * 1. `import type { A, B } from '...'`（整个块是类型）
   * 2. `import { type A, B } from '...'`（**行内 `type` 修饰符**）
   *
   * ⚠️ 第 2 种同样会被运行时擦除 —— 它和 `import type` 是同一个陷阱的两种写法，
   * 只抓第 1 种会漏。
   */
  function typeOnlyImports(src: string): Set<string> {
    const names = new Set<string>();
    for (const m of src.matchAll(/import\s+(type\s+)?\{([^}]*)\}\s+from/g)) {
      const wholeBlockIsType = Boolean(m[1]);
      for (const raw of m[2].split(',')) {
        const entry = raw.trim();
        if (!entry) continue;
        if (wholeBlockIsType) {
          const name = entry.split(/\s+as\s+/)[0]?.trim();
          if (name) names.add(name);
          continue;
        }
        // 行内 `type X`（注意别把 `type X as Y` 也算漏）
        const inline = /^type\s+([A-Za-z_$][\w$]*)/.exec(entry);
        if (inline) names.add(inline[1]);
      }
    }
    return names;
  }

  /**
   * ⚠️ 这条守卫守的是一次**真实发生过的线上 500**（本模块开发中实测）。
   *
   * 控制器里把 `PageQueryDto` 写成 `import type` 之后：`import type` 在运行时
   * 被完全擦除 → `emitDecoratorMetadata` 为该参数发出的 `design:paramtypes`
   * 是 `Object` → Nest 的 `ValidationPipe.toValidate()` 对 `Object`
   * **返回 false 并跳过转换** → `query` 仍是裸对象，原型上的
   * `skip` / `take` 取值器不存在 → `query.take` 是 `undefined` →
   * Prisma 报 `Argument 'take' is missing` → 接口 500。
   *
   * ⚠️ **vitest 抓不到这个 bug**：它走 esbuild，压根不产出
   * `design:paramtypes`，所以「跑一遍转换」类的用例永远是绿的。
   * `typecheck` 也不会报 —— `import type` 在语法上是合法的。
   * 唯一能在秒级守住的，就是这条源码断言。
   */
  it('⚠️ 出现在 `@Query()` / `@Body()` / 构造函数位置上的类**不得**被 `import type`', () => {
    const typeOnly = typeOnlyImports(source);

    const mustBeValueImports = [
      // 构造函数注入（DI 靠 paramtypes，同样会被擦除）
      'AdminUserService',
      // `@Query()` 的 metatype
      'ListUsersDto',
      'ListUserOrdersDto',
      'ListUserUnlocksDto',
      'ListUserLedgerDto',
      // `@Body()` 的 metatype
      'UpdateUserStatusDto',
      'ResetUserPasswordDto',
    ];

    const offenders = mustBeValueImports.filter((n) => typeOnly.has(n));
    expect(
      offenders,
      `这些类被 import type 了，运行时会消失 → design:paramtypes 变 Object → 参数不转换：${offenders.join(', ')}`,
    ).toEqual([]);
  });

  it('守卫自身有效：两种「运行时消失」的写法都能识别（防空转）', () => {
    // `PageResult` 走 `import type { ... }`；
    // `UserVo` 走行内 `import { type UserVo }` —— 两种都必须被抓到，
    // 否则守卫会在「换个写法」之后静默失效
    const typeOnly = typeOnlyImports(source);
    expect(typeOnly.has('PageResult')).toBe(true);
    expect(typeOnly.has('UserVo')).toBe(true);
    // 值导入的类**不能**出现在这个集合里（否则误报）
    expect(typeOnly.has('AdminUserService')).toBe(false);
    expect(typeOnly.has('ListUsersDto')).toBe(false);
  });
});

// ══════════════════════════ 角色边界 ══════════════════════════

describe('AdminUser · 角色边界（真 RolesGuard）', () => {
  it('⚠️ 类级 `@RequireRole` = 仅 `SUPER_ADMIN`（fail-open 的唯一防线）', () => {
    // 删掉这一行 / 改成别的角色，本模块等于对 ADMIN 敞开
    expect(Reflect.getMetadata(REQUIRE_ROLE_KEY, AdminUserController)).toEqual([
      'SUPER_ADMIN',
    ]);
  });

  it('⚠️ `ADMIN` 访问 7 条路由 → **全部 20102**（b05 §一：全模块仅超管）', () => {
    expect(handlers).toHaveLength(ROUTES.length);
    for (const [name, fn] of handlers) {
      expectForbidden(() =>
        guard.canActivate(contextFor(fn, AdminUserController, 'ADMIN')),
      );
      void name;
    }
  });

  it('⚠️ `CREATOR` 访问 7 条路由 → **全部 20102**', () => {
    for (const [, fn] of handlers) {
      expectForbidden(() =>
        guard.canActivate(contextFor(fn, AdminUserController, 'CREATOR')),
      );
    }
  });

  it('`SUPER_ADMIN` 全部 7 条放行', () => {
    for (const [name, fn] of handlers) {
      expect(
        guard.canActivate(contextFor(fn, AdminUserController, 'SUPER_ADMIN')),
        `${name} 应当放行`,
      ).toBe(true);
    }
  });

  it('⚠️ 每条路由都能被类级元数据覆盖（不存在「漏标 → 放行」的缝）', () => {
    // `RolesGuard` 先看方法、再看类。方法上没有元数据时必须落到类上，
    // 这里显式确认方法级确实为空 —— 将来有人加方法级标注时这条会红，
    // 提醒他确认新角色是否真的该放进来。
    for (const [name, fn] of handlers) {
      expect(
        Reflect.getMetadata(REQUIRE_ROLE_KEY, fn as object),
        `${name} 意外带了方法级角色标注`,
      ).toBeUndefined();
    }
  });
});

// ══════════════════════════ 路由结构 ══════════════════════════

describe('AdminUser · 路由结构（7 条）', () => {
  it('⚠️ 5 条只读都是 GET，写接口恰好是 2 条 PUT（封禁 / 重置密码）', () => {
    const methods = handlers.map(([, fn]) =>
      Reflect.getMetadata(METHOD_METADATA, fn as object),
    );
    expect(methods.filter((m) => m === RequestMethod.GET)).toHaveLength(5);
    expect(methods.filter((m) => m === RequestMethod.PUT)).toHaveLength(2);
  });

  it('⚠️ **没有** POST / DELETE / PATCH —— 不做新建用户、不做删除用户', () => {
    for (const [name, fn] of handlers) {
      const method = Reflect.getMetadata(METHOD_METADATA, fn as object);
      expect(method, `${name} 出现了不该有的写方法`).not.toBe(
        RequestMethod.POST,
      );
      expect(method, `${name} 出现了不该有的写方法`).not.toBe(
        RequestMethod.DELETE,
      );
      expect(method, `${name} 出现了不该有的写方法`).not.toBe(
        RequestMethod.PATCH,
      );
    }
  });

  it('7 条路径与 `b05` §二的接口清单逐字一致', () => {
    const routes = handlers.map(([, fn]) => [
      Reflect.getMetadata(METHOD_METADATA, fn as object),
      Reflect.getMetadata(PATH_METADATA, fn as object),
    ]);
    expect(routes).toEqual(expect.arrayContaining(ROUTES));
    expect(routes).toHaveLength(ROUTES.length);
  });

  it('控制器前缀是 `admin/user`（不是 `admin/account`）', () => {
    expect(Reflect.getMetadata(PATH_METADATA, AdminUserController)).toBe(
      'admin/user',
    );
  });

  it('⚠️ 重置密码**恰好一条**，且是 `PUT users/:id/password`', () => {
    const withPassword = handlers.filter(([, fn]) =>
      (Reflect.getMetadata(PATH_METADATA, fn as object) as string).includes(
        'password',
      ),
    );
    expect(withPassword.map(([name]) => name)).toEqual(['resetPassword']);
    expect(Reflect.getMetadata(METHOD_METADATA, proto.resetPassword)).toBe(
      RequestMethod.PUT,
    );
    expect(Reflect.getMetadata(PATH_METADATA, proto.resetPassword)).toBe(
      'users/:id/password',
    );
  });

  it('⚠️ **阶段 2 的补偿两条路由不在本批**（coin / vip 调整）', () => {
    const paths = handlers.map(
      ([, fn]) => Reflect.getMetadata(PATH_METADATA, fn as object) as string,
    );
    expect(paths).not.toContain('users/:id/coin');
    expect(paths).not.toContain('users/:id/vip');
  });
});

// ══════════════════════════ 审计标注 ══════════════════════════

describe('AdminUser · 审计标注', () => {
  it('⚠️ 封禁/解封标 `@LogAction`（action 沿用 b02 的 TOGGLE_STATUS）', () => {
    expect(Reflect.getMetadata(LOG_ACTION_KEY, proto.updateStatus)).toEqual({
      action: 'TOGGLE_STATUS',
      targetType: 'user',
    });
  });

  it('⚠️ 重置密码标 `@LogAction`（action 沿用 b02 的 RESET_PASSWORD）', () => {
    // 密码本身由拦截器按字段名脱敏（`SENSITIVE_KEYS` 命中 `password`），
    // 所以审计行里只会是 `***` —— 这里钉住「确实记了这次操作」。
    expect(Reflect.getMetadata(LOG_ACTION_KEY, proto.resetPassword)).toEqual({
      action: 'RESET_PASSWORD',
      targetType: 'user',
    });
  });

  it('⚠️ 5 条只读接口**都不标** —— 查账不留痕（否则运营查十次灌十行日志）', () => {
    const readOnly = [
      proto.listUsers,
      proto.getUserDetail,
      proto.listOrders,
      proto.listUnlocks,
      proto.listLedger,
    ];
    for (const fn of readOnly) {
      expect(Reflect.getMetadata(LOG_ACTION_KEY, fn)).toBeUndefined();
    }
  });

  it('恰好 2 条写路由带审计标注（封禁 + 重置密码）', () => {
    const logged = handlers.filter(
      ([, fn]) =>
        Reflect.getMetadata(LOG_ACTION_KEY, fn as object) !== undefined,
    );
    expect(logged.map(([name]) => name).sort()).toEqual([
      'resetPassword',
      'updateStatus',
    ]);
  });
});
