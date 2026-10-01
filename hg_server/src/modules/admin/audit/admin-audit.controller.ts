import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Query,
  StreamableFile,
} from '@nestjs/common';

import {
  CurrentAdmin,
  Public,
} from '../../../common/decorators/auth.decorators.js';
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
   * ⚠️⚠️ **它会把剧推上线**（service 里传的是 `allowPublish: true`）。
   *
   * 这里原本写着「传 `false`，修复工具不该把剧推上线」—— **那是过期注释**，
   * 与 `admin-audit.service.ts` 的 `recompute` 实现相反。实现那边有一段
   * 注释解释为什么从最初的 `false` 改成了 `true`：传 `false` 会让
   * 「集全部过审、剧却被改成 `DRAFT`」这种脏数据**修不回来**，
   * 而那恰恰是最需要修的一种。
   *
   * 这行过期注释已经造成过一次真实伤害 —— 前端照抄它、把「不会推上线」
   * 写进了重算页的安全承诺，方向正好说反，而错误的方向恰好是
   * **把不可逆的副作用说小了**。改动 `allowPublish` 时请同步这里。
   *
   * 上线时会写 `publishedAt`（`?? new Date()`，已有值不刷新），
   * 而 `publishedAt` 一落库，**定价就永久锁死了**（见 `b03-content` 5.1 硬规则 2）。
   * 所以调用方（前端）必须给出二次确认。
   */
  @RequireRole(AdminRole.SUPER_ADMIN)
  @LogAction({ action: 'REBUILD_COUNTS', targetType: 'drama' })
  @Post('recompute')
  @HttpCode(200)
  recompute(@Body() dto: RecomputeDto): Promise<{ dramas: DramaStatusVo[] }> {
    return this.audit.recompute(dto);
  }

  // ────────────────────────── 预览（批 4）──────────────────────────

  /**
   * ① 签发预览凭证。**需要 Bearer** —— 它是普通后台接口。
   *
   * 返回的 `playUrl` 指向下面那个 `@Public()` 的播放列表接口。
   */
  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN)
  @Get('episodes/:id/preview')
  preview(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<{ playUrl: string; expiresInSeconds: number }> {
    return this.audit.issuePreview(admin, id);
  }

  /**
   * ② 下发改写后的播放列表。
   *
   * ## ⚠️ 三条照抄就会错的约束
   *
   * 1. **`@Public()`** —— `AdminAuthGuard` 是全局守卫，对 `/api/admin/*`
   *    一律要求 Bearer；而**播放器（hls.js）取播放列表时不带
   *    `Authorization` 头**，不标就是必然 401。鉴权**完全由 token 承担**。
   * 2. **不能同时标 `@RequireRole`** —— `@Public()` 的路由没有 admin 身份，
   *    `RolesGuard` 会抛 `20003`。
   * 3. **返回 `StreamableFile`** —— `ResponseInterceptor` 是全局的、
   *    只放行它；直接 `return string` 会被包成
   *    `{code:0,data:"#EXTM3U..."}` → **播放器收到 JSON，HLS 立刻失败**。
   */
  @Public()
  @Get('playlist/:id')
  @Header('Cache-Control', 'no-store')
  async playlist(
    @Param('id', ParseIntPipe) id: number,
    @Query('token') token?: string,
  ): Promise<StreamableFile> {
    const body = await this.audit.servePlaylist(id, token ?? '');
    return new StreamableFile(Buffer.from(body, 'utf8'), {
      type: 'application/vnd.apple.mpegurl',
    });
  }

  /**
   * ③ 加密集的密钥。同样 `@Public()` + 只认 `type: 'preview'` 的 token。
   *
   * ⚠️ **自建，不复用 c05 的密钥端点** —— 那边要求集 `APPROVED + ONLINE`，
   * 而待审集必然不满足（那会让 c05 的合规闸门开一个口子）。
   *
   * ⚠️ 返回 `application/octet-stream`，**不是 JSON** ——
   * 播放器拿到的必须是裸字节。
   */
  @Public()
  @Get('key/:id')
  @Header('Cache-Control', 'no-store')
  async key(
    @Param('id', ParseIntPipe) id: number,
    @Query('token') token?: string,
  ): Promise<StreamableFile> {
    const buf = await this.audit.serveKey(id, token ?? '');
    return new StreamableFile(buf, { type: 'application/octet-stream' });
  }
}
