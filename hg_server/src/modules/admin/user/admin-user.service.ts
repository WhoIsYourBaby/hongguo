import { Injectable } from '@nestjs/common';
import bcrypt from 'bcryptjs';

import { EC } from '../../../common/constants/error-code.js';
import {
  BCRYPT_ROUNDS,
  checkPassword,
  passwordProblemMessage,
} from '../../../common/constants/password-policy.js';
import {
  pageResult,
  type PageQueryDto,
  type PageResult,
} from '../../../common/dto/pagination.dto.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import { isNotFound } from '../../../common/prisma-error.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  AccountStatus,
  type CoinLedgerType,
  type OrderStatus,
  type PayChannel,
  type UnlockType,
} from '../../../generated/prisma/enums.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import type {
  ListUsersDto,
  ResetUserPasswordDto,
  UpdateUserStatusDto,
} from './dto/admin-user.dto.js';

/**
 * C 端用户管理（`docs/b05-user.md`）。
 *
 * ## ⚠️ 这是**另一张表**，与 `b02-account` 无关
 *
 * 本模块的 `user` 是 App 端注册用户；`b02` 的 `admin_user` 是能进后台的账号。
 * 两张表、两个前缀（`/api/admin/user` vs `/api/admin/account`）、两个权限串
 * （`user:manage` vs `account:manage`）。**没有任何一条查询可以跨过来。**
 *
 * ## 职责边界（`b05` §一）
 *
 * | 做 | 不做 |
 * |---|---|
 * | 查询、封禁/解封、**重置密码（超管指定新密码）** | ❌ 看密码 / 找回密码（库里只有 bcrypt 哈希，不可还原） |
 * | （阶段 2）手动调 VIP / 金币 | ❌ 删除用户（封禁不清数据） |
 * | | ❌ 踢下线（无状态 JWT，没有会话表） |
 *
 * ## ⚠️ 封禁为什么不需要「清缓存 / 踢下线」
 *
 * `UserAuthGuard` **每次请求都回查数据库**取 `status`，所以封禁的下一个请求
 * 就会被拒（`20004`）。无状态 JWT 没有会话表，「踢下线」既做不到也不需要。
 *
 * ⚠️ 但这条成立的前提是**没有把 user 缓存进 Redis**（`b05` §5.1）：
 * 一旦将来加了用户对象缓存，**封禁必须主动清缓存**，否则会出现
 * 「封了但还能用」——这是本模块最严重的一类事故。MVP 不缓存用户对象。
 *
 * ## ⚠️ `isVip` 是计算字段（`b05` §5.6）
 *
 * 数据库里**没有** `isVip` 列，判据是 `vip_expire_at > NOW()`。
 * 第一次写很容易写成 `vipExpireAt: { not: null }` —— 那样「会员已过期但
 * 开通过」的用户会被算成 VIP，筛选结果与界面上显示的徽标自相矛盾。
 *
 * 本 Service 里 **`now` 只取一次**（方法入口），筛选条件与 VO 映射共用它 ——
 * 两次 `new Date()` 会跨越毫秒边界，让「筛出来的行」与「行上标的 isVip」
 * 在临界点上打架。
 */
@Injectable()
export class AdminUserService {
  constructor(private readonly prisma: PrismaService) {}

  // ══════════════════════════ 列表 ══════════════════════════

