import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';

import { CurrentAdmin } from '../../../common/decorators/auth.decorators.js';
import { LogAction } from '../../../common/decorators/log-action.decorator.js';
import { RequireRole } from '../../../common/decorators/require-role.decorator.js';
import type { CurrentAdminEntity } from '../../../common/auth/current-actor.js';
import type { PageResult } from '../../../common/dto/pagination.dto.js';
import { AdminRole } from '../../../generated/prisma/enums.js';
import {
  AdminTradePlanService,
  type CoinPlanVo,
  type VipPlanVo,
} from './admin-trade-plan.service.js';
import {
  CreateCoinPlanDto,
  CreateVipPlanDto,
  ListPlansDto,
  UpdateCoinPlanDto,
  UpdatePlanStatusDto,
  UpdateVipPlanDto,
} from './dto/plan.dto.js';

/**
 * 套餐 / 金币档位配置。前缀 `/api/admin/trade`（`docs/b06-trade.md` §二）。
 *
 * ⚠️ **角色是逐方法标注的：读 `ADMIN+`、写仅 `SUPER_ADMIN`。**
 *
 * | 路由 | 角色 | 依据 |
 * |---|---|---|
 * | `GET /vip-plans`、`GET /coin-plans` | `SUPER_ADMIN` + `ADMIN` | 接口表逐行标注 `ADMIN+` |
 * | 其余 5 条（POST/PUT vip-plans、PUT vip-plans/:id/status、POST/PUT coin-plans） | 仅 `SUPER_ADMIN` | 即 `PERM.PLAN_WRITE`（`plan:write`） |
 *
 * **依据（Lead 2026-10-09 裁定，task-4）**：接口表是**最细粒度**的契约声明，
 * 模块头只是摘要；`00-OVERVIEW.md:116` 的权限矩阵本来就把「订单查看」
 * 与「套餐 / 定价配置」**分成两行**（前者 ADMIN ✅、后者 ADMIN ❌）——
 * 「配置」指**写**而非读；S5-1 的后台交易页面向运营 / 财务（ADMIN），
 * 套餐列表只读必须可见。
 *
 * > ⚠️ **因此类上不挂 `@RequireRole`** —— `RolesGuard` 用
 * > `getAllAndOverride`（方法优先、类兜底），给类挂一个超管约束后，
 * > 方法级即使标了 `ADMIN+` 也会被类级覆盖/混淆；逐方法标注让
 * > 「哪条路由给谁」在文件里一眼可查，代价是**每条都必须显式标**。
 * > `admin-trade.controller.spec.ts` 里有一条遍历全部路由的断言守着它。
 *
 * ⚠️ **没有删除接口** —— `vip_order.planId` 是外键（§5.1），
 * 套餐只能停用。契约 §六 的 `21302` 因此在本模块**定义但不可达**。
 *
 * ⚠️ **两条 `PUT /:id` 不标 `@LogAction`** —— 它们是改价/改天数，
 * 按 `s00-common` §6.3 第 3 条必须记 before/after，而拦截器只有请求体。
 * 日志由 `AdminTradePlanService` 显式写（标了会写出两条语义不同的日志）。
 */
@Controller('admin/trade')
export class AdminTradePlanController {
  constructor(private readonly plans: AdminTradePlanService) {}

  // ────────────────────────── VIP 套餐 ──────────────────────────

  /** 套餐列表。不带 `status` 返回全部（含已停用的，运营要能重新启用） */
  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN)
  @Get('vip-plans')
  listVipPlans(@Query() query: ListPlansDto): Promise<PageResult<VipPlanVo>> {
    return this.plans.listVipPlans(query);
  }

  /** 新增套餐。`targetId` 会是 `null`（拦截器拿不到刚创建的 id） */
  @RequireRole(AdminRole.SUPER_ADMIN)
  @LogAction({ action: 'CREATE_VIP_PLAN', targetType: 'vip_plan' })
  @Post('vip-plans')
  createVipPlan(@Body() dto: CreateVipPlanDto): Promise<VipPlanVo> {
    return this.plans.createVipPlan(dto);
  }

  /**
   * 编辑套餐（含**改价**）。部分更新。
   *
   * ⚠️ 改价只影响**新订单** —— 老订单的 `amountCents` / `days` 是下单时的
   * 快照（§5.2）；本接口不碰任何订单行。
   */
  @RequireRole(AdminRole.SUPER_ADMIN)
  @Put('vip-plans/:id')
  updateVipPlan(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateVipPlanDto,
  ): Promise<VipPlanVo> {
    return this.plans.updateVipPlan(admin, id, dto);
  }

  /**
   * 启用 / 停用。**这是套餐下架的唯一手段**（不物理删除，§5.1）。
   *
   * 停用后 C 端 `GET /vip-plans` 不再返回它，但**已购用户权益不受影响**。
   */
  @RequireRole(AdminRole.SUPER_ADMIN)
  @LogAction({ action: 'TOGGLE_STATUS', targetType: 'vip_plan' })
  @Put('vip-plans/:id/status')
  updateVipPlanStatus(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdatePlanStatusDto,
  ): Promise<VipPlanVo> {
    return this.plans.updateVipPlanStatus(id, dto.status);
  }

  // ────────────────────────── 金币档位 ──────────────────────────

  /** 档位列表。口径同 VIP 套餐 */
  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN)
  @Get('coin-plans')
  listCoinPlans(@Query() query: ListPlansDto): Promise<PageResult<CoinPlanVo>> {
    return this.plans.listCoinPlans(query);
  }

  @RequireRole(AdminRole.SUPER_ADMIN)
  @LogAction({ action: 'CREATE_COIN_PLAN', targetType: 'coin_plan' })
  @Post('coin-plans')
  createCoinPlan(@Body() dto: CreateCoinPlanDto): Promise<CoinPlanVo> {
    return this.plans.createCoinPlan(dto);
  }

  /**
   * 编辑档位（含**改价**与**停用**）。
   *
   * ⚠️ 金币档位**没有独立的 `/status` 路由**（§二 只给了 `GET/POST/PUT`），
   * 所以停用它也走这里 —— `status` 是把 `UpdateCoinPlanDto` 与
   * `UpdateVipPlanDto` 区分开的唯一一处。
   */
  @RequireRole(AdminRole.SUPER_ADMIN)
  @Put('coin-plans/:id')
  updateCoinPlan(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateCoinPlanDto,
  ): Promise<CoinPlanVo> {
    return this.plans.updateCoinPlan(admin, id, dto);
  }
}
