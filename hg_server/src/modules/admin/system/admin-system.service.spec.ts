import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CurrentAdminEntity } from '../../../common/auth/current-actor.js';
import { CONFIG_SCHEMA } from '../../../common/config/config-schema.js';
import type { SysConfigService } from '../../../common/config/sys-config.service.js';
import {
  PERM,
  roleHasPermission,
} from '../../../common/constants/permissions.js';
import { AdminRole } from '../../../generated/prisma/enums.js';
import type { PrismaService } from '../../../prisma/prisma.service.js';
import {
  AdminSystemService,
  normalizeConfigInput,
} from './admin-system.service.js';
import {
  RebuildScope,
  TopMetric,
  TrendMetric,
  type ListOperationLogsDto,
  type StatsTopDto,
  type StatsTrendDto,
} from './dto/admin-system.dto.js';

/**
 * `AdminSystemService` 单测（不连库，`PrismaService` 用替身）。
 *
 * 这一组用例钉住的是**会出安全事故 / 静默错数**的那几条：
 *
 * 1. 看板的**数据范围隔离**（创作者之间不串、`ADMIN` 看不到全站收入）
 * 2. 缓存 key **含角色 + 管理员 id**（少了就是越权，不是性能问题）
 * 3. 趋势图**缺失日期补 0**（跳过会让折线把两个不相邻的日期连起来）
 * 4. 重算的 SQL **只写有差异的行、按主键区间分批、不碰 `updated_at`**
 * 5. 改配置**必须清缓存 + 写含 before/after 的审计**
 */

/** 固定「现在」：2026-10-13 16:00 +08:00 */
const FIXED_NOW = new Date('2026-10-13T08:00:00.000Z');

type AnyFn = ReturnType<typeof vi.fn>;

/**
 * 转发到另一个 mock 上。
 *
 * ⚠️ `vi.fn()` 的返回类型在 TS 里**不可调用**（`Mock<Procedure | Constructable>`），
 * 直接 `fn(args)` 会报 `TS2348`（vitest 不类型检查、`typecheck` 才报），
 * 所以这里显式转成可调用签名。
 */
function callThrough(mock: unknown, args: unknown): Promise<unknown> {
  return (mock as (a: unknown) => Promise<unknown>)(args);
}

interface PrismaStub {
  sysConfig: { findMany: AnyFn; findUnique: AnyFn; upsert: AnyFn };
  adminOperationLog: { create: AnyFn; findMany: AnyFn; count: AnyFn };
  user: { count: AnyFn };
  drama: { count: AnyFn; aggregate: AnyFn; findMany: AnyFn };
  dramaEpisode: { count: AnyFn; aggregate: AnyFn };
  dramaAuditLog: { count: AnyFn };
  playHistory: { findMany: AnyFn };
  vipOrder: { aggregate: AnyFn; findMany: AnyFn };
  coinOrder: { aggregate: AnyFn; findMany: AnyFn };
  coinLedger: { aggregate: AnyFn };
  episodeUnlock: { count: AnyFn; groupBy: AnyFn };
  comment: { count: AnyFn; aggregate: AnyFn };
  report: { count: AnyFn };
  $queryRaw: AnyFn;
  $executeRaw: AnyFn;
  $transaction: AnyFn;
  /**
   * 传给 `$transaction` 回调的「事务内客户端」替身 —— **与 `prisma` 上的同名
   * mock 是两个不同的 vi.fn**，这样断言能区分「事务内读」和「事务外读」
   * （改配置的 before 值必须在事务内读，否则并发下日志会记出没发生过的转移）。
   */
  tx: {
    sysConfig: { findUnique: AnyFn; upsert: AnyFn };
    adminOperationLog: { create: AnyFn };
  };
}

function makePrisma(): PrismaStub {
  const stub = {
    sysConfig: {
      findMany: vi.fn(async () => []),
      findUnique: vi.fn(async () => null),
      // 模拟 upsert：返回落库后的行
      upsert: vi.fn(
        async (args: {
          where: { key: string };
          update?: unknown;
          create?: unknown;
        }) => ({
          key: args.where.key,
          value:
            (args.update as { value?: string } | undefined)?.value ??
            (args.create as { value?: string } | undefined)?.value ??
            '',
          updatedAt: FIXED_NOW,
        }),
      ),
    },
    adminOperationLog: {
      create: vi.fn(async () => ({})),
      findMany: vi.fn(async () => []),
      count: vi.fn(async () => 0),
    },
    user: { count: vi.fn(async () => 0) },
    drama: {
      count: vi.fn(async () => 0),
      aggregate: vi.fn(async () => ({ _sum: {}, _max: {} })),
      findMany: vi.fn(async () => []),
    },
    dramaEpisode: {
      count: vi.fn(async () => 0),
      aggregate: vi.fn(async () => ({ _sum: {}, _max: {} })),
    },
    dramaAuditLog: { count: vi.fn(async () => 0) },
    playHistory: { findMany: vi.fn(async () => []) },
    vipOrder: {
      aggregate: vi.fn(async () => ({ _sum: {} })),
      findMany: vi.fn(async () => []),
    },
    coinOrder: {
      aggregate: vi.fn(async () => ({ _sum: {} })),
      findMany: vi.fn(async () => []),
    },
    coinLedger: { aggregate: vi.fn(async () => ({ _sum: {} })) },
    episodeUnlock: {
      count: vi.fn(async () => 0),
      groupBy: vi.fn(async () => []),
    },
    comment: {
      count: vi.fn(async () => 0),
      aggregate: vi.fn(async () => ({ _max: {} })),
    },
    report: { count: vi.fn(async () => 0) },
    $queryRaw: vi.fn(async () => []),
    $executeRaw: vi.fn(async () => 0),
    $transaction: vi.fn(),
    tx: {
      sysConfig: {
        findUnique: vi.fn(async (args: unknown) =>
          callThrough(stub.sysConfig.findUnique, args),
        ),
        upsert: vi.fn(async (args: unknown) =>
          callThrough(stub.sysConfig.upsert, args),
        ),
      },
      adminOperationLog: {
        create: vi.fn(async (args: unknown) =>
          callThrough(stub.adminOperationLog.create, args),
        ),
      },
    },
  };
  stub.$transaction.mockImplementation(
    async (fn: (tx: unknown) => Promise<unknown>) => fn(stub.tx),
  );
  return stub as unknown as PrismaStub;
}

