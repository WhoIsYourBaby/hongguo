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
 * ## 权限：**类级**三个角色，但**数据范围由角色决定**
 *
 * | 角色 | 能进 | 能看到 |
 * |---|---|---|
 * | `CREATOR` | ✅ | **只有自己名下剧**的收入 |
 * | `ADMIN` / `SUPER_ADMIN` | ✅ | 全站（多一列「创作者」） |
 *
 * ⚠️ **这是本项目第一个「同一接口、不同角色看到不同数据」的模块** ——
 * 前面 8 个模块都是「要么全看得见、要么 `20102`」。所以这里有两件事必须同时成立：
 *
 * 1. 类级 `@RequireRole` 只负责**能不能进**（漏挂就是把全站账本对外开放）；
 * 2. **数据范围一律由 Service 的 `scopeWhere` 决定**，控制器不参与 ——
 *    控制器拿不到「这个创作者有哪些剧」以外的信息，也就不可能写错。
 *
 * 权限串与 `permissions.ts` 对应：`CREATOR` → `stats:own`、
 * `ADMIN` → `stats:review`。这两个串**在此之前没有任何消费方**，
 * 本模块是它们的第一个使用者（前端 `CAP.incomeOwn` / `CAP.incomeAll` 同源）。
 *
 * ## ⚠️ 本模块不写库，因此不标 `@LogAction`
 *
 * 操作日志只记**变更类**接口（`common/interceptors/operation-log.interceptor.ts`
 * 只处理带 `@LogAction` 的方法）。查账不留痕是刻意的：创作者一天看十次收入，
 * 不该在 `admin_operation_log` 里灌十行。
 */
@Controller('admin/income')
@RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN, AdminRole.CREATOR)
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

  /** 按剧收入明细（按收入降序，页码分页）。`ADMIN` / 超管会多拿 `creatorNickname` */
  @Get('dramas')
  listDramas(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Query() query: ListIncomeDramasDto,
  ): Promise<PageResult<DramaIncomeVo>> {
    return this.income.listDramas(admin, query);
  }
}
