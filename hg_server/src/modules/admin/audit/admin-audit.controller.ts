import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Query,
} from '@nestjs/common';

import { CurrentAdmin } from '../../../common/decorators/auth.decorators.js';
import { LogAction } from '../../../common/decorators/log-action.decorator.js';
import { RequireRole } from '../../../common/decorators/require-role.decorator.js';
import type { CurrentAdminEntity } from '../../../common/auth/current-actor.js';
import { AdminRole } from '../../../generated/prisma/enums.js';
import {
  AdminAuditService,
  type AuditDramaDetailVo,
  type AuditLogVo,
  type DramaQueueVo,
  type EpisodeQueueVo,
  type ReviewVo,
} from './admin-audit.service.js';
import type { DramaStatusVo } from '../content/drama-status.service.js';
import {
  ListLogsDto,
  QueueLevel,
  QueueQueryDto,
  RecomputeDto,
  ReviewDto,
} from './dto/audit.dto.js';
import type { PageResult } from '../../../common/dto/pagination.dto.js';

/**
 * 审核。前缀 `/api/admin/audit`。
 *
 * ⚠️ **整模块只有 `SUPER_ADMIN` 与 `ADMIN`** —— `CREATOR` 不能审自己的剧。
 * `RolesGuard` 是 fail-open 的，所以每个接口都要逐个标 `@RequireRole`。
 */
@Controller('admin/audit')
export class AdminAuditController {
  constructor(private readonly audit: AdminAuditService) {}

  /**
   * **本模块唯一的写入口**：通过 / 驳回。
   *
   * ⚠️ **批量的，`targetIdParam` 留空** ——
   * `log-action.decorator.ts` 的注释里就写着「批量接口（如
   * `POST /audit/review`）用不到 `targetIdParam`」，契约早已预留。
   * 审核的方向（通过/驳回）在 `detail.body.action` 里。
   *
   * ⚠️ `targetType` 用 `episode` —— 审核单元是**集**，不是剧。
   */
  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN)
  @LogAction({ action: 'AUDIT_REVIEW', targetType: 'episode' })
  @Post('review')
  review(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Body() dto: ReviewDto,
  ): Promise<ReviewVo> {
    return this.audit.review(admin, dto);
  }

  /**
   * 待审队列。`?level=drama`（列表页）或 `?level=episode`（明细）。
   *
   * ⚠️ **`level=episode` 的 `dramaId` 可省略**，两种形态的过滤条件**完全不同**
   * （给了 = 审首次上架；省略 = 全局待审增量集）。见 `queueByEpisode` 的注释。
   */
  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN)
  @Get('queue')
  queue(
    @Query() query: QueueQueryDto,
  ): Promise<PageResult<DramaQueueVo> | PageResult<EpisodeQueueVo>> {
    return query.level === QueueLevel.EPISODE
      ? this.audit.queueByEpisode(query)
      : this.audit.queueByDrama(query);
  }

  /**
   * 待审详情（含**全部**剧集，不只待审的）。
   *
   * ⚠️ 这里**不签发预览地址** —— 那会让 N 个 token 同时开始计时，
   * 而审核员可能只看其中一集。预览走 `GET /episodes/:id/preview` 单独签。
   */
  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN)
  @Get('dramas/:id')
  detail(@Param('id', ParseIntPipe) id: number): Promise<AuditDramaDetailVo> {
    return this.audit.getDramaDetail(id);
  }

  /** 审核记录。逐集粒度，整剧审核会产生 N 条 */
  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN)
  @Get('logs')
  logs(@Query() query: ListLogsDto): Promise<PageResult<AuditLogVo>> {
    return this.audit.listLogs(query);
  }

  /**
   * 重算剧状态。**仅超管** —— 它是修复工具，用于人工改库/脚本出错后的对账。
   *
   * ⚠️ **不产生审核动作** —— 写 `admin_operation_log`（`REBUILD_COUNTS`）
   * 但不写 `drama_audit_log`（那里记的是「谁审了什么」，这里没有审核发生）。
   *
   * ⚠️ 内部传 `{ allowPublish: false }` —— 一个修复工具**不该把剧推上线**：
   * `publishedAt` 一落库，定价就永久锁死了（见 `b03-content` 5.1 硬规则 2）。
   */
  @RequireRole(AdminRole.SUPER_ADMIN)
  @LogAction({ action: 'REBUILD_COUNTS', targetType: 'drama' })
  @Post('recompute')
  @HttpCode(200)
  recompute(@Body() dto: RecomputeDto): Promise<{ dramas: DramaStatusVo[] }> {
    return this.audit.recompute(dto);
  }
}
