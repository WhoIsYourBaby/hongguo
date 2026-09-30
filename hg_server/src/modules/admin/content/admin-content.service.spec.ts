import { describe, expect, it, vi } from 'vitest';

import { AdminContentService } from './admin-content.service.js';
import { DramaStatusService, type Tx } from './drama-status.service.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import { EC } from '../../../common/constants/error-code.js';
import { AdminRole } from '../../../generated/prisma/enums.js';
import type {
  AuditStatus,
  ShelfStatus,
} from '../../../generated/prisma/enums.js';

/**
 * `AdminContentService` 单测。
 *
 * ⚠️ **这里测的东西端到端很难测到**：
 *
 * 1. **可编辑性矩阵的每组字段判据不同** —— 走 API 时统一返回 `20410`，
 *    分不出「内容字段被锁」还是「定价被锁」。而它们的判据是**不同的**
 *    （`auditStatus` vs `publishedAt`），混用会得出错误结论。
 * 2. **封面校验的两道**（前缀 + 存在性）—— 只做一道时另一类攻击才成立，
 *    而返回的是同一个 `20403`。
 * 3. **两条删除链的每一步** —— 链的顺序不可调换（5.12 明写），
 *    调换了只有某些组合才会错，端到端要构造很多状态。
 * 4. **`isFree` 同步** —— 它是 `epNo` 的函数，漏调不会报错，
 *    只会让 C 端「必须付费才能看第 1 集」。
 */

const CREATOR_ID = 42;
const OTHER_ID = 99;

const CREATOR = { id: CREATOR_ID, role: AdminRole.CREATOR } as never;
const SUPER = { id: 1, role: AdminRole.SUPER_ADMIN } as never;
const ADMIN = { id: 7, role: AdminRole.ADMIN } as never;

interface FakeDrama {
  id: number;
  creatorId: number;
  auditStatus: AuditStatus;
  shelfStatus: ShelfStatus;
  publishedAt: Date | null;
  freeEpisodeCount: number;
  cover: string;
  title: string;
}

interface FakeEpisode {
  id: number;
  dramaId: number;
  epNo: number;
  auditStatus: AuditStatus;
  approvedAt: Date | null;
  drama: { id: number; auditStatus: AuditStatus; freeEpisodeCount: number };
}

function dramaRow(over: Partial<FakeDrama> = {}): FakeDrama {
  return {
    id: 12,
    creatorId: CREATOR_ID,
    auditStatus: 'DRAFT',
    shelfStatus: 'OFFLINE',
    publishedAt: null,
    freeEpisodeCount: 2,
    cover: '',
    title: '逆袭人生',
    ...over,
  };
}

function episodeRow(over: Partial<FakeEpisode> = {}): FakeEpisode {
  return {
    id: 88,
    dramaId: 12,
    epNo: 1,
    auditStatus: 'DRAFT',
    approvedAt: null,
    drama: { id: 12, auditStatus: 'DRAFT', freeEpisodeCount: 2 },
    ...over,
  };
}

