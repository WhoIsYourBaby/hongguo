import { Injectable, Logger } from '@nestjs/common';
import { randomInt } from 'node:crypto';

import { canPlay, coinPriceForUser, isVip } from '../../../common/access/can-play.js';
import { EC } from '../../../common/constants/error-code.js';
import {
  pageResult,
  type PageResult,
} from '../../../common/dto/pagination.dto.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import { isUniqueViolation, isWriteConflict } from '../../../common/prisma-error.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  CoinLedgerType,
  type OrderStatus,
  type PayChannel,
} from '../../../generated/prisma/enums.js';
import {
  OrderType,
  type CreateOrderDto,
  type ListCoinLedgerDto,
  type ListOrdersDto,
  type UnlockEpisodeDto,
} from './dto/trade.dto.js';

/** 一天毫秒数（`startAt` 回推用） */
const DAY_MS = 86_400_000;

/** 订单号前缀：`V` = VIP 订单，`C` = 金币订单（与 `c07-trade` 5.7 一致） */
const ORDER_PREFIX = { VIP: 'V', COIN: 'C' } as const;

/**
 * 发货/扣费事务的选项。
 *
 * ⚠️ **`isolationLevel: ReadCommitted` 不是可选项，是正确性的一部分**：
 * MySQL 默认 `REPEATABLE READ`。本模块的幂等写法是「条件 UPDATE 抢状态 →
 * 抢不到就回读订单」，而 RR 下这次回读读的是**事务开始时的旧快照** ——
 * 实测（2026-10-06，10 个并发发货事务打在同一个订单上）：
 *
 * ```
 * 10 次并发事务的结果：idempotent:CREATED ×7 / fulfilled ×1 / idempotent:PAID ×2
 * ```
 *
 * 那 7 次会看到 `CREATED`，于是**把已经支付成功的单误判成"已取消"→ 21007**
 * （用户连点两下支付，第二下报"订单状态不允许此操作"）。
 * 改成 READ COMMITTED 后每次都读得到最新已提交状态。
 *
 * 另外两道防线（都保留，互不替代）：
 * - 幂等分支的回读用 `SELECT … FOR UPDATE`（**当前读**，任何隔离级别下都看最新值）
 * - `maxWait`/`timeout` 放宽：默认 2s/5s 在 10 并发抢同一行时会误报 `90002`
 */
const TX_OPTIONS = {
  isolationLevel: 'ReadCommitted' as const,
  maxWait: 10_000,
  timeout: 15_000,
};

// ────────────────────────── 响应契约 ──────────────────────────

export interface VipPlanVo {
  id: number;
  name: string;
  days: number;
  priceCents: number;
}

export interface CoinPlanVo {
  id: number;
  name: string;
  coinAmount: number;
  /** 赠送金币（`0` 表示无赠送） */
  bonusCoin: number;
  priceCents: number;
}

export interface VipOrderCreatedVo {
  orderNo: string;
  amountCents: number;
  /** 下单时的天数快照（App 侧「开通 N 天」要显示） */
  days: number;
  status: OrderStatus;
}

export interface CoinOrderCreatedVo {
  orderNo: string;
  amountCents: number;
  /** 实际到账金币（含赠送） */
  coinAmount: number;
  status: OrderStatus;
}

/**
 * `mock-pay` 的响应。
 *
 * ⚠️ 契约只定义了 `{status, vipExpireAt}` 两个字段（`c07-trade.md:44`）。
 * 金币订单**不会**改 `vipExpireAt`，这里如实回显用户当前的会员到期时间
 * （从未开通 = `null`）—— App 充值成功后按 `trade_coin_recharge.yaml:67`
 * 再调 `GET /coin-account` 刷新余额，不从本响应取余额。
 */
export interface MockPayVo {
  status: OrderStatus;
  vipExpireAt: Date | null;
}

export interface OrderVo {
  orderNo: string;
  /** 派生字段：行来自 `vip_order` → VIP，来自 `coin_order` → COIN */
  orderType: OrderType;
  planId: number;
  planName: string;
  amountCents: number;
  status: OrderStatus;
  payChannel: PayChannel;
  paidAt: Date | null;
  createdAt: Date;
  /** 以下四个字段是**类型专属**：不适用的显式给 `null`，不省略（s00 8.1） */
  days: number | null;
  startAt: Date | null;
  endAt: Date | null;
  coinAmount: number | null;
}