  /** `GET /api/admin/user/users` */
  async listUsers(query: ListUsersDto): Promise<PageResult<UserVo>> {
    const now = new Date();
    const where = buildUserWhere(query, now);

    const [rows, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        /**
         * ⚠️ **按 `id DESC` 排序（走主键）**，`b05` §5.5。
         *
         * 不要改成 `createdAt DESC`：`createdAt` 上没有索引，且
         * 「按注册时间倒序」在有同秒注册的批量数据下**不是稳定次序** ——
         * 翻页会漏行/重复。`id` 自增且是主键，天然稳定。
         */
        orderBy: { id: 'desc' },
        skip: query.skip,
        take: query.take,
        // 显式 select，不用整实体 —— 少一个字段就少一次泄漏机会
        // （`user` 表上有 `passwordHash`）
        select: USER_SELECT,
      }),
      this.prisma.user.count({ where }),
    ]);

    return pageResult(
      rows.map((row) => toUserVo(row, now)),
      total,
      query,
    );
  }

  // ══════════════════════════ 详情 ══════════════════════════

  /**
   * `GET /api/admin/user/users/:id`（`b05` §5.7 的聚合详情）。
   *
   * ⚠️ **跨模块只读聚合直接用 `PrismaService`**（`b05` §5.7 的硬约束）——
   * 不要注入 `TradeService` / `InteractionService` 去问它们要数字：
   * 那会把「后台用户管理」变成依赖枢纽，且那些 Service 的口径
   * （如「收入」只算 COIN 解锁）与这里的「计数」根本不是一回事。
   */
  async getUserDetail(id: number): Promise<UserDetailVo> {
    const now = new Date();

    const row = await this.prisma.user.findUnique({
      where: { id },
      select: USER_DETAIL_SELECT,
    });
    if (!row) throw new BizException(EC.USER_NOT_FOUND);

    const [
      favoriteCount,
      historyCount,
      vipOrderCount,
      coinOrderCount,
      unlockCount,
    ] = await Promise.all([
      this.prisma.userFavorite.count({ where: { userId: id } }),
      this.prisma.playHistory.count({ where: { userId: id } }),
      this.prisma.vipOrder.count({ where: { userId: id } }),
      this.prisma.coinOrder.count({ where: { userId: id } }),
      this.prisma.episodeUnlock.count({ where: { userId: id } }),
    ]);

    return {
      ...toUserVo(row, now),
      avatar: row.avatar,
      inviteCode: row.inviteCode,
      invitedBy: row.invitedBy,
      /**
       * ⚠️ 充值 / 消费是**累计值**（`coin_account` 上的反范式列），
       * 与「当前余额」是三个不同的数：
       * `balance ≠ totalRecharged - totalConsumed`（补偿、退款都会打破它）。
       * 界面上别把它当成对账等式去展示。
       */
      totalRecharged: row.coinAccount?.totalRecharged ?? 0,
      totalConsumed: row.coinAccount?.totalConsumed ?? 0,
      /** 订单数是**两张表之和**（VIP 单 + 金币单） */
      orderCount: vipOrderCount + coinOrderCount,
      favoriteCount,
      historyCount,
      unlockCount,
    };
  }

  // ══════════════════════════ 封禁 / 解封 ══════════════════════════

  /**
   * `PUT /api/admin/user/users/:id/status`。
   *
   * **幂等**：重复封禁 / 重复解封都返回成功（同 `b02` 的 `updateStatus`），
   * 不报错、也不翻转。
   *
   * ⚠️ **封禁不动任何关联数据**（`b05` §七）：订单、解锁记录、金币流水
   * 全部保留。用户解封后登录，资产完好如初。
   */
  async updateStatus(
    id: number,
    dto: UpdateUserStatusDto,
  ): Promise<{ ok: boolean }> {
    const current = await this.prisma.user.findUnique({
      where: { id },
      select: { status: true },
    });
    if (!current) throw new BizException(EC.USER_NOT_FOUND);

    if (current.status === dto.status) return { ok: true };

    try {
      await this.prisma.user.update({
        where: { id },
        data: { status: dto.status },
      });
    } catch (e: unknown) {
      // 读到与写入之间被并发删除 → P2025 → 否则会被兜成 90002 + HTTP 500
      if (isNotFound(e)) throw new BizException(EC.USER_NOT_FOUND);
      throw e;
    }

    return { ok: true };
  }

  // ══════════════════════════ 重置密码 ══════════════════════════

  /**
   * `PUT /api/admin/user/users/:id/password`（`b05` §5.11）。
   *
   * 新密码由**超管指定**，服务端不生成、不回显 —— 保存后界面上再也看不到它，
   * 由操作者自行记下并转告用户（同 `b02` 的重置）。
   *
   * ## ⚠️ 三个必须讲清楚的点
   *
   * 1. **重置 ≠ 止损。** 无状态 JWT 无法主动失效，重置密码**不会**终止该用户
   *    已签发的 token（C 端 access token 7 天，且能续签到首次登录起 30 天，
   *    `c01-auth` §会话上限）。账号疑似被盗的正确操作是**封禁** ——
   *    `UserAuthGuard` 每次请求回查 `status`，下一个请求即 `20004`。
   *    界面文案必须把这一点说出来，否则会给人「事件已控制住」的错觉。
   * 2. **已封禁的用户不允许重置。** 封禁状态下就算改了密码也登不进来
   *    （守卫先拦 `status`），操作者却会以为「已经帮用户处理好了」。
   *    这一条与 `b02` 的 `20305` 同源，错误码用本段的 `21207`。
   * 3. **`status` 条件写进 `WHERE`，不要先读再判。** 先 `findUnique` 再判
   *    `status === DISABLED`、然后写，是两次独立往返 —— 中间若并发执行了
   *    `PUT /:id/status {DISABLED}`，两个请求会**都成功**：
   *    用户最终是 DISABLED，但密码已经被改掉了。把条件放进 `updateMany`
   *    的 `where` 里，判断与写入是**一条原子语句**，影响 0 行时再回头区分
   *    「被并发封禁」还是「被删了」。`b02` 的 `resetPassword` 踩过并记录过
   *    这个坑（实测 5/5 复现），这里沿用同一写法。
   */
  async resetUserPassword(
    id: number,
    dto: ResetUserPasswordDto,
  ): Promise<{ ok: boolean }> {
    this.assertPasswordStrength(dto.password);

    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);

    /**
     * ⚠️ `user` 表**没有** `passwordChangedAt` 列（`b02` 的 `admin_user` 有），
     * 所以这里只能改 `passwordHash` 一个字段。
     * 也正因如此，「重置后强制改密」在 C 端**没有载体** —— 不要顺手加一个
     * 不存在的列名，`prisma.user.updateMany` 会直接抛未知字段。
     */
    const result = await this.prisma.user.updateMany({
      where: { id, status: AccountStatus.ACTIVE },
      data: { passwordHash },
    });

    if (result.count === 0) {
      // 0 行有两种可能，必须分开报 —— 界面上的处置完全不同
      const still = await this.prisma.user.findUnique({
        where: { id },
        select: { id: true },
      });
      if (!still) throw new BizException(EC.USER_NOT_FOUND);
      throw new BizException(EC.USER_ACCOUNT_DISABLED);
    }

    return { ok: true };
  }

  // ══════════════════════════ 该用户的订单 ══════════════════════════

  /**
   * `GET /api/admin/user/users/:id/orders` —— 该用户的**全部订单**
   * （VIP 单 + 金币单合并分页）。
   *
   * ## ⚠️ 两张表怎么合并分页（本模块唯一需要动脑的地方）
   *
   * 直接「各查一页再拼」是**错的**：两张表各有自己的次序，拼接后
   * 全局次序是乱的，翻到第 2 页会重复或漏行。
   *
   * 正确做法利用了页码分页的一个性质：
   *
   * > 全局第 `skip+1 … skip+take` 条，**必然落在各表单表前 `skip+take` 条之内**。
   *
   * 所以每张表各取前 `skip + take` 条，合并排序后再切 `[skip, skip+take)`，
   * 结果与「拉全量再切」**逐条一致**，而内存只占 `O(skip + take)`。
   * 不用 raw SQL 的 `UNION ALL`，保持类型安全与可单测。
   *
   * `total` 是两张表 `count` 之和 —— 必须是**全量**计数，不是本页条数。
   */
  async listOrders(
    userId: number,
    query: PageQueryDto,
  ): Promise<PageResult<UserOrderVo>> {
    await this.assertUserExists(userId);

    const offset = query.skip;
    const window = offset + query.take;

    const [vipRows, coinRows, vipTotal, coinTotal] = await Promise.all([
      this.prisma.vipOrder.findMany({
        where: { userId },
        orderBy: [{ createdAt: 'desc' }, { orderNo: 'desc' }],
        take: window,
        select: VIP_ORDER_SELECT,
      }),
      this.prisma.coinOrder.findMany({
        where: { userId },
        orderBy: [{ createdAt: 'desc' }, { orderNo: 'desc' }],
        take: window,
        select: COIN_ORDER_SELECT,
      }),
      this.prisma.vipOrder.count({ where: { userId } }),
      this.prisma.coinOrder.count({ where: { userId } }),
    ]);

    const merged = [
      ...vipRows.map(toVipOrderVo),
      ...coinRows.map(toCoinOrderVo),
    ]
      .sort(compareOrders)
      .slice(offset, offset + query.take);

    return pageResult(merged, vipTotal + coinTotal, query);
  }

  // ══════════════════════════ 该用户的解锁记录 ══════════════════════════

  /**
   * `GET /api/admin/user/users/:id/unlocks` —— 只读。
   *
   * ⚠️ 带出剧名与集号：客诉场景下运营拿到的是一句「我买了这部剧怎么没看」，
   * 只有 `dramaId` / `episodeId` 两个数字是查不动问题的。
   *
   * ⚠️ **只读，且不写 `episode_unlock`** —— VIP 观看**不写**这张表
   * （`schema.prisma` 的设计约定），所以「会员用户这里为空」是**正常的**，
   * 不是数据丢失。界面文案不要写成「该用户没有观看记录」。
   */
  async listUnlocks(
    userId: number,
    query: PageQueryDto,
  ): Promise<PageResult<UserUnlockVo>> {
    await this.assertUserExists(userId);

    const [rows, total] = await Promise.all([
      this.prisma.episodeUnlock.findMany({
        where: { userId },
        // `id` 兜底，保证同毫秒的两条有确定次序
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: query.skip,
        take: query.take,
        select: {
          id: true,
          dramaId: true,
          episodeId: true,
          unlockType: true,
          coinCost: true,
          createdAt: true,
          drama: { select: { title: true } },
          episode: { select: { epNo: true } },
        },
      }),
      this.prisma.episodeUnlock.count({ where: { userId } }),
    ]);

    return pageResult(
      rows.map((row) => ({
        id: row.id,
        dramaId: row.dramaId,
        dramaTitle: row.drama.title,
        episodeId: row.episodeId,
        epNo: row.episode.epNo,
        unlockType: row.unlockType,
        /** 金币花费**快照**（改价后不变） */
        coinCost: row.coinCost,
        createdAt: row.createdAt,
      })),
      total,
      query,
    );
  }

  // ══════════════════════════ 该用户的金币流水 ══════════════════════════

  /**
   * `GET /api/admin/user/users/:id/ledger` —— 只读。
   *
   * ⚠️ 这是**金币变动的唯一真相**（`b06` §5.4 同口径）：
   * 补偿、退款、解锁都只进这张表。查「为什么少了 100 金币」要来这里，
   * 不要去数 `episode_unlock`。
   *
   * ⚠️ **未知的 `type` 值必须原样透出**，不要在服务端映射成中文 ——
   * 将来加枚举值时，前端展示原文总好过展示一个错的标签。
   */
  async listLedger(
    userId: number,
    query: PageQueryDto,
  ): Promise<PageResult<UserLedgerVo>> {
    await this.assertUserExists(userId);

    const [rows, total] = await Promise.all([
      this.prisma.coinLedger.findMany({
        where: { userId },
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
      this.prisma.coinLedger.count({ where: { userId } }),
    ]);

    return pageResult(
      rows.map((row) => ({ ...row })),
      total,
      query,
    );
  }

  // ══════════════════════════ 内部 ══════════════════════════

  /**
   * 子资源接口的前置校验。
   *
   * ⚠️ **不能省**：不做的话「用户不存在」会返回 `200` + 空列表，
   * 界面显示「该用户暂无订单」——用户以为查到了，实际是 id 打错了。
   * `b05` 为这种情形专门定义了 `21202`。
   */
  private async assertUserExists(id: number): Promise<void> {
    const row = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!row) throw new BizException(EC.USER_NOT_FOUND);
  }

  /**
   * 密码强度校验（`b05` §5.11）。
   *
   * ⚠️ **不在 DTO 里做** —— 那会被 `ValidationPipe` 拦成通用的
   * `10001 请求参数不合法`，操作者拿不到「密码至少 8 位」这种可读提示。
   * 规则本身来自 `common/constants/password-policy.ts`（C 端注册、B 端
   * 建号/改密共用同一份），**不要在这里另写一套长度与字符规则**。
   */
  private assertPasswordStrength(password: string): void {
    const problem = checkPassword(password);
    if (problem) {
      throw new BizException(
        EC.USER_PASSWORD_WEAK,
        passwordProblemMessage(problem),
      );
    }
  }
}

