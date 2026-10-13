import { Injectable } from '@nestjs/common';

import type { CurrentAdminEntity } from '../../../common/auth/current-actor.js';
import { SysConfigService } from '../../../common/config/sys-config.service.js';
import {
  pageResult,
  type PageResult,
} from '../../../common/dto/pagination.dto.js';
import { dateRange } from '../../../common/dto/query-transforms.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { AdminRole, type ShelfStatus } from '../../../generated/prisma/enums.js';
import type {
  IncomeRangeDto,
  ListIncomeDramasDto,
} from './dto/admin-income.dto.js';

/**
 * 创作者收入（`docs/b09-creator-income.md`）—— **完全只读**。
 *
 * ## 一、口径（产品 2026-10-12 拍板）
 *
 * ```
 * 创作者收入 = 该创作者名下剧的「金币解锁」收入
 *            = SUM(episode_unlock.coin_cost) × 100 ÷ coin_per_yuan   （单位：分，向下取整）
 * ```
 *
 * 三条边界，缺一条就会算错或算多：
 *
 * 1. **只算 `unlockType = 'COIN'`** —— VIP 权益放行**不写 `episode_unlock`**
 *    （schema 的模型注释就是这么写的），而且 VIP 是**平台级**收入，
 *    没有任何字段能把它归属到某部剧 → 本期**不进创作者账**。
 *    这里显式写 `unlockType: 'COIN'`，将来若真有 VIP 行写进来也不会被误算。
 * 2. **按「金币单价」折算，不是「实收分摊」** —— 币是充值来的，而充值套餐
 *    带赠送（`coin_order.coin_amount` 含赠送），所以这是**账面口径**：
 *    赠送越多，折算值越高于平台实收。单位取平台统一价
 *    `sys_config.coin_per_yuan`（seed = 10，即 1 元 = 10 金币）。
 * 3. **当期支付渠道只有 `MOCK`**（`enum PayChannel { MOCK }`）——
 *    数字是**模拟账**，用于把页面与口径跑通；接真支付后口径不变、
 *    数值才变成真钱。
 *
 * ## 二、权限与归属隔离（`scopeWhere`）
 *
 * | 角色 | 可见范围 |
 * |---|---|
 * | `CREATOR` | **只有自己名下剧**的收入（`drama.creatorId = admin.id`） |
 * | `SUPER_ADMIN` | 全站，按剧聚合（多一列「创作者」） |
 * | `ADMIN` | ❌ 进不来（`20102`）—— 2026-10-13「ADMIN 不看资金聚合」 |
 *
 * ⚠️ **角色判断只在控制器（能不能进）**；本服务只认「是不是 CREATOR」来收窄
 * `where`，所以「非 CREATOR」在当前实现里语义就是「能进本模块的非创作者 = 超管」。
 * 改 `b09` 的受众时，必须同时改控制器类级 `@RequireRole` 与
 * `permissions.ts` 的 `STATS_REVENUE` 注释里的三处清单。
 *
 * ⚠️ **隔离条件合并进 `where`，不是查出来再 `if`** —— 后者的典型事故是
 * 「某个接口漏写一次判断」，而接口只会越来越多。与 `b03-content` 的
 * `scopeWhere` 同一个口径。
 *
 * ⚠️ **接口没有 `creatorId` 入参，也不能加**：一旦有了它，创作者改个 URL
 * 就能看别人的账，隔离就从「结构保证」退化成「靠记得校验」。
 *
 * ## 三、口径是「已解锁即计入」，不随剧下架/退款回退
 *
 * 解锁是**永久有效**的（`episode_unlock` 无软删、无状态），剧后来下架
 * 也不影响历史收入 —— 所以本模块**不按 `shelfStatus` 过滤**，
 * 只在明细里如实回显当前上架状态，让运营自己看出「这部剧已下架但仍有历史收入」。
 * 退款在本期是**明确不做**的（`c07` §一），`CoinLedgerType.REFUND` 只是枚举保留；
 * 真做退款时，这里必须改成从流水扣减（那时的口径与现在不同，别照抄）。
 *
 * ## 四、MVP 直接聚合，不建汇总表
 *
 * 与 `b06` §5.5 同一判断：数据量小，直接 `SUM` 没问题。按剧聚合的
 * **排序与分页在内存里做**（组数 = 产生过收入的剧数，量级远小于解锁行数）。
 * 涨到十万级解锁后要加 `daily_stats` 汇总表 —— 但**接口形态（区间 + 分页）不变**。
 */