function makeService(opts: {
  drama?: FakeDrama | null;
  episode?: FakeEpisode | null;
  /** 用户数据计数；键是表名 */
  userData?: Partial<Record<string, number>>;
  headObject?: { size: number } | null;
  config?: Record<string, number>;
} = {}) {
  const drama = opts.drama === undefined ? dramaRow() : opts.drama;
  const episode = opts.episode === undefined ? episodeRow() : opts.episode;

  const dramaUpdate = vi.fn(async () => drama);
  const dramaDelete = vi.fn(async () => drama);
  const episodeUpdate = vi.fn(async () => ({
    ...(episode ?? episodeRow()),
    title: '新标题',
  }));
  const updateMany = vi.fn(async () => ({ count: 1 }));
  const episodeDelete = vi.fn(async () => episode);
  const create = vi.fn(async (args: { data: Record<string, unknown> }) => ({
    ...dramaRow(),
    ...args.data,
  }));
  const epCreate = vi.fn(async (args: { data: Record<string, unknown> }) => ({
    ...episodeRow(),
    ...args.data,
  }));

  const counter = (name: string) =>
    vi.fn(async () => opts.userData?.[name] ?? 0);

  const tx = {
    drama: {
      update: dramaUpdate,
      delete: dramaDelete,
      create: create,
      findUniqueOrThrow: vi.fn(async () => drama ?? dramaRow()),
    },
    category: { count: vi.fn(async () => 1) },
    tag: { count: vi.fn(async (a: { where: { id: { in: number[] } } }) =>
      a.where.id.in.length,
    ) },
    dramaEpisode: {
      update: episodeUpdate,
      updateMany,
      delete: episodeDelete,
      deleteMany: vi.fn(async () => ({ count: 0 })),
      create: epCreate,
      count: vi.fn(async () => 0),
      aggregate: vi.fn(async () => ({ _max: { epNo: 3 } })),
      findUniqueOrThrow: vi.fn(async () => episode ?? episodeRow()),
      findFirst: vi.fn(async () => ({ auditRemark: null })),
    },
    dramaTag: { deleteMany: vi.fn(), createMany: vi.fn() },
    dramaAuditLog: { deleteMany: vi.fn() },
    commentLike: { deleteMany: vi.fn() },
    comment: { deleteMany: vi.fn(), count: counter('comment') },
    userLike: { deleteMany: vi.fn(), count: counter('userLike') },
    episodeUnlock: { count: counter('episodeUnlock') },
    playHistory: { count: counter('playHistory') },
    userFavorite: { count: counter('userFavorite') },
  } as unknown as Tx;

  const prisma = {
    drama: {
      findFirst: vi.fn(async () => drama),
      findMany: vi.fn(async () => (drama ? [drama] : [])),
      count: vi.fn(async () => (drama ? 1 : 0)),
      create,
      update: dramaUpdate,
      delete: dramaDelete,
    },
    dramaEpisode: {
      findFirst: vi.fn(async () => episode),
      findMany: vi.fn(async () => (episode ? [episode] : [])),
      count: vi.fn(async () => (episode ? 1 : 0)),
      create: epCreate,
      update: episodeUpdate,
      updateMany,
      delete: episodeDelete,
      aggregate: vi.fn(async () => ({ _max: { epNo: 3 } })),
      findUniqueOrThrow: vi.fn(async () => episode ?? episodeRow()),
    },
    dramaTag: {
      findMany: vi.fn(async () => [{ tagId: 3 }]),
      deleteMany: vi.fn(),
      createMany: vi.fn(),
    },
    dramaAuditLog: { deleteMany: vi.fn() },
    commentLike: { deleteMany: vi.fn() },
    comment: { deleteMany: vi.fn(), count: counter('comment') },
    userLike: { deleteMany: vi.fn(), count: counter('userLike') },
    episodeUnlock: { count: counter('episodeUnlock') },
    playHistory: { count: counter('playHistory') },
    userFavorite: { count: counter('userFavorite') },
    category: { count: vi.fn(async () => 1) },
    tag: {
      count: vi.fn(async (a: { where: { id: { in: number[] } } }) =>
        a.where.id.in.length,
      ),
    },
    $transaction: vi.fn(async (fn: unknown) =>
      typeof fn === 'function' ? (fn as (t: Tx) => Promise<unknown>)(tx) : fn,
    ),
  };

  const sysConfig = {
    get: vi.fn(async (k: string) =>
      k === 'default_episode_price_coin'
        ? (opts.config?.['price'] ?? 8)
        : (opts.config?.['free'] ?? 2),
    ),
  };

  const cos = {
    headObject: vi.fn(async () =>
      opts.headObject === undefined ? { size: 1024 } : opts.headObject,
    ),
  };

  const service = new AdminContentService(
    prisma as never,
    sysConfig as never,
    cos as never,
    new DramaStatusService(),
  );

  return {
    service,
    prisma,
    tx,
    cos,
    dramaUpdate,
    episodeUpdate,
    updateMany,
    episodeDelete,
    epCreate,
  };
}

async function expectBiz(
  promise: Promise<unknown>,
  code: number,
): Promise<BizException> {
  const e = await promise.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e, '期望抛 BizException，实际成功返回了').toBeInstanceOf(BizException);
  expect((e as BizException).code).toBe(code);
  return e as BizException;
}

// ══════════════════════════ 可编辑性矩阵 ══════════════════════════

