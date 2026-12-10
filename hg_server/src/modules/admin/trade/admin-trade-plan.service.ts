import { Injectable } from '@nestjs/common';

import type { CurrentAdminEntity } from '../../../common/auth/current-actor.js';
import { EC } from '../../../common/constants/error-code.js';
import {
  pageResult,
  type PageResult,
} from '../../../common/dto/pagination.dto.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import { isNotFound } from '../../../common/prisma-error.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import type { EnabledStatus } from '../../../generated/prisma/enums.js';
import type {
  CreateCoinPlanDto,
  CreateVipPlanDto,
  ListPlansDto,
  UpdateCoinPlanDto,
  UpdateVipPlanDto,
} from './dto/plan.dto.js';

/**
 * 套餐 / 金币档位的配置（`docs/b06-trade.md` §二 · 套餐配置）。
 *
 * ## ⚠️ 三条不可越界
 *
 * ### 1. 只能停用，绝不物理删除（§5.1）
 *
 * `vip_order.planId` 是指向 `vip_plan.id` 的**外键**。删套餐会让历史订单
 * 失去引用，再也答不出「用户当时买的是什么」。
 * 所以本类里**没有 `delete`**（`prisma.vipPlan.delete` 一次都不出现），
 * 停用走 `update({ status: 'DISABLED' })`。
 *
 * > 契约里定义了 `21302`「该套餐已有订单，无法删除」，但**接口清单里没有
 * > `DELETE` 路由** —— 这条矛盾已上报 Lead，本模块按接口清单实现，
 * > `21302` 保持定义不使用（见交付说明）。
 *
 * ### 2. 改价只影响新订单（§5.2）
 *
 * 价格与天数是**下单时快照**进 `vip_order.amount_cents` / `days` 的，
 * 所以这里的 `update` **只动 `vip_plan` / `coin_plan` 一行**，
 * 绝不回写任何历史订单 —— 老订单对账口径天然正确。
 *
 * ### 3. 写操作必须留痕（§三：`admin_operation_log`）
 *
 * `PUT` 类是**钱相关**的改价/改天数，按 `s00-common` §6.3 第 3 条
 * 必须记 before/after，而拦截器只有请求体、拿不到变更前的值 ——
 * 所以这两条路由**在控制器上不标 `@LogAction`**，日志由本 Service 显式写。
 * 新增与启停则由 `@LogAction` 记（无「变更前」可言或变更本身即请求体）。
 *
 * > ⚠️ `s00-common` §6.4 的「高危操作清单」**没有登记 b06 的任何 action**，
 * > 也没有给 b06 分配 action 名。这里按既有命名风格自取
 * > （`CREATE_VIP_PLAN` / `UPDATE_VIP_PLAN` / `CREATE_COIN_PLAN` /
 * > `UPDATE_COIN_PLAN`，启停复用 b02 已有的通用码 `TOGGLE_STATUS`
 * > 并靠 `targetType` 区分）—— 同样已上报 Lead 补文档。
 */

export interface VipPlanVo {
  id: number;
  name: string;
  days: number;
  priceCents: number;
  sort: number;
  status: EnabledStatus;
  createdAt: Date;
}

export interface CoinPlanVo {
  id: number;
  name: string;
  coinAmount: number;
  /** 赠送金币，`0` = 无赠送 */
  bonusCoin: number;
  priceCents: number;
  sort: number;
  status: EnabledStatus;
  createdAt: Date;
}

/** 价格不能为负（§六 `21304`）。`undefined` = 本次不改该字段 */
function assertPrice(priceCents: number | undefined): void {
  if (priceCents !== undefined && priceCents < 0) {
    throw new BizException(EC.PLAN_PRICE_NEGATIVE);
  }
}

/** 天数必须大于 0（§六 `21305`）。`undefined` = 本次不改该字段 */
function assertDays(days: number | undefined): void {
  if (days !== undefined && days <= 0) {
    throw new BizException(EC.PLAN_DAYS_INVALID);
  }
}