export interface CoinAccountVo {
  balance: number;
  totalRecharged: number;
  totalConsumed: number;
}

export interface CoinLedgerVo {
  id: number;
  /** 正数入账 / 负数出账 */
  change: number;
  /** 该笔之后的余额快照（对账用） */
  balanceAfter: number;
  type: CoinLedgerType;
  refType: string | null;
  refId: number | null;
  remark: string | null;
  createdAt: Date;
}

export interface UnlockVo {
  unlocked: boolean;
  coinCost: number;
  balance: number;
}

/**
 * 交易与钱包（`c07-trade`）。
 *
 * ## 本模块的四条命门（照契约实现）
 *
 * ### 1. mock 支付 ≠ 跳过订单状态机（5.1）
 *
 * 完整走 `CREATED → PAID → 发货`；`mock-pay` 只是把「调起微信支付」换成
 * 「一个直接返回成功的接口」。**发货抽成独立方法**，将来接真支付回调时
 * 只换入口、不动发货逻辑。
 *
 * ### 2. 发货幂等，且**状态推进与发货在同一事务**（5.2）
 *
 * 条件推进（`where: { status: 'CREATED' }` + 检查影响行数）防重复发货；
 * 两步同事务防「推进成功、发货失败」的丢单。
 * ⚠️ 第二次 `mock-pay` 是**幂等成功返回**，不是 `21007` —— 用户连点两下
 * 不该看到报错。`21007` 留给真正的非法状态迁移（如已取消的订单）。
 *
 * ### 3. VIP 续费是**叠加**，用**原子 SQL**（5.3）
 *
 * `UPDATE ... SET vip_expire_at = IF(未过期, DATE_ADD(旧值, n), DATE_ADD(NOW(), n))`
 * —— 绝不「读 → 应用层加天数 → 写回」：两台设备并发支付时会读到同一个旧值、
 * 后写覆盖先写，丢天数（验收 `:454` 专测这条）。
 *
 * ### 4. 金币扣费在**一个事务**里，条件更新防负余额（5.4）
 *
 * `balance >= price` 写在 `UPDATE ... WHERE` 里（不是先查再判），
 * `episode_unlock` 的 `UNIQUE(userId, episodeId)` 是并发重复解锁的最后兜底
 * （`P2002` → `21002`，整个事务回滚，钱不会白扣）。
 *
 * ## 与 c05-play 的衔接
 *
 * `POST /unlock` 成功后 `episode_unlock` 里就多了一行；c05 的
 * `loadUnlockedIds()` 每次请求都查这张表 → **付费闸门立刻放行**。
 * 本模块不注入、不调用 c05 的任何 Service（两个模块只共享
 * `common/access/can-play.ts` 纯函数，同 `c05-play` 第四节的约束）。
 */