describe('可编辑性矩阵（5.1）', () => {
  describe('内容字段：判据是 auditStatus ∈ {DRAFT, REJECTED}', () => {
    it.each(['DRAFT', 'REJECTED'] as const)('%s → 可改', async (status) => {
      const { service } = makeService({ drama: dramaRow({ auditStatus: status }) });
      await expect(
        service.updateDrama(CREATOR, 12, { title: '新标题' }),
      ).resolves.toBeDefined();
    });

    it.each(['PENDING', 'APPROVED'] as const)('%s → 20410', async (status) => {
      const { service } = makeService({ drama: dramaRow({ auditStatus: status }) });
      await expectBiz(
        service.updateDrama(CREATOR, 12, { title: '新标题' }),
        EC.DRAMA_STATE_FORBIDS_OPERATION,
      );
    });

    it('⚠️ `APPROVED + OFFLINE`（下架中）也拒绝 —— 要先撤回', async () => {
      const { service } = makeService({
        drama: dramaRow({ auditStatus: 'APPROVED', shelfStatus: 'OFFLINE' }),
      });
      await expectBiz(
        service.updateDrama(CREATOR, 12, { title: '新标题' }),
        EC.DRAMA_STATE_FORBIDS_OPERATION,
      );
    });

    it.each(['title', 'description', 'categoryId', 'tagIds', 'cover'] as const)(
      '字段 %s 也走同一条判据',
      async (field) => {
        const { service } = makeService({
          drama: dramaRow({ auditStatus: 'PENDING' }),
        });
        const dto =
          field === 'tagIds'
            ? { tagIds: [1] }
            : field === 'categoryId'
              ? { categoryId: 1 }
              : { [field]: 'x' };
        await expectBiz(
          service.updateDrama(CREATOR, 12, dto),
          EC.DRAMA_STATE_FORBIDS_OPERATION,
        );
      },
    );
  });

  describe('⚠️ C1：`PENDING` 时钱字段也必须锁（硬规则 1「全字段锁定」）', () => {
    /**
     * ⚠️ **这是分组假设本身出错过的那一格。**
     *
     * 早期实现把「内容组」与「钱组」当成互斥的两条判据：
     * 内容组看 `auditStatus`、钱组看 `publishedAt`。于是
     * **`PENDING` 且从未上线过**的剧（`publishedAt` 为 null）钱组完全不受锁 ——
     * 创作者可以在**审核期间**把定价改成 0。
     *
     * 后果不可逆：一旦这版被通过，`publishedAt` 落库，定价立刻被硬规则 2
     * 永久锁死（20411），平台没有任何接口能改回来。
     *
     * 而原先的测试**恰好只覆盖了分组正确的两半**
     * （`PENDING × title`、`publishedAt × price`），交叉的那一格没人测。
     */
    it.each([
      ['episodePriceCoin', { episodePriceCoin: 0 }],
      ['freeEpisodeCount', { freeEpisodeCount: 999 }],
    ] as const)('`PENDING` + 从未上线过 → 改 %s 报 20410', async (_, dto) => {
      const { service, dramaUpdate } = makeService({
        drama: dramaRow({ auditStatus: 'PENDING', publishedAt: null }),
      });
      await expectBiz(
        service.updateDrama(CREATOR, 12, dto),
        EC.DRAMA_STATE_FORBIDS_OPERATION,
      );
      // 而且**真的没写库**
      expect(dramaUpdate).not.toHaveBeenCalled();
    });

    it('⚠️ `PENDING` 时改价被拒后，**`isFree` 同步也不会跑**', async () => {
      // 钱组的写与 isFree 同步在同一个事务里 —— 校验没过就一行都不该发生
      const { service, updateMany } = makeService({
        drama: dramaRow({ auditStatus: 'PENDING', publishedAt: null }),
      });
      await expectBiz(
        service.updateDrama(CREATOR, 12, { freeEpisodeCount: 999 }),
        EC.DRAMA_STATE_FORBIDS_OPERATION,
      );
      expect(updateMany).not.toHaveBeenCalled();
    });
  });

  describe('⚠️ 定价与免费集数：判据是 publishedAt，**不是** auditStatus', () => {
    /**
     * 这是硬规则 2 的核心。判据是 `publishedAt` 非空 —— 因为
     * 「下架 → 撤回」后剧会变 `DRAFT`，但**那时可能已有用户付过费**。
     * 用当前状态判断会得出「撤回后就能改价」的错误结论。
     */
    it('⚠️ 曾经上线过 + 已撤回（DRAFT）→ 改价仍 `20411`', async () => {
      const { service } = makeService({
        drama: dramaRow({
          auditStatus: 'DRAFT',
          publishedAt: new Date('2026-01-01'),
        }),
      });
      await expectBiz(
        service.updateDrama(CREATOR, 12, { episodePriceCoin: 20 }),
        EC.DRAMA_PRICE_LOCKED,
      );
    });

    it('⚠️ 同上状态 → 改免费集数报 **20410**（不是 20411）', async () => {
      // ⚠️ 两个码**故意不同**（见 5.1 的加注）：20411 的文案是「定价已锁定」，
      //    与「免费集数只能走超管接口」是两回事，客户端按码分支会走错。
      //    早期实现把两者都归到 `assertNotPublished` → 都报 20411，
      //    而这条测试把错的一侧固化成了「规范」。
      const { service } = makeService({
        drama: dramaRow({
          auditStatus: 'DRAFT',
          publishedAt: new Date('2026-01-01'),
        }),
      });
      await expectBiz(
        service.updateDrama(CREATOR, 12, { freeEpisodeCount: 5 }),
        EC.DRAMA_STATE_FORBIDS_OPERATION,
      );
    });

    it('从未上线过 → 可改价、可改免费集数', async () => {
      const { service } = makeService();
      await expect(
        service.updateDrama(CREATOR, 12, {
          episodePriceCoin: 20,
          freeEpisodeCount: 5,
        }),
      ).resolves.toBeDefined();
    });

    it('⚠️ 免费集数变了必须重跑 isFree 同步（两条 updateMany）', async () => {
      const { service, updateMany } = makeService();
      await service.updateDrama(CREATOR, 12, { freeEpisodeCount: 5 });

      // 一次是 `epNo <= 5` 置 true、一次是 `> 5` 置 false。
      // 漏掉的话「改了配置但剧集标记没变」，而 c05-play 的 canPlay
      // 第一优先级就是 episode.isFree —— C 端无法自愈
      expect(updateMany).toHaveBeenCalledTimes(2);
      const wheres = updateMany.mock.calls.map(
        (c) => (c[0] as { where: Record<string, unknown> }).where,
      );
      expect(wheres).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ epNo: { lte: 5 } }),
          expect.objectContaining({ epNo: { gt: 5 } }),
        ]),
      );
    });

    it('没改免费集数时**不**重跑同步（不做无谓写）', async () => {
      const { service, updateMany } = makeService();
      await service.updateDrama(CREATOR, 12, { title: '新标题' });
      expect(updateMany).not.toHaveBeenCalled();
    });

    it('只传 title 时不去查定价是否锁定（判据分组互不干扰）', async () => {
      const { service } = makeService({
        drama: dramaRow({
          auditStatus: 'DRAFT',
          publishedAt: new Date('2026-01-01'),
        }),
      });
      await expect(
        service.updateDrama(CREATOR, 12, { title: '新标题' }),
      ).resolves.toBeDefined();
    });
  });
});