/** P2025（记录不存在）—— 判据来自 `common/prisma-error.ts`，不要在此重建副本 */

// ══════════════════════════ 对外形状 ══════════════════════════

/** 列表行（`b05` §二 的响应示例逐字段对应）。**不含 `passwordHash`** */
export interface UserVo {
  id: number;
  username: string;
  nickname: string;
  /** 服务端计算：`vipExpireAt > now`（`b05` §5.6），不是数据库列 */
  isVip: boolean;
  /** `null` = 从未开通 */
  vipExpireAt: Date | null;
  /** 金币数，**不是钱**（不要加 ¥） */
  coinBalance: number;
  status: AccountStatus;
  createdAt: Date;
  lastLoginAt: Date | null;
}

/** 详情 = 列表字段 + 账号补充 + 聚合计数（`b05` §5.7） */
export interface UserDetailVo extends UserVo {
  avatar: string | null;
  /** 自己的邀请码（拉新归因用） */
  inviteCode: string | null;
  /** 邀请人 userId；注册时由邀请码解析得出 */
  invitedBy: number | null;
  /** 累计充值金币（**不是钱**） */
  totalRecharged: number;
  /** 累计消耗金币 */
  totalConsumed: number;
  /** VIP 单 + 金币单之和 */
  orderCount: number;
  favoriteCount: number;
  historyCount: number;
  unlockCount: number;
}

