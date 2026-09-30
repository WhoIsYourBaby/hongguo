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

import { CurrentAdmin } from '../../../common/decorators/auth.decorators.js';
import { LogAction } from '../../../common/decorators/log-action.decorator.js';
import { RequireRole } from '../../../common/decorators/require-role.decorator.js';
import type { CurrentAdminEntity } from '../../../common/auth/current-actor.js';
import type { PageResult } from '../../../common/dto/pagination.dto.js';
import { AdminRole } from '../../../generated/prisma/enums.js';
import {
  AdminContentService,
  type DramaVo,
  type EpisodeVo,
} from './admin-content.service.js';
import {
  CreateDramaDto,
  CreateEpisodeDto,
  ListDramasDto,
  ListEpisodesDto,
  UpdateDramaDto,
  UpdateEpisodeDto,
} from './dto/content.dto.js';

/**
 * 内容管理 · 批 1（剧 / 剧集的 CRUD）。前缀 `/api/admin/content`。
 *
 * ⚠️ **权限是「逐方法标注」的，不是类级** —— 本模块的角色矩阵比
 * `b02-account` 复杂：读接口三个角色都能用（创作者只看到自己的），
 * 写接口只给 `SUPER_ADMIN` / `CREATOR`。
 *
 * ⚠️ **`RolesGuard` 是 fail-open 的**（没元数据就放行），所以
 * 「ADMIN 对内容生产零写权限」这条**必须靠逐个写接口标 `@RequireRole` 保证**；
 * 漏标一个，有审核权的 ADMIN 就能建剧传片，出现「自己传、自己审」。
 * e2e 里有一条遍历**全部**写接口的断言守着它。
 *
 * ---
 *
 * **尚未实现**（批 2）：`submit` / `withdraw` / `shelf` / `sort` / `finish` /
 * `free-episodes` / `episodes/submit` / `reorder`。
 */
@Controller('admin/content')
export class AdminContentController {
  constructor(private readonly content: AdminContentService) {}

  // ────────────────────────── 剧 ──────────────────────────

  /** 列表。三个角色都可读 —— 创作者由 Service 的 `scopeWhere` 限制到自己的 */
  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN, AdminRole.CREATOR)
  @Get('dramas')
  listDramas(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Query() query: ListDramasDto,
  ): Promise<PageResult<DramaVo>> {
    return this.content.listDramas(admin, query);
  }

  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN, AdminRole.CREATOR)
  @Get('dramas/:id')
  getDrama(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<DramaVo> {
    return this.content.getDrama(admin, id);
  }

  /**
   * 创建草稿。
   *
   * ⚠️ **不含 `ADMIN`** —— 职责分离：ADMIN 有审核权，不能再有内容生产权。
   * 逐接口标注而非类级，是因为读接口对 ADMIN 开放。
   */
  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.CREATOR)
  @LogAction({ action: 'CREATE_DRAMA', targetType: 'drama' })
  @Post('dramas')
  createDrama(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Body() dto: CreateDramaDto,
  ): Promise<DramaVo> {
    return this.content.createDrama(admin, dto);
  }

  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.CREATOR)
  @LogAction({ action: 'UPDATE_DRAMA', targetType: 'drama' })
  @Put('dramas/:id')
  updateDrama(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateDramaDto,
  ): Promise<DramaVo> {
    return this.content.updateDrama(admin, id, dto);
  }

  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.CREATOR)
  @LogAction({ action: 'DELETE_DRAMA', targetType: 'drama' })
  @Delete('dramas/:id')
  @HttpCode(200)
  async deleteDrama(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    await this.content.deleteDrama(admin, id);
  }

  // ────────────────────────── 剧集 ──────────────────────────

  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN, AdminRole.CREATOR)
  @Get('dramas/:id/episodes')
  listEpisodes(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Param('id', ParseIntPipe) id: number,
    @Query() query: ListEpisodesDto,
  ): Promise<PageResult<EpisodeVo>> {
    return this.content.listEpisodes(admin, id, query);
  }

  /**
   * 新增集。**这是创建剧集记录的唯一入口** ——
   * `s01-upload` 的 `episode/init` 只签发上传凭证，不建行（见 6.11）。
   *
   * ⚠️ **`targetType` 是 `drama` 而不是 `drama_episode`** —— 这条路径里
   * 唯一的参数是 `:id` = **剧的 id**，而 `OperationLogInterceptor` 默认从
   * 名为 `id` 的路由参数取 `targetId`。标成 `drama_episode` 会写出一行
   * `target_type='drama_episode', target_id=<dramaId>`，
   * 正是 `s00` 警告的「排查时把剧的 id 当成集的 id」。
   *
   * 新剧集的 id 只有 Service 知道，拦截器拿不到；而 `CREATE_EPISODE`
   * 不是需要 before/after 的高危操作，所以**让 `(targetType, targetId)`
   * 自洽**（都是剧）比强行记一个拿不到的 id 更诚实。
   */
  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.CREATOR)
  @LogAction({ action: 'CREATE_EPISODE', targetType: 'drama' })
  @Post('dramas/:id/episodes')
  createEpisode(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CreateEpisodeDto,
  ): Promise<EpisodeVo> {
    return this.content.createEpisode(admin, id, dto);
  }

  /**
   * 编辑单集（只有标题）。
   *
   * ⚠️ 路径里**没有 `dramaId`** —— 归属校验由 Service 的
   * `loadOwnedEpisode` 穿过 `drama` 关系完成。漏掉就是跨租户改写。
   */
  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.CREATOR)
  @LogAction({ action: 'UPDATE_EPISODE', targetType: 'drama_episode' })
  @Put('episodes/:id')
  updateEpisode(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateEpisodeDto,
  ): Promise<EpisodeVo> {
    return this.content.updateEpisode(admin, id, dto);
  }

  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.CREATOR)
  @LogAction({ action: 'DELETE_EPISODE', targetType: 'drama_episode' })
  @Delete('episodes/:id')
  @HttpCode(200)
  async deleteEpisode(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    await this.content.deleteEpisode(admin, id);
  }
}