// ══════════════════════════ 封面契约 ══════════════════════════

describe('封面契约（5.3.1）', () => {
  it('空串允许（还没传，提交审核时才强制）', async () => {
    const { service, cos } = makeService();
    await expect(
      service.updateDrama(CREATOR, 12, { cover: '' }),
    ).resolves.toBeDefined();
    expect(cos.headObject).not.toHaveBeenCalled();
  });

  it('创作者传自己的目录 + 对象存在 → 通过', async () => {
    const { service, cos } = makeService();
    await service.updateDrama(CREATOR, 12, { cover: `cover/${CREATOR_ID}/a.jpg` });
    expect(cos.headObject).toHaveBeenCalledWith(`cover/${CREATOR_ID}/a.jpg`);
  });

  it('⚠️ 外域地址 → 20403（只做存在性校验时它会过）', async () => {
    const { service } = makeService();
    await expectBiz(
      service.updateDrama(CREATOR, 12, {
        cover: 'https://evil.example.com/x.jpg',
      }),
      EC.DRAMA_COVER_REQUIRED,
    );
  });

  it('⚠️ 盗用别人的前缀 → 20403（创作者）', async () => {
    const { service } = makeService();
    await expectBiz(
      service.updateDrama(CREATOR, 12, { cover: `cover/${OTHER_ID}/a.jpg` }),
      EC.DRAMA_COVER_REQUIRED,
    );
  });

  it('超管可以传任意人的前缀（本就能操作所有剧）', async () => {
    const { service } = makeService();
    await expect(
      service.updateDrama(SUPER, 12, { cover: `cover/${OTHER_ID}/a.jpg` }),
    ).resolves.toBeDefined();
  });

  it('⚠️ 对象不存在 → 20403（只做前缀校验时它会过）', async () => {
    const { service } = makeService({ headObject: null });
    await expectBiz(
      service.updateDrama(CREATOR, 12, { cover: `cover/${CREATOR_ID}/nope.jpg` }),
      EC.DRAMA_COVER_REQUIRED,
    );
  });

  it('路径里带子目录 → 20403', async () => {
    const { service } = makeService();
    await expectBiz(
      service.updateDrama(CREATOR, 12, {
        cover: `cover/${CREATOR_ID}/sub/a.jpg`,
      }),
      EC.DRAMA_COVER_REQUIRED,
    );
  });

  it('创建时也校验（不只在编辑时）', async () => {
    const { service, cos } = makeService();
    await service.createDrama(CREATOR, {
      title: '新剧',
      cover: `cover/${CREATOR_ID}/a.jpg`,
    });
    expect(cos.headObject).toHaveBeenCalled();
  });
});

// ══════════════════════════ 归属隔离 ══════════════════════════

describe('归属隔离（5.3）', () => {
  it('不是自己的剧 → 20401', async () => {
    const { service } = makeService({ drama: null });
    await expectBiz(
      service.updateDrama(CREATOR, 12, { title: 'x' }),
      EC.DRAMA_NOT_FOUND_OR_FORBIDDEN,
    );
  });

  it('⚠️ 不是自己的剧集 → **20416**（不是 20401）', async () => {
    const { service } = makeService({ episode: null });
    await expectBiz(
      service.updateEpisode(CREATOR, 88, { title: 'x' }),
      EC.ADMIN_EPISODE_NOT_FOUND_OR_FORBIDDEN,
    );
  });

  it('删别人的剧集 → 20416', async () => {
    const { service } = makeService({ episode: null });
    await expectBiz(
      service.deleteEpisode(CREATOR, 88),
      EC.ADMIN_EPISODE_NOT_FOUND_OR_FORBIDDEN,
    );
  });

  it('⚠️ 创作者查询剧时不按 creatorId 过滤 —— 过滤条件在 where 里', async () => {
    const { service, prisma } = makeService();
    await service.listDramas(CREATOR, {
      page: 1,
      pageSize: 20,
      skip: 0,
      take: 20,
    } as never);
    const where = (
      prisma.drama.findMany.mock.calls[0]![0] as { where: Record<string, unknown> }
    ).where;
    expect(where['creatorId']).toBe(CREATOR_ID);
  });

  it('超管查询不带 creatorId 过滤', async () => {
    const { service, prisma } = makeService();
    await service.listDramas(SUPER, {
      page: 1,
      pageSize: 20,
      skip: 0,
      take: 20,
    } as never);
    const where = (
      prisma.drama.findMany.mock.calls[0]![0] as { where: Record<string, unknown> }
    ).where;
    expect(where['creatorId']).toBeUndefined();
  });
});

// ══════════════════════════ 删除链 ══════════════════════════