@Injectable()
export class UserTradeService {
  private readonly logger = new Logger(UserTradeService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * 事务包装：只对 **P2034（写冲突/死锁）** 重试。
   *
   * ⚠️ 不重试 `P2002` —— 在本模块里它要么是「订单号撞车」（那个由
   * `createWithUniqueOrderNo` 自己换号重试），要么是「并发重复解锁」
   * （必须转成 `21002` 告诉用户，不能偷偷再扣一次）。
   *
   * ⚠️ 事务回调抛错后**整个事务已回滚**，所以重试是安全的（不会半成品）。
   */
  private async inTransaction<T>(
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
    attempts = 3,
  ): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        return await this.prisma.$transaction(fn, TX_OPTIONS);
      } catch (e) {
        if (!isWriteConflict(e)) throw e;
        lastError = e;
        this.logger.warn(`事务写冲突（P2034），第 ${attempt + 1} 次重试`);
      }
    }
    throw lastError;
  }

  // ══════════════════════════ 商品 ══════════════════════════

  /** VIP 套餐列表：只返回 `ENABLED`，按 `sort ASC, id ASC` */
  async listVipPlans(): Promise<VipPlanVo[]> {
    return this.prisma.vipPlan.findMany({
      where: { status: 'ENABLED' },
      orderBy: [{ sort: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, days: true, priceCents: true },
    });
  }

  /** 金币充值档位：只返回 `ENABLED`，按 `sort ASC, id ASC` */
  async listCoinPlans(): Promise<CoinPlanVo[]> {
    return this.prisma.coinPlan.findMany({
      where: { status: 'ENABLED' },
      orderBy: [{ sort: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        name: true,
        coinAmount: true,
        bonusCoin: true,
        priceCents: true,
      },
    });
  }

  // ══════════════════════════ 下单 ══════════════════════════

  /**
   * 创建 VIP 订单 → `CREATED`（**不动钱、不动会员**）。
   *
   * 金额与天数从套餐**快照**写入（5.6）：套餐改价后历史订单不跟着变。
   */
  async createVipOrder(
    userId: number,
    dto: CreateOrderDto,
  ): Promise<VipOrderCreatedVo> {
    const plan = await this.prisma.vipPlan.findFirst({
      where: { id: dto.planId, status: 'ENABLED' },
      select: { id: true, days: true, priceCents: true },
    });
    if (!plan) throw new BizException(EC.PLAN_NOT_FOUND);
    // 套餐配置异常（0 元 / 0 天）不是用户的问题，但不能让它变成免费订单
    if (plan.priceCents <= 0 || plan.days <= 0) {
      throw new BizException(EC.ORDER_AMOUNT_INVALID);
    }

    const order = await this.createWithUniqueOrderNo(ORDER_PREFIX.VIP, (orderNo) =>
      this.prisma.vipOrder.create({
        data: {
          orderNo,
          userId,
          planId: plan.id,
          amountCents: plan.priceCents, // ← 快照，不是引用
          days: plan.days, // ← 快照
        },
        select: { orderNo: true, amountCents: true, days: true, status: true },
      }),
    );
    return order;
  }

  /**
   * 创建金币订单 → `CREATED`（**不动余额**）。
   *
   * `coinAmount = plan.coinAmount + plan.bonusCoin` —— 到账金币是含赠送的**快照**。
   */
  async createCoinOrder(
    userId: number,
    dto: CreateOrderDto,
  ): Promise<CoinOrderCreatedVo> {
    const plan = await this.prisma.coinPlan.findFirst({
      where: { id: dto.planId, status: 'ENABLED' },
      select: { id: true, coinAmount: true, bonusCoin: true, priceCents: true },
    });
    if (!plan) throw new BizException(EC.PLAN_NOT_FOUND);

    const coinAmount = plan.coinAmount + plan.bonusCoin;
    if (plan.priceCents <= 0 || coinAmount <= 0) {
      throw new BizException(EC.ORDER_AMOUNT_INVALID);
    }

    const order = await this.createWithUniqueOrderNo(ORDER_PREFIX.COIN, (orderNo) =>
      this.prisma.coinOrder.create({
        data: {
          orderNo,
          userId,
          planId: plan.id,
          coinAmount, // ← 快照（含赠送）
          amountCents: plan.priceCents, // ← 快照
        },
        select: { orderNo: true, amountCents: true, coinAmount: true, status: true },
      }),
    );
    return order;
  }

  /**
   * 【mock】支付成功 → 走真实的状态机发货。
   *
   * 订单号前缀决定走哪张表（`V` / `C`）；**归属校验在发货事务里**
   * （`userId` 合并进条件，用别人的订单号 → `21006`，5.8）。
   */
  async mockPay(userId: number, orderNo: string): Promise<MockPayVo> {
    if (orderNo.startsWith(ORDER_PREFIX.VIP)) {
      return this.fulfillVipOrder(orderNo, userId, 'MOCK');
    }
    if (orderNo.startsWith(ORDER_PREFIX.COIN)) {
      return this.fulfillCoinOrder(orderNo, userId, 'MOCK');
    }
    // 前缀不认识 → 当作"订单不存在"（不泄露订单号规则）
    throw new BizException(EC.ORDER_NOT_FOUND_OR_FORBIDDEN);
  }

  // ══════════════════════════ 我的订单 ══════════════════════════

  /**
   * 我的订单（页码型分页，`{list,total,page,pageSize}`，**无 totalPages**）。
   *
   * `type` 缺省时两类**混排**：统一按 `createdAt DESC`。
   * 两张表各取 `skip + take` 条再归并 —— 归并后的前 `skip+take` 条一定落在这两批里。
   */
  async listOrders(
    userId: number,
    query: ListOrdersDto,
  ): Promise<PageResult<OrderVo>> {
    const { skip, take } = query;

    if (query.type === OrderType.VIP) {
      const [rows, total] = await Promise.all([
        this.prisma.vipOrder.findMany({
          where: { userId },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip,
          take,
          include: { plan: { select: { name: true } } },
        }),
        this.prisma.vipOrder.count({ where: { userId } }),
      ]);
      return pageResult(rows.map(vipOrderToVo), total, query);
    }

    if (query.type === OrderType.COIN) {
      const [rows, total] = await Promise.all([
        this.prisma.coinOrder.findMany({
          where: { userId },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip,
          take,
          include: { plan: { select: { name: true } } },
        }),
        this.prisma.coinOrder.count({ where: { userId } }),
      ]);
      return pageResult(rows.map(coinOrderToVo), total, query);
    }

    // 混排：两表各取到 `skip + take`，归并后再切片
    const [vipRows, coinRows, vipTotal, coinTotal] = await Promise.all([
      this.prisma.vipOrder.findMany({
        where: { userId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: skip + take,
        include: { plan: { select: { name: true } } },
      }),
      this.prisma.coinOrder.findMany({
        where: { userId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: skip + take,
        include: { plan: { select: { name: true } } },
      }),
      this.prisma.vipOrder.count({ where: { userId } }),
      this.prisma.coinOrder.count({ where: { userId } }),
    ]);

    const merged = [...vipRows.map(vipOrderToVo), ...coinRows.map(coinOrderToVo)]
      .sort(compareOrderVo);
    return pageResult(merged.slice(skip, skip + take), vipTotal + coinTotal, query);
  }

  // ══════════════════════════ 钱包 ══════════════════════════

  /**
   * 金币余额（单个对象）。
   *
   * ⚠️ 账户行由 `c01-auth` 注册时创建，**本模块绝不 `create`**（会撞主键）。
   * 行缺失属于数据异常：如实按零余额返回并打日志，不静默造行。
   */
  async getCoinAccount(userId: number): Promise<CoinAccountVo> {
    const account = await this.prisma.coinAccount.findUnique({
      where: { userId },
      select: { balance: true, totalRecharged: true, totalConsumed: true },
    });
    if (!account) {
      this.logger.warn(
        `coin_account 缺失：userId=${userId}（应由 c01-auth 注册时创建）`,
      );
      return { balance: 0, totalRecharged: 0, totalConsumed: 0 };
    }
    return account;
  }

  /** 金币流水（页码型分页）；`type` 可选，取值逐字来自 `CoinLedgerType`。**不返回 `userId`** */
  async listCoinLedger(
    userId: number,
    query: ListCoinLedgerDto,
  ): Promise<PageResult<CoinLedgerVo>> {
    const where = {
      userId,
      ...(query.type ? { type: query.type } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.coinLedger.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: query.skip,
        take: query.take,
        select: {
          id: true,
          change: true,
          balanceAfter: true,
          type: true,
          refType: true,
          refId: true,
          remark: true,
          createdAt: true,
        },
      }),
      this.prisma.coinLedger.count({ where }),
    ]);
    return pageResult(rows, total, query);
  }

  // ══════════════════════════ 解锁单集 ══════════════════════════

  /**
   * 用金币解锁单集。
   *
   * ## 顺序（**先状态、后付费**，同 c05-play 5.4 的闸门顺序）
   *
   * 1. **剧集级 + 剧级双层状态 + 切片就绪** → 不满足一律 `21005`
   *    （只校验剧集级会导致「用户为已下架的剧付费」—— 资损 + 客诉）
   * 2. **已经能播的都不扣钱**（判定顺序：已解锁过 → 幂等返回；免费集 → `21003`；
   *    **会员且折后价为 0，或有效会员且 `epNo <= vipFreeEpisodeCount`（VIP 免费窗口）**
   *    → `21004`，**不写 `episode_unlock`**）
   * 3. 价格只取服务端：**非会员 `drama.episodePriceCoin`；会员
   *    `floor(episodePriceCoin × vipDiscount / 10)`**（绝不接受客户端传价）
   * 4. 一个事务里：条件扣款（`balance >= price`）→ 写流水 → 写解锁记录
   *
   * > ⚠️ 契约 5.5 把「已能播」放在第 1 步、状态校验放第 2 步；这里**对调**了。
   * >    理由：下架内容优先返回 `21005` 更准确（否则下架的免费集会回
   * >    「免费剧集无需解锁」），且验收 `:455`「剧被下架后返回 21005」对
   * >    **任意集**都成立。两者都「不扣钱」，对正确性无影响。
   */
  async unlock(userId: number, dto: UnlockEpisodeDto): Promise<UnlockVo> {
    // ── ① 双层状态 + 切片就绪 ──
    const episode = await this.prisma.dramaEpisode.findFirst({
      where: {
        id: dto.episodeId,
        // 剧集级
        shelfStatus: 'ONLINE',
        auditStatus: 'APPROVED',
        mediaStatus: 'READY',
        // 剧级（双保险：防改库 / 将来新增下架路径忘了联动剧集）
        drama: { shelfStatus: 'ONLINE', auditStatus: 'APPROVED' },
      },
      select: {
        id: true,
        dramaId: true,
        // ⚠️ `epNo` 必须查：VIP 免费窗口按 `epNo <= vipFreeEpisodeCount` 判定
        epNo: true,
        isFree: true,
        drama: {
          select: {
            episodePriceCoin: true,
            vipDiscount: true,
            vipFreeEpisodeCount: true,
          },
        },
      },
    });
    if (!episode) throw new BizException(EC.TRADE_TARGET_UNAVAILABLE);

    // ── ② 已经能播的，一分钱都不能扣 ──
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, vipExpireAt: true },
    });
    if (!user) throw new BizException(EC.ORDER_NOT_FOUND_OR_FORBIDDEN);

    const existingUnlock = await this.prisma.episodeUnlock.findUnique({
      where: { userId_episodeId: { userId, episodeId: episode.id } },
      select: { id: true },
    });
    const unlockedIds = new Set<number>(existingUnlock ? [episode.id] : []);
    // ⚠️ 闸门要剧级定价（会员折扣 + VIP 免费窗口）；
    //    `canPlay` 的集参数用 `episode`（自带 `epNo`/`isFree`/`id`）
    const pricing = episode.drama;
    const member = isVip(user);

    if (canPlay(user, episode, unlockedIds, pricing)) {
      // ⚠️ **顺序**：先「买过」再「免费集」再「会员福利」。
      //    会员折后价买过的集，canPlay 同样为 true —— 若把 isVip 判在前面会把它
      //    误报成 21004「您是会员，可直接观看」，用户会以为没扣费。
      if (existingUnlock) {
        // 已解锁过：**幂等返回**（不重复扣费、不重复写流水）
        const account = await this.getCoinAccount(userId);
        return { unlocked: true, coinCost: 0, balance: account.balance };
      }
      if (episode.isFree) throw new BizException(EC.UNLOCK_FREE_EPISODE);
      // 走到这里只剩「会员福利」两种情况：折后价为 0，或
      // `epNo <= vipFreeEpisodeCount`（VIP 免费窗口）—— 两者都**不扣费、不写解锁记录**
      throw new BizException(EC.UNLOCK_BY_VIP);
    }

    // ── ③ 价格以服务端为准：非会员 = 原价，会员 = 折后价（向下取整）──
    const price = coinPriceForUser(pricing, member);
    if (price <= 0) {
      // 会员折后价为 0 的情况已在上面返回；走到这里只可能是**非会员**的
      // `episodePriceCoin <= 0`（配置异常，提交审核时已由 `20405` 拦过一道）
      throw new BizException(EC.ORDER_AMOUNT_INVALID);
    }

    // ── ④ 扣费 + 流水 + 解锁记录，同一事务 ──
    try {
      return await this.inTransaction(async (tx) => {
        // 条件扣款：余额不足时影响行数 = 0（**不是先查余额再判断**，并发下才正确）
        const deducted = await tx.coinAccount.updateMany({
          where: { userId, balance: { gte: price } },
          data: {
            balance: { decrement: price },
            totalConsumed: { increment: price },
          },
        });
        if (deducted.count === 0) throw new BizException(EC.COIN_INSUFFICIENT);

        // 回读扣款后余额，写进流水的 `balanceAfter`（对账用）
        const account = await tx.coinAccount.findUniqueOrThrow({
          where: { userId },
          select: { balance: true },
        });
        await tx.coinLedger.create({
          data: {
            userId,
            change: -price,
            balanceAfter: account.balance,
            type: 'UNLOCK',
            refType: 'episode',
            refId: episode.id,
          },
        });

        // 唯一索引 (userId, episodeId) 是并发重复解锁的最后兜底
        await tx.episodeUnlock.create({
          data: {
            userId,
            dramaId: episode.dramaId,
            episodeId: episode.id,
            unlockType: 'COIN',
            coinCost: price, // ← 快照
          },
        });

        return { unlocked: true, coinCost: price, balance: account.balance };
      });
    } catch (e) {
      // 并发下第二条解锁会撞唯一索引 → 21002；整个事务已回滚，钱没白扣
      if (isUniqueViolation(e)) throw new BizException(EC.UNLOCK_ALREADY);
      throw e;
    }
  }

  // ══════════════════════════ 内部：发货（mock 与真实回调共用）══════════════════════════

  /**
   * VIP 订单发货 —— **mock 支付与将来的真实支付回调调用同一个方法**（5.1）。
   *
   * 事务内：①条件推进状态 ②原子叠加 VIP 到期时间 ③回写生效区间。
   * 任一步失败 → 整个事务回滚（订单回到 `CREATED`），重试可重新走完整流程。
   */
  private async fulfillVipOrder(
    orderNo: string,
    userId: number,
    payChannel: PayChannel,
  ): Promise<MockPayVo> {
    return this.inTransaction(async (tx) => {
      const order = await tx.vipOrder.findUnique({ where: { orderNo } });
      // 5.8：订单只能由本人操作（用别人的 orderNo → 21006，且不区分"不存在"）
      if (!order || order.userId !== userId) {
        throw new BizException(EC.ORDER_NOT_FOUND_OR_FORBIDDEN);
      }
      if (order.days <= 0) throw new BizException(EC.ORDER_AMOUNT_INVALID);

      // ① 条件推进：只有 CREATED 能推进 —— 防重复发货
      const advanced = await tx.vipOrder.updateMany({
        where: { orderNo, status: 'CREATED' },
        data: { status: 'PAID', paidAt: new Date(), payChannel },
      });

      if (advanced.count === 0) {
        // 已经处理过 → **幂等成功**（连点两次不该看到报错）。
        // ⚠️ 这里**必须用当前读**（`FOR UPDATE`）而不是普通 `findUnique`：
        //    并发下本事务的普通读仍是旧快照，会把已支付的单看成 `CREATED`。
        const [current] = await tx.$queryRaw<
          Array<{ status: string; end_at: Date | null }>
        >`SELECT status, end_at FROM vip_order WHERE order_no = ${orderNo} FOR UPDATE`;
        if (!current) throw new BizException(EC.ORDER_NOT_FOUND_OR_FORBIDDEN);
        if (current.status !== 'PAID') {
          // ⚠️ **21007 在 MVP 线上不可达** —— 没有取消/超时关闭入口，
          //    `CANCELLED` 永远不会出现，所以这里只是**给将来留的闸门**：
          //    接入「取消订单」或「30 分钟未支付自动关闭」（契约 §八第 2 条）后即生效。
          //    **不要因为"线上不可达"就删掉它** —— 那会让将来接取消功能时
          //    「已取消的单也能支付」，而这正是状态机要防的事。
          throw new BizException(EC.ORDER_STATE_FORBIDS);
        }
        return { status: 'PAID' as const, vipExpireAt: current.end_at };
      }

      // ② 发货：**原子 SQL 叠加**（并发续费不丢天数）。
      //    ⚠️ 用 `UTC_TIMESTAMP()` 而不是 `NOW()`：本部署的 MySQL 会话时区是
      //    `SYSTEM`（+08:00），而列里存的是 **UTC 墙上时间**（Prisma 按 UTC 读写）。
      //    实测 `NOW()` 写出来的值比真实时刻**快 8 小时**（"现在 + 30 天"实际变成
      //    "+30 天 8 小时"）。这属于契约 SQL 与部署时区约定的冲突，已上报。
      await tx.$executeRaw`
        UPDATE \`user\`
           SET vip_expire_at = IF(
                 vip_expire_at IS NOT NULL AND vip_expire_at > UTC_TIMESTAMP(),
                 DATE_ADD(vip_expire_at, INTERVAL ${order.days} DAY),
                 DATE_ADD(UTC_TIMESTAMP(), INTERVAL ${order.days} DAY)
               )
         WHERE id = ${order.userId}`;

      // ③ 回读实际生效区间写回订单（对账用；`startAt` 由 `endAt` 回推，
      //    差值不超过一天，不影响任何权益判定 —— 契约 5.2 末）
      const user = await tx.user.findUniqueOrThrow({
        where: { id: order.userId },
        select: { vipExpireAt: true },
      });
      const endAt = user.vipExpireAt as Date;
      const startAt = new Date(endAt.getTime() - order.days * DAY_MS);
      await tx.vipOrder.update({ where: { orderNo }, data: { startAt, endAt } });

      return { status: 'PAID' as const, vipExpireAt: endAt };
    });
  }

  /**
   * 金币订单发货 —— 与 VIP 同一模式。
   *
   * 事务内：①条件推进状态 ②加余额 ③写 `RECHARGE` 流水。
   * 三者必须原子：只加钱不写流水对不上账，只写流水不加钱是更严重的 bug。
   */
  private async fulfillCoinOrder(
    orderNo: string,
    userId: number,
    payChannel: PayChannel,
  ): Promise<MockPayVo> {
    return this.inTransaction(async (tx) => {
      const order = await tx.coinOrder.findUnique({ where: { orderNo } });
      if (!order || order.userId !== userId) {
        throw new BizException(EC.ORDER_NOT_FOUND_OR_FORBIDDEN);
      }
      if (order.coinAmount <= 0) {
        throw new BizException(EC.ORDER_AMOUNT_INVALID);
      }

      const advanced = await tx.coinOrder.updateMany({
        where: { orderNo, status: 'CREATED' },
        data: { status: 'PAID', paidAt: new Date(), payChannel },
      });

      if (advanced.count === 0) {
        // 当前读（理由同 VIP 侧：RR 快照会把已支付的单看成 CREATED）
        const [current] = await tx.$queryRaw<Array<{ status: string }>>`
          SELECT status FROM coin_order WHERE order_no = ${orderNo} FOR UPDATE`;
        if (!current) throw new BizException(EC.ORDER_NOT_FOUND_OR_FORBIDDEN);
        if (current.status !== 'PAID') {
          // 21007：同上（MVP 无取消入口，线上不可达；接取消/超时关闭后启用）
          throw new BizException(EC.ORDER_STATE_FORBIDS);
        }
        const user = await tx.user.findUniqueOrThrow({
          where: { id: order.userId },
          select: { vipExpireAt: true },
        });
        return { status: 'PAID' as const, vipExpireAt: user.vipExpireAt };
      }

      // ② 加余额（原子的 increment；`totalRecharged` 与 `balance` **同为金币单位**）
      const account = await tx.coinAccount.update({
        where: { userId: order.userId },
        data: {
          balance: { increment: order.coinAmount },
          totalRecharged: { increment: order.coinAmount },
        },
        select: { balance: true },
      });

      // ③ 写流水。
      //    ⚠️ `refType`/`refId` 按契约 §八第 3 条的定案取值（Lead 2026-10-06 裁定）：
      //    `RECHARGE` → `'coin_order'` + **订单主键**（`refId` 是 `Int`，
      //    装不下字符串 `orderNo`，必须用 `id`）。App 据此做「点流水跳订单」。
      //    `ADMIN_ADJUST`（b05 管理员补偿）约定为 `'admin_operation_log'` + 日志 id；
      //    `UNLOCK` 保持 `'episode'` + episodeId。
      await tx.coinLedger.create({
        data: {
          userId: order.userId,
          change: order.coinAmount,
          balanceAfter: account.balance,
          type: 'RECHARGE',
          refType: 'coin_order',
          refId: order.id,
        },
      });

      const user = await tx.user.findUniqueOrThrow({
        where: { id: order.userId },
        select: { vipExpireAt: true },
      });
      return { status: 'PAID' as const, vipExpireAt: user.vipExpireAt };
    });
  }

  // ══════════════════════════ 内部：订单号 ══════════════════════════

  /**
   * 生成订单号并创建订单。
   *
   * 订单号 = `前缀 + yyyyMMddHHmmss + 4 位随机`（5.7），**不用自增 id**
   * （会暴露业务量、容易被遍历）。唯一索引冲突（`P2002`）时换一个号重试。
   */
  private async createWithUniqueOrderNo<T>(
    prefix: (typeof ORDER_PREFIX)[keyof typeof ORDER_PREFIX],
    create: (orderNo: string) => Promise<T>,
    attempts = 5,
  ): Promise<T> {
    let lastError: unknown;
    for (let i = 0; i < attempts; i++) {
      try {
        return await create(this.buildOrderNo(prefix));
      } catch (e) {
        // 只有订单号撞车才重试；其它唯一冲突（这里不存在）原样抛
        if (!isUniqueViolation(e)) throw e;
        lastError = e;
      }
    }
    throw lastError;
  }

  private buildOrderNo(
    prefix: (typeof ORDER_PREFIX)[keyof typeof ORDER_PREFIX],
  ): string {
    const now = new Date();
    const stamp = [
      now.getFullYear().toString().padStart(4, '0'),
      (now.getMonth() + 1).toString().padStart(2, '0'),
      now.getDate().toString().padStart(2, '0'),
      now.getHours().toString().padStart(2, '0'),
      now.getMinutes().toString().padStart(2, '0'),
      now.getSeconds().toString().padStart(2, '0'),
    ].join('');
    // randomInt 是 node:crypto 的密码学随机（不要用 Math.random 生成订单号）
    return `${prefix}${stamp}${randomInt(1000, 10000)}`;
  }
}

