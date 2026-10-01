import { describe, expect, it, vi } from 'vitest';

import { DramaStatusService, type Tx } from './drama-status.service.js';
import type { AuditStatus, ShelfStatus } from '../../../generated/prisma/enums.js';

/**
 * `recompute` 单测。
 *
 * ⚠️ **这里测的是全项目最容易写错的一段派生逻辑。** 它的早退条件曾经用
 * `publishedAt !== null` 单独判定，而那条规则会让「下架重审」**永久死锁**：
 * 剧上线过 → 下架 → 撤回（剧变 `DRAFT`，`publishedAt` 保留）→ 重新提审 →
 * 审核通过 → `recompute` 每次都早退 → **剧永远回不到 `APPROVED`**。
 * 而重新上架要求 `APPROVED`、再撤回要求 `PENDING`/`APPROVED+OFFLINE`、
 * 提交因集已 `APPROVED` 不命中、删除因有用户数据被拒 —— **没有任何出路**。
 * 连 `b04` 的「重算修复」接口调的也是本方法，一起被挡住。
 *
 * 所以第一组用例全部围绕「早退条件到底该是什么」。
 */

interface FakeDrama {
  id: number;
  auditStatus: AuditStatus;
  shelfStatus: ShelfStatus;
  publishedAt: Date | null;
}

const PUBLISHED = new Date('2026-01-01T00:00:00Z');

/**
 * 允许上线的调用（**只该是「提交 / 审核」这类显式发布意图**）。
 * 内容编辑（新增集、删除集）一律传 `{ allowPublish: false }`。
 */
const PUBLISH = { allowPublish: true } as const;
const NO_PUBLISH = { allowPublish: false } as const;

function makeTx(opts: {
  drama: FakeDrama;
  counts?: Partial<Record<AuditStatus, number>>;
  /** 分支 ④ 找「最近一条带 remark 的驳回」时返回的值 */
  rejectedRemark?: string | null;
}) {
  const update = vi.fn(
    async (args: {
      where: { id: number };
      data: Record<string, unknown>;
      select: unknown;
    }): Promise<FakeDrama> => ({
      ...opts.drama,
      ...(args.data as Partial<FakeDrama>),
    }),
  );
  const count = vi.fn(
    async (args: { where: { auditStatus: AuditStatus } }) =>
      opts.counts?.[args.where.auditStatus] ?? 0,
  );
  const findFirst = vi.fn(async () => ({
    auditRemark: opts.rejectedRemark ?? null,
  }));

  const tx = {
    drama: {
      findUniqueOrThrow: vi.fn(async () => opts.drama),
      update,
    },
    dramaEpisode: { count, findFirst },
  } as unknown as Tx;

  return { tx, update, count };
}

function service() {
  // 本方法不依赖构造注入的任何东西 —— 它是纯派生逻辑
  return new DramaStatusService();
}

function drama(over: Partial<FakeDrama> = {}): FakeDrama {
  return {
    id: 12,
    auditStatus: 'DRAFT',
    shelfStatus: 'OFFLINE',
    publishedAt: null,
    ...over,
  };
}

