import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import type { ExecutionContext } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { EC } from '../../../common/constants/error-code.js';
import { LOG_ACTION_KEY } from '../../../common/decorators/log-action.decorator.js';
import { REQUIRE_ROLE_KEY } from '../../../common/decorators/require-role.decorator.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import { RolesGuard } from '../../../common/guards/roles.guard.js';
import type { AdminRole } from '../../../generated/prisma/enums.js';
import { AdminTradeOrderController } from './admin-trade-order.controller.js';
import { AdminTradePlanController } from './admin-trade-plan.controller.js';

/**
 * 控制器**结构**单测：角色元数据、路由方法、日志装饰器。
 *
 * 为什么值得单独测「元数据」而不是只跑 e2e：
 *
 * 1. **`RolesGuard` 是 fail-open 的** —— 没有 `@RequireRole` 元数据就放行。
 *    「套餐**写**仅超管」这条如果漏标（套餐控制器已改为**逐方法**标注，
 *    类上不再有兜底），`ADMIN` 就能改价，而**任何功能用例都不会红**
 *    （接口照常 200）。这里用真 `RolesGuard` + 真 `Reflector` 直接跑守卫，
 *    再加一条「7 条路由逐条比对角色」的遍历断言，漏标必红。
 * 2. **「订单是只读凭证」是结构约束**（`b06` §一）——
 *    靠人工 review「有没有手滑加一个 POST」不可靠，这里遍历控制器
 *    的全部方法断言它们**都是 `GET`**。
 * 3. **`21302` 在本模块不可达**（接口清单里没有 DELETE 路由）——
 *    同理由一个遍历断言守住。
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
        path: '/api/admin/trade/vip-plans',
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
    .map((name) => [
      name,
      (cls as Record<string, unknown>)[name],
    ] as [string, unknown])
    .filter(([, fn]) => Reflect.getMetadata(PATH_METADATA, fn as object) !== undefined);
}

const guard = new RolesGuard(new Reflector());

// ══════════════════════════ 角色边界 ══════════════════════════

describe('AdminTrade · 角色边界（真 RolesGuard）', () => {
  const plan = AdminTradePlanController.prototype;
  const order = AdminTradeOrderController.prototype;

  it('⚠️ `ADMIN` 访问套餐**写**接口（5 条）→ 全部 20102', () => {
    // 写 = `PERM.PLAN_WRITE`，只经超管通配符获得
    const writes = [
      plan.createVipPlan,
      plan.updateVipPlan,
      plan.updateVipPlanStatus,
      plan.createCoinPlan,
      plan.updateCoinPlan,
    ];
    expect(writes).toHaveLength(5);
    for (const handler of writes) {
      expectForbidden(() =>
        guard.canActivate(contextFor(handler, AdminTradePlanController, 'ADMIN')),
      );
    }
  });

  it('`ADMIN` 访问套餐**读**接口（2 条列表）→ **放行**（Lead 2026-10-09 裁定）', () => {
    // 接口表逐行标 `ADMIN+`；权限矩阵把「订单查看」与「套餐/定价配置」
    // 分成两行，「配置」指写。S5-1 的交易页面向运营（ADMIN），
    // 套餐列表只读必须可见。
    for (const handler of [plan.listVipPlans, plan.listCoinPlans]) {
      expect(
        guard.canActivate(contextFor(handler, AdminTradePlanController, 'ADMIN')),
      ).toBe(true);
    }
  });

  it('`ADMIN` 访问**订单明细**三条 → 放行（客诉要逐单看订单号与金额）', () => {
    for (const handler of [
      order.listVipOrders,
      order.listCoinOrders,
      order.getOrder,
    ]) {
      expect(
        guard.canActivate(contextFor(handler, AdminTradeOrderController, 'ADMIN')),
      ).toBe(true);
    }
  });

  it('⚠️ `ADMIN` 访问 `/trade/stats`（**资金聚合**）→ 20102', () => {
    // 2026-10-13 裁定「ADMIN 不看资金聚合」：方法级 `@RequireRole(SUPER_ADMIN)`
    // 覆盖类级的 `SUPER_ADMIN + ADMIN`（`RolesGuard` 用
    // `getAllAndOverride([handler, class])`）。
    // 边界是「挡聚合、不挡明细」—— 上一条用例守着明细那半。
    expectForbidden(() =>
      guard.canActivate(contextFor(order.getStats, AdminTradeOrderController, 'ADMIN')),
    );
    expect(
      guard.canActivate(contextFor(order.getStats, AdminTradeOrderController, 'SUPER_ADMIN')),
    ).toBe(true);
  });

  it('`CREATOR` 访问订单接口 → 20102（订单与创作者无关）', () => {
    expectForbidden(() =>
      guard.canActivate(contextFor(order.listVipOrders, AdminTradeOrderController, 'CREATOR')),
    );
  });

  it('`CREATOR` 访问套餐接口（读 + 写）→ **全部 20102**', () => {
    for (const handler of [
      plan.listVipPlans,
      plan.listCoinPlans,
      plan.createVipPlan,
      plan.updateVipPlan,
      plan.updateVipPlanStatus,
      plan.createCoinPlan,
      plan.updateCoinPlan,
    ]) {
      expectForbidden(() =>
        guard.canActivate(contextFor(handler, AdminTradePlanController, 'CREATOR')),
      );
    }
  });

  it('`SUPER_ADMIN` 全部接口放行', () => {
    for (const handler of [...Object.values(plan), ...Object.values(order)]) {
      if (typeof handler !== 'function') continue;
      expect(
        guard.canActivate(contextFor(handler, AdminTradePlanController, 'SUPER_ADMIN')),
      ).toBe(true);
    }
  });

  it('⚠️ 订单控制器类级 = `SUPER_ADMIN + ADMIN`；套餐控制器**类级为空、逐方法标注**', () => {
    // 套餐控制器是「读 ADMIN+ / 写仅超管」两种角色，类级 `@RequireRole`
    // 表达不了，所以必须逐方法标 —— 这条断言与下面的遍历断言一起，
    // 保证不会出现「漏标 → RolesGuard 静默放行」。
    expect(Reflect.getMetadata(REQUIRE_ROLE_KEY, AdminTradeOrderController)).toEqual([
      'SUPER_ADMIN',
      'ADMIN',
    ]);
    expect(
      Reflect.getMetadata(REQUIRE_ROLE_KEY, AdminTradePlanController),
    ).toBeUndefined();
  });

  it('⚠️ `/trade/stats` 的**方法级**角色是仅超管（覆盖类级）', () => {
    // 类级仍含 ADMIN（订单明细要放行），所以资金视角的收紧**必须**在这一层；
    // 若谁把这条方法级装饰器删了，ADMIN 会重新看到全站收入 —— 而
    // 「订单明细放行」的用例仍是绿的，只有这条会红。
    expect(Reflect.getMetadata(REQUIRE_ROLE_KEY, order.getStats)).toEqual([
      'SUPER_ADMIN',
    ]);
    for (const handler of [
      order.listVipOrders,
      order.listCoinOrders,
      order.getOrder,
    ]) {
      expect(
        Reflect.getMetadata(REQUIRE_ROLE_KEY, handler),
        '订单明细不该有方法级角色（沿用类级 ADMIN+）',
      ).toBeUndefined();
    }
  });

  it('⚠️ 套餐控制器的 7 条路由**每条都显式标了** `@RequireRole`，且读/写分离', () => {
    const expected = new Map<unknown, string[]>([
      [plan.listVipPlans, ['SUPER_ADMIN', 'ADMIN']],
      [plan.listCoinPlans, ['SUPER_ADMIN', 'ADMIN']],
      [plan.createVipPlan, ['SUPER_ADMIN']],
      [plan.updateVipPlan, ['SUPER_ADMIN']],
      [plan.updateVipPlanStatus, ['SUPER_ADMIN']],
      [plan.createCoinPlan, ['SUPER_ADMIN']],
      [plan.updateCoinPlan, ['SUPER_ADMIN']],
    ]);

    for (const [name, fn] of handlersOf(AdminTradePlanController.prototype)) {
      const roles = Reflect.getMetadata(REQUIRE_ROLE_KEY, fn as object);
      expect(roles, `${name} 漏标 @RequireRole（RolesGuard 会放行）`).toBeDefined();
      expect(roles, `${name} 的角色`).toEqual(expected.get(fn));
    }
    expect(handlersOf(AdminTradePlanController.prototype)).toHaveLength(expected.size);
  });
});

// ══════════════════════════ 路由结构 ══════════════════════════

describe('AdminTrade · 路由结构（11 条）', () => {
  it('⚠️ 订单控制器**全部是 GET** —— 订单是只读凭证，不存在任何写入口', () => {
    const handlers = handlersOf(AdminTradeOrderController.prototype);
    expect(handlers).toHaveLength(4);
    for (const [name, fn] of handlers) {
      expect(
        Reflect.getMetadata(METHOD_METADATA, fn as object),
        `${name} 必须是 GET`,
      ).toBe(RequestMethod.GET);
    }
  });

  it('订单控制器的 4 条路径与契约逐字一致', () => {
    const paths = handlersOf(AdminTradeOrderController.prototype).map(([, fn]) =>
      Reflect.getMetadata(PATH_METADATA, fn as object),
    );
    expect(paths.sort()).toEqual([
      'coin-orders',
      'orders/:orderNo',
      'stats',
      'vip-orders',
    ]);
  });

  it('⚠️ 套餐控制器**没有 DELETE** —— 套餐只能停用（`21302` 因此不可达）', () => {
    const handlers = handlersOf(AdminTradePlanController.prototype);
    expect(handlers).toHaveLength(7);
    for (const [name, fn] of handlers) {
      expect(
        Reflect.getMetadata(METHOD_METADATA, fn as object),
        `${name} 不能是 DELETE`,
      ).not.toBe(RequestMethod.DELETE);
    }
  });

  it('套餐控制器的 7 条路径与契约逐字一致', () => {
    const routes = handlersOf(AdminTradePlanController.prototype).map(([, fn]) => [
      Reflect.getMetadata(METHOD_METADATA, fn as object),
      Reflect.getMetadata(PATH_METADATA, fn as object),
    ]);
    expect(routes).toEqual(
      expect.arrayContaining([
        [RequestMethod.GET, 'vip-plans'],
        [RequestMethod.POST, 'vip-plans'],
        [RequestMethod.PUT, 'vip-plans/:id'],
        [RequestMethod.PUT, 'vip-plans/:id/status'],
        [RequestMethod.GET, 'coin-plans'],
        [RequestMethod.POST, 'coin-plans'],
        [RequestMethod.PUT, 'coin-plans/:id'],
      ]),
    );
  });
});

// ══════════════════════════ 审计日志 ══════════════════════════

describe('AdminTrade · 审计日志标注（s00 §6.3 第 3 条）', () => {
  const plan = AdminTradePlanController.prototype;

  it('新增 / 启停套餐标 `@LogAction`（没有「变更前」或变更即请求体）', () => {
    expect(Reflect.getMetadata(LOG_ACTION_KEY, plan.createVipPlan)).toEqual({
      action: 'CREATE_VIP_PLAN',
      targetType: 'vip_plan',
    });
    expect(Reflect.getMetadata(LOG_ACTION_KEY, plan.updateVipPlanStatus)).toEqual({
      action: 'TOGGLE_STATUS',
      targetType: 'vip_plan',
    });
    expect(Reflect.getMetadata(LOG_ACTION_KEY, plan.createCoinPlan)).toEqual({
      action: 'CREATE_COIN_PLAN',
      targetType: 'coin_plan',
    });
  });

  it('⚠️ 两条改价 `PUT` **不标** `@LogAction` —— 日志由 Service 写 before/after', () => {
    // 拦截器只有请求体、拿不到变更前的值（s00 §6.3）。标了会写出两条
    // 语义不同的日志：一条只有 after，一条是 Service 的 before/after。
    expect(Reflect.getMetadata(LOG_ACTION_KEY, plan.updateVipPlan)).toBeUndefined();
    expect(Reflect.getMetadata(LOG_ACTION_KEY, plan.updateCoinPlan)).toBeUndefined();
  });

  it('订单控制器上没有任何日志标注（只读，没有可审计的变更）', () => {
    for (const [name, fn] of handlersOf(AdminTradeOrderController.prototype)) {
      expect(Reflect.getMetadata(LOG_ACTION_KEY, fn as object), name).toBeUndefined();
    }
  });
});
