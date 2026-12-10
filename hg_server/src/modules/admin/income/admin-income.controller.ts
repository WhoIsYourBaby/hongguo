import { Controller, Get, Query } from '@nestjs/common';

import type { CurrentAdminEntity } from '../../../common/auth/current-actor.js';
import { CurrentAdmin } from '../../../common/decorators/auth.decorators.js';
import { RequireRole } from '../../../common/decorators/require-role.decorator.js';
import type { PageResult } from '../../../common/dto/pagination.dto.js';
import { AdminRole } from '../../../generated/prisma/enums.js';
import {
  AdminIncomeService,
  type DramaIncomeVo,
  type IncomeOverviewVo,
} from './admin-income.service.js';
import {
  IncomeRangeDto,
  ListIncomeDramasDto,
} from './dto/admin-income.dto.js';

/**
 * 创作者收入。前缀 `/api/admin/income`（契约 `b09-creator-income.md`，共 2 条路由）。
 *
 * ## 权限：**类级**两个角色，数据范围由角色决定
 *
 * | 角色 | 能进 | 能看到 |
 * |---|---|---|
 * | `CREATOR` | ✅ | **只有自己名下剧**的收入（`stats:own`） |
 * | `SUPER_ADMIN` | ✅ | 全站，多一列「创作者」（`stats:revenue`） |
 * | `ADMIN` | ❌ `20102` | —— |
 *
 * ⚠️ **`ADMIN` 在 2026-10-13 被移出本模块**（产品裁定「ADMIN 不看资金聚合」，
 * 权限串 `stats:revenue`）。改之前这里是 `SUPER_ADMIN + ADMIN + CREATOR`，
 * 于是「ADMIN 看不到收入」这条边界在 `b06 /trade/stats` 挡住、在这里漏掉。
 * **资金边界必须三处同时成立**（`b06` / `b09` / `b08` 看板），
 * 理由与完整的消费方清单见 `permissions.ts` 的 `STATS_REVENUE`。
 *
 * ## ⚠️ 「同一接口、不同角色看到不同数据」的两条铁律
 *
 * 1. 类级 `@RequireRole` 只负责**能不能进**（漏挂就是把全站账本对外开放）；
 * 2. **数据范围一律由 Service 的 `scopeWhere` 决定**，控制器不参与 ——
 *    控制器拿不到「这个创作者有哪些剧」以外的信息，也就不可能写错。
 *
 * ⚠️ 因此 `scopeWhere` 的 `role === CREATOR ? 自己 : 全站` 这行**不要改**：
 * 现在「非 CREATOR」只剩超管，语义是「能进这个模块的非创作者 = 看全站」。
 *
 * ## ⚠️ 本模块不写库，因此不标 `@LogAction`
 *
 * 操作日志只记**变更类**接口（`common/interceptors/operation-log.interceptor.ts`
 * 只处理带 `@LogAction` 的方法）。查账不留痕是刻意的：创作者一天看十次收入，
 * 不该在 `admin_operation_log` 里灌十行。
 */
@Controller('admin/income')
@RequireRole(AdminRole.SUPER_ADMIN, AdminRole.CREATOR)
export class AdminIncomeController {
  constructor(private readonly income: AdminIncomeService) {}

  /**
   * 收入概览。`?startDate=&endDate=` 都可省略（省略 = 全量）。
   *
   * 返回区间收入 + **累计收入**两个数：前端要分开展示，
   * 别把 `totalRevenueCents` 当成「区间的另一说法」。
   */
  @Get('overview')
  getOverview(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Query() query: IncomeRangeDto,
  ): Promise<IncomeOverviewVo> {
    return this.income.getOverview(admin, query);
  }

  /** 按剧收入明细（按收入降序，页码分页）。超管会多拿 `creatorNickname` */
  @Get('dramas')
  listDramas(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Query() query: ListIncomeDramasDto,
  ): Promise<PageResult<DramaIncomeVo>> {
    return this.income.listDramas(admin, query);
  }
}