/** `coin_per_yuan` 取不到时的兜底（与 `config-schema.ts` 的默认值一致） */
const DEFAULT_COIN_PER_YUAN = 10;

/** 收入口径标识。前端据此决定展示哪段口径说明，不要靠猜 */
export type IncomeBasis = 'EPISODE_UNLOCK';

/**
 * 金币 → 分。**纯函数，单测直接打它。**
 *
 * ⚠️ **先合计再折算一次**（不是逐条 floor 后累加）—— 逐条折算会把
 * 每条的小数部分各扔掉一次，1000 条解锁能丢掉几十金币对应的钱，
 * 而两个页面的数字还会互相对不上（概览按合计、明细按逐条）。
 *
 * ⚠️ 只有**向下取整**：单位是分，宁可少算一分也不虚报。
 */
export function coinToCents(coins: number, coinPerYuan: number): number {
  if (!Number.isFinite(coins) || coins <= 0) return 0;
  const rate =
    Number.isFinite(coinPerYuan) && coinPerYuan >= 1
      ? coinPerYuan
      : DEFAULT_COIN_PER_YUAN;
  return Math.floor((coins * 100) / rate);
}

/** `GET /overview` 的响应 */
export interface IncomeOverviewVo {
  /** 区间收入（分） */
  revenueCents: number;
  /** 区间解锁笔数（**笔**，同一人解锁两集算两笔） */
  unlockCount: number;
  /** 区间去重解锁用户数（同一人解锁多集只算一个） */
  payerCount: number;
  /** 区间内产生过收入的剧数 */
  dramaCount: number;
  /**
   * **累计**收入（分），**不受区间影响**。
   *
   * ⚠️ 与 `revenueCents` 是两次查询：区间为空（没传日期）时两者相等，
   * 传了区间就会不同。前端必须把两者分开展示，别当成同一个数。
   */
  totalRevenueCents: number;
  /** 折算参数回显：1 元 = N 金币。前端在口径说明里要用它，别自己写死 10 */
  coinPerYuan: number;
  /** 口径标识，固定 `EPISODE_UNLOCK` */
  basis: IncomeBasis;
}

/** `GET /dramas` 的行：一部剧一条 */
export interface DramaIncomeVo {
  dramaId: number;
  title: string;
  cover: string;
  creatorId: number;
  /** `ADMIN` / 超管看全站时靠它区分归属；创作者看自己时就是自己 */
  creatorNickname: string;
  /** 当前上架状态。**收入与它无关**（历史已赚），只作提示 */
  shelfStatus: ShelfStatus;
  /** 该剧区间内的解锁笔数 */
  unlockCount: number;
  /** 该剧区间内消耗的金币合计（**金币数，不是钱**） */
  coinCost: number;
  /** 折算后的收入（分） */
  revenueCents: number;
  /** 区间内最后一笔解锁时间；区间内无数据时不会出现在列表里 */
  lastUnlockAt: Date;
}

