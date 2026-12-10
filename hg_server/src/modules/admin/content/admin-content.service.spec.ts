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
  episodePriceCoin: number;
  /** 会员折扣（折，0–10）。`0` = 会员免费 */
  vipDiscount: number;
  /** VIP 免费截止集数；`0` = 关闭（存量剧默认值） */
  vipFreeEpisodeCount: number;
  categoryId: number | null;
  cover: string;
  title: string;
}

interface FakeEpisode {
  id: number;
  dramaId: number;
  epNo: number;
  auditStatus: AuditStatus;
  approvedAt: Date | null;
  mediaStatus: string;
  videoUrl: string | null;
  shelfStatus: ShelfStatus;
  isFree: boolean;
  drama: {
    id: number;
    auditStatus: AuditStatus;
    shelfStatus: ShelfStatus;
    freeEpisodeCount: number;
  };
}

function dramaRow(over: Partial<FakeDrama> = {}): FakeDrama {
  return {
    id: 12,
    creatorId: CREATOR_ID,
    auditStatus: 'DRAFT',
    shelfStatus: 'OFFLINE',
    publishedAt: null,
    freeEpisodeCount: 2,
    episodePriceCoin: 8,
    vipDiscount: 0,
    vipFreeEpisodeCount: 0,
    categoryId: 1,
    cover: 'cover/42/a.jpg',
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
    mediaStatus: 'READY',
    videoUrl: 'hls/12/88/1/index.m3u8',
    shelfStatus: 'OFFLINE',
    isFree: false,
    drama: {
      id: 12,
      auditStatus: 'DRAFT',
      shelfStatus: 'OFFLINE',
      freeEpisodeCount: 2,
    },
    ...over,
  };
}