describe('DramaStatusService.recompute', () => {
  describe('⚠️ 分支 ① 的早退条件（死锁就在这一行）', () => {
    it('已上线且在架 → 早退，不动剧状态', async () => {
      const { tx, update } = makeTx({
        drama: drama({
          auditStatus: 'APPROVED',
          shelfStatus: 'ONLINE',
          publishedAt: PUBLISHED,
        }),
      });
      const r = await service().recompute(tx, 12, PUBLISH);
      expect(update).not.toHaveBeenCalled();
      expect(r).toEqual({
        dramaId: 12,
        auditStatus: 'APPROVED',
        shelfStatus: 'ONLINE',
        publishedAt: PUBLISHED,
      });
    });

    it('已下线（APPROVED + OFFLINE）→ 也早退 —— 超管下架后剧状态不该被派生推翻', async () => {
      const { tx, update } = makeTx({
        drama: drama({
          auditStatus: 'APPROVED',
          shelfStatus: 'OFFLINE',
          publishedAt: PUBLISHED,
        }),
      });
      await service().recompute(tx, 12, PUBLISH);
      expect(update).not.toHaveBeenCalled();
    });

    it('⚠️ **曾经上线过但已被撤回（DRAFT）→ 不能早退**，否则「下架重审」永久死锁', async () => {
      // 这是那条死锁的核心用例。去掉 `auditStatus === 'APPROVED'` 这一半
      // （即退回 `if (publishedAt !== null) return`）本条会红。
      const { tx, update } = makeTx({
        drama: drama({ auditStatus: 'DRAFT', publishedAt: PUBLISHED }),
        counts: { PENDING: 3 },
      });
      const r = await service().recompute(tx, 12, PUBLISH);

      expect(update).toHaveBeenCalledTimes(1);
      expect(r.auditStatus).toBe('PENDING');
    });

    it('⚠️ 撤回 → 重新提审 → 审核通过：**剧回到 ONLINE**（死锁解开的完整路径）', async () => {
      const { tx } = makeTx({
        drama: drama({ auditStatus: 'PENDING', publishedAt: PUBLISHED }),
        counts: { APPROVED: 5 },
      });
      const r = await service().recompute(tx, 12, PUBLISH);

      expect(r.auditStatus).toBe('APPROVED');
      expect(r.shelfStatus).toBe('ONLINE');
    });

    it('⚠️ 重新上线**不重置** `publishedAt`（首发时间是既成事实）', async () => {
      const { tx, update } = makeTx({
        drama: drama({ auditStatus: 'DRAFT', publishedAt: PUBLISHED }),
        counts: { APPROVED: 5 },
      });
      await service().recompute(tx, 12, PUBLISH);

      const data = update.mock.calls[0]![0].data as { publishedAt: Date };
      // 直接写 `new Date()` 会把首发时间刷成今天，污染 c03 的新剧榜
      // （publishedAt DESC）与飙升榜（playCount / daysSince(publishedAt)）
      expect(data.publishedAt).toBe(PUBLISHED);
    });

    it('首次上线才设置 `publishedAt`', async () => {
      const { tx, update } = makeTx({
        drama: drama({ publishedAt: null }),
        counts: { APPROVED: 2 },
      });
      await service().recompute(tx, 12, PUBLISH);
      const data = update.mock.calls[0]![0].data as { publishedAt: Date };
      expect(data.publishedAt).toBeInstanceOf(Date);
    });
  });

  describe('分支 ②：有待审的集', () => {
    it('剧置 PENDING + OFFLINE', async () => {
      const { tx } = makeTx({ drama: drama(), counts: { PENDING: 1 } });
      const r = await service().recompute(tx, 12, PUBLISH);
      expect(r.auditStatus).toBe('PENDING');
      expect(r.shelfStatus).toBe('OFFLINE');
    });

    it('⚠️ 一并清 `auditRemark` —— 否则会显示一条**过期的驳回理由**', async () => {
      const { tx, update } = makeTx({ drama: drama(), counts: { PENDING: 1 } });
      await service().recompute(tx, 12, PUBLISH);
      expect(update.mock.calls[0]![0].data).toMatchObject({ auditRemark: null });
    });

    it('待审优先于草稿（同时存在时走 ②）', async () => {
      const { tx } = makeTx({
        drama: drama(),
        counts: { PENDING: 1, DRAFT: 5 },
      });
      expect((await service().recompute(tx, 12, PUBLISH)).auditStatus).toBe('PENDING');
    });
  });

  describe('分支 ③：只有草稿集', () => {
    it('剧退回 DRAFT + OFFLINE', async () => {
      const { tx } = makeTx({
        drama: drama({ auditStatus: 'APPROVED' }),
        counts: { DRAFT: 2 },
      });
      const r = await service().recompute(tx, 12, PUBLISH);
      expect(r.auditStatus).toBe('DRAFT');
      expect(r.shelfStatus).toBe('OFFLINE');
    });

    it('也清 `auditRemark`', async () => {
      const { tx, update } = makeTx({
        drama: drama({ auditStatus: 'REJECTED' }),
        counts: { DRAFT: 1 },
      });
      await service().recompute(tx, 12, PUBLISH);
      expect(update.mock.calls[0]![0].data).toMatchObject({ auditRemark: null });
    });
  });

  describe('分支 ④：有驳回、无待审、无草稿', () => {
    it('剧置 REJECTED + OFFLINE，并带上最近一条驳回理由', async () => {
      const { tx } = makeTx({
        drama: drama(),
        counts: { REJECTED: 2 },
        rejectedRemark: '画面有水印',
      });
      const r = await service().recompute(tx, 12, PUBLISH);
      expect(r.auditStatus).toBe('REJECTED');
      expect(r.shelfStatus).toBe('OFFLINE');
    });

    it('驳回理由取最近一条带 remark 的集（供列表页展示）', async () => {
      const { tx, update } = makeTx({
        drama: drama(),
        counts: { REJECTED: 2 },
        rejectedRemark: '封面不合规',
      });
      await service().recompute(tx, 12, PUBLISH);
      expect(update.mock.calls[0]![0].data).toMatchObject({
        auditRemark: '封面不合规',
      });
    });

    it('没有带理由的驳回集时 `auditRemark` 落 null（不报错）', async () => {
      const { tx, update } = makeTx({
        drama: drama(),
        counts: { REJECTED: 1 },
        rejectedRemark: null,
      });
      await service().recompute(tx, 12, PUBLISH);
      expect(update.mock.calls[0]![0].data).toMatchObject({ auditRemark: null });
    });
  });

  describe('分支 ⑤：全部通过 → 上线', () => {
    it('置 APPROVED + ONLINE', async () => {
      const { tx } = makeTx({ drama: drama(), counts: { APPROVED: 3 } });
      const r = await service().recompute(tx, 12, PUBLISH);
      expect(r.auditStatus).toBe('APPROVED');
      expect(r.shelfStatus).toBe('ONLINE');
    });
  });

  describe('⚠️ `allowPublish: false` —— 内容编辑不得让剧上线', () => {
    /**
     * 产品规则（2026-09-30）：**上线必须经过审核**。
     *
     * 反例（M2）：剧有 E1(已过审)、E2(被驳回)，剧是 `REJECTED`。
     * 创作者删掉 E2 → 计数变成 approved=1、其余全 0 → 分支 ⑤ 命中
     * → **剧自动上线**，而 §5.4 的六项提交前置一道都没跑；
     * `publishedAt` 一落库，定价又被硬规则 2 永久锁死。
     */
    it('⚠️ 全部集都已过审，但 `allowPublish: false` → **不上线**', async () => {
      const { tx, update } = makeTx({
        drama: drama({ auditStatus: 'REJECTED', publishedAt: null }),
        counts: { APPROVED: 3 },
      });
      const r = await service().recompute(tx, 12, NO_PUBLISH);

      expect(update).not.toHaveBeenCalled();
      expect(r.auditStatus).toBe('REJECTED');
      expect(r.publishedAt).toBeNull();
    });

    it('同一状态传 `allowPublish: true` → 才上线（对照组）', async () => {
      const { tx } = makeTx({
        drama: drama({ auditStatus: 'REJECTED', publishedAt: null }),
        counts: { APPROVED: 3 },
      });
      const r = await service().recompute(tx, 12, PUBLISH);
      expect(r.auditStatus).toBe('APPROVED');
      expect(r.shelfStatus).toBe('ONLINE');
    });

    it('⚠️ **往下推仍然允许** —— `allowPublish: false` 只挡上线', async () => {
      // 删掉最后一个被驳回的集之后，剧该退到 DRAFT 就该退
      const { tx } = makeTx({
        drama: drama({ auditStatus: 'REJECTED' }),
        counts: { DRAFT: 1 },
      });
      const r = await service().recompute(tx, 12, NO_PUBLISH);
      expect(r.auditStatus).toBe('DRAFT');
    });
  });

  describe('分支 ⑥：一集都没有', () => {
    it('⚠️ **不动剧状态** —— `approved > 0` 那一半不能省', async () => {
      // 一部一集都没有的剧不该被置为在线。提审校验要求至少 1 集，
      // 但本方法是独立调用的（b04 也会调），要自己兜住
      const { tx, update } = makeTx({ drama: drama() });
      const r = await service().recompute(tx, 12, PUBLISH);
      expect(update).not.toHaveBeenCalled();
      expect(r.auditStatus).toBe('DRAFT');
    });
  });

  describe('返回值形状（b04 的响应契约）', () => {
    it('⚠️ 字段名是 `dramaId` 不是 `id`', async () => {
      const { tx } = makeTx({ drama: drama() });
      const r = await service().recompute(tx, 12, PUBLISH);
      expect(r).toHaveProperty('dramaId', 12);
      expect(r).not.toHaveProperty('id');
    });

    it('⚠️ 早退分支也要带上全部状态字段（不能是 undefined）', async () => {
      // 早退与「⑥ 不动」会**原样返回**查出来的行 —— 若 select 漏了字段，
      // 那些键会在 JSON 里**整个消失**，b04 的响应就会时有时无
      const { tx } = makeTx({
        drama: drama({
          auditStatus: 'APPROVED',
          shelfStatus: 'ONLINE',
          publishedAt: PUBLISHED,
        }),
      });
      const r = await service().recompute(tx, 12, PUBLISH);
      for (const k of ['dramaId', 'auditStatus', 'shelfStatus', 'publishedAt']) {
        expect(r, k).toHaveProperty(k);
        // ⚠️ 要跨 `unknown` —— `DramaStatusVo` 没有索引签名，直接转会 TS2352
        expect((r as unknown as Record<string, unknown>)[k], k).not.toBeUndefined();
      }
    });
  });
});
