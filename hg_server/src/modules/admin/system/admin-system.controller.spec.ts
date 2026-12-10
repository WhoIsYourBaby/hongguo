import { RequestMethod } from '@nestjs/common';
import { PATH_METADATA, METHOD_METADATA } from '@nestjs/common/constants.js';
import { describe, expect, it, vi } from 'vitest';

import { LOG_ACTION_KEY } from '../../../common/decorators/log-action.decorator.js';
import { REQUIRE_ROLE_KEY } from '../../../common/decorators/require-role.decorator.js';
import type { CurrentAdminEntity } from '../../../common/auth/current-actor.js';
import type { StorageStatusService } from '../../../common/storage/storage-status.service.js';
import { AdminRole } from '../../../generated/prisma/enums.js';
import { AdminSystemController } from './admin-system.controller.js';
import type { AdminSystemService } from './admin-system.service.js';
import {
  RebuildScope,
  TopMetric,
  StatsTopDto,
  StatsTrendDto,
  UpdateConfigDto,
} from './dto/admin-system.dto.js';

/**
 * `AdminSystemController` 的**契约守卫**。
 *
 * ⚠️ 为什么值得单写一条：本模块的角色是**逐方法**标的（三种受众混在一起，
 * 挂不了类级），而 `RolesGuard` 是 **fail-open** 的 —— 漏标一个方法，
 * 任何登录的管理员都能访问它。最危险的三个：
 *
 * | 漏标的路由 | 后果 |
 * |---|---|
 * | `GET /logs` | 任何管理员能翻审计日志（含操作人 IP 与变更前后值） |
 * | `PUT /configs/:key` | 任何管理员能关注册 / 关评论 / 改汇率 |
 * | `POST /stats/rebuild-counts` | 任何管理员能触发全站数据重算 |
 *
 * 所以这里**逐个 handler 断言**路径、方法、角色齐全 —— 不靠记性。
 */

interface RouteSpec {
  handler: keyof AdminSystemController;
  method: RequestMethod;
  path: string;
  roles: AdminRole[];
}

const ROUTES: RouteSpec[] = [
  {
    handler: 'listConfigs',
    method: RequestMethod.GET,
    path: 'configs',
    roles: [AdminRole.SUPER_ADMIN],
  },
  {
    handler: 'updateConfig',
    method: RequestMethod.PUT,
    path: 'configs/:key',
    roles: [AdminRole.SUPER_ADMIN],
  },
  {
    handler: 'listLogs',
    method: RequestMethod.GET,
    path: 'logs',
    roles: [AdminRole.SUPER_ADMIN],
  },
  {
    handler: 'overview',
    method: RequestMethod.GET,
    path: 'stats/overview',
    roles: [AdminRole.SUPER_ADMIN, AdminRole.ADMIN, AdminRole.CREATOR],
  },
  {
    handler: 'trend',
    method: RequestMethod.GET,
    path: 'stats/trend',
    roles: [AdminRole.SUPER_ADMIN, AdminRole.ADMIN, AdminRole.CREATOR],
  },
  {
    handler: 'top',
    method: RequestMethod.GET,
    path: 'stats/top',
    roles: [AdminRole.SUPER_ADMIN, AdminRole.ADMIN, AdminRole.CREATOR],
  },
  {
    handler: 'rebuildCounts',
    method: RequestMethod.POST,
    path: 'stats/rebuild-counts',
    roles: [AdminRole.SUPER_ADMIN],
  },
  {
    handler: 'getStorage',
    method: RequestMethod.GET,
    path: 'storage',
    roles: [AdminRole.SUPER_ADMIN],
  },
  {
    handler: 'checkStorage',
    method: RequestMethod.POST,
    path: 'storage/check',
    roles: [AdminRole.SUPER_ADMIN],
  },
];

function handlerOf(name: keyof AdminSystemController): object {
  const fn = AdminSystemController.prototype[name] as unknown as object;
  return fn;
}

function makeController() {
  const system = {
    listConfigs: vi.fn(async () => []),
    updateConfig: vi.fn(async () => ({})),
    listLogs: vi.fn(async () => ({})),
    getOverview: vi.fn(async () => ({})),
    getTrend: vi.fn(async () => []),
    getTop: vi.fn(async () => ({})),
    rebuildCounts: vi.fn(async () => ({})),
  };
  const storage = {
    info: vi.fn(() => ({})),
    check: vi.fn(async () => ({})),
  };
  const controller = new AdminSystemController(
    system as unknown as AdminSystemService,
    storage as unknown as StorageStatusService,
  );
  return { controller, system, storage };
}