function makeService(opts: {
  drama?: FakeDrama | null;
  episode?: FakeEpisode | null;
  /** `findMany` 返回的剧集列表（`submit` / `episodes/submit` / `reorder` 用） */
  episodeList?: FakeEpisode[];
  /** `dramaEpisode.count()` 的返回值；不给则按 `episodeList` 的长度 */
  totalEpisodes?: number;
  /** 用户数据计数；键是表名 */
  userData?: Partial<Record<string, number>>;
  headObject?: { size: number } | null;
  config?: Record<string, number>;
} = {}) {
  const drama = opts.drama === undefined ? dramaRow() : opts.drama;
  const episode = opts.episode === undefined ? episodeRow() : opts.episode;

  // ⚠️ 必须**应用 `data`** 再返回 —— `recompute` 的返回值就是 update 的结果，
  //    不合并的话「提交后剧变 PENDING」这类断言永远看不到变化
  const dramaUpdate = vi.fn(
    async (args: { data?: Record<string, unknown> } = {}) => ({
      ...(drama ?? dramaRow()),
      ...args.data,
    }),
  );
  const dramaDelete = vi.fn(async () => drama);
  const episodeUpdate = vi.fn(async () => ({
    ...(episode ?? episodeRow()),
    title: '新标题',
  }));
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

  const epList = opts.episodeList ?? (episode ? [episode] : []);
  const total = opts.totalEpisodes ?? epList.length;

  /**
   * ⚠️ 必须**按 `where.auditStatus` 真的过滤** —— `recompute` 靠四个状态的
   * 计数分支，忽略 where 的话四个计数会全等于总数（永远走分支 ②）。
   * 没带 `auditStatus` 的调用（`submit` 数总数）返回 `total`。
   */
  const epCount = vi.fn(
    async (args: { where?: { auditStatus?: unknown } } = {}) => {
      const want = args.where?.auditStatus;
      if (want === undefined) return total;
      if (typeof want === 'string') {
        return epList.filter((e) => e.auditStatus === want).length;
      }
      const inList = (want as { in?: AuditStatus[] }).in ?? [];
      return epList.filter((e) => inList.includes(e.auditStatus)).length;
    },
  );
  /**
   * ⚠️ **`updateMany` 必须真的改到 `epList`**，否则 `submit` 之后
   * `recompute` 读到的还是旧状态（它靠四个状态的计数分支）。
   * 只做 `{count: 1}` 的话，「提交后剧变 PENDING」这类断言永远看不到变化，
   * 而那是 `submit` 最核心的行为。
   */
  const updateManyEp = vi.fn(
    async (
      args: {
        where?: Record<string, unknown>;
        data?: Record<string, unknown>;
      } = {},
    ) => {
      const where = args.where ?? {};
      const data = args.data ?? {};

      const matches = epList.filter((e) => {
        const wid = where['id'];
        if (typeof wid === 'number' && e.id !== wid) return false;
        // ⚠️ `submit` 收窄成 `id: { in: [...] }` 之后要认这个形状 ——
        //    不认的话它匹配不到任何集，「提交后剧变 PENDING」会静默失效
        if (wid && typeof wid === 'object' && 'in' in wid) {
          if (!(wid as { in: number[] }).in.includes(e.id)) return false;
        }
        if (where['dramaId'] !== undefined && e.dramaId !== where['dramaId']) {
          return false;
        }
        const w = where['auditStatus'];
        if (typeof w === 'string' && e.auditStatus !== w) return false;
        if (w && typeof w === 'object' && 'in' in w) {
          const list = (w as { in: AuditStatus[] }).in;
          if (!list.includes(e.auditStatus)) return false;
        }
        const sw = where['shelfStatus'];
        if (typeof sw === 'string' && e.shelfStatus !== sw) return false;
        return true;
      });

      for (const e of matches) {
        if (typeof data['auditStatus'] === 'string') {
          e.auditStatus = data['auditStatus'] as AuditStatus;
        }
        if (typeof data['shelfStatus'] === 'string') {
          e.shelfStatus = data['shelfStatus'] as ShelfStatus;
        }
        if (typeof data['isFree'] === 'boolean') e.isFree = data['isFree'];
        const epNo = data['epNo'];
        if (epNo && typeof epNo === 'object' && 'increment' in epNo) {
          e.epNo += (epNo as { increment: number }).increment;
        } else if (typeof epNo === 'number') {
          e.epNo = epNo;
        }
      }
      return { count: matches.length };
    },
  );
  const auditLogCreate = vi.fn(async (..._args: unknown[]) => ({}));
  const opLogCreate = vi.fn(async () => ({}));
  const auditLogCreateMany = vi.fn(async (..._args: unknown[]) => ({ count: 0 }));
  const epFindMany = vi.fn(async () => epList);

  // 运营位降级的调用记录（见 `banner: { updateMany }` 的 stub）。
  // ⚠️ 2026-10 口径变更后 `deleteDrama` 不再调用它，这里保留是为了
  //    在删除剧的用例里断言「降级**没有**发生」（死代码已删的证据）。
  const bannerUpdateMany = vi.fn(async () => ({ count: 0 }));


  const tx = {
    drama: {
      update: dramaUpdate,
      delete: dramaDelete,
      create: create,
      findUniqueOrThrow: vi.fn(async () => drama ?? dramaRow()),
    },
    category: { count: vi.fn(async () => 1) },
    tag: {
      count: vi.fn(async (a: { where: { id: { in: number[] } } }) =>
        a.where.id.in.length,
      ),
    },
    // ⚠️ `reorder` 现在用一条 `CASE` 的 `$executeRaw` 写回。
    //    返回的「受影响行数」必须等于集数，否则会被判成 id 不属于本剧 ——
    //    这里按 `orderedIds.length` 返回，让正常路径通过
    $executeRaw: vi.fn(async () => epList.length),
    dramaEpisode: {
      update: episodeUpdate,
      updateMany: updateManyEp,
      delete: episodeDelete,
      deleteMany: vi.fn(async () => ({ count: 0 })),
      create: epCreate,
      count: epCount,
      findMany: epFindMany,
      aggregate: vi.fn(async () => ({ _max: { epNo: 3 } })),
      findUniqueOrThrow: vi.fn(async () => episode ?? episodeRow()),
      findFirst: vi.fn(async () => ({ auditRemark: null })),
    },
    dramaTag: { deleteMany: vi.fn(), createMany: vi.fn() },
    // ⚠️ 删剧时**曾经**要降级指向它的运营位（`banner.linkValue` 对剧是弱引用）。
    //    剧已禁止删除，这条路径随之消失 —— stub 留着供「降级未发生」的反向断言用
    banner: { updateMany: bannerUpdateMany },
    dramaAuditLog: {
      deleteMany: vi.fn(),
      create: auditLogCreate,
      createMany: auditLogCreateMany,
    },
    // ⚠️ `shelf` 的审计日志在**事务内**由 Service 写（动作名按方向分）
    adminOperationLog: { create: opLogCreate },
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
      // ⚠️ 形参要声明 —— 有断言读 `mock.calls[0]![0]` 检查 where
      findMany: vi.fn(async (..._args: unknown[]) => (drama ? [drama] : [])),
      count: vi.fn(async () => (drama ? 1 : 0)),
      create,
      update: dramaUpdate,
      delete: dramaDelete,
    },
    dramaEpisode: {
      findFirst: vi.fn(async () => episode),
      findMany: epFindMany,
      count: epCount,
      create: epCreate,
      update: episodeUpdate,
      updateMany: updateManyEp,
      delete: episodeDelete,
      aggregate: vi.fn(async () => ({ _max: { epNo: 3 } })),
      findUniqueOrThrow: vi.fn(async () => episode ?? episodeRow()),
    },
    dramaTag: {
      findMany: vi.fn(async () => [{ tagId: 3 }]),
      deleteMany: vi.fn(),
      createMany: vi.fn(),
    },
    dramaAuditLog: {
      deleteMany: vi.fn(),
      create: auditLogCreate,
      createMany: auditLogCreateMany,
    },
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
    // ⚠️ **必须有这个 stub** —— 没有的话「不写日志」那条断言会靠
    //    `TypeError: Cannot read properties of undefined` 变红，
    //    而不是靠断言。一旦有人为别的用例补上它，守卫会**无声蒸发**
    adminOperationLog: { create: opLogCreate, deleteMany: vi.fn() },
    $transaction: vi.fn(async (fn: unknown) =>
      typeof fn === 'function' ? (fn as (t: Tx) => Promise<unknown>)(tx) : fn,
    ),
  };

  const sysConfig = {
    get: vi.fn(async (k: string) => {
      if (k === 'default_episode_price_coin') return opts.config?.['price'] ?? 8;
      if (k === 'default_vip_discount') {
        return opts.config?.['vipDiscount'] ?? 0;
      }
      return opts.config?.['free'] ?? 2;
    }),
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
    updateMany: updateManyEp,
    episodeDelete,
    epCreate,
    epFindMany,
    auditLogCreate,
    auditLogCreateMany,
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

  describe('⚠️ 会员折扣（`vipDiscount`）：与定价**同组同锁**', () => {
    /** 读 `tx.drama.create` 首次调用带上的 `data` */
    const createdData = (tx: unknown): Record<string, unknown> => {
      const create = (tx as { drama: { create: ReturnType<typeof vi.fn> } }).drama
        .create;
      return (create.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
    };

    it('新建剧不传 vipDiscount → 取 sys_config 默认值 0（会员免费）', async () => {
      const { service, tx } = makeService();
      await service.createDrama(CREATOR, { title: '新剧' });
      expect(createdData(tx)['vipDiscount']).toBe(0);
    });

    it('新建剧不传 vipDiscount 但配置改过 → 取配置值（不在代码里硬编码）', async () => {
      // ⚠️ 上一条的默认值恰好也是 0，写死 `vipDiscount: 0` 同样能过 ——
      //    这条把「真的读了 `default_vip_discount`」钉住
      const { service, tx } = makeService({ config: { vipDiscount: 9 } });
      await service.createDrama(CREATOR, { title: '新剧' });
      expect(createdData(tx)['vipDiscount']).toBe(9);
    });

    it('⚠️ 曾经上线过 → 改 vipDiscount 报 20411（与定价同锁）', async () => {
      const { service, dramaUpdate } = makeService({
        drama: dramaRow({ publishedAt: new Date('2026-01-01') }),
      });
      await expectBiz(
        service.updateDrama(CREATOR, 12, { vipDiscount: 9 }),
        EC.DRAMA_PRICE_LOCKED,
      );
      expect(dramaUpdate).not.toHaveBeenCalled();
    });

    it('从未上线过 → 可改 vipDiscount', async () => {
      const { service, dramaUpdate } = makeService();
      await service.updateDrama(CREATOR, 12, { vipDiscount: 9 });
      expect(dramaUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ vipDiscount: 9 }),
        }),
      );
    });

    it('在审核中（PENDING）且从未上线过 → 改 vipDiscount 报 20410（内容组门禁同样拦钱组）', async () => {
      const { service, dramaUpdate } = makeService({
        drama: dramaRow({ auditStatus: 'PENDING', publishedAt: null }),
      });
      await expectBiz(
        service.updateDrama(CREATOR, 12, { vipDiscount: 9 }),
        EC.DRAMA_STATE_FORBIDS_OPERATION,
      );
      expect(dramaUpdate).not.toHaveBeenCalled();
    });
  });

  describe('⚠️ VIP 免费截止集数（`vipFreeEpisodeCount`）：三档定价 + 同组同锁 + 20425', () => {
    /** 读 `tx.drama.create` 首次调用带上的 `data` */
    const createdData = (tx: unknown): Record<string, unknown> => {
      const create = (tx as { drama: { create: ReturnType<typeof vi.fn> } }).drama
        .create;
      return (create.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
    };

    it('新建剧不传 → 落 **0**（关闭该功能，与加字段前逐字一致）', async () => {
      const { service, tx } = makeService();
      await service.createDrama(CREATOR, { title: '新剧' });
      expect(createdData(tx)['vipFreeEpisodeCount']).toBe(0);
    });

    it('新建剧传 4 → 落 4', async () => {
      const { service, tx } = makeService();
      await service.createDrama(CREATOR, {
        title: '新剧',
        vipFreeEpisodeCount: 4,
      });
      expect(createdData(tx)['vipFreeEpisodeCount']).toBe(4);
    });

    it('⚠️ **建剧时不校验上限**（此刻一集都没有，同 freeEpisodeCount 的现状）', async () => {
      // 若建剧就卡 `<= totalEpisodes`，「先建剧再传片」的正常流程会被堵死
      const { service, tx } = makeService({ totalEpisodes: 0 });
      await expect(
        service.createDrama(CREATOR, { title: '新剧', vipFreeEpisodeCount: 999 }),
      ).resolves.toBeDefined();
      expect(createdData(tx)['vipFreeEpisodeCount']).toBe(999);
    });

    it('⚠️ 曾经上线过 → 改它报 **20411**（与定价同组同锁，永久锁定）', async () => {
      const { service, dramaUpdate } = makeService({
        drama: dramaRow({ publishedAt: new Date('2026-01-01') }),
      });
      await expectBiz(
        service.updateDrama(CREATOR, 12, { vipFreeEpisodeCount: 4 }),
        EC.DRAMA_PRICE_LOCKED,
      );
      expect(dramaUpdate).not.toHaveBeenCalled();
    });

    it('在审核中（PENDING）且从未上线过 → 报 20410（钱组同样过内容组门禁）', async () => {
      const { service, dramaUpdate } = makeService({
        drama: dramaRow({ auditStatus: 'PENDING', publishedAt: null }),
      });
      await expectBiz(
        service.updateDrama(CREATOR, 12, { vipFreeEpisodeCount: 4 }),
        EC.DRAMA_STATE_FORBIDS_OPERATION,
      );
      expect(dramaUpdate).not.toHaveBeenCalled();
    });

    it('从未上线过且 ≤ 总集数 → 写库', async () => {
      const { service, dramaUpdate } = makeService({
        episodeList: [episodeRow(), episodeRow({ id: 89, epNo: 2 })],
      });
      await service.updateDrama(CREATOR, 12, { vipFreeEpisodeCount: 2 });
      expect(dramaUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ vipFreeEpisodeCount: 2 }),
        }),
      );
    });

    it('⚠️ 超过总集数 → **20425**（不是通用的 10001）', async () => {
      const { service, dramaUpdate } = makeService({
        episodeList: [episodeRow(), episodeRow({ id: 89, epNo: 2 })],
      });
      await expectBiz(
        service.updateDrama(CREATOR, 12, { vipFreeEpisodeCount: 3 }),
        EC.DRAMA_VIP_FREE_EPISODES_EXCEED_TOTAL,
      );
      expect(dramaUpdate).not.toHaveBeenCalled();
    });

    it('⚠️ 边界 `≤`：正好等于总集数 → 放行', async () => {
      const { service } = makeService({
        episodeList: [episodeRow(), episodeRow({ id: 89, epNo: 2 })],
      });
      await expect(
        service.updateDrama(CREATOR, 12, { vipFreeEpisodeCount: 2 }),
      ).resolves.toBeDefined();
    });

    it('⚠️ 上限的**分母现算**（派生列 `totalEpisodes` 停在 0 也不误判）', async () => {
      const { service } = makeService({
        drama: dramaRow({ totalEpisodes: 0 } as never),
        episodeList: [episodeRow(), episodeRow({ id: 89, epNo: 2 })],
        totalEpisodes: 2,
      });
      await expect(
        service.updateDrama(CREATOR, 12, { vipFreeEpisodeCount: 2 }),
      ).resolves.toBeDefined();
    });

    it('⚠️ 改它**不需要重跑** `isFree` 同步（窗口只读，不落集标记）', async () => {
      const { service, updateMany } = makeService();
      await service.updateDrama(CREATOR, 12, { vipFreeEpisodeCount: 0 });
      expect(updateMany).not.toHaveBeenCalled();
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

describe('删除剧（5.9：任何角色、任何状态都恒定被拒）', () => {
  it.each(['DRAFT', 'REJECTED', 'PENDING', 'APPROVED'] as const)(
    '%s → **20424**（剧不允许删除，请改用下架）',
    async (status) => {
      const { service } = makeService({
        drama: dramaRow({ auditStatus: status }),
      });
      await expectBiz(
        service.deleteDrama(CREATOR, 12),
        EC.DRAMA_DELETE_FORBIDDEN,
      );
    },
  );

  it('⚠️ 有用户数据也报 `20424` —— `20409` 这条分支已停用（判据不经过用户数据）', async () => {
    // 早期版本：零解锁不够、必须零用户数据，否则 20409。
    // 口径变更后剧根本不允许删，用户数据计数连读都不读。
    const { service } = makeService({ userData: { userFavorite: 3 } });
    await expectBiz(
      service.deleteDrama(CREATOR, 12),
      EC.DRAMA_DELETE_FORBIDDEN,
    );
  });

  it('⚠️ 不是自己的剧 → **20401**（归属校验先于恒定拒绝，不泄露存在性）', async () => {
    const { service } = makeService({ drama: null });
    await expectBiz(
      service.deleteDrama(CREATOR, 12),
      EC.DRAMA_NOT_FOUND_OR_FORBIDDEN,
    );
  });

  it('⚠️ 恒定拒绝：**不进入事务**，级联清理（集/标签/审核日志）都不发生', async () => {
    // 这三步是本次口径变更删掉的死代码 —— 断言它**真的没被执行**，
    // 而不是「因为抛错了所以看起来没执行」
    const { service, tx } = makeService();
    await expectBiz(
      service.deleteDrama(CREATOR, 12),
      EC.DRAMA_DELETE_FORBIDDEN,
    );

    expect(tx.drama.delete).not.toHaveBeenCalled();
    expect(tx.dramaEpisode.deleteMany).not.toHaveBeenCalled();
    expect(tx.dramaTag.deleteMany).not.toHaveBeenCalled();
    expect(tx.dramaAuditLog.deleteMany).not.toHaveBeenCalled();
  });

  it('⚠️ 恒定拒绝：**运营位降级也不发生**（死代码已删）', async () => {
    // 早期「删剧时降级指向它的 banner」是为了防死链；剧删不掉了，降级的前提不存在。
    // 若它仍被执行，运营会看到一条**指向存活剧的 banner 被静默改成了不跳转**。
    const { service, tx } = makeService();
    await expectBiz(
      service.deleteDrama(CREATOR, 12),
      EC.DRAMA_DELETE_FORBIDDEN,
    );

    expect(tx.banner.updateMany).not.toHaveBeenCalled();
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

  it('① 已过审（`auditStatus = APPROVED`）但 `approvedAt` 为 null → **20413**', async () => {
    // ⚠️ 这是 R2 的另一半判据：**只看 `approvedAt` 不够**。
    //    `approvedAt` 的写入端在 b04，若它还没补齐（或数据修复场景），
    //    一个已过审的集在 `approvedAt` 上仍是 null —— 那时只有
    //    `auditStatus` 这条判据能拦住它被创作者抽走。
    const { service } = makeService({
      episode: episodeRow({ auditStatus: 'APPROVED', approvedAt: null }),
    });
    await expectBiz(
      service.deleteEpisode(CREATOR, 88),
      EC.EPISODE_ALREADY_APPROVED,
    );
  });

  it('⚠️ ① 先于 ②③④ —— 播出过的集，即使剧在审核中也报 20413', async () => {
    // 链的顺序不可调换：调换了报错码就变了，而客户端据此决定引导用户做什么
    const { service } = makeService({
      episode: episodeRow({
        approvedAt: new Date('2026-01-01'),
        auditStatus: 'PENDING',
        drama: {
          id: 12,
          auditStatus: 'PENDING',
          shelfStatus: 'OFFLINE',
          freeEpisodeCount: 2,
        },
      }),
    });
    await expectBiz(service.deleteEpisode(CREATOR, 88), EC.EPISODE_ALREADY_APPROVED);
  });

  it('② 剧 `PENDING` → 20410（先撤回整剧）', async () => {
    const { service } = makeService({
      episode: episodeRow({
        drama: {
          id: 12,
          auditStatus: 'PENDING',
          shelfStatus: 'OFFLINE',
          freeEpisodeCount: 2,
        },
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
        drama: {
          id: 12,
          auditStatus: 'PENDING',
          shelfStatus: 'OFFLINE',
          freeEpisodeCount: 2,
        },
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

// ══════════════════════════ 状态流转（批 2）══════════════════════════

describe('submit（5.4）', () => {
  const OK = () =>
    makeService({
      drama: dramaRow({ auditStatus: 'DRAFT', publishedAt: null }),
      episodeList: [episodeRow(), episodeRow({ id: 89, epNo: 2 })],
    });

  it('七项前置全过 → 剧变 PENDING', async () => {
    const { service } = OK();
    const r = await service.submitDrama(CREATOR, 12);
    expect(r.auditStatus).toBe('PENDING');
  });

  it.each<[string, Record<string, unknown>, number]>([
    ['20402 一集都没有', { episodeList: [], totalEpisodes: 0 }, EC.DRAMA_NEEDS_EPISODE],
    ['20403 封面为空', { drama: dramaRow({ cover: '' }) }, EC.DRAMA_COVER_REQUIRED],
    ['20407 没有分类', { drama: dramaRow({ categoryId: null }) }, EC.DRAMA_CATEGORY_REQUIRED],
    ['20405 定价为 0', { drama: dramaRow({ episodePriceCoin: 0 }) }, EC.DRAMA_PRICE_REQUIRED],
    ['20406 免费集数超总数', { drama: dramaRow({ freeEpisodeCount: 9 }) }, EC.FREE_EPISODES_EXCEED_TOTAL],
    ['20425 VIP 免费集数超总数', { drama: dramaRow({ vipFreeEpisodeCount: 9 }) }, EC.DRAMA_VIP_FREE_EPISODES_EXCEED_TOTAL],
    // ⚠️ 这里**不能加 `as const`** —— 它会把 `episodeList: []` 推成
    //    `readonly []`，与 `makeService` 要的 `FakeEpisode[]` 不兼容（TS2345）。
    //    元组的元素类型用显式泛型给，效果一样且不冻结字面量
  ])('%s', async (_, override, code) => {
    // ⚠️ 基础夹具要有 **2 集**且 `freeEpisodeCount = 2` —— 只有 1 集的话
    //    `2 > 1` 会让 `20406` 先触发，测的就不是目标那条了
    const base = {
      drama: dramaRow({ auditStatus: 'DRAFT', publishedAt: null }),
      episodeList: [episodeRow(), episodeRow({ id: 89, epNo: 2 })],
    };
    const { service } = makeService({ ...base, ...override });
    await expectBiz(service.submitDrama(CREATOR, 12), code);
  });

  it('⚠️ 20404 切片未就绪 → 带上 `data.episodeIds`', async () => {
    // 不带的话客户端只知道「有集没传好」，不知道是哪几集
    const { service } = makeService({
      drama: dramaRow({ auditStatus: 'DRAFT' }),
      episodeList: [
        episodeRow({ id: 88 }),
        episodeRow({ id: 89, mediaStatus: 'PENDING', videoUrl: null }),
      ],
    });
    const e = await expectBiz(service.submitDrama(CREATOR, 12), EC.EPISODE_MEDIA_NOT_READY);
    // ⚠️ `mediaStatus` 不能少 —— 客户端靠它区分「还没传」（PENDING，跳去上传）
    //    与「传坏了」（INVALID，要重新 init 换前缀再传）
    expect(e.data).toEqual({ episodeIds: [89], mediaStatus: ['PENDING'] });
  });

  it('⚠️ `videoUrl` 有但 `mediaStatus != READY` → 也算未就绪', async () => {
    // 两个条件都要判：只判一个会让「上传到一半」的集混进审核队列
    const { service } = makeService({
      drama: dramaRow({ auditStatus: 'DRAFT' }),
      episodeList: [episodeRow({ mediaStatus: 'UPLOADING' })],
    });
    await expectBiz(service.submitDrama(CREATOR, 12), EC.EPISODE_MEDIA_NOT_READY);
  });

  it('⚠️ `20406` 的分母是**现算**的，不读 `totalEpisodes`', async () => {
    // `total_episodes` 默认 0，按字面比较 `2 <= 0` 会让新剧永远提交不了。
    // 这里让派生列停在 0、实际有 2 集 → 必须放行
    const { service } = makeService({
      drama: dramaRow({ auditStatus: 'DRAFT', freeEpisodeCount: 2, totalEpisodes: 0 } as never),
      episodeList: [episodeRow(), episodeRow({ id: 89, epNo: 2 })],
      totalEpisodes: 2,
    });
    await expect(service.submitDrama(CREATOR, 12)).resolves.toBeDefined();
  });

  it('⚠️ 边界 `≤`：只有 2 集的剧配免费 2 集 → 放行', async () => {
    const { service } = makeService({
      drama: dramaRow({ auditStatus: 'DRAFT', freeEpisodeCount: 2 }),
      episodeList: [episodeRow(), episodeRow({ id: 89, epNo: 2 })],
    });
    await expect(service.submitDrama(CREATOR, 12)).resolves.toBeDefined();
  });

  it('⚠️ `20425` 的分母也是**现算**的；`vipFreeEpisodeCount = 0` 恒合法', async () => {
    const { service } = makeService({
      drama: dramaRow({
        auditStatus: 'DRAFT',
        freeEpisodeCount: 2,
        vipFreeEpisodeCount: 2,
        totalEpisodes: 0,
      } as never),
      episodeList: [episodeRow(), episodeRow({ id: 89, epNo: 2 })],
      totalEpisodes: 2,
    });
    await expect(service.submitDrama(CREATOR, 12)).resolves.toBeDefined();
  });

  it('⚠️ **必须同步把剧集置 PENDING**（只改剧的话审核队列看不到）', async () => {
    const { service, updateMany } = OK();
    await service.submitDrama(CREATOR, 12);
    const args = updateMany.mock.calls[0]![0] as {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    };
    expect(args.data['auditStatus']).toBe('PENDING');
    // ⚠️ 条件必须是 `in: [DRAFT, REJECTED]`：已 APPROVED 的不能被打回、PENDING 的要幂等
    expect(args.where['auditStatus']).toEqual({ in: ['DRAFT', 'REJECTED'] });
  });

  it('⚠️ 传 `allowPublish: true` —— 全部集已过审时提交会**直接上线**', async () => {
    // 这是 `allowPublish` 允许上线的两条路之一（另一条是 b04 的审核通过）。
    // 改 `false` 的话剧会永远停在 REJECTED，而创作者没有任何出路。
    const { service } = makeService({
      drama: dramaRow({
        auditStatus: 'REJECTED',
        freeEpisodeCount: 1,
        cover: 'cover/42/a.jpg',
      }),
      // `updateMany` 不真的改库，所以 recompute 读到的仍是 APPROVED
      episodeList: [episodeRow({ auditStatus: 'APPROVED' })],
      totalEpisodes: 1,
    });
    const r = await service.submitDrama(CREATOR, 12);
    expect(r.auditStatus).toBe('APPROVED');
    expect(r.shelfStatus).toBe('ONLINE');
  });

  it('⚠️ 免费集数 0 也合法（全收费）', async () => {
    const { service } = makeService({
      drama: dramaRow({ auditStatus: 'DRAFT', freeEpisodeCount: 0 }),
      episodeList: [episodeRow()],
      totalEpisodes: 1,
    });
    await expect(service.submitDrama(CREATOR, 12)).resolves.toBeDefined();
  });

  it('⚠️ 写 `drama_audit_log`，`auditorId` 是**创作者**', async () => {
    const { service, auditLogCreate } = OK();
    await service.submitDrama(CREATOR, 12);
    const data = (auditLogCreate.mock.calls[0]![0] as { data: Record<string, unknown> })
      .data;
    expect(data['auditorId']).toBe(CREATOR_ID);
    expect(data['action']).toBe('PENDING');
  });

  it.each(['PENDING', 'APPROVED'] as const)('剧 %s 时提交 → 20410', async (status) => {
    const { service } = makeService({
      drama: dramaRow({ auditStatus: status }),
      episodeList: [episodeRow()],
    });
    await expectBiz(service.submitDrama(CREATOR, 12), EC.DRAMA_STATE_FORBIDS_OPERATION);
  });
});

describe('withdraw（5.5）', () => {
  it.each([
    ['PENDING', 'OFFLINE'],
    ['APPROVED', 'OFFLINE'],
    ['REJECTED', 'OFFLINE'],
  ] as const)('剧 %s + %s → 可撤回', async (auditStatus, shelfStatus) => {
    const { service } = makeService({
      drama: dramaRow({ auditStatus, shelfStatus }),
    });
    await expect(service.withdrawDrama(CREATOR, 12)).resolves.toBeUndefined();
  });

  it('⚠️ `APPROVED + ONLINE` → `20412`（要先下架）', async () => {
    const { service } = makeService({
      drama: dramaRow({ auditStatus: 'APPROVED', shelfStatus: 'ONLINE' }),
    });
    await expectBiz(service.withdrawDrama(CREATOR, 12), EC.DRAMA_NOT_RETRACTABLE);
  });

  it('⚠️ `DRAFT` → `20412`（本来就是草稿，没什么可撤）', async () => {
    const { service } = makeService({ drama: dramaRow({ auditStatus: 'DRAFT' }) });
    await expectBiz(service.withdrawDrama(CREATOR, 12), EC.DRAMA_NOT_RETRACTABLE);
  });

  it('⚠️ **显式设置剧状态，不调 `recompute`**', async () => {
    // 已上线过的剧会被 recompute 分支 ① 早退，靠它根本退不回 DRAFT
    const { service, dramaUpdate } = makeService({
      drama: dramaRow({ auditStatus: 'APPROVED', shelfStatus: 'OFFLINE' }),
    });
    await service.withdrawDrama(CREATOR, 12);
    const data = (dramaUpdate.mock.calls[0]![0] as { data: Record<string, unknown> })
      .data;
    expect(data['auditStatus']).toBe('DRAFT');
    expect(data['shelfStatus']).toBe('OFFLINE');
  });

  it('⚠️ 剧集一起回到 `DRAFT + OFFLINE`（只改剧会让审核员看到错状态）', async () => {
    const { service, updateMany } = makeService({
      drama: dramaRow({ auditStatus: 'PENDING' }),
    });
    await service.withdrawDrama(CREATOR, 12);
    const data = (updateMany.mock.calls[0]![0] as { data: Record<string, unknown> })
      .data;
    expect(data['auditStatus']).toBe('DRAFT');
    expect(data['shelfStatus']).toBe('OFFLINE');
  });

  it('⚠️ **不动 `approvedAt`** —— 那是既成事实，撤回不改变历史', async () => {
    const { service, updateMany } = makeService({
      drama: dramaRow({ auditStatus: 'APPROVED', shelfStatus: 'OFFLINE' }),
    });
    await service.withdrawDrama(CREATOR, 12);
    const data = (updateMany.mock.calls[0]![0] as { data: Record<string, unknown> })
      .data;
    expect(data).not.toHaveProperty('approvedAt');
  });

  it('⚠️ **不清 `publishedAt`**（定价锁定靠它判断「曾经上线过」）', async () => {
    const { service, dramaUpdate } = makeService({
      drama: dramaRow({
        auditStatus: 'APPROVED',
        shelfStatus: 'OFFLINE',
        publishedAt: new Date('2026-01-01'),
      }),
    });
    await service.withdrawDrama(CREATOR, 12);
    const data = (dramaUpdate.mock.calls[0]![0] as { data: Record<string, unknown> })
      .data;
    expect(data).not.toHaveProperty('publishedAt');
  });
});

describe('shelf 上下架（5.10）', () => {
  it('⚠️ 下架必须**联动剧集**（否则下架后内容照播）', async () => {
    const { service, updateMany } = makeService({
      drama: dramaRow({ auditStatus: 'APPROVED', shelfStatus: 'ONLINE' }),
    });
    await service.updateShelf(SUPER, 12, { shelfStatus: 'OFFLINE' });

    const args = updateMany.mock.calls[0]![0] as {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    };
    expect(args.data['shelfStatus']).toBe('OFFLINE');
    expect(args.where['shelfStatus']).toBe('ONLINE'); // 只动在线的
    // ⚠️ `dramaId` 也要断言 —— 只断 `data`/`shelfStatus` 的话，
    //    把 `dramaId` 改错（如改成常量）单测**照样全绿**，只有 e2e 抓得住
    expect(args.where['dramaId']).toBe(12);
  });

  it('⚠️ 重新上架**只恢复 `auditStatus = APPROVED` 的集**', async () => {
    // 用 `approvedAt` 会把被举报下架的违规集一起恢复上线 —— 举报处置形同虚设
    const { service, updateMany } = makeService({
      drama: dramaRow({ auditStatus: 'APPROVED', shelfStatus: 'OFFLINE' }),
      // ⚠️ 必须有一集 `APPROVED` —— 上架前会数「有几集能恢复」，
      //    一集都没有时直接拒绝（防「剧 ONLINE、零个 ONLINE 集」）
      episodeList: [episodeRow({ auditStatus: 'APPROVED' })],
    });
    await service.updateShelf(SUPER, 12, { shelfStatus: 'ONLINE' });
    const where = (updateMany.mock.calls[0]![0] as { where: Record<string, unknown> })
      .where;
    expect(where['auditStatus']).toBe('APPROVED');
    expect(where).not.toHaveProperty('approvedAt');
  });

  it('⚠️ **没有可恢复的集时上架被拒**（防「剧 ONLINE、零个 ONLINE 集」）', async () => {
    // 唯一一集被举报下架（`REJECTED`）→ 上架后剧在架、却一部可播的都没有，
    // 而 c03/c05 按剧级 `APPROVED + ONLINE` 展示 —— 列表里有、点进去空。
    // `recompute` 分支 ⑤ 的 `approved > 0` 守卫防的正是这个状态，
    // 而 shelf 是绕过它的那扇门。
    const { service } = makeService({
      drama: dramaRow({ auditStatus: 'APPROVED', shelfStatus: 'OFFLINE' }),
      episodeList: [
        episodeRow({ auditStatus: 'REJECTED', approvedAt: new Date() }),
      ],
    });
    await expectBiz(
      service.updateShelf(SUPER, 12, { shelfStatus: 'ONLINE' }),
      EC.DRAMA_STATE_FORBIDS_OPERATION,
    );
  });

  it.each(['DRAFT', 'PENDING', 'REJECTED'] as const)(
    '⚠️ 剧 %s 时上下架 → 20410（防「在架但打不开」）',
    async (auditStatus) => {
      const { service } = makeService({ drama: dramaRow({ auditStatus }) });
      await expectBiz(
        service.updateShelf(SUPER, 12, { shelfStatus: 'ONLINE' }),
        EC.DRAMA_STATE_FORBIDS_OPERATION,
      );
    },
  );

  it('⚠️ 下架写**恰好一条** `DRAMA_OFFLINE`，且带上联动集数', async () => {
    // ⚠️ 这条以前是**假守卫**（`expect(service).toBeDefined()` —— 恒真），
    //    而且假 harness 里根本没有 `adminOperationLog`，变异只能靠
    //    `TypeError` 变红。现在断言的是真行为。
    //
    //    `.toHaveBeenCalledTimes(1)` 是关键的一半：控制器上**不标**
    //    `@LogAction`（动作名要按方向分，而它只接受静态字面量），
    //    若哪天有人两处都写，就会变成两条 —— 这条会红。
    const { service, tx } = makeService({
      drama: dramaRow({ auditStatus: 'APPROVED', shelfStatus: 'ONLINE' }),
      episodeList: [episodeRow({ shelfStatus: 'ONLINE' })],
    });
    await service.updateShelf(SUPER, 12, { shelfStatus: 'OFFLINE' });

    const create = (tx as unknown as {
      adminOperationLog: { create: ReturnType<typeof vi.fn> };
    }).adminOperationLog.create;
    expect(create).toHaveBeenCalledTimes(1);
    const data = (create.mock.calls[0]![0] as { data: Record<string, unknown> })
      .data;
    expect(data['action']).toBe('DRAMA_OFFLINE');
    expect(data['targetId']).toBe(12);
  });

  it('⚠️ 上架写 `DRAMA_ONLINE`（动作名按方向分，与 s00 登记的一致）', async () => {
    const { service, tx } = makeService({
      drama: dramaRow({ auditStatus: 'APPROVED', shelfStatus: 'OFFLINE' }),
      episodeList: [episodeRow({ auditStatus: 'APPROVED' })],
    });
    await service.updateShelf(SUPER, 12, { shelfStatus: 'ONLINE' });
    const create = (tx as unknown as {
      adminOperationLog: { create: ReturnType<typeof vi.fn> };
    }).adminOperationLog.create;
    expect(
      (create.mock.calls[0]![0] as { data: Record<string, unknown> }).data['action'],
    ).toBe('DRAMA_ONLINE');
  });
});

describe('sort / finish / free-episodes', () => {
  it('sort 写库', async () => {
    const { service, dramaUpdate } = makeService();
    await service.updateSort(ADMIN as never, 12, { sort: 99 });
    expect((dramaUpdate.mock.calls[0]![0] as { data: Record<string, unknown> }).data).toEqual({
      sort: 99,
    });
  });

  it('⚠️ sort **不受可编辑性矩阵约束**（它是运营配置，不是内容字段）', async () => {
    const { service } = makeService({
      drama: dramaRow({ auditStatus: 'PENDING' }),
    });
    await expect(
      service.updateSort(ADMIN as never, 12, { sort: 1 }),
    ).resolves.toBeDefined();
  });

  it('finish 双向可改，任何状态都行', async () => {
    for (const auditStatus of ['DRAFT', 'PENDING', 'APPROVED'] as const) {
      const { service, dramaUpdate } = makeService({ drama: dramaRow({ auditStatus }) });
      await service.updateFinish(CREATOR, 12, { finishStatus: 'FINISHED' });
      expect(
        (dramaUpdate.mock.calls[0]![0] as { data: Record<string, unknown> }).data,
      ).toEqual({ finishStatus: 'FINISHED' });
    }
  });

  it('⚠️ free-episodes 改完**必须重跑 `isFree` 同步**', async () => {
    const { service, updateMany } = makeService({
      drama: dramaRow({ auditStatus: 'APPROVED' }),
      totalEpisodes: 10,
    });
    await service.updateFreeEpisodes(SUPER, 12, { freeEpisodeCount: 3 });
    expect(updateMany).toHaveBeenCalledTimes(2);
  });

  it('⚠️ free-episodes 的审计日志带 **before/after**（不是只有 after）', async () => {
    // ⚠️ `s00-common` §6.3 第 3 条：拦截器拿不到变更前的值，所以钱相关的
    //    操作必须由 Service 显式写 before/after。只记 `after` 的话，
    //    事后判断不出「改没改过、改了多少」—— 而免费集数是转化率杠杆，
    //    「昨天能免费看今天要付费」是客诉与退款的源头。
    const { service, prisma } = makeService({
      drama: dramaRow({ auditStatus: 'APPROVED', freeEpisodeCount: 2 }),
      totalEpisodes: 10,
    });
    await service.updateFreeEpisodes(SUPER, 12, { freeEpisodeCount: 5 });

    const create = (
      prisma as unknown as {
        adminOperationLog: { create: ReturnType<typeof vi.fn> };
      }
    ).adminOperationLog.create;
    expect(create).toHaveBeenCalledTimes(1);
    const data = (create.mock.calls[0]![0] as { data: Record<string, unknown> })
      .data;
    expect(data['action']).toBe('FREE_EPISODES');
    expect(data['detail']).toEqual({ before: 2, after: 5 });
  });

  it('⚠️ free-episodes 上限**现算**（不读派生列）', async () => {
    const { service } = makeService({
      drama: dramaRow({ auditStatus: 'APPROVED' }),
      totalEpisodes: 3,
    });
    await expectBiz(
      service.updateFreeEpisodes(SUPER, 12, { freeEpisodeCount: 99 }),
      EC.FREE_EPISODES_EXCEED_TOTAL,
    );
  });

  it('⚠️ free-episodes 正好等于总集数 → 放行（边界 `≤`）', async () => {
    const { service } = makeService({
      drama: dramaRow({ auditStatus: 'APPROVED' }),
      totalEpisodes: 3,
    });
    await expect(
      service.updateFreeEpisodes(SUPER, 12, { freeEpisodeCount: 3 }),
    ).resolves.toBeDefined();
  });
});

describe('episodes/submit（批量，5.6）', () => {
  const online = () =>
    episodeRow({
      drama: {
        id: 12,
        auditStatus: 'APPROVED',
        shelfStatus: 'ONLINE',
        freeEpisodeCount: 2,
      },
    });

  it('⚠️ **归属是整体的**：混入别人的集 → 整体 20416', async () => {
    // 不能「跳过查不到的」—— 那会让越权混入变成静默的部分成功
    const { service } = makeService({ episodeList: [online()] }); // 只查到 1 条，请求 2 个
    await expectBiz(
      service.submitEpisodes(CREATOR, { ids: [88, 999] }),
      EC.ADMIN_EPISODE_NOT_FOUND_OR_FORBIDDEN,
    );
  });

  it('⚠️ **跨剧批量：任一剧不在架 → 整体 20410**（只看 `eps[0]` 的话会漏）', async () => {
    // ⚠️ **这是 Critical 的守卫。** 同一个创作者名下可以有多部剧
    //    （A 在架、B 是草稿），批量提交时 id 可以跨剧。早期实现只看
    //    `eps[0]` 的剧状态 —— B 的集会被推进 `PENDING` 而 B 剧不在线，
    //    此时审核员在 b04 的两个队列里**都看不到它**，创作者也删不掉它，
    //    唯一出路是把 A 剧一起撤回。而且 `recompute` 还会把 B 剧拖成 `PENDING`。
    const onlineDrama = {
      id: 12,
      auditStatus: 'APPROVED' as const,
      shelfStatus: 'ONLINE' as const,
      freeEpisodeCount: 2,
    };
    const draftDrama = {
      id: 99,
      auditStatus: 'DRAFT' as const,
      shelfStatus: 'OFFLINE' as const,
      freeEpisodeCount: 2,
    };
    const { service } = makeService({
      episodeList: [
        episodeRow({ id: 88, dramaId: 12, drama: onlineDrama }),
        episodeRow({ id: 89, dramaId: 99, drama: draftDrama }),
      ],
    });
    // 第一条是「好剧」的集 —— 只看它的话会放行
    await expectBiz(
      service.submitEpisodes(CREATOR, { ids: [88, 89] }),
      EC.DRAMA_STATE_FORBIDS_OPERATION,
    );
  });

  it('⚠️ **跨剧批量：每条审计日志用它自己的 `dramaId`**', async () => {
    // 早期实现写的是 `dramaIds[0]` —— 会把 B 剧的提交记到 A 剧头上，事后追责必错。
    // ⚠️ 必须是**两部都在架的剧**：同一部剧的两条日志用 `dramaIds[0]` 也会对，
    //    那样这条用例就钉不住它（我第一次就是这么写的，变异存活）。
    const online = (id: number) => ({
      id,
      auditStatus: 'APPROVED' as const,
      shelfStatus: 'ONLINE' as const,
      freeEpisodeCount: 2,
    });
    const { service, auditLogCreateMany } = makeService({
      episodeList: [
        episodeRow({ id: 88, dramaId: 12, drama: online(12) }),
        episodeRow({ id: 89, dramaId: 99, drama: online(99) }),
      ],
    });
    await service.submitEpisodes(CREATOR, { ids: [88, 89] });

    const rows = (
      auditLogCreateMany.mock.calls[0]![0] as { data: Array<{ dramaId: number }> }
    ).data;
    expect(rows.map((r) => r.dramaId)).toEqual([12, 99]);
  });

  it('⚠️ 剧不在架 → 20410（否则审核员在任何入口都看不到这些集）', async () => {
    const { service } = makeService({
      episodeList: [
        episodeRow({
          drama: {
            id: 12,
            auditStatus: 'APPROVED',
            shelfStatus: 'OFFLINE',
            freeEpisodeCount: 2,
          },
        }),
      ],
    });
    await expectBiz(
      service.submitEpisodes(CREATOR, { ids: [88] }),
      EC.DRAMA_STATE_FORBIDS_OPERATION,
    );
  });

  it('⚠️ 切片未就绪 → **报错而不是跳过**', async () => {
    const { service } = makeService({
      episodeList: [episodeRow({ ...online(), mediaStatus: 'PENDING' })],
    });
    await expectBiz(
      service.submitEpisodes(CREATOR, { ids: [88] }),
      EC.EPISODE_MEDIA_NOT_UPLOADED,
    );
  });

  it('⚠️ `APPROVED` / `PENDING` 的集**跳过**（幂等），计入 `skipped`', async () => {
    const { service } = makeService({
      episodeList: [
        episodeRow({ id: 88, auditStatus: 'APPROVED', drama: online().drama }),
        episodeRow({ id: 89, auditStatus: 'PENDING', drama: online().drama }),
        episodeRow({ id: 90, auditStatus: 'DRAFT', drama: online().drama }),
      ],
    });
    const r = await service.submitEpisodes(CREATOR, { ids: [88, 89, 90] });
    expect(r).toEqual({ processed: 1, skipped: 2 });
  });

  it('全部都已处理 → `{ processed: 0, skipped: n }`，不报错', async () => {
    const { service } = makeService({
      episodeList: [
        episodeRow({ id: 88, auditStatus: 'APPROVED', drama: online().drama }),
      ],
    });
    expect(await service.submitEpisodes(CREATOR, { ids: [88] })).toEqual({
      processed: 0,
      skipped: 1,
    });
  });
});

describe('reorder（5.8 的三个坑）', () => {
  const three = () => [
    episodeRow({ id: 88, epNo: 1 }),
    episodeRow({ id: 89, epNo: 2 }),
    episodeRow({ id: 90, epNo: 3 }),
  ];

  it('⚠️ 坑 1：混入**别的剧**的 episodeId → 20410', async () => {
    const { service } = makeService({
      drama: dramaRow({ auditStatus: 'DRAFT' }),
      episodeList: three(),
    });
    await expectBiz(
      service.reorderEpisodes(CREATOR, 12, { episodeIds: [88, 89, 999] }),
      EC.DRAMA_STATE_FORBIDS_OPERATION,
    );
  });

  it('⚠️ 坑 2：**少了** id → 20410（否则其余集永久留在偏移区间）', async () => {
    const { service } = makeService({
      drama: dramaRow({ auditStatus: 'DRAFT' }),
      episodeList: three(),
    });
    await expectBiz(
      service.reorderEpisodes(CREATOR, 12, { episodeIds: [88, 89] }),
      EC.DRAMA_STATE_FORBIDS_OPERATION,
    );
  });

  it('⚠️ 坑 2：**有重复** id → 20410', async () => {
    // ⚠️ 这一条**只有重复检查能拦住**：`[88,88]` 的长度**等于**本剧集数（2），
    //    且每个元素都在本剧里 —— 「数量对不对」「有没有混进别人的」两条都放过它，
    //    靠的是 `uniq.size !== orderedIds.length`。
    //    （`[88,88,89,90]` 那种写法会被「数量不符」先拦住，钉不住这一条。）
    const { service } = makeService({
      drama: dramaRow({ auditStatus: 'DRAFT' }),
      episodeList: [episodeRow({ id: 88 }), episodeRow({ id: 89 })],
    });
    await expectBiz(
      service.reorderEpisodes(CREATOR, 12, { episodeIds: [88, 88] }),
      EC.DRAMA_STATE_FORBIDS_OPERATION,
    );
  });

  it('合法排列 → 成功', async () => {
    const { service } = makeService({
      drama: dramaRow({ auditStatus: 'DRAFT' }),
      episodeList: three(),
    });
    await expect(
      service.reorderEpisodes(CREATOR, 12, { episodeIds: [90, 88, 89] }),
    ).resolves.toBeUndefined();
  });

  it('⚠️ 坑 3：**重跑 `isFree` 同步**（`epNo` 全变了）', async () => {
    const { service, updateMany } = makeService({
      drama: dramaRow({ auditStatus: 'DRAFT', freeEpisodeCount: 1 }),
      episodeList: three(),
    });
    await service.reorderEpisodes(CREATOR, 12, { episodeIds: [90, 88, 89] });
    // 2 次写回 epNo + 2 次 isFree 同步
    const isFreeCalls = updateMany.mock.calls.filter((c) =>
      'isFree' in ((c[0] as { data: Record<string, unknown> }).data ?? {}),
    );
    expect(isFreeCalls).toHaveLength(2);
  });

  it('⚠️ 写回的 `where` 里**带 `dramaId`**（纵深防御）', async () => {
    const { service, updateMany } = makeService({
      drama: dramaRow({ auditStatus: 'DRAFT' }),
      episodeList: three(),
    });
    await service.reorderEpisodes(CREATOR, 12, { episodeIds: [90, 88, 89] });
    const writeBacks = updateMany.mock.calls.filter(
      (c) => 'epNo' in ((c[0] as { data: Record<string, unknown> }).data ?? {}),
    );
    for (const c of writeBacks) {
      expect((c[0] as { where: Record<string, unknown> }).where['dramaId']).toBe(12);
    }
  });

  it.each(['APPROVED', 'PENDING'] as const)('⚠️ 剧 %s 时重排 → 20410', async (auditStatus) => {
    const { service } = makeService({
      drama: dramaRow({ auditStatus }),
      episodeList: three(),
    });
    await expectBiz(
      service.reorderEpisodes(CREATOR, 12, { episodeIds: [88, 89, 90] }),
      EC.DRAMA_STATE_FORBIDS_OPERATION,
    );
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

  it('⚠️ `vipFreeEpisodeCount` 出现在 VO 里（后台表单要回填）', async () => {
    const { service } = makeService({
      drama: dramaRow({ vipFreeEpisodeCount: 4 }),
    });
    const vo = await service.getDrama(CREATOR, 12);
    expect(vo.vipFreeEpisodeCount).toBe(4);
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