describe('删除剧（5.9）', () => {
  it.each(['DRAFT', 'REJECTED'] as const)('%s → 可删', async (status) => {
    const { service } = makeService({ drama: dramaRow({ auditStatus: status }) });
    await expect(service.deleteDrama(CREATOR, 12)).resolves.toBeUndefined();
  });

  it.each(['PENDING', 'APPROVED'] as const)('%s → 20410', async (status) => {
    const { service } = makeService({ drama: dramaRow({ auditStatus: status }) });
    await expectBiz(
      service.deleteDrama(CREATOR, 12),
      EC.DRAMA_STATE_FORBIDS_OPERATION,
    );
  });

  it('⚠️ 有**收藏**但没人付费 → 也拒绝（`零解锁` 不够，必须零用户数据）', async () => {
    // 只校验解锁的话，一部有收藏没付费的剧删起来照样撞 RESTRICT 外键报 500
    const { service } = makeService({ userData: { userFavorite: 3 } });
    await expectBiz(service.deleteDrama(CREATOR, 12), EC.DRAMA_HAS_USER_DATA);
  });

  it('有评论 → 拒绝', async () => {
    const { service } = makeService({ userData: { comment: 1 } });
    await expectBiz(service.deleteDrama(CREATOR, 12), EC.DRAMA_HAS_USER_DATA);
  });

  it('⚠️ 删除时**先删 `drama_audit_log`** —— 它对 drama 是 RESTRICT，不删会 500', async () => {
    const { service, tx } = makeService();
    await service.deleteDrama(CREATOR, 12);
    const log = tx.dramaAuditLog as unknown as { deleteMany: ReturnType<typeof vi.fn> };
    expect(log.deleteMany).toHaveBeenCalledWith({ where: { dramaId: 12 } });
  });

  it('零用户数据时按顺序清理四张表并删剧', async () => {
    const { service, tx } = makeService();
    await service.deleteDrama(CREATOR, 12);
    expect(tx.dramaTag.deleteMany).toHaveBeenCalled();
    expect(tx.dramaEpisode.deleteMany).toHaveBeenCalled();
    expect(tx.drama.delete).toHaveBeenCalledWith({ where: { id: 12 } });
  });
});

describe('删除集（5.12 的有序判定链）', () => {
  it('① `approvedAt` 非空 → **20413**（播出过，不能删）', async () => {
    const { service } = makeService({
      episode: episodeRow({
        approvedAt: new Date('2026-01-01'),
        // ⚠️ 关键：它在 `auditStatus` 上看起来和「从未过审的增量集」一样
        auditStatus: 'REJECTED',
      }),
    });
    await expectBiz(service.deleteEpisode(CREATOR, 88), EC.EPISODE_ALREADY_APPROVED);
  });

  it('⚠️ ① 先于 ②③④ —— 播出过的集，即使剧在审核中也报 20413', async () => {
    // 链的顺序不可调换：调换了报错码就变了，而客户端据此决定引导用户做什么
    const { service } = makeService({
      episode: episodeRow({
        approvedAt: new Date('2026-01-01'),
        auditStatus: 'PENDING',
        drama: { id: 12, auditStatus: 'PENDING', freeEpisodeCount: 2 },
      }),
    });
    await expectBiz(service.deleteEpisode(CREATOR, 88), EC.EPISODE_ALREADY_APPROVED);
  });

  it('② 剧 `PENDING` → 20410（先撤回整剧）', async () => {
    const { service } = makeService({
      episode: episodeRow({
        drama: { id: 12, auditStatus: 'PENDING', freeEpisodeCount: 2 },
      }),
    });
    await expectBiz(
      service.deleteEpisode(CREATOR, 88),
      EC.DRAMA_STATE_FORBIDS_OPERATION,
    );
  });

  it('③ 该集 `PENDING` → 20410（先撤回该集）', async () => {
    const { service } = makeService({
      episode: episodeRow({ auditStatus: 'PENDING' }),
    });
    await expectBiz(
      service.deleteEpisode(CREATOR, 88),
      EC.DRAMA_STATE_FORBIDS_OPERATION,
    );
  });

  it('④ 有用户数据 → **20417**', async () => {
    const { service } = makeService({ userData: { episodeUnlock: 1 } });
    await expectBiz(service.deleteEpisode(CREATOR, 88), EC.EPISODE_HAS_USER_DATA);
  });

  it('④ 有观看历史 → 20417', async () => {
    const { service } = makeService({ userData: { playHistory: 5 } });
    await expectBiz(service.deleteEpisode(CREATOR, 88), EC.EPISODE_HAS_USER_DATA);
  });

  it('⑤ 全部通过 → 删除成功', async () => {
    const { service } = makeService();
    await expect(service.deleteEpisode(CREATOR, 88)).resolves.toBeUndefined();
  });

  it('⚠️ **不删 `drama_audit_log`** —— 它的 episodeId 外键是 SET NULL，日志要保留', async () => {
    // 删它会连「举报处置：xxx」的证据一起销毁，与「处置要能追溯」冲突，
    // 而且那行根本不必要（SET NULL 不挡 delete）
    const { service, tx } = makeService();
    await service.deleteEpisode(CREATOR, 88);
    const log = tx.dramaAuditLog as unknown as { deleteMany: ReturnType<typeof vi.fn> };
    expect(log.deleteMany).not.toHaveBeenCalled();
  });

  it('⚠️ 也**不清理** `episode_unlock` / `play_history`（任何情况下都不）', async () => {
    const { service, tx } = makeService();
    await service.deleteEpisode(CREATOR, 88);
    const unlock = tx.episodeUnlock as unknown as Record<string, unknown>;
    const history = tx.playHistory as unknown as Record<string, unknown>;
    expect(unlock['deleteMany']).toBeUndefined();
    expect(history['deleteMany']).toBeUndefined();
  });
});