/**
 * 订单行（VIP 与金币单**合并**后的统一形状）。
 *
 * 字段名与 `b06` 的 `TradeOrderDetailVo` 对齐，**类型专属字段不适用的显式 `null`**
 * （`s00-common` §8.1：空值是 `null`，不是省略）。
 */
export interface UserOrderVo {
  orderNo: string;
  orderType: 'VIP' | 'COIN';
  planId: number;
  planName: string;
  amountCents: number;
  status: OrderStatus;
  payChannel: PayChannel;
  paidAt: Date | null;
  createdAt: Date;
  /** VIP 专属：下单时的天数快照 */
  days: number | null;
  startAt: Date | null;
  endAt: Date | null;
  /** 金币单专属：实际到账金币（含赠送） */
  coinAmount: number | null;
}

/** 解锁记录行 */
export interface UserUnlockVo {
  id: number;
  dramaId: number;
  dramaTitle: string;
  episodeId: number;
  epNo: number;
  unlockType: UnlockType;
  /** 解锁时的金币花费**快照** */
  coinCost: number;
  createdAt: Date;
}

/** 金币流水行 */
export interface UserLedgerVo {
  id: number;
  /** 正数入账，负数出账 */
  change: number;
  balanceAfter: number;
  type: CoinLedgerType;
  refType: string | null;
  refId: number | null;
  /** 补偿理由 —— **用户在自己的金币明细里看得到**（`b05` §5.2） */
  remark: string | null;
  createdAt: Date;
}