describe('AdminSystemController · 路由与角色契约', () => {
  it.each(ROUTES)(
    '$handler → $method $path，角色 $roles',
    ({ handler, method, path, roles }) => {
      const target = handlerOf(handler);
      expect(Reflect.getMetadata(PATH_METADATA, target)).toBe(path);
      expect(Reflect.getMetadata(METHOD_METADATA, target)).toBe(method);
      expect(Reflect.getMetadata(REQUIRE_ROLE_KEY, target)).toEqual(roles);
    },
  );

  it('路由数量与预期一致（新增路由必须同步补进本表，否则这里会红）', () => {
    const prototype = AdminSystemController.prototype as unknown as Record<
      string,
      unknown
    >;
    const routed = Object.getOwnPropertyNames(prototype).filter((name) => {
      const fn = prototype[name];
      if (typeof fn !== 'function' || name === 'constructor') return false;
      return Reflect.getMetadata(PATH_METADATA, fn) !== undefined;
    });
    expect(routed.sort()).toEqual(ROUTES.map((route) => route.handler).sort());
  });

  it('⚠️ 本模块不标 `@LogAction` —— 日志由 Service 写（before/after 拦截器给不了）', () => {
    for (const { handler } of ROUTES) {
      expect(
        Reflect.getMetadata(LOG_ACTION_KEY, handlerOf(handler)),
        `${handler} 不应标 @LogAction，否则一次操作落两行日志`,
      ).toBeUndefined();
    }
  });
});

describe('AdminSystemController · 参数转发', () => {
  it('updateConfig 把 admin / key / dto / ip 全传给 Service', async () => {
    const { controller, system } = makeController();
    const admin = { id: 1, role: AdminRole.SUPER_ADMIN } as CurrentAdminEntity;
    const dto = new UpdateConfigDto();
    dto.value = 5;

    await controller.updateConfig(admin, 'coin_per_yuan', dto, '1.2.3.4');

    expect(system.updateConfig).toHaveBeenCalledWith(
      admin,
      'coin_per_yuan',
      dto,
      '1.2.3.4',
    );
  });

  it('rebuildCounts 的 ip 为空时传 null（不是 undefined）', async () => {
    const { controller, system } = makeController();
    const admin = { id: 1, role: AdminRole.SUPER_ADMIN } as CurrentAdminEntity;

    await controller.rebuildCounts(
      admin,
      { scope: RebuildScope.ALL },
      undefined as unknown as string,
    );

    expect(system.rebuildCounts).toHaveBeenCalledWith(
      admin,
      {
        scope: RebuildScope.ALL,
      },
      null,
    );
  });

  it('看板三条把当前管理员原样传给 Service（范围收敛在 Service，不在控制器）', async () => {
    const { controller, system } = makeController();
    const creator = { id: 101, role: AdminRole.CREATOR } as CurrentAdminEntity;
    const trend = new StatsTrendDto();
    const top = new StatsTopDto();

    await controller.overview(creator);
    await controller.trend(creator, trend);
    await controller.top(creator, top);

    expect(system.getOverview).toHaveBeenCalledWith(creator);
    expect(system.getTrend).toHaveBeenCalledWith(creator, trend);
    expect(system.getTop).toHaveBeenCalledWith(creator, top);
  });

  it('storage 两条原样转发给 StorageStatusService（控制器不做任何加工）', async () => {
    const { controller, storage } = makeController();
    await controller.getStorage();
    await controller.checkStorage();
    expect(storage.info).toHaveBeenCalledTimes(1);
    expect(storage.check).toHaveBeenCalledTimes(1);
  });
});

describe('AdminSystemController · 路由前缀', () => {
  it('控制器前缀是 admin/system（`/api` 由全局前缀补）', () => {
    expect(Reflect.getMetadata(PATH_METADATA, AdminSystemController)).toBe(
      'admin/system',
    );
  });

  it('TopMetric / TrendMetric 的取值与文档一致（小写字符串）', () => {
    expect(Object.values(TopMetric)).toEqual(['play', 'favorite', 'revenue']);
  });
});