// ══════════════════════════ 新增集 ══════════════════════════

describe('新增集（5.6 / 5.14）', () => {
  it('⚠️ 出生是 `DRAFT` + `OFFLINE` + `PENDING`，**不是待审**', async () => {
    // 出生即待审会让审核队列被半成品污染（审核员点通过会命中 20504）
    const { service, epCreate } = makeService();
    await service.createEpisode(CREATOR, 12, { title: '第 4 集' });
    const data = (epCreate.mock.calls[0]![0] as { data: Record<string, unknown> })
      .data;
    expect(data['auditStatus']).toBe('DRAFT');
    expect(data['shelfStatus']).toBe('OFFLINE');
    expect(data['mediaStatus']).toBe('PENDING');
  });

  it('⚠️ `epNo` 由服务端生成（`max + 1`），不从 DTO 读', async () => {
    const { service, epCreate } = makeService();
    await service.createEpisode(CREATOR, 12, { title: 'x' });
    const data = (epCreate.mock.calls[0]![0] as { data: Record<string, unknown> })
      .data;
    expect(data['epNo']).toBe(4); // aggregate 返回 _max.epNo = 3
  });

  it('⚠️ 自动继承剧的免费设置（`isFree = epNo <= freeEpisodeCount`）', async () => {
    const { service, epCreate } = makeService({
      drama: dramaRow({ freeEpisodeCount: 5 }),
    });
    await service.createEpisode(CREATOR, 12, {});
    const data = (epCreate.mock.calls[0]![0] as { data: Record<string, unknown> })
      .data;
    expect(data['isFree']).toBe(true); // epNo=4 <= 5
  });

  it('剧在审核中 → 20410（唯一不允许新增集的剧状态）', async () => {
    const { service } = makeService({ drama: dramaRow({ auditStatus: 'PENDING' }) });
    await expectBiz(
      service.createEpisode(CREATOR, 12, {}),
      EC.DRAMA_STATE_FORBIDS_OPERATION,
    );
  });

  it('⚠️ **在架的剧也允许新增集** —— 它是唯一被允许的「已上线后直接变更」', async () => {
    const { service } = makeService({
      drama: dramaRow({ auditStatus: 'APPROVED', shelfStatus: 'ONLINE' }),
    });
    await expect(service.createEpisode(CREATOR, 12, {})).resolves.toBeDefined();
  });
});

// ══════════════════════════ 编辑集 ══════════════════════════

describe('编辑集', () => {
  it.each(['DRAFT', 'REJECTED'] as const)('集 %s → 可改标题', async (status) => {
    const { service } = makeService({
      episode: episodeRow({ auditStatus: status }),
    });
    await expect(
      service.updateEpisode(CREATOR, 88, { title: 'x' }),
    ).resolves.toBeDefined();
  });

  it.each(['APPROVED', 'PENDING'] as const)('集 %s → 20410', async (status) => {
    const { service } = makeService({
      episode: episodeRow({ auditStatus: status }),
    });
    await expectBiz(
      service.updateEpisode(CREATOR, 88, { title: 'x' }),
      EC.DRAMA_STATE_FORBIDS_OPERATION,
    );
  });

  it('⚠️ 剧 `PENDING` 时，集即使是 `DRAFT` 也不能改（整剧锁定）', async () => {
    const { service } = makeService({
      episode: episodeRow({
        auditStatus: 'DRAFT',
        drama: { id: 12, auditStatus: 'PENDING', freeEpisodeCount: 2 },
      }),
    });
    await expectBiz(
      service.updateEpisode(CREATOR, 88, { title: 'x' }),
      EC.DRAMA_STATE_FORBIDS_OPERATION,
    );
  });

  it('⚠️ 写入时 `where` 里**再带一次归属**（纵深防御）', async () => {
    const { service, updateMany } = makeService();
    await service.updateEpisode(CREATOR, 88, { title: 'x' });
    const where = (updateMany.mock.calls[0]![0] as { where: Record<string, unknown> })
      .where;
    expect(where['drama']).toEqual({ creatorId: CREATOR_ID });
  });

  it('写入命中 0 行 → 20416（读与写之间被并发删除）', async () => {
    const { service, updateMany } = makeService();
    updateMany.mockResolvedValueOnce({ count: 0 });
    await expectBiz(
      service.updateEpisode(CREATOR, 88, { title: 'x' }),
      EC.ADMIN_EPISODE_NOT_FOUND_OR_FORBIDDEN,
    );
  });

  it('超管写入时不带 creatorId 条件', async () => {
    const { service, updateMany } = makeService();
    await service.updateEpisode(SUPER, 88, { title: 'x' });
    const where = (updateMany.mock.calls[0]![0] as { where: Record<string, unknown> })
      .where;
    expect(where['drama']).toEqual({});
  });
});

