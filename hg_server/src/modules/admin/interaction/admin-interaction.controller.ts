import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';

import type { CurrentAdminEntity } from '../../../common/auth/current-actor.js';
import { CurrentAdmin } from '../../../common/decorators/auth.decorators.js';
import { RequireRole } from '../../../common/decorators/require-role.decorator.js';
import type { PageResult } from '../../../common/dto/pagination.dto.js';
import { AdminRole } from '../../../generated/prisma/enums.js';
import {
  AdminInteractionService,
  type AdminCommentVo,
  type CommentStatusVo,
  type HandleReportResultVo,
  type ImportSensitiveWordsVo,
  type OkVo,
  type ReportVo,
  type SensitiveWordVo,
} from './admin-interaction.service.js';
import {
  CreateSensitiveWordsDto,
  HandleReportDto,
  ListAdminCommentsDto,
  ListReportsDto,
  ListSensitiveWordsDto,
  UpdateCommentStatusDto,
} from './dto/admin-interaction.dto.js';

/**
 * 评论与举报。前缀 `/api/admin/interaction`（契约 `b07-interaction.md` §二，共 8 条路由）。
 *
 * ## 权限：**类级** `SUPER_ADMIN` / `ADMIN`
 *
 * `permissions.ts` 给 `ADMIN` 的是 `interaction:manage`；`CREATOR` 访问本模块
 * 任意接口都返回 `20102`。`RolesGuard` 是 fail-open 的（没有元数据就放行），
 * 所以**必须挂在类级** —— 漏挂一个方法，创作者就能删评论 / 删屏蔽词。
 *
 * ⚠️ **`OFFLINE_DRAMA` 仅超管**这一条守卫做不到：它取决于请求体里的 `action`，
 *    由 Service 判（`20003`），与 `content:offline` 的口径一致。
 *
 * ## ⚠️ 本模块**不标 `@LogAction`**，操作日志全部由 Service 写
 *
 * 三条理由（与 `b03-content` 的上下架接口同款）：
 *
 * 1. 动作名要按**方向 / 取值**区分，而 `@LogAction` 只接受静态字面量 ——
 *    `PUT /comments/:id/status` 一个 URL 要写 `COMMENT_HIDE` / `COMMENT_RESTORE`
 *    两个动作名，`POST /reports/:id/handle` 要写 `REPORT_HANDLE` 里带不同 `action`
 * 2. 处置日志必须与状态转移**同事务**（拦截器是响应后的 fire-and-forget，
 *    事务回滚了日志还在）
 * 3. 合并处置 5 条举报只写**一条**日志（detail 里 `handledReports: 5`），
 *    而拦截器逐请求写
 */
@Controller('admin/interaction')
@RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN)
export class AdminInteractionController {
  constructor(private readonly interaction: AdminInteractionService) {}

  // ────────────────────────── 评论管理 ──────────────────────────

  /** 评论列表（按剧 / 集 / 用户 / 状态筛选）。后台口径**包含**被隐藏 / 删除的评论 */
  @Get('comments')
  listComments(
    @Query() query: ListAdminCommentsDto,
  ): Promise<PageResult<AdminCommentVo>> {
    return this.interaction.listComments(query);
  }

  /** 隐藏 / 恢复 */
  @Put('comments/:id/status')
  updateCommentStatus(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateCommentStatusDto,
  ): Promise<CommentStatusVo> {
    return this.interaction.updateCommentStatus(admin, id, dto);
  }

  /**
   * 删除（软删）。
   *
   * ⚠️ `@HttpCode(200)` —— 业务响应恒为 200，由 `ResponseInterceptor` 统一收口，
   *    这里显式声明是为了不让 Nest 的 `DELETE → 200` 默认值随版本变化。
   */
  @Delete('comments/:id')
  @HttpCode(200)
  deleteComment(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<CommentStatusVo> {
    return this.interaction.deleteComment(admin, id);
  }

  // ────────────────────────── 举报处理 ──────────────────────────

  /** 举报队列。**默认按等待时长升序**（`created_at ASC`，契约 5.6） */
  @Get('reports')
  listReports(@Query() query: ListReportsDto): Promise<PageResult<ReportVo>> {
    return this.interaction.listReports(query);
  }

  /**
   * 处理举报。同一目标的多条 `PENDING` **一次处置**（契约 5.5），重复处置幂等。
   *
   * `action` 的可用集合按被举报目标类型而定，见 `dto` 的 `REPORT_ACTIONS` 与
   * Service 的 `ACTION_MATRIX`。
   */
  @Post('reports/:id/handle')
  @HttpCode(200)
  handleReport(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: HandleReportDto,
  ): Promise<HandleReportResultVo> {
    return this.interaction.handleReport(admin, id, dto);
  }

  // ────────────────────────── 屏蔽词库 ──────────────────────────

  /** 词库列表（分页 / 搜索） */
  @Get('sensitive-words')
  listSensitiveWords(
    @Query() query: ListSensitiveWordsDto,
  ): Promise<PageResult<SensitiveWordVo>> {
    return this.interaction.listSensitiveWords(query);
  }

  /**
   * 新增（支持批量，逗号 / 换行分隔）。返回 `{ inserted, skipped }`。
   *
   * ⚠️ 插完 Service 会调 `SensitiveWordService.invalidate()` —— 否则新词
   *    最长 60 秒才生效（契约 5.7）。
   */
  @Post('sensitive-words')
  @HttpCode(200)
  createSensitiveWords(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Body() dto: CreateSensitiveWordsDto,
  ): Promise<ImportSensitiveWordsVo> {
    return this.interaction.createSensitiveWords(admin, dto);
  }

  /** 删除（幂等：删不到也返回成功） */
  @Delete('sensitive-words/:id')
  @HttpCode(200)
  deleteSensitiveWord(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<OkVo> {
    return this.interaction.deleteSensitiveWord(admin, id);
  }
}
