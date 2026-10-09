import { Injectable } from '@nestjs/common';

import { EC } from '../../../common/constants/error-code.js';
import {
  pageResult,
  type PageResult,
} from '../../../common/dto/pagination.dto.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import type { OrderStatus, PayChannel } from '../../../generated/prisma/enums.js';
import type { ListTradeOrdersDto, TradeStatsQueryDto } from './dto/trade.dto.js';

/**
 * 订单查询（`docs/b06-trade.md`）—— **完全只读**。
 *
 * ## ⚠️ 订单是只读凭证（§一）
 *
 * 本 Service **没有任何写方法**：不退款、不取消、不补单、不改状态。
 * 产品口径是「后台暂不支持退款」，`CoinLedgerType.REFUND` 只是枚举保留。
 * 订单一旦产生，金额 / 天数 / 状态全部由 C 端 `c07-trade` 的状态机负责 ——
 * 后台只负责**看**与**对账**。
 *
 * ## ⚠️ 列表按 `createdAt`、统计按 `paidAt`（§5.3 / §5.4）
 *
 * 这是两个**不同**的口径，不要因为「看起来一样」就统一：
 *
 * | 场景 | 口径 | 理由 |
 * |---|---|---|
 * | 列表筛选 `startDate`/`endDate` | `createdAt` | §5.3 明写「按 `createdAt` 区间」——运营找的是「这批单」 |
 * | `/stats` 收入 | `paidAt` | 用户可能今天下单明天付款，收入要落在**收到钱**那天 |
 *
 * mock 支付下两者相同，接真支付后立刻分叉 —— 所以测试里要靠
 * `paidAt != createdAt` 的数据才能验出这条（见 `.spec.ts`）。
 */

/** 订单号前缀：`V` = VIP 订单，`C` = 金币订单（同 `c07-trade` §5.7） */
const ORDER_PREFIX = { VIP: 'V', COIN: 'C' } as const;

/** 一天毫秒数 */
const DAY_MS = 86_400_000;

export interface VipOrderVo {
  orderNo: string;
  userId: number;
  userNickname: string;
  /** 套餐 id：§5.1 里「历史订单能追溯当时买的是什么」的锚点 */
  planId: number;
  planName: string;
  amountCents: number;
  /** 下单时的天数**快照**（改套餐后不变，§5.2） */
  days: number;
  status: OrderStatus;
  payChannel: PayChannel;
  paidAt: Date | null;
  startAt: Date | null;
  endAt: Date | null;
  /** 列表的筛选维度就是它（§5.3），所以必须回给前端 */
  createdAt: Date;
}

export interface CoinOrderVo {
  orderNo: string;
  userId: number;
  userNickname: string;
  planId: number;
  planName: string;
  /** 实际到账金币（含赠送）的**快照**（§5.2 同理） */
  coinAmount: number;
  amountCents: number;
  status: OrderStatus;
  payChannel: PayChannel;
  paidAt: Date | null;
  createdAt: Date;
}

/**
 * `GET /orders/:orderNo` 的响应。
 *
 * ⚠️ 这条路由**不区分订单类型**（路径里没有 `vip` / `coin` 字样），
 * 所以必须有一个判别字段 + **不适用的字段显式给 `null`**
 * （`s00-common` §8.1：空值是 `null`，不是省略）。
 *
 * 字段名与 `c07-trade` 的 `OrderVo` 逐字一致 —— 同一张订单，
 * C 端和 B 端返回同一个形状，前端可以复用同一份类型。
 */
export interface TradeOrderDetailVo {
  orderNo: string;
  orderType: 'VIP' | 'COIN';
  userId: number;
  userNickname: string;
  planId: number;
  planName: string;
  amountCents: number;
  status: OrderStatus;
  payChannel: PayChannel;
  paidAt: Date | null;
  createdAt: Date;
  /** 以下四个字段是**类型专属**：不适用的显式 `null` */
  days: number | null;
  startAt: Date | null;
  endAt: Date | null;
  coinAmount: number | null;
}

/** `GET /stats` 的响应（§二 示例） */
export interface TradeStatsVo {
  vipRevenueCents: number;
  vipOrderCount: number;
  coinRevenueCents: number;
  coinOrderCount: number;
  coinConsumed: number;
  unlockCount: number;
  /** 区间总收入 ÷ 区间去重付费用户数（口径见 `getStats`）；单位**分** */
  arpu: number;
}

const VIP_ORDER_SELECT = {
  orderNo: true,
  userId: true,
  planId: true,
  amountCents: true,
  days: true,
  status: true,
  payChannel: true,
  paidAt: true,
  startAt: true,
  endAt: true,
  createdAt: true,
  plan: { select: { name: true } },
  user: { select: { nickname: true } },
} satisfies Prisma.VipOrderSelect;