describe('⚠️ epNo 分配冲突（5.14）', () => {
  /** 真实的 P2002 形状（Prisma 7 + driver adapter） */
  const P2002 = Object.assign(new Error('Unique constraint failed'), {
    code: 'P2002',
    meta: {
      driverAdapterError: {
        cause: { constraint: { index: 'drama_episode_drama_id_ep_no_key' } },
      },
    },
  });

  it('⚠️ 重试耗尽后必须抛 **20415**，不能是 500', async () => {
    // ⚠️ 这条钉住的是**最容易漏的一步**：`retryOnConflict` 按设计把最后一次的
    //    `P2002` **原样 rethrow**，不在调用方 catch 并转成业务码的话，
    //    它会被全局过滤器映射成 `90001` + HTTP 500。
    //    早期草稿把 catch 写在循环里，`attempt === 2` 时条件恒 false，
    //    `throw new BizException(20415)` 那一行**永远不可达**。
    const { service, prisma } = makeService();
    (
      prisma as unknown as { $transaction: ReturnType<typeof vi.fn> }
    ).$transaction.mockRejectedValue(P2002);

    await expectBiz(
      service.createEpisode(CREATOR, 12, {}),
      EC.EPISODE_NO_CONFLICT,
    );
  });

  it('⚠️ 重试次数用满（3 次）才放弃', async () => {
    const { service, prisma } = makeService();
    const tx = (
      prisma as unknown as { $transaction: ReturnType<typeof vi.fn> }
    ).$transaction;
    tx.mockRejectedValue(P2002);

    await expectBiz(service.createEpisode(CREATOR, 12, {}), EC.EPISODE_NO_CONFLICT);
    // 3 个并发创建时各方的重试可能同时取到同一个新 `max`，一次预算不够
    expect(tx).toHaveBeenCalledTimes(3);
  });

  it('非 P2002 的错误原样抛出（不吞成 20415）', async () => {
    const { service, prisma } = makeService();
    (
      prisma as unknown as { $transaction: ReturnType<typeof vi.fn> }
    ).$transaction.mockRejectedValue(new Error('数据库连接断了'));

    const e = await service.createEpisode(CREATOR, 12, {}).then(
      () => null,
      (err: unknown) => err,
    );
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(BizException);
  });
});

// ══════════════════════════ 变异存活项补强 ══════════════════════════

