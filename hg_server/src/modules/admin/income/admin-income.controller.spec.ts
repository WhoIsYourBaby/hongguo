import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import type { ExecutionContext } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { LOG_ACTION_KEY } from '../../../common/decorators/log-action.decorator.js';
import { REQUIRE_ROLE_KEY } from '../../../common/decorators/require-role.decorator.js';
import { EC } from '../../../common/constants/error-code.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import { RolesGuard } from '../../../common/guards/roles.guard.js';
import type { AdminRole } from '../../../generated/prisma/enums.js';
import { AdminIncomeController } from './admin-income.controller.js';

/**
 * 收入模块控制器**结构**单测。
 *
 * ## 为什么这几条必须单独测
 *
 * 1. **`RolesGuard` 是 fail-open 的** —— 类级 `@RequireRole` 漏挂，
 *    `b09` 的两条路由就会对**任何已登录管理员**开放。虽然 `CREATOR`
 *    也被允许（他只能看自己的），但「漏挂」会连同**归属隔离的入口检查**
 *    一起失效，且功能用例全绿（接口照常 200）。
 * 2. **「只读账目」是结构约束** —— 收入页不该出现任何写入口，
 *    靠人工 review 挡不住「顺手加一个 POST」。
 * 3. **查账不进操作日志** —— 创作者一天看十次收入不该灌十行日志。
 *    这条是**有意**的，写成断言避免后人「补全」成 `@LogAction`。
 * 4. **本模块的路由里不能出现 `creatorId`** —— 一旦有了它，
 *    创作者改个 URL 就能看别人的账。归属只能来自当前登录者
 *    （由 Service 的 `scopeWhere` 决定）。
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
        path: '/api/admin/income/overview',
        currentAdmin: { id: 42, role },
      }),
    }),
  } as unknown as ExecutionContext;
}

/** 断言守卫拒绝，且拒绝的原因是业务码 `20102`（不是别的 500） */
function expectForbidden(fn: () => unknown, hint = ''): void {
  let error: unknown;
  try {
    fn();
  } catch (e) {
    error = e;
  }
  expect(error, `应当被守卫拒绝${hint ? `（${hint}）` : ''}`).toBeInstanceOf(
    BizException,
  );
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
const proto = AdminIncomeController.prototype;

describe('AdminIncome · 角色边界（真 RolesGuard）', () => {
  it('类级 `@RequireRole` = SUPER_ADMIN + **CREATOR**（`ADMIN` 已被移出）', () => {
    // CREATOR 在这里是**必须**的 —— 与 b06/b07 恰好相反，
    // 那两块的类级是 ADMIN+，创作者进去就该 20102。
    // ⚠️ ADMIN 在 2026-10-13 被移出（「ADMIN 不看资金聚合」）：资金边界
    // 必须与 b06 /trade/stats、b08 看板三处同时成立。
    expect(Reflect.getMetadata(REQUIRE_ROLE_KEY, AdminIncomeController)).toEqual([
      'SUPER_ADMIN',
      'CREATOR',
    ]);
  });

  it('超管与创作者访问**每一条**路由都放行（数据范围由 Service 收窄，不靠守卫）', () => {
    const handlers = handlersOf(proto);
    expect(handlers.length).toBeGreaterThan(0); // 防空转
    for (const role of ['SUPER_ADMIN', 'CREATOR'] as AdminRole[]) {
      for (const [name, fn] of handlers) {
        expect(
          guard.canActivate(contextFor(fn, AdminIncomeController, role)),
          `${role} 访问 ${name} 应放行`,
        ).toBe(true);
      }
    }
  });

  it('⚠️ `ADMIN` 访问每一条路由 → 20102（资金视角仅超管）', () => {
    const handlers = handlersOf(proto);
    expect(handlers.length).toBeGreaterThan(0);
    for (const [name, fn] of handlers) {
      expectForbidden(
        () => guard.canActivate(contextFor(fn, AdminIncomeController, 'ADMIN')),
        `${name} 对 ADMIN 应 20102`,
      );
    }
  });

  it('⚠️ 类级元数据是两元素数组（漏成空数组会被 RolesGuard 当作「没声明」而全放行）', () => {
    const roles = Reflect.getMetadata(
      REQUIRE_ROLE_KEY,
      AdminIncomeController,
    ) as AdminRole[];
    expect(roles).toHaveLength(2);
  });
});

describe('AdminIncome · 路由结构（2 条，全 GET）', () => {
  it('恰好两条路由，且**全部是 GET** —— 收入是只读账目', () => {
    const handlers = handlersOf(proto);
    expect(handlers).toHaveLength(2);
    for (const [name, fn] of handlers) {
      expect(
        Reflect.getMetadata(METHOD_METADATA, fn as object),
        `${name} 必须是 GET`,
      ).toBe(RequestMethod.GET);
    }
  });

  it('路径与契约逐字一致：`overview` / `dramas`', () => {
    const paths = handlersOf(proto)
      .map(([, fn]) => Reflect.getMetadata(PATH_METADATA, fn as object))
      .sort();
    expect(paths).toEqual(['dramas', 'overview']);
  });

  it('⚠️ 路由路径里**没有 `creatorId`**（归属只能来自当前登录者）', () => {
    for (const [name, fn] of handlersOf(proto)) {
      const path = Reflect.getMetadata(PATH_METADATA, fn as object) as string;
      expect(path, `${name} 不能带 creatorId 之类的参数`).not.toMatch(
        /creator|user|admin/i,
      );
    }
  });

  it('查账**不标** `@LogAction`（只读接口不留痕，避免日志被看账刷满）', () => {
    for (const [name, fn] of handlersOf(proto)) {
      expect(
        Reflect.getMetadata(LOG_ACTION_KEY, fn as object),
        `${name} 不该标 @LogAction`,
      ).toBeUndefined();
    }
  });
});