// ══════════════════════════ select / 映射 ══════════════════════════

/**
 * ⚠️ **显式 `select`，绝不整实体返回。**
 *
 * `user` 表上有 `passwordHash`；一旦有人把 `select` 换成 `findMany()` 的
 * 默认行为，bcrypt 哈希就随列表出去了。`b05` §一 明确「库里只有哈希、
 * 无法还原」，那更要保证它**出不了库**。
 */
const USER_SELECT = {
  id: true,
  username: true,
  nickname: true,
  vipExpireAt: true,
  status: true,
  createdAt: true,
  lastLoginAt: true,
  coinAccount: { select: { balance: true } },
} satisfies Prisma.UserSelect;

const USER_DETAIL_SELECT = {
  ...USER_SELECT,
  avatar: true,
  inviteCode: true,
  invitedBy: true,
  coinAccount: {
    select: { balance: true, totalRecharged: true, totalConsumed: true },
  },
} satisfies Prisma.UserSelect;

const VIP_ORDER_SELECT = {
  orderNo: true,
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
} satisfies Prisma.VipOrderSelect;

const COIN_ORDER_SELECT = {
  orderNo: true,
  planId: true,
  coinAmount: true,
  amountCents: true,
  status: true,
  payChannel: true,
  paidAt: true,
  createdAt: true,
  plan: { select: { name: true } },
} satisfies Prisma.CoinOrderSelect;

interface UserSelectRow {
  id: number;
  username: string;
  nickname: string;
  vipExpireAt: Date | null;
  status: AccountStatus;
  createdAt: Date;
  lastLoginAt: Date | null;
  coinAccount: { balance: number } | null;
}

/**
 * 列表 / 详情共用的映射。
 *
 * ⚠️ `now` 由调用方传入（而不是这里 `new Date()`）——
 * 必须与查询里 `vipExpireAt` 的比较用**同一个时刻**，否则临界点上
 * 「筛出来的行」与「行上标的 isVip」会不一致。见类注释。
 */