describe('⚠️ 覆盖率补强（这些守卫此前**变异存活**）', () => {
  it('⚠️ `createDrama` 的 `creatorId` 取**调用者**，不从 DTO 读', async () => {
    // ⚠️ 变异成写死某个 id 时，此前 unit 与 e2e **都不红** ——
    //    而它坏掉的后果是所有剧都归到同一个人名下，创作者看不到自己的剧。
    const { service, tx } = makeService();
    await service.createDrama(CREATOR, { title: '新剧' });

    const create = (tx.drama as unknown as {
      create: ReturnType<typeof vi.fn>;
    }).create;
    const data = (create.mock.calls[0]![0] as { data: Record<string, unknown> })
      .data;
    expect(data['creatorId']).toBe(CREATOR_ID);
  });

  it('⚠️ 建剧的**剧与标签在同一个事务里**（否则失败会留孤儿剧）', async () => {
    // 早期实现是先 create（自动提交）、再 replaceTags（另一个事务）——
    // 标签写失败时剧已经建出来了，客户端拿到 500 却留下一部孤儿剧
    const { service, prisma, tx } = makeService();
    const transaction = (
      prisma as unknown as { $transaction: ReturnType<typeof vi.fn> }
    ).$transaction;

    await service.createDrama(CREATOR, { title: '新剧', tagIds: [3] });

    expect(transaction).toHaveBeenCalledTimes(1);
    // 两者都通过**同一个 tx** 完成
    expect((tx.drama as unknown as { create: unknown }).create).toBeDefined();
    expect(tx.dramaTag.createMany).toHaveBeenCalled();
  });

  it('⚠️ `loadOwnedEpisode` 的归属条件真的进了 `where`', async () => {
    // 变异成 `drama: {}` 时 unit 曾全绿（mock 的 findFirst 忽略 where），
    // 只有 e2e 才红 —— 这条把守卫提到单元层
    const { service, prisma } = makeService();
    await service.updateEpisode(CREATOR, 88, { title: 'x' });

    const epFind = (
      prisma.dramaEpisode as unknown as { findFirst: ReturnType<typeof vi.fn> }
    ).findFirst;
    const where = (epFind.mock.calls[0]![0] as { where: Record<string, unknown> })
      .where;
    expect(where['drama']).toEqual({ creatorId: CREATOR_ID });
  });

  it('超管查剧集时不带 creatorId 条件', async () => {
    const { service, prisma } = makeService();
    await service.updateEpisode(SUPER, 88, { title: 'x' });
    const epFind = (
      prisma.dramaEpisode as unknown as { findFirst: ReturnType<typeof vi.fn> }
    ).findFirst;
    const where = (epFind.mock.calls[0]![0] as { where: Record<string, unknown> })
      .where;
    expect(where['drama']).toEqual({});
  });

  it('⚠️ `writeOrNotFound` 把 P2025 映射成 20401（不是 500）', async () => {
    // 读与写之间目标被并发删除时会抛 P2025，不映射就是 `90002` + HTTP 500
    const { service, prisma } = makeService();
    (
      prisma as unknown as { $transaction: ReturnType<typeof vi.fn> }
    ).$transaction.mockRejectedValue(
      Object.assign(new Error('Record not found'), { code: 'P2025' }),
    );
    await expectBiz(
      service.updateDrama(CREATOR, 12, { title: 'x' }),
      EC.DRAMA_NOT_FOUND_OR_FORBIDDEN,
    );
  });

  it('非 P2025 的异常原样抛出', async () => {
    const { service, prisma } = makeService();
    (
      prisma as unknown as { $transaction: ReturnType<typeof vi.fn> }
    ).$transaction.mockRejectedValue(new Error('连接断了'));
    await expect(service.updateDrama(CREATOR, 12, { title: 'x' })).rejects.toThrow(
      '连接断了',
    );
  });

  it('⚠️ 新建的剧 `publishedAt` 为 null（不然定价立刻被锁死）', async () => {
    const { service } = makeService({ drama: dramaRow({ publishedAt: null }) });
    const vo = await service.createDrama(CREATOR, { title: '新剧' });
    expect(vo.publishedAt).toBeNull();
  });

  it('⚠️ 未过审的剧集 `isFree` 必须是 false（不能恒真）', async () => {
    // 变异成恒 `true` 时此前 unit 与 e2e 都不红
    const { service, epCreate } = makeService({
      drama: dramaRow({ freeEpisodeCount: 2 }),
    });
    // aggregate 返回 _max.epNo = 3 → 新集 epNo = 4 > 2 → 不免费
    await service.createEpisode(CREATOR, 12, {});
    const data = (epCreate.mock.calls[0]![0] as { data: Record<string, unknown> })
      .data;
    expect(data['isFree']).toBe(false);
  });

  it('⚠️ 标签去重后再写（`@@unique([dramaId, tagId])` 会挡重复）', async () => {
    const { service, tx } = makeService();
    await service.updateDrama(CREATOR, 12, { tagIds: [3, 3, 3] });
    const createMany = (
      tx.dramaTag as unknown as { createMany: ReturnType<typeof vi.fn> }
    ).createMany;
    const data = (createMany.mock.calls[0]![0] as { data: unknown[] }).data;
    expect(data).toHaveLength(1);
  });

  it('⚠️ `tagIds: []` 是**清空**（整体替换语义）', async () => {
    const { service, tx } = makeService();
    await service.updateDrama(CREATOR, 12, { tagIds: [] });
    expect(tx.dramaTag.deleteMany).toHaveBeenCalled();
    const createMany = (
      tx.dramaTag as unknown as { createMany: ReturnType<typeof vi.fn> }
    ).createMany;
    expect(createMany).not.toHaveBeenCalled();
  });

  it('⚠️ 分类不存在 → 20418（不是 500）', async () => {
    const { service, prisma } = makeService();
    (
      prisma.category as unknown as { count: ReturnType<typeof vi.fn> }
    ).count.mockResolvedValue(0);
    await expectBiz(
      service.updateDrama(CREATOR, 12, { categoryId: 999999 }),
      EC.DRAMA_TAXONOMY_INVALID,
    );
  });

  it('⚠️ 标签不存在 → 20418（不是 500）', async () => {
    const { service, prisma } = makeService();
    (
      prisma.tag as unknown as { count: ReturnType<typeof vi.fn> }
    ).count.mockResolvedValue(0);
    await expectBiz(
      service.updateDrama(CREATOR, 12, { tagIds: [999999] }),
      EC.DRAMA_TAXONOMY_INVALID,
    );
  });

  it('⚠️ 建剧时也校验分类存在（不只编辑时）', async () => {
    const { service, prisma } = makeService();
    (
      prisma.category as unknown as { count: ReturnType<typeof vi.fn> }
    ).count.mockResolvedValue(0);
    await expectBiz(
      service.createDrama(CREATOR, { title: 'x', categoryId: 999999 }),
      EC.DRAMA_TAXONOMY_INVALID,
    );
  });

  it('⚠️ `PUT /episodes/:id` 空 body → 返回当前值，**不误报 20416**', async () => {
    // Prisma 对空 data 会短路不发 UPDATE，`updateMany` 返回 count=0 ——
    // 不特判的话一个存在且有权��集会被判成「不存在」
    const { service, updateMany } = makeService();
    const vo = await service.updateEpisode(CREATOR, 88, {});
    expect(vo.id).toBe(88);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('⚠️ `publishedAt` 出现在 VO 里（客户端靠它渲染「已上线」）', async () => {
    const when = new Date('2026-01-01');
    const { service } = makeService({ drama: dramaRow({ publishedAt: when }) });
    const vo = await service.getDrama(CREATOR, 12);
    expect(vo).toHaveProperty('publishedAt', when);
  });
});

// ══════════════════════════ 权限矩阵（控制器层，靠 e2e 兜）══════════

describe('ADMIN 的角色（本模块的职责分离）', () => {
  it('Service 层不区分 ADMIN —— 拦截由控制器的 @RequireRole 完成', async () => {
    // 这条是**说明性**的：Service 里没有任何 role === ADMIN 的分支，
    // 所以漏标 @RequireRole 的后果是「ADMIN 畅通无阻」而不是「被 Service 兜住」。
    // 真正的守卫在 e2e（遍历全部写接口）。
    const { service } = makeService();
    await expect(
      service.updateDrama(ADMIN as never, 12, { title: 'x' }),
    ).resolves.toBeDefined();
  });
});