function makeService(over: { coinPerYuan?: number } = {}) {
  const prisma = makePrisma();
  const sysConfig = {
    get: vi.fn(async (key: string) =>
      key === 'coin_per_yuan' ? (over.coinPerYuan ?? 10) : true,
    ),
    invalidate: vi.fn(async () => undefined),
  };
  const service = new AdminSystemService(
    prisma as unknown as PrismaService,
    sysConfig as unknown as SysConfigService,
  );
  return { service, prisma, sysConfig };
}

function admin(id: number, role: AdminRole): CurrentAdminEntity {
  return { id, role } as CurrentAdminEntity;
}

const superAdmin = admin(1, AdminRole.SUPER_ADMIN);
const normalAdmin = admin(2, AdminRole.ADMIN);
const creatorA = admin(101, AdminRole.CREATOR);
const creatorB = admin(202, AdminRole.CREATOR);

function logQuery(
  over: Partial<ListOperationLogsDto> = {},
): ListOperationLogsDto {
  return {
    page: 1,
    pageSize: 20,
    skip: 0,
    take: 20,
    ...over,
  } as ListOperationLogsDto;
}

function trendQuery(over: Partial<StatsTrendDto> = {}): StatsTrendDto {
  return { ...over };
}

function topQuery(over: Partial<StatsTopDto> = {}): StatsTopDto {
  return { ...over };
}