// ────────────────────────── 内部：行 → VO ──────────────────────────

/** `vip_order` 行 → `OrderVo`（金币专属字段显式给 `null`） */
function vipOrderToVo(row: {
  orderNo: string;
  planId: number;
  amountCents: number;
  status: OrderStatus;
  payChannel: PayChannel;
  paidAt: Date | null;
  createdAt: Date;
  days: number;
  startAt: Date | null;
  endAt: Date | null;
  plan: { name: string };
}): OrderVo {
  return {
    orderNo: row.orderNo,
    orderType: OrderType.VIP,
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

/** `coin_order` 行 → `OrderVo`（VIP 专属字段显式给 `null`） */
function coinOrderToVo(row: {
  orderNo: string;
  planId: number;
  amountCents: number;
  coinAmount: number;
  status: OrderStatus;
  payChannel: PayChannel;
  paidAt: Date | null;
  createdAt: Date;
  plan: { name: string };
}): OrderVo {
  return {
    orderNo: row.orderNo,
    orderType: OrderType.COIN,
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

/**
 * 混排比较器：`createdAt DESC`，同一时刻用 `orderNo DESC` 定型。
 *
 * 没有稳定的次序，翻页时同 `createdAt` 的两条订单可能重复或漏掉。
 */
function compareOrderVo(a: OrderVo, b: OrderVo): number {
  const byTime = b.createdAt.getTime() - a.createdAt.getTime();
  if (byTime !== 0) return byTime;
  return b.orderNo.localeCompare(a.orderNo);
}