const COIN_ORDER_SELECT = {
  orderNo: true,
  userId: true,
  planId: true,
  coinAmount: true,
  amountCents: true,
  status: true,
  payChannel: true,
  paidAt: true,
  createdAt: true,
  plan: { select: { name: true } },
  user: { select: { nickname: true } },
} satisfies Prisma.CoinOrderSelect;

/** 两张订单表结构对齐的筛选部分（不含各自的 select） */
interface OrderFilter {
  status?: OrderStatus;
  payChannel?: PayChannel;
  orderNo?: string;
  createdAt?: Prisma.DateTimeFilter;
  user?: Prisma.UserWhereInput;
}

/**
 * `startDate` / `endDate` → Prisma 区间。
 *
 * ## ⚠️ `endDate` 传「日期」时按**含当天**处理
 *
 * 后台日期选择器给的是 `2026-09-30`（= `2026-09-30T00:00:00.000Z`）。
 * 直接当上界会**把当天 00:00 之后产生的订单全部漏掉** —— 对账时会
 * 出现「明明有 20 单，筛选出 0 单」这种极难自查的问题。
 * 所以落在 UTC 零点的 `endDate` 自动补到当天 `23:59:59.999Z`。
 *
 * 时间语义沿用 Prisma 的 **UTC 读写**口径（库里的 `DATETIME` 是 UTC 墙上时间，
 * 见 `c07-trade` 里 `UTC_TIMESTAMP()` 那段实测记录）。
 */
function dateRange(
  start?: Date,
  end?: Date,
): Prisma.DateTimeFilter | undefined {
  if (!start && !end) return undefined;
  const filter: Prisma.DateTimeFilter = {};
  if (start) filter.gte = start;
  if (end) {
    const atMidnightUtc =
      end.getUTCHours() === 0 &&
      end.getUTCMinutes() === 0 &&
      end.getUTCSeconds() === 0 &&
      end.getUTCMilliseconds() === 0;
    filter.lte = atMidnightUtc ? new Date(end.getTime() + DAY_MS - 1) : end;
  }
  return filter;
}

@Injectable()
export class AdminTradeOrderService {
  constructor(private readonly prisma: PrismaService) {}

  // ══════════════════════════ 列表 ══════════════════════════

  /** `GET /vip-orders` */
  async listVipOrders(
    query: ListTradeOrdersDto,
  ): Promise<PageResult<VipOrderVo>> {
    const where = this.buildFilter(query);
    const [rows, total] = await Promise.all([
      this.prisma.vipOrder.findMany({
        where,
        // 没有稳定的次序，同 `createdAt` 的两条会在翻页时重复或漏掉
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: query.skip,
        take: query.take,
        select: VIP_ORDER_SELECT,
      }),
      this.prisma.vipOrder.count({ where }),
    ]);
    return pageResult(
      rows.map((row) => ({
        orderNo: row.orderNo,
        userId: row.userId,
        userNickname: row.user.nickname,
        planId: row.planId,
        planName: row.plan.name,
        amountCents: row.amountCents,
        days: row.days,
        status: row.status,
        payChannel: row.payChannel,
        paidAt: row.paidAt,
        startAt: row.startAt,
        endAt: row.endAt,
        createdAt: row.createdAt,
      })),
      total,
      query,
    );
  }