/** `Prisma.sql` 产物的 SQL 文本（不同版本字段名不同，两个都试） */
function sqlText(sql: unknown): string {
  const s = sql as { sql?: string; text?: string } | undefined;
  return s?.sql ?? s?.text ?? '';
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(FIXED_NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

// ══════════════════════════ 配置取值归一化 ══════════════════════════

describe('normalizeConfigInput', () => {
  it('bool：真正的布尔、`1`/`0`、大小写都能归一', () => {
    expect(normalizeConfigInput('bool', true)).toBe('true');
    expect(normalizeConfigInput('bool', false)).toBe('false');
    expect(normalizeConfigInput('bool', 1)).toBe('true');
    expect(normalizeConfigInput('bool', '0')).toBe('false');
    expect(normalizeConfigInput('bool', ' TRUE ')).toBe('true');
  });

  it('bool：非法值原样返回，交给 validateConfigValue 统一报错', () => {
    expect(normalizeConfigInput('bool', 'yes')).toBe('yes');
  });

  it('int：数字与数字串都归一成字符串，两端空白容忍', () => {
    expect(normalizeConfigInput('int', 8)).toBe('8');
    expect(normalizeConfigInput('int', ' 12 ')).toBe('12');
    // 小数原样返回 → 校验层按「必须是整数」拒绝
    expect(normalizeConfigInput('int', 1.5)).toBe('1.5');
  });
});

// ══════════════════════════ 系统配置 ══════════════════════════

describe('AdminSystemService · 系统配置', () => {
  it('列表：库里有行 → DB；缺 key → DEFAULT；未登记行 → UNMANAGED', async () => {
    const { service, prisma } = makeService();
    prisma.sysConfig.findMany.mockResolvedValue([
      {
        key: 'default_free_episode_count',
        value: '5',
        description: null,
        updatedAt: FIXED_NOW,
      },
      {
        key: 'register_enabled',
        value: 'false',
        description: '库里改过的说明',
        updatedAt: FIXED_NOW,
      },
      {
        key: 'legacy_orphan_key',
        value: 'x',
        description: null,
        updatedAt: FIXED_NOW,
      },
    ]);

    const items = await service.listConfigs();
    const byKey = new Map(items.map((item) => [item.key, item]));

    // 库里是字符串 '5'，返回必须是数字 5（转型在这一层完成）
    expect(byKey.get('default_free_episode_count')).toMatchObject({
      value: 5,
      rawValue: '5',
      source: 'DB',
      type: 'int',
    });
    expect(byKey.get('register_enabled')).toMatchObject({
      value: false,
      description: '库里改过的说明',
      source: 'DB',
    });
    // 库里缺 key → 按 schema 默认值生效，运营能看到「当前生效的是几」
    expect(byKey.get('comment_max_length')).toMatchObject({
      value: 1000,
      rawValue: null,
      source: 'DEFAULT',
    });
    // schema 之外的行：列出来让漂移可见，但类型是 unknown（PUT 会 21502）
    expect(byKey.get('legacy_orphan_key')).toMatchObject({
      source: 'UNMANAGED',
      type: 'unknown',
      value: 'x',
    });
    expect(items).toHaveLength(Object.keys(CONFIG_SCHEMA).length + 1);
  });

  it('改配置：校验 → 落库 → **清缓存** → 写含 before/after 的审计', async () => {
    const { service, prisma, sysConfig } = makeService();
    prisma.sysConfig.findUnique.mockResolvedValue({ value: '2' });

    const res = await service.updateConfig(
      superAdmin,
      'default_free_episode_count',
      { value: 5 },
      '1.2.3.4',
    );

    expect(res).toEqual({
      key: 'default_free_episode_count',
      value: 5,
      previousValue: 2,
      changed: true,
      updatedAt: FIXED_NOW,
    });
    expect(prisma.sysConfig.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { key: 'default_free_episode_count' },
        update: { value: '5' },
      }),
    );
    // 不清缓存 = 「改了但没生效」（契约 5.2）
    expect(sysConfig.invalidate).toHaveBeenCalledTimes(1);

    const log = prisma.adminOperationLog.create.mock.calls[0][0] as {
      data: {
        action: string;
        adminUserId: number;
        ip: string;
        detail: unknown;
      };
    };
    expect(log.data.action).toBe('UPDATE_CONFIG');
    expect(log.data.adminUserId).toBe(1);
    expect(log.data.ip).toBe('1.2.3.4');
    // 拦截器做不到 before/after（只有请求体），所以这条日志必须由 Service 写
    expect(log.data.detail).toEqual({
      key: 'default_free_episode_count',
      before: '2',
      after: '5',
      changed: true,
    });

    // ⚠️ 「变更前」必须在**事务内**读、且在写之前 —— 事务外读会在并发下
    //    记出一段没发生过的转移（before=X → after=Y，而库里是 Z→Y）
    expect(prisma.tx.sysConfig.findUnique).toHaveBeenCalledTimes(1);
    expect(
      prisma.tx.sysConfig.findUnique.mock.invocationCallOrder[0],
    ).toBeLessThan(prisma.tx.sysConfig.upsert.mock.invocationCallOrder[0]);
  });

  it('布尔项收**真正的布尔**（前端复选框提交的就是 true）', async () => {
    const { service, prisma } = makeService();
    const res = await service.updateConfig(
      superAdmin,
      'register_enabled',
      { value: true },
      null,
    );
    expect(prisma.sysConfig.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: { value: 'true' } }),
    );
    expect(res.value).toBe(true);
  });

  it('越界取值 → 21501，且不落库、不清缓存', async () => {
    const { service, prisma, sysConfig } = makeService();
    await expect(
      service.updateConfig(
        superAdmin,
        'default_free_episode_count',
        { value: 999 },
        null,
      ),
    ).rejects.toMatchObject({ code: 21501 });
    expect(prisma.sysConfig.upsert).not.toHaveBeenCalled();
    // 校验不过就不该开事务（省一次往返，也避免「打开事务只为报错」）
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(sysConfig.invalidate).not.toHaveBeenCalled();
  });

  it('未登记的 key → 21502（包括库里有行但 schema 里没有的遗留项）', async () => {
    const { service, prisma } = makeService();
    await expect(
      service.updateConfig(
        superAdmin,
        'legacy_orphan_key',
        { value: 'x' },
        null,
      ),
    ).rejects.toMatchObject({ code: 21502 });
    // 连库都不查：这是「这个开关不存在」，不是「值不对」
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.sysConfig.findUnique).not.toHaveBeenCalled();
  });

  it('值没变也写一条审计（changed=false），凭证不能有「点了却没记录」的缝', async () => {
    const { service, prisma } = makeService();
    prisma.sysConfig.findUnique.mockResolvedValue({ value: '5' });

    const res = await service.updateConfig(
      superAdmin,
      'default_free_episode_count',
      { value: 5 },
      null,
    );

    expect(res.changed).toBe(false);
    const log = prisma.adminOperationLog.create.mock.calls[0][0] as {
      data: { detail: { changed: boolean } };
    };
    expect(log.data.detail.changed).toBe(false);
  });
});

// ══════════════════════════ 操作日志 ══════════════════════════