function toVipPlanVo(row: {
  id: number;
  name: string;
  days: number;
  priceCents: number;
  sort: number;
  status: EnabledStatus;
  createdAt: Date;
}): VipPlanVo {
  return {
    id: row.id,
    name: row.name,
    days: row.days,
    priceCents: row.priceCents,
    sort: row.sort,
    status: row.status,
    createdAt: row.createdAt,
  };
}

function toCoinPlanVo(row: {
  id: number;
  name: string;
  coinAmount: number;
  bonusCoin: number;
  priceCents: number;
  sort: number;
  status: EnabledStatus;
  createdAt: Date;
}): CoinPlanVo {
  return {
    id: row.id,
    name: row.name,
    coinAmount: row.coinAmount,
    bonusCoin: row.bonusCoin,
    priceCents: row.priceCents,
    sort: row.sort,
    status: row.status,
    createdAt: row.createdAt,
  };
}

@Injectable()
export class AdminTradePlanService {
  constructor(private readonly prisma: PrismaService) {}

  // ══════════════════════════ VIP 套餐 ══════════════════════════

  /**
   * `GET /vip-plans`。
   *
   * ⚠️ **不带 `status` 时返回全部（含 `DISABLED`）** —— 管理端要让运营
   * 看得到被停用的套餐并重新启用它（同 `b03` 的分类/标签列表口径）。
   * 「只返回启用项」是 **C 端**的口径，在 `c07-trade` 侧，不在本模块。
   */
  async listVipPlans(query: ListPlansDto): Promise<PageResult<VipPlanVo>> {
    const where: Prisma.VipPlanWhereInput = query.status
      ? { status: query.status }
      : {};
    const [rows, total] = await Promise.all([
      this.prisma.vipPlan.findMany({
        // `sort` 是**展示位**：升序，小的在前（与 C 端列表同向，§5.2 改价不改序）
        where,
        orderBy: [{ sort: 'asc' }, { id: 'asc' }],
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.vipPlan.count({ where }),
    ]);
    return pageResult(rows.map(toVipPlanVo), total, query);
  }

  /** `POST /vip-plans`。日志由控制器的 `@LogAction` 写（无「变更前」） */
  async createVipPlan(dto: CreateVipPlanDto): Promise<VipPlanVo> {
    assertPrice(dto.priceCents);
    assertDays(dto.days);

    const row = await this.prisma.vipPlan.create({
      data: {
        name: dto.name,
        days: dto.days,
        priceCents: dto.priceCents,
        ...(dto.sort !== undefined ? { sort: dto.sort } : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
      },
    });
    return toVipPlanVo(row);
  }

  /**
   * `PUT /vip-plans/:id` —— **改价入口**。
   *
   * 先读 before（不存在 → `21301`）再校验，最后写回；日志里带
   * 「改前 / 改后」全字段快照 —— 只记 `after` 的话，事后判断不出
   * 「改没改、改了多少」，而这正是客诉与对账要回溯的东西（§6.3 第 3 条）。
   */
  async updateVipPlan(
    admin: CurrentAdminEntity,
    id: number,
    dto: UpdateVipPlanDto,
  ): Promise<VipPlanVo> {
    const before = await this.prisma.vipPlan.findUnique({ where: { id } });
    if (!before) throw new BizException(EC.PLAN_NOT_FOUND_ADMIN);

    assertPrice(dto.priceCents);
    assertDays(dto.days);

    const updated = await this.prisma.vipPlan.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.days !== undefined ? { days: dto.days } : {}),
        ...(dto.priceCents !== undefined ? { priceCents: dto.priceCents } : {}),
        ...(dto.sort !== undefined ? { sort: dto.sort } : {}),
      },
    });

    await this.prisma.adminOperationLog.create({
      data: {
        adminUserId: admin.id,
        action: 'UPDATE_VIP_PLAN',
        targetType: 'vip_plan',
        targetId: id,
        detail: {
          before: {
            name: before.name,
            days: before.days,
            priceCents: before.priceCents,
            sort: before.sort,
            status: before.status,
          },
          after: {
            name: updated.name,
            days: updated.days,
            priceCents: updated.priceCents,
            sort: updated.sort,
            status: updated.status,
          },
        },
      },
    });