  /** `GET /coin-orders` */
  async listCoinOrders(
    query: ListTradeOrdersDto,
  ): Promise<PageResult<CoinOrderVo>> {
    const where = this.buildFilter(query);
    const [rows, total] = await Promise.all([
      this.prisma.coinOrder.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: query.skip,
        take: query.take,
        select: COIN_ORDER_SELECT,
      }),
      this.prisma.coinOrder.count({ where }),
    ]);
    return pageResult(
      rows.map((row) => ({
        orderNo: row.orderNo,
        userId: row.userId,
        userNickname: row.user.nickname,
        planId: row.planId,
        planName: row.plan.name,
        coinAmount: row.coinAmount,
        amountCents: row.amountCents,
        status: row.status,
        payChannel: row.payChannel,
        paidAt: row.paidAt,
        createdAt: row.createdAt,
      })),
      total,
      query,
    );
  }

  // ══════════════════════════ 详情 ══════════════════════════

  /**
   * `GET /orders/:orderNo`。
   *
   * 订单号前缀决定查哪张表（`V` / `C`，同 `c07-trade` §5.7）。
   * 前缀不认识 → 直接 `21303`，**不回显「订单号规则」的细节**
   * （与 `c07` 的 `mockPay` 同一处理：不泄露内部约定）。
   */
  async getOrderDetail(orderNo: string): Promise<TradeOrderDetailVo> {
    if (orderNo.startsWith(ORDER_PREFIX.VIP)) {
      const row = await this.prisma.vipOrder.findUnique({
        where: { orderNo },
        select: VIP_ORDER_SELECT,
      });
      if (!row) throw new BizException(EC.ORDER_NOT_FOUND_ADMIN);
      return {
        orderNo: row.orderNo,
        orderType: 'VIP',
        userId: row.userId,
        userNickname: row.user.nickname,
        planId: row.planId,
        planName: row.plan.name,
        amountCents: row.amountCents,
        status: row.status,
        payChannel: row.payChannel,
        paidAt: row.paidAt,
        createdAt: row.createdAt,
        days: row.days,
        startAt: row.startAt,
        endAt: row.endAt,
        coinAmount: null,
      };
    }

    if (orderNo.startsWith(ORDER_PREFIX.COIN)) {
      const row = await this.prisma.coinOrder.findUnique({
        where: { orderNo },
        select: COIN_ORDER_SELECT,
      });
      if (!row) throw new BizException(EC.ORDER_NOT_FOUND_ADMIN);
      return {
        orderNo: row.orderNo,
        orderType: 'COIN',
        userId: row.userId,
        userNickname: row.user.nickname,
        planId: row.planId,
        planName: row.plan.name,
        amountCents: row.amountCents,
        status: row.status,
        payChannel: row.payChannel,
        paidAt: row.paidAt,
        createdAt: row.createdAt,
        days: null,
        startAt: null,
        endAt: null,
        coinAmount: row.coinAmount,
      };
    }

    throw new BizException(EC.ORDER_NOT_FOUND_ADMIN);
  }

  // ══════════════════════════ 收入概览 ══════════════════════════

  /**
   * `GET /stats`（§5.4 的对账口径）。
   *
   * ```
   * vipRevenueCents  = SUM(amount_cents) WHERE status='PAID' AND paid_at  ∈ 区间
   * coinRevenueCents = SUM(amount_cents) WHERE status='PAID' AND paid_at  ∈ 区间
   * coinConsumed     = SUM(-change)      FROM coin_ledger WHERE type='UNLOCK' AND created_at ∈ 区间
   * unlockCount      = COUNT(*)          FROM episode_unlock WHERE created_at ∈ 区间
   * ```
   *
   * ⚠️ **`coinConsumed` 一律从 `coin_ledger` 统计，不从 `episode_unlock`**（§5.4）——
   * `episode_unlock` 只记金币解锁，而 `coin_ledger` 才是一切金币变动的唯一真相
   * （`ADMIN_ADJUST` / `REFUND` 将来都只进流水）。
   *
   * ⚠️ **`vipRevenueCents` 按 `paidAt`、不是 `createdAt`** —— 本方法里
   * 订单两张表用 `paidAt`、流水与解锁用 `createdAt`，是**有意**的不对称。
   *
   * ## `arpu` 的口径（⚠️ 契约示例自相矛盾，已上报 Lead）
   *
   * `b06-trade.md:49` 的例子是 `vipRevenue 200000 / vipOrderCount 20 /
   * coinRevenue 180000 / coinOrderCount 30 / arpu 6333`。
   * 但 `(200000 + 180000) / (20 + 30) = 7600 ≠ 6333`，而 `380000 / 6333 ≈ 60`
   * —— 60 这个分母既不是订单数（50）也不可能是「付费用户数」
   * （订单只有 50 张，去重用户数必然 ≤ 50）。**示例的数字凑不出任何一个
   * 自洽的公式**，因此这里按**字段名**取最标准的定义：
   *
   * ```
   * arpu = 区间总收入（分） ÷ 区间内去重付费用户数
   * ```
   *
   * 「付费用户」= `vip_order` 与 `coin_order` 里 `status='PAID'` 的 `userId` 并集
   * （同一个人既充金币又买会员只算一个）。这也是 `§三` 允许的数据源里
   * 唯一能定义「用户数」的口径 —— `user` 表在本模块只用来读昵称。
   *
   * 取**向下取整**：单位是分，宁可少算一分也不虚报。分母为 0 → `0`
   * （不返回 `NaN` / `null`）。
   *
   * ⚠️ 这条口径**需要 Lead 与产品确认**：契约没有写死公式，
   * 示例又与任何公式都对不上（详见交付说明）。
   */
  async getStats(query: TradeStatsQueryDto): Promise<TradeStatsVo> {
    const range = dateRange(query.startDate, query.endDate);

    // 订单：口径 = paidAt；金币消耗与解锁：口径 = createdAt。
    // ⚠️ 这里**不标注** `Prisma.VipOrderWhereInput`：两张订单表的 where
    //    类型不互相兼容（各自带自己的关系字段），标注了就没法同传给
    //    `vipOrder` 与 `coinOrder`。让 TS 按字面量推断，两边都能收。
    const paidWhere = {
      status: 'PAID' as const,
      ...(range ? { paidAt: range } : {}),
    };
    const ledgerWhere: Prisma.CoinLedgerWhereInput = {
      type: 'UNLOCK',
      ...(range ? { createdAt: range } : {}),
    };
    const unlockWhere: Prisma.EpisodeUnlockWhereInput = range
      ? { createdAt: range }
      : {};

    // ⚠️ MVP 直接聚合（§5.5）：数据涨到十万级后换 `daily_stats` 汇总表，
    //    但**接口形态（按日期区间查）不变**，换实现不影响前端。
    const [
      vipSum,
      vipCount,
      coinSum,
      coinCount,
      ledgerSum,
      unlockCount,
      vipPayers,
      coinPayers,
    ] = await Promise.all([
      this.prisma.vipOrder.aggregate({
        where: paidWhere,
        _sum: { amountCents: true },
      }),
      this.prisma.vipOrder.count({ where: paidWhere }),
      this.prisma.coinOrder.aggregate({
        where: paidWhere,
        _sum: { amountCents: true },
      }),
      this.prisma.coinOrder.count({ where: paidWhere }),
      this.prisma.coinLedger.aggregate({
        where: ledgerWhere,
        _sum: { change: true },
      }),
      this.prisma.episodeUnlock.count({ where: unlockWhere }),
      // `distinct` 由数据库侧去重（`SELECT DISTINCT user_id`），
      // 这里只需要「有多少人」，不关心是谁
      this.prisma.vipOrder.findMany({
        where: paidWhere,
        select: { userId: true },
        distinct: ['userId'],
      }),
      this.prisma.coinOrder.findMany({
        where: paidWhere,
        select: { userId: true },
        distinct: ['userId'],
      }),
    ]);

    const vipRevenueCents = vipSum._sum?.amountCents ?? 0;
    const coinRevenueCents = coinSum._sum?.amountCents ?? 0;
    // 跨两张表去重：同一个人既买会员又充金币，只能算一个付费用户
    const payerCount = new Set(
      [...vipPayers, ...coinPayers].map((row) => row.userId),
    ).size;

    return {
      vipRevenueCents,
      vipOrderCount: vipCount,
      coinRevenueCents,
      coinOrderCount: coinCount,
      // 流水的 UNLOCK 是负数（出账），`SUM(-change)` 即取反。
      // ⚠️ `|| 0` 是必须的：`-0` 在 `Object.is` 语义下不等于 `0`，
      //    会让「空库时全 0」的断言与 JSON 序列化出现 `-0` 这种脏值。
      coinConsumed: -(ledgerSum._sum?.change ?? 0) || 0,
      unlockCount,
      arpu:
        payerCount === 0
          ? 0
          : Math.floor((vipRevenueCents + coinRevenueCents) / payerCount),
    };
  }

  // ══════════════════════════ 内部 ══════════════════════════

  /**
   * 两张订单表共用的筛选构造。
   *
   * ⚠️ **`orderNo` 是精确匹配**（`where: { orderNo }`），不是 `contains` ——
   * 客诉场景下运营是**粘贴整串订单号**来定位的（§5.3）。
   *
   * ⚠️ `userKeyword` 同时搜**用户名与昵称**（§5.3）—— 后台表格里运营
   * 手上可能只有其中一个。MySQL 的默认排序规则本身大小写不敏感，
   * 不需要额外 `mode: 'insensitive'`（那是 PostgreSQL 的写法）。
   */
  private buildFilter(query: ListTradeOrdersDto): OrderFilter {
    const createdAt = dateRange(query.startDate, query.endDate);
    return {
      ...(query.status ? { status: query.status } : {}),
      ...(query.payChannel ? { payChannel: query.payChannel } : {}),
      ...(query.orderNo ? { orderNo: query.orderNo } : {}),
      ...(query.userKeyword
        ? {
            user: {
              OR: [
                { username: { contains: query.userKeyword } },
                { nickname: { contains: query.userKeyword } },
              ],
            },
          }
        : {}),
      ...(createdAt ? { createdAt } : {}),
    };
  }
}