@Injectable()
export class AdminIncomeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sysConfig: SysConfigService,
  ) {}

  // ══════════════════════════ 收入概览 ══════════════════════════

  /** `GET /overview` */
  async getOverview(
    admin: CurrentAdminEntity,
    query: IncomeRangeDto,
  ): Promise<IncomeOverviewVo> {
    const range = dateRange(query.startDate, query.endDate);

    // 折算单价必须**先拿到**再算钱 —— 它是口径的一部分，不是展示层的换算。
    const coinPerYuan = await this.sysConfig.get('coin_per_yuan');

    const [rangeAgg, totalAgg, unlockCount, payers, dramas] = await Promise.all([
      this.prisma.episodeUnlock.aggregate({
        where: this.scopeWhere(admin, range),
        _sum: { coinCost: true },
      }),
      // ⚠️ 累计口径：**不带区间**，但**仍带归属隔离** ——
      //    漏了 scopeWhere 就是「创作者看到全站累计」，属于越权。
      this.prisma.episodeUnlock.aggregate({
        where: this.scopeWhere(admin),
        _sum: { coinCost: true },
      }),
      this.prisma.episodeUnlock.count({ where: this.scopeWhere(admin, range) }),
      // `distinct` 由数据库侧去重（`SELECT DISTINCT user_id`），
      // 这里只要「有多少人」，不关心是谁
      this.prisma.episodeUnlock.findMany({
        where: this.scopeWhere(admin, range),
        select: { userId: true },
        distinct: ['userId'],
      }),
      this.prisma.episodeUnlock.findMany({
        where: this.scopeWhere(admin, range),
        select: { dramaId: true },
        distinct: ['dramaId'],
      }),
    ]);

    return {
      revenueCents: coinToCents(rangeAgg._sum?.coinCost ?? 0, coinPerYuan),
      unlockCount,
      payerCount: payers.length,
      dramaCount: dramas.length,
      totalRevenueCents: coinToCents(
        totalAgg._sum?.coinCost ?? 0,
        coinPerYuan,
      ),
      coinPerYuan,
      basis: 'EPISODE_UNLOCK',
    };
  }

  // ══════════════════════════ 按剧明细 ══════════════════════════

  /** `GET /dramas` */
  async listDramas(
    admin: CurrentAdminEntity,
    query: ListIncomeDramasDto,
  ): Promise<PageResult<DramaIncomeVo>> {
    const range = dateRange(query.startDate, query.endDate);

    const [groups, coinPerYuan] = await Promise.all([
      this.prisma.episodeUnlock.groupBy({
        by: ['dramaId'],
        where: this.scopeWhere(admin, range),
        _sum: { coinCost: true },
        _count: { _all: true },
        _max: { createdAt: true },
      }),
      this.sysConfig.get('coin_per_yuan'),
    ]);

    /**
     * ⚠️ **排序与分页在内存里做**（组数 = 产生过收入的剧数）。
     * `groupBy` 的 `skip`/`take` 要配 `orderBy` 且排序键不能是聚合值，
     * 而这里恰好要按**收入降序**排 —— 与其绕一圈，不如聚合完再切。
     * 次序必须**稳定**（金额相同按 `dramaId` 升序），否则翻页会漏行/重复。
     */
    const rows = groups
      .map((g) => ({
        dramaId: g.dramaId,
        coinCost: g._sum.coinCost ?? 0,
        unlockCount: g._count._all,
        lastUnlockAt: g._max.createdAt,
      }))
      .sort((a, b) => b.coinCost - a.coinCost || a.dramaId - b.dramaId);

    const total = rows.length;
    const page = rows.slice(query.skip, query.skip + query.take);

    // 没有数据时**不要**发一次 `in: []` 的空查询
    const dramas = page.length
      ? await this.prisma.drama.findMany({
          where: { id: { in: page.map((r) => r.dramaId) } },
          select: {
            id: true,
            title: true,
            cover: true,
            creatorId: true,
            shelfStatus: true,
            // 创作者的展示名取 `nickname`（`AdminUser.username` 是登录名，不对外展示）
            creator: { select: { nickname: true } },
          },
        })
      : [];
    const byId = new Map(dramas.map((d) => [d.id, d]));

    const list: DramaIncomeVo[] = [];
    for (const row of page) {
      const drama = byId.get(row.dramaId);
      // `episode_unlock.dramaId` 是 RESTRICT 外键，且剧**不允许删除**
      // （`b03` 的 20424），所以这里取不到只可能是有人直接改库 ——
      // 与其编一个空标题，不如如实跳过，避免前端出现「无名剧行」。
      if (!drama) continue;
      list.push({
        dramaId: row.dramaId,
        title: drama.title,
        cover: drama.cover,
        creatorId: drama.creatorId,
        creatorNickname: drama.creator.nickname,
        shelfStatus: drama.shelfStatus,
        unlockCount: row.unlockCount,
        coinCost: row.coinCost,
        revenueCents: coinToCents(row.coinCost, coinPerYuan),
        // 区间内每行都有 `createdAt`（NOT NULL），`_max` 只可能在被过滤后为空；
        // 但能进 `rows` 就说明区间内有数据，所以这里非空。
        lastUnlockAt: row.lastUnlockAt ?? new Date(0),
      });
    }

    return pageResult(list, total, query);
  }

  // ══════════════════════════ 内部 ══════════════════════════

  /**
   * 归属隔离 + 收入口径的**唯一**构造点。
   *
   * 三个条件缺一不可，且**所有查询都必须走这里**（概览 5 次、明细 1 次）——
   * 任何一处自己手写 `where` 都可能漏掉 `scopeWhere`，
   * 而「创作者看到全站数字」这种事故不会有任何报错。
   */
  private scopeWhere(
    admin: CurrentAdminEntity,
    range?: Prisma.DateTimeFilter,
  ): Prisma.EpisodeUnlockWhereInput {
    return {
      unlockType: 'COIN',
      ...(range ? { createdAt: range } : {}),
      ...(admin.role === AdminRole.CREATOR
        ? { drama: { creatorId: admin.id } }
        : {}),
    };
  }
}