describe('AdminSystemService · 操作日志', () => {
  it('筛选条件逐项拼进 where，排序稳定（createdAt DESC, id DESC）', async () => {
    const { service, prisma } = makeService();
    prisma.adminOperationLog.findMany.mockResolvedValue([
      {
        id: 9,
        adminUserId: 3,
        action: 'UPDATE_CONFIG',
        targetType: 'sys_config',
        targetId: null,
        detail: { key: 'coin_per_yuan' },
        ip: '10.0.0.9',
        createdAt: FIXED_NOW,
        adminUser: { username: 'ops', nickname: '运营小王' },
      },
    ]);
    prisma.adminOperationLog.count.mockResolvedValue(137);

    const res = await service.listLogs(
      logQuery({
        adminUserId: 3,
        action: 'UPDATE_CONFIG',
        targetType: 'sys_config',
        targetId: 9,
        startDate: new Date('2026-10-01T00:00:00.000Z'),
        endDate: new Date('2026-10-02T00:00:00.000Z'),
      }),
    );

    const args = prisma.adminOperationLog.findMany.mock.calls[0][0] as {
      where: { createdAt: { gte: Date; lte: Date } };
      orderBy: unknown;
    };
    expect(args.where).toMatchObject({
      adminUserId: 3,
      action: 'UPDATE_CONFIG',
      targetType: 'sys_config',
      targetId: 9,
    });
    // `dateRange` 的既有语义：endDate 落在 UTC 零点 → 含当天全天
    expect(args.where.createdAt.gte.toISOString()).toBe(
      '2026-10-01T00:00:00.000Z',
    );
    expect(args.where.createdAt.lte.toISOString()).toBe(
      '2026-10-02T23:59:59.999Z',
    );
    expect(args.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
    expect(res).toMatchObject({ total: 137, page: 1, pageSize: 20 });
    expect(res.list[0]).toMatchObject({
      adminUsername: 'ops',
      adminNickname: '运营小王',
      ip: '10.0.0.9',
      detail: { key: 'coin_per_yuan' },
    });
  });

  it('不带筛选时 where 为空对象（不产生 `undefined` 条件）', async () => {
    const { service, prisma } = makeService();
    await service.listLogs(logQuery());
    expect(prisma.adminOperationLog.findMany.mock.calls[0][0]).toMatchObject({
      where: {},
    });
  });
});

// ══════════════════════════ 概览：三角色范围 ══════════════════════════

/** 把三张表的 `count` 按 `where` 分派，模拟真实库 */
function stubCounts(prisma: PrismaStub): void {
  prisma.user.count.mockImplementation(
    async (args: { where?: Record<string, unknown> }) => {
      if (args?.where?.vipExpireAt) return 480;
      if (args?.where?.createdAt) return 320;
      return 12000;
    },
  );
  prisma.drama.count.mockImplementation(
    async (args: { where?: Record<string, unknown> }) => {
      if (args?.where?.auditStatus === 'PENDING') return 7;
      if (args?.where?.creatorId) return 3;
      return 156;
    },
  );
  prisma.dramaEpisode.count.mockImplementation(
    async (args: { where?: Record<string, unknown> }) =>
      args?.where?.auditStatus === 'PENDING' ? 12 : 15600,
  );
  prisma.drama.aggregate.mockImplementation(
    async (args: { _sum?: Record<string, unknown> }) => {
      if (args?._sum?.favoriteCount) {
        return { _sum: { favoriteCount: 88 }, _max: {} };
      }
      return { _sum: { playCount: 890_000 }, _max: {} };
    },
  );
  prisma.dramaEpisode.aggregate.mockResolvedValue({
    _sum: { likeCount: 42 },
    _max: {},
  });
  prisma.vipOrder.aggregate.mockResolvedValue({
    _sum: { amountCents: 4_800_000 },
  });
  prisma.coinOrder.aggregate.mockResolvedValue({
    _sum: { amountCents: 2_400_000 },
  });
  prisma.coinLedger.aggregate.mockResolvedValue({ _sum: { change: -32_000 } });
  prisma.episodeUnlock.count.mockResolvedValue(4_000);
  prisma.comment.count.mockResolvedValue(8_900);
  prisma.dramaAuditLog.count.mockResolvedValue(15);
  prisma.report.count.mockResolvedValue(3);
  prisma.playHistory.findMany.mockResolvedValue([{ userId: 1 }, { userId: 2 }]);
  prisma.vipOrder.findMany.mockResolvedValue([{ userId: 1 }, { userId: 2 }]);
  prisma.coinOrder.findMany.mockResolvedValue([{ userId: 2 }, { userId: 3 }]);
}

describe('AdminSystemService · 概览', () => {
  it('超管：全站数字，口径按 5.6 的表格（会员数用 gt now、消耗取反、付费率跨两表去重）', async () => {
    const { service, prisma } = makeService();
    stubCounts(prisma);

    const res = await service.getOverview(superAdmin);

    expect(res.scope).toBe('GLOBAL');
    expect(res).toMatchObject({
      userTotal: 12_000,
      userToday: 320,
      dramaOnline: 156,
      episodeTotal: 15_600,
      playToday: 2,
      playTotal: 890_000,
      vipCount: 480,
      vipRevenueCents: 4_800_000,
      coinRevenueCents: 2_400_000,
      coinConsumed: 32_000,
      unlockTotal: 4_000,
      commentTotal: 8_900,
      pendingDramaAudit: 7,
      pendingEpisodeAudit: 12,
      auditToday: 15,
      pendingReports: 3,
      // 3 个付费用户（1/2/3，其中 2 两张表都有）/ 12000
      payRate: 0.0003,
    });
    // 创作者专属字段对超管无意义 → null（不是 0）
    expect(res.myDramaCount).toBeNull();

    // ⚠️ 会员数必须是 `vip_expire_at > NOW()`，不是 `IS NOT NULL`
    const vipCountCall = prisma.user.count.mock.calls.find(
      (call) =>
        (call[0] as { where?: Record<string, unknown> })?.where?.vipExpireAt,
    );
    if (!vipCountCall) {
      throw new Error('没有按 `vip_expire_at > NOW()` 查过会员数');
    }
    const vipWhere = (
      vipCountCall[0] as { where: { vipExpireAt: { gt: Date } } }
    ).where;
    expect(vipWhere.vipExpireAt.gt.getTime()).toBe(FIXED_NOW.getTime());
  });

  it('ADMIN：内容 + 审核维度齐全，用户与财务字段全是 null，且**财务表根本没查**', async () => {
    const { service, prisma } = makeService();
    stubCounts(prisma);

    const res = await service.getOverview(normalAdmin);

    expect(res.scope).toBe('AUDIT');
    expect(res).toMatchObject({
      dramaOnline: 156,
      episodeTotal: 15_600,
      playTotal: 890_000,
      commentTotal: 8_900,
      pendingDramaAudit: 7,
      pendingEpisodeAudit: 12,
      auditToday: 15,
      pendingReports: 3,
    });
    // `null` = 「无权看」，不是 0（返回 0 会被读成「收入是 0」）
    expect(res.userTotal).toBeNull();
    expect(res.vipCount).toBeNull();
    expect(res.vipRevenueCents).toBeNull();
    expect(res.coinRevenueCents).toBeNull();
    expect(res.payRate).toBeNull();
    expect(res.myDramaCount).toBeNull();

    // 关键：不是「查了再抹掉」，而是**查询就没有发生**
    expect(prisma.user.count).not.toHaveBeenCalled();
    expect(prisma.vipOrder.aggregate).not.toHaveBeenCalled();
    expect(prisma.coinOrder.aggregate).not.toHaveBeenCalled();
    expect(prisma.coinLedger.aggregate).not.toHaveBeenCalled();
    expect(prisma.episodeUnlock.count).not.toHaveBeenCalled();
  });

  it('CREATOR：只查自己名下作品，且没有任何收入字段', async () => {
    const { service, prisma } = makeService();
    stubCounts(prisma);

    const res = await service.getOverview(creatorA);

    expect(res.scope).toBe('OWN');
    expect(res).toMatchObject({
      myDramaCount: 3,
      myFavoriteTotal: 88,
      myLikeTotal: 42,
      playTotal: 890_000,
      playToday: 2,
    });
    expect(res.userTotal).toBeNull();
    expect(res.vipRevenueCents).toBeNull();
    expect(res.coinRevenueCents).toBeNull();
    expect(res.unlockTotal).toBeNull();

    // 归属隔离合并进 where，不是查出来再过滤
    const dramaCountWhere = prisma.drama.count.mock.calls[0][0] as {
      where: { creatorId: number };
    };
    expect(dramaCountWhere.where.creatorId).toBe(101);
    const aggregateWheres = prisma.drama.aggregate.mock.calls.map(
      (call) => (call[0] as { where: { creatorId: number } }).where.creatorId,
    );
    expect(aggregateWheres).toEqual([101, 101]);
    expect(
      (
        prisma.dramaEpisode.aggregate.mock.calls[0][0] as {
          where: { drama: { creatorId: number } };
        }
      ).where.drama.creatorId,
    ).toBe(101);
    expect(
      (
        prisma.playHistory.findMany.mock.calls[0][0] as {
          where: { drama: { creatorId: number } };
        }
      ).where.drama.creatorId,
    ).toBe(101);

    expect(prisma.vipOrder.aggregate).not.toHaveBeenCalled();
    expect(prisma.coinOrder.aggregate).not.toHaveBeenCalled();
    expect(prisma.user.count).not.toHaveBeenCalled();
  });
});

describe('AdminSystemService · 看板缓存（key 必须含角色 + adminId）', () => {
  it('同一人同角色 60 秒内只查一次', async () => {
    const { service, prisma } = makeService();
    stubCounts(prisma);

    await service.getOverview(superAdmin);
    const callsAfterFirst = prisma.user.count.mock.calls.length;
    await service.getOverview(superAdmin);

    expect(prisma.user.count.mock.calls.length).toBe(callsAfterFirst);
  });

  it('超过 60 秒后过期，重新查库', async () => {
    const { service, prisma } = makeService();
    stubCounts(prisma);

    await service.getOverview(superAdmin);
    const callsAfterFirst = prisma.user.count.mock.calls.length;
    vi.setSystemTime(new Date(FIXED_NOW.getTime() + 61_000));
    await service.getOverview(superAdmin);

    expect(prisma.user.count.mock.calls.length).toBeGreaterThan(
      callsAfterFirst,
    );
  });

  it('⚠️ 创作者 A 的数据不会串到创作者 B（并发请求验证）', async () => {
    const { service, prisma } = makeService();
    stubCounts(prisma);
    prisma.drama.count.mockImplementation(
      async (args: { where?: Record<string, unknown> }) =>
        args?.where?.creatorId === 101 ? 3 : 5,
    );

    const [resA, resB] = await Promise.all([
      service.getOverview(creatorA),
      service.getOverview(creatorB),
    ]);

    expect(resA.myDramaCount).toBe(3);
    expect(resB.myDramaCount).toBe(5);
    const creatorIds = prisma.drama.count.mock.calls.map(
      (call) => (call[0] as { where: { creatorId: number } }).where.creatorId,
    );
    expect(creatorIds).toContain(101);
    expect(creatorIds).toContain(202);
  });

  it('⚠️ 超管缓存的全站数据不会被 ADMIN 命中', async () => {
    const { service, prisma } = makeService();
    stubCounts(prisma);

    const global = await service.getOverview(superAdmin);
    const audit = await service.getOverview(normalAdmin);

    expect(global.scope).toBe('GLOBAL');
    expect(global.userTotal).toBe(12_000);
    expect(audit.scope).toBe('AUDIT');
    expect(audit.userTotal).toBeNull();
  });
});

// ══════════════════════════ 趋势 ══════════════════════════

describe('AdminSystemService · 趋势', () => {
  it('按上海日分桶，**缺失日期补 0**、BigInt 值转 number', async () => {
    const { service, prisma } = makeService();
    prisma.$queryRaw.mockResolvedValue([
      { d: '2026-10-12', v: 7n },
      { d: '2026-10-13', v: 3 },
    ]);

    const res = await service.getTrend(
      superAdmin,
      trendQuery({ metric: TrendMetric.PLAY, days: 3 }),
    );

    expect(res).toEqual([
      { date: '2026-10-11', value: 0 },
      { date: '2026-10-12', value: 7 },
      { date: '2026-10-13', value: 3 },
    ]);
  });

  it('metric / days 缺省 = play / 30 天（空串被 DTO 压成 undefined 的兜底）', async () => {
    const { service } = makeService();
    const res = await service.getTrend(superAdmin, trendQuery());
    expect(res).toHaveLength(30);
    expect(res[29]).toEqual({ date: '2026-10-13', value: 0 });
  });

  it('播放趋势的 SQL 按 +8 小时切日，并排除认不出的日期键', async () => {
    const { service, prisma } = makeService();
    prisma.$queryRaw.mockResolvedValue([
      { d: '2026-10-13', v: 1 },
      { d: 'garbage', v: 99 },
    ]);

    const res = await service.getTrend(
      superAdmin,
      trendQuery({ metric: TrendMetric.PLAY, days: 1 }),
    );

    expect(res).toEqual([{ date: '2026-10-13', value: 1 }]);
    const text = sqlText(prisma.$queryRaw.mock.calls[0][0]);
    expect(text).toContain('INTERVAL 8 HOUR');
    expect(text).toContain('COUNT(DISTINCT');
  });

  it('CREATOR 的播放趋势带 creatorId 归属过滤；ADMIN 不带', async () => {
    const { service, prisma } = makeService();
    await service.getTrend(
      creatorA,
      trendQuery({ metric: TrendMetric.PLAY, days: 2 }),
    );
    const creatorText = sqlText(prisma.$queryRaw.mock.calls[0][0]);
    expect(creatorText).toContain('creator_id');

    const fresh = makeService();
    await fresh.service.getTrend(
      normalAdmin,
      trendQuery({ metric: TrendMetric.PLAY, days: 2 }),
    );
    expect(sqlText(fresh.prisma.$queryRaw.mock.calls[0][0])).not.toContain(
      'creator_id',
    );
  });

  it('收入趋势 = VIP 单 + 金币单**按日合并**（口径按 paid_at）', async () => {
    const { service, prisma } = makeService();
    prisma.$queryRaw
      .mockResolvedValueOnce([{ d: '2026-10-13', v: '100' }])
      .mockResolvedValueOnce([{ d: '2026-10-13', v: '50' }]);

    const res = await service.getTrend(
      superAdmin,
      trendQuery({ metric: TrendMetric.REVENUE, days: 1 }),
    );

    expect(res).toEqual([{ date: '2026-10-13', value: 150 }]);
    expect(sqlText(prisma.$queryRaw.mock.calls[0][0])).toContain('vip_order');
    expect(sqlText(prisma.$queryRaw.mock.calls[1][0])).toContain('coin_order');
  });

  it('CREATOR 看收入 / 用户趋势 → 20102，且不发任何查询', async () => {
    const { service, prisma } = makeService();
    await expect(
      service.getTrend(creatorA, trendQuery({ metric: TrendMetric.REVENUE })),
    ).rejects.toMatchObject({ code: 20102 });
    await expect(
      service.getTrend(creatorA, trendQuery({ metric: TrendMetric.USER })),
    ).rejects.toMatchObject({ code: 20102 });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('ADMIN 看用户 / 收入 / 解锁趋势 → 20102（审核维度不含财务）', async () => {
    const { service } = makeService();
    await expect(
      service.getTrend(normalAdmin, trendQuery({ metric: TrendMetric.USER })),
    ).rejects.toMatchObject({ code: 20102 });
    await expect(
      service.getTrend(
        normalAdmin,
        trendQuery({ metric: TrendMetric.REVENUE }),
      ),
    ).rejects.toMatchObject({ code: 20102 });
    await expect(
      service.getTrend(normalAdmin, trendQuery({ metric: TrendMetric.UNLOCK })),
    ).rejects.toMatchObject({ code: 20102 });
  });
});

// ══════════════════════════ Top 榜 ══════════════════════════

describe('AdminSystemService · Top 榜', () => {
  it('播放榜：按 playCount 降序、limit 生效、排名从 1 开始', async () => {
    const { service, prisma } = makeService();
    prisma.drama.findMany.mockResolvedValue([
      {
        id: 11,
        title: '剧一',
        cover: 'c1',
        creatorId: 101,
        playCount: 900,
        favoriteCount: 1,
        creator: { nickname: '我' },
      },
    ]);

    const res = await service.getTop(
      creatorA,
      topQuery({ metric: TopMetric.PLAY, limit: 5 }),
    );

    expect(res).toMatchObject({ metric: 'play', limit: 5, unit: 'count' });
    expect(res.list[0]).toMatchObject({
      rank: 1,
      dramaId: 11,
      creatorNickname: '我',
      value: 900,
    });
    // 创作者只看自己名下剧；排序稳定（同分按 id 升序）
    expect(prisma.drama.findMany.mock.calls[0][0]).toMatchObject({
      where: { creatorId: 101 },
      take: 5,
      orderBy: [{ playCount: 'desc' }, { id: 'asc' }],
    });
  });

  it('CREATOR / ADMIN 请求收入榜 → 20102（收入仅全站视角）', async () => {
    const { service, prisma } = makeService();
    await expect(
      service.getTop(creatorA, topQuery({ metric: TopMetric.REVENUE })),
    ).rejects.toMatchObject({ code: 20102 });
    await expect(
      service.getTop(normalAdmin, topQuery({ metric: TopMetric.REVENUE })),
    ).rejects.toMatchObject({ code: 20102 });
    expect(prisma.episodeUnlock.groupBy).not.toHaveBeenCalled();
  });

  it('收入榜：按剧汇总金币 → 折成分（coin_per_yuan=10），金额相同按 dramaId 升序', async () => {
    const { service, prisma } = makeService();
    prisma.episodeUnlock.groupBy.mockResolvedValue([
      { dramaId: 1, _sum: { coinCost: 100 } },
      { dramaId: 2, _sum: { coinCost: 300 } },
    ]);
    prisma.drama.findMany.mockResolvedValue([
      {
        id: 1,
        title: '一',
        cover: 'c1',
        creatorId: 9,
        creator: { nickname: '甲' },
      },
      {
        id: 2,
        title: '二',
        cover: 'c2',
        creatorId: 8,
        creator: { nickname: '乙' },
      },
    ]);

    const res = await service.getTop(
      superAdmin,
      topQuery({ metric: TopMetric.REVENUE, limit: 10 }),
    );

    expect(res.unit).toBe('cent');
    expect(res.list.map((row) => row.dramaId)).toEqual([2, 1]);
    // 300 金币 ÷ 10 金币/元 = 30 元 = 3000 分
    expect(res.list[0].value).toBe(3_000);
    expect(res.list[1].value).toBe(1_000);
  });

  it('榜单 limit 缺省 10；剧取不到时如实跳过（不编空标题）', async () => {
    const { service, prisma } = makeService();
    prisma.episodeUnlock.groupBy.mockResolvedValue([
      { dramaId: 1, _sum: { coinCost: 10 } },
      { dramaId: 999, _sum: { coinCost: 5 } },
    ]);
    prisma.drama.findMany.mockResolvedValue([]);

    const res = await service.getTop(
      superAdmin,
      topQuery({ metric: TopMetric.REVENUE }),
    );

    expect(res.limit).toBe(10);
    expect(res.list).toEqual([]);
  });
});

// ══════════════════════════ 重算计数 ══════════════════════════

describe('AdminSystemService · 重算冗余计数', () => {
  function stubMaxIds(
    prisma: PrismaStub,
    ids: { drama: number; episode: number; comment: number },
  ): void {
    prisma.drama.aggregate.mockResolvedValue({
      _sum: {},
      _max: { id: ids.drama },
    });
    prisma.dramaEpisode.aggregate.mockResolvedValue({
      _sum: {},
      _max: { id: ids.episode },
    });
    prisma.comment.aggregate.mockResolvedValue({
      _sum: {},
      _max: { id: ids.comment },
    });
  }

  it('scope=all：三张表都跑，按主键区间分批（2500 行 → 3 批），修几条就返回几条', async () => {
    const { service, prisma } = makeService();
    stubMaxIds(prisma, { drama: 2_500, episode: 10, comment: 0 });
    prisma.$executeRaw.mockResolvedValue(1);

    const res = await service.rebuildCounts(
      superAdmin,
      { scope: RebuildScope.ALL },
      '10.0.0.1',
    );

    expect(res).toMatchObject({
      scope: 'all',
      dramaFixed: 3,
      episodeFixed: 1,
      commentFixed: 0,
    });
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(4);
    expect(typeof res.elapsedMs).toBe('number');
  });

  it('scope=episode 只动 drama_episode，其它两张表一行都不查', async () => {
    const { service, prisma } = makeService();
    stubMaxIds(prisma, { drama: 2_500, episode: 10, comment: 10 });
    prisma.$executeRaw.mockResolvedValue(2);

    const res = await service.rebuildCounts(
      superAdmin,
      { scope: RebuildScope.EPISODE },
      null,
    );

    expect(res).toMatchObject({
      dramaFixed: 0,
      episodeFixed: 2,
      commentFixed: 0,
    });
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    expect(sqlText(prisma.$executeRaw.mock.calls[0][0])).toContain(
      'UPDATE drama_episode',
    );
  });

  it('scope 缺省 = all（DTO 空值兜底）', async () => {
    const { service, prisma } = makeService();
    stubMaxIds(prisma, { drama: 0, episode: 0, comment: 0 });
    const res = await service.rebuildCounts(superAdmin, {}, null);
    expect(res.scope).toBe('all');
  });

  it('每条 SQL：只写有差异的行、按主键区间分批、**不碰 updated_at**、不用 LIMIT', async () => {
    const { service, prisma } = makeService();
    stubMaxIds(prisma, { drama: 10, episode: 10, comment: 10 });
    await service.rebuildCounts(superAdmin, { scope: RebuildScope.ALL }, null);

    const texts = prisma.$executeRaw.mock.calls.map((call) => sqlText(call[0]));
    expect(texts).toHaveLength(3);
    for (const text of texts) {
      // 只更新真正不一致的行 → 返回值直接就是「修了几条」，且避免全表写
      expect(text).toContain('<>');
      // 按 id 区间分批：MySQL 的多表 UPDATE ... JOIN 不支持 ORDER BY / LIMIT
      expect(text).toMatch(/id > \?/);
      expect(text).not.toMatch(/LIMIT/i);
      // 对账不是业务变更：刷 updated_at 会让「按更新时间排序」的出口看错
      expect(text).not.toContain('updated_at');
    }
    // 评论计数只算**可见（NORMAL）**评论（与 c06 的维护口径一致）
    expect(texts[0]).toContain('favorite_count');
    expect(texts[0]).toContain("'NORMAL'");
    expect(texts[1]).toContain('like_count');
    expect(texts[2]).toContain('comment_like');
  });

  it('写一条 REBUILD_COUNTS 审计（含 ip 与统计结果）', async () => {
    const { service, prisma } = makeService();
    stubMaxIds(prisma, { drama: 10, episode: 0, comment: 0 });
    prisma.$executeRaw.mockResolvedValue(1);

    await service.rebuildCounts(
      superAdmin,
      { scope: RebuildScope.DRAMA },
      '1.1.1.1',
    );

    const log = prisma.adminOperationLog.create.mock.calls[0][0] as {
      data: { action: string; targetType: string; ip: string; detail: unknown };
    };
    expect(log.data).toMatchObject({
      action: 'REBUILD_COUNTS',
      targetType: 'stats',
      ip: '1.1.1.1',
    });
    expect(log.data.detail).toMatchObject({ scope: 'drama', dramaFixed: 1 });
  });
});

// ══════════════════════ 资金可见性 ⇔ 权限串（跨模块一致性） ══════════════════════

/**
 * 「谁能看钱」这件事在项目里有**四个**落点：`permissions.ts` 的
 * `STATS_REVENUE`（语义源）、`b06 /trade/stats` 的方法级 `@RequireRole`、
 * `b09 /income/*` 的类级 `@RequireRole`、`b08` 看板的资金字段。
 *
 * 前三处靠各自的控制器单测钉住；**这一组用例把「权限串」与「b08 看板」
 * 焊在一起** —— 谁想把 `stats:revenue` 加给 ADMIN（或反过来放开看板），
 * 只要漏改另一处，这里立刻红，而不是等运营发现两个页面的数字范围不一致。
 *
 * 2026-10-13 的裁定是「ADMIN 不看资金聚合」：资金 = 仅超管。
 */
describe('AdminSystemService · 资金可见性 ⇔ stats:revenue', () => {
  const ALL_ROLES = [AdminRole.SUPER_ADMIN, AdminRole.ADMIN, AdminRole.CREATOR];

  it('overview 的资金字段可见性 = 拥有 `stats:revenue`；且只有它对应 `scope: GLOBAL`', async () => {
    for (const role of ALL_ROLES) {
      const { service, prisma } = makeService();
      stubCounts(prisma);

      const res = await service.getOverview(admin(7, role));
      const seesMoney = res.vipRevenueCents !== null;
      const allowed = roleHasPermission(role, PERM.STATS_REVENUE);

      expect(seesMoney, `${role} 的资金可见性与 stats:revenue 不一致`).toBe(
        allowed,
      );
      // `GLOBAL` 是「全站」这一档，也是唯一带资金的档
      expect(res.scope === 'GLOBAL').toBe(allowed);
    }
  });

  it('收入趋势 / 收入榜的可读性 = 拥有 `stats:revenue`', async () => {
    for (const role of ALL_ROLES) {
      const allowed = roleHasPermission(role, PERM.STATS_REVENUE);

      const { service } = makeService();
      const trendOk = await service
        .getTrend(admin(7, role), trendQuery({ metric: TrendMetric.REVENUE }))
        .then(() => true)
        .catch(() => false);
      expect(trendOk, `${role} 的收入趋势可读性`).toBe(allowed);

      const { service: service2 } = makeService();
      const topOk = await service2
        .getTop(admin(7, role), topQuery({ metric: TopMetric.REVENUE }))
        .then(() => true)
        .catch(() => false);
      expect(topOk, `${role} 的收入榜可读性`).toBe(allowed);
    }
  });
});