    return toVipPlanVo(updated);
  }

  /**
   * `PUT /vip-plans/:id/status` —— 启用 / 停用。
   *
   * ⚠️ 停用**不影响已购用户的权益**（§5.1）：`user.vipExpireAt` 是下单时
   * 一次性算好写进用户行的，套餐状态只决定「C 端还能不能买到它」。
   * 本方法因此**只改这一行**，不碰 `user` / `vip_order`。
   */
  async updateVipPlanStatus(
    id: number,
    status: EnabledStatus,
  ): Promise<VipPlanVo> {
    try {
      const row = await this.prisma.vipPlan.update({
        where: { id },
        data: { status },
      });
      return toVipPlanVo(row);
    } catch (e) {
      // `update` 命中 0 行 → P2025。转成 21301，别让它冒到全局过滤器变 90001
      if (isNotFound(e)) throw new BizException(EC.PLAN_NOT_FOUND_ADMIN);
      throw e;
    }
  }

  // ══════════════════════════ 金币档位 ══════════════════════════

  /** `GET /coin-plans`。口径同 `listVipPlans`（不带 `status` 返回全部） */
  async listCoinPlans(query: ListPlansDto): Promise<PageResult<CoinPlanVo>> {
    const where: Prisma.CoinPlanWhereInput = query.status
      ? { status: query.status }
      : {};
    const [rows, total] = await Promise.all([
      this.prisma.coinPlan.findMany({
        where,
        orderBy: [{ sort: 'asc' }, { id: 'asc' }],
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.coinPlan.count({ where }),
    ]);
    return pageResult(rows.map(toCoinPlanVo), total, query);
  }

  /** `POST /coin-plans`。日志由控制器的 `@LogAction` 写 */
  async createCoinPlan(dto: CreateCoinPlanDto): Promise<CoinPlanVo> {
    assertPrice(dto.priceCents);

    const row = await this.prisma.coinPlan.create({
      data: {
        name: dto.name,
        coinAmount: dto.coinAmount,
        ...(dto.bonusCoin !== undefined ? { bonusCoin: dto.bonusCoin } : {}),
        priceCents: dto.priceCents,
        ...(dto.sort !== undefined ? { sort: dto.sort } : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
      },
    });
    return toCoinPlanVo(row);
  }

  /**
   * `PUT /coin-plans/:id`。
   *
   * ⚠️ 与 VIP 套餐不同，**停用金币档位也走这里**（`status` 是可选字段）——
   * §二 只给了金币档位 `GET/POST/PUT` 三条路由，没有独立的 `/status`。
   * 因此 before/after 日志必须把 `status` 一起记全。
   */
  async updateCoinPlan(
    admin: CurrentAdminEntity,
    id: number,
    dto: UpdateCoinPlanDto,
  ): Promise<CoinPlanVo> {
    const before = await this.prisma.coinPlan.findUnique({ where: { id } });
    if (!before) throw new BizException(EC.PLAN_NOT_FOUND_ADMIN);

    assertPrice(dto.priceCents);

    const updated = await this.prisma.coinPlan.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.coinAmount !== undefined ? { coinAmount: dto.coinAmount } : {}),
        ...(dto.bonusCoin !== undefined ? { bonusCoin: dto.bonusCoin } : {}),
        ...(dto.priceCents !== undefined ? { priceCents: dto.priceCents } : {}),
        ...(dto.sort !== undefined ? { sort: dto.sort } : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
      },
    });

    await this.prisma.adminOperationLog.create({
      data: {
        adminUserId: admin.id,
        action: 'UPDATE_COIN_PLAN',
        targetType: 'coin_plan',
        targetId: id,
        detail: {
          before: {
            name: before.name,
            coinAmount: before.coinAmount,
            bonusCoin: before.bonusCoin,
            priceCents: before.priceCents,
            sort: before.sort,
            status: before.status,
          },
          after: {
            name: updated.name,
            coinAmount: updated.coinAmount,
            bonusCoin: updated.bonusCoin,
            priceCents: updated.priceCents,
            sort: updated.sort,
            status: updated.status,
          },
        },
      },
    });

    return toCoinPlanVo(updated);
  }
}