function toUserVo(row: UserSelectRow, now: Date): UserVo {
  return {
    id: row.id,
    username: row.username,
    nickname: row.nickname,
    isVip: row.vipExpireAt !== null && row.vipExpireAt > now,
    vipExpireAt: row.vipExpireAt,
    // 用户可能还没有 coin_account 行（补偿/充值前）→ 0 而不是崩溃
    coinBalance: row.coinAccount?.balance ?? 0,
    status: row.status,
    createdAt: row.createdAt,
    lastLoginAt: row.lastLoginAt,
  };
}

function toVipOrderVo(row: {
  orderNo: string;
  planId: number;
  amountCents: number;
  days: number;
  status: OrderStatus;
  payChannel: PayChannel;
  paidAt: Date | null;
  startAt: Date | null;
  endAt: Date | null;
  createdAt: Date;
  plan: { name: string };
}): UserOrderVo {
  return {
    orderNo: row.orderNo,
    orderType: 'VIP',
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
    // 金币单专属字段，VIP 单显式 null
    coinAmount: null,
  };
}

function toCoinOrderVo(row: {
  orderNo: string;
  planId: number;
  coinAmount: number;
  amountCents: number;
  status: OrderStatus;
  payChannel: PayChannel;
  paidAt: Date | null;
  createdAt: Date;
  plan: { name: string };
}): UserOrderVo {
  return {
    orderNo: row.orderNo,
    orderType: 'COIN',
    planId: row.planId,
    planName: row.plan.name,
    amountCents: row.amountCents,
    status: row.status,
    payChannel: row.payChannel,
    paidAt: row.paidAt,
    createdAt: row.createdAt,
    // VIP 专属字段，金币单显式 null
    days: null,
    startAt: null,
    endAt: null,
    coinAmount: row.coinAmount,
  };
}

/**
 * 合并后的排序：`createdAt DESC` → `orderNo DESC` → `orderType DESC`。
 *
 * ⚠️ **必须是全序**。只按 `createdAt` 排的话，同一毫秒的两条谁在前是不确定的，
 * 翻页时会出现「第 1 页第 20 条 = 第 2 页第 1 条」。`orderNo` 在两张表内
 * 各自唯一、且带 `V`/`C` 前缀不会跨表撞；`orderType` 只是最后一道保险。
 */
function compareOrders(a: UserOrderVo, b: UserOrderVo): number {
  const byTime = b.createdAt.getTime() - a.createdAt.getTime();
  if (byTime !== 0) return byTime;
  const byOrderNo = b.orderNo.localeCompare(a.orderNo);
  if (byOrderNo !== 0) return byOrderNo;
  return b.orderType.localeCompare(a.orderType);
}

/**
 * 组装列表筛选条件。
 *
 * ## ⚠️ 两个 `OR` 不能同时挂在顶层
 *
 * `keyword` 要 `OR(username, nickname)`，`isVip=false` 要
 * `OR(vipExpireAt IS NULL, vipExpireAt <= now)` —— 直接往同一个对象上写
 * 两个 `OR` 键，**后者会覆盖前者**：`where.OR` 只剩一个，
 * 于是「按关键词 + 非会员」会静默变成「只按非会员」。
 *
 * 所以两段各自成块，由 `AND` 汇合（`AND` 为空数组时不要挂上去 ——
 * 某些 Prisma 版本对空 `AND` 的 SQL 生成不稳定）。
 */
function buildUserWhere(query: ListUsersDto, now: Date): Prisma.UserWhereInput {
  const and: Prisma.UserWhereInput[] = [];

  if (query.keyword) {
    and.push({
      OR: [
        { username: { contains: query.keyword } },
        { nickname: { contains: query.keyword } },
      ],
    });
  }

  if (query.isVip !== undefined) {
    // `b05` §5.6：判据是 `vip_expire_at > NOW()`，**不是** `IS NOT NULL`
    and.push(
      query.isVip
        ? { vipExpireAt: { gt: now } }
        : { OR: [{ vipExpireAt: null }, { vipExpireAt: { lte: now } }] },
    );
  }

  return {
    ...(query.status ? { status: query.status } : {}),
    ...(and.length > 0 ? { AND: and } : {}),
  };
}
