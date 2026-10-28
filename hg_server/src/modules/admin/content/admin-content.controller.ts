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
  type SubmitEpisodesVo,
} from './admin-content.service.js';
import {
  CreateDramaDto,
  CreateEpisodeDto,
  ListDramasDto,
  ListEpisodesDto,
  ReorderEpisodesDto,
  SubmitEpisodesDto,
  UpdateDramaDto,
  UpdateEpisodeDto,
  UpdateFinishDto,
  UpdateFreeEpisodesDto,
  UpdateShelfDto,
  UpdateSortDto,
} from './dto/content.dto.js';
import type { DramaStatusVo } from './drama-status.service.js';

/**
 * 内容管理。前缀 `/api/admin/content`。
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
 * **尚未实现**（批 3）：分类 / 标签 / 运营位的 CRUD。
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

  // ────────────────────────── 剧：状态流转（批 2）──────────────────────────

  /**
   * 提交审核。**七项前置校验**见 5.4。
   *
   * ⚠️ 必须同步把剧集置为 `PENDING` —— 只改剧不改集的话审核队列里
   * **根本看不到这些集**，审核员点进去发现全是 `DRAFT`，无从下手。
   */
  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.CREATOR)
  @LogAction({ action: 'SUBMIT_DRAMA', targetType: 'drama' })
  @Post('dramas/:id/submit')
  submitDrama(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<DramaStatusVo> {
    return this.content.submitDrama(admin, id);
  }

  /**
   * 撤回审核。
   *
   * ⚠️ **这是唯一「显式设置剧状态」的接口** —— 它不调 `recompute`。
   * 撤回是创作者主动要求回到草稿态的直接意图，不是派生结果（见 5.5）。
   */
  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.CREATOR)
  @LogAction({ action: 'WITHDRAW_DRAMA', targetType: 'drama' })
  @Post('dramas/:id/withdraw')
  @HttpCode(200)
  async withdrawDrama(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    await this.content.withdrawDrama(admin, id);
  }

  /**
   * 上架 / 下架。**仅超管** —— 下架是处置违规内容的唯一手段，
   * 交给有审核权的 ADMIN 会让「自己审、自己下架」破坏职责分离。
   *
   * ⚠️ 服务端**联动剧集**，否则下架后内容照播（见 5.10）。
   */
  // ⚠️ **这里不标 `@LogAction`** —— 审计由 Service 写，因为动作名要按方向
  //    分成 `DRAMA_ONLINE` / `DRAMA_OFFLINE`（`s00` §6.4 登记的就是这两个），
  //    而 `@LogAction` 只接受静态字面量。标了的话会写出两条语义不同的日志。
  @RequireRole(AdminRole.SUPER_ADMIN)
  @Put('dramas/:id/shelf')
  updateShelf(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateShelfDto,
  ): Promise<DramaVo> {
    return this.content.updateShelf(admin, id, dto);
  }

  /**
   * 推荐加权。**ADMIN + 超管**（权限串 `drama:sort`）。
   *
   * ⚠️ **不含 `CREATOR`** —— 它在 `c04-feed` 的推荐流打分里是人工加权项，
   * 创作者自己调等于给自己加曝光；且字段一旦对创作者开放，所有人都会拉满、
   * 权重直接失效。它是**运营配置**，与 `banner` 同类，不是内容字段。
   *
   * ⚠️ 这是本模块**唯一给 ADMIN 的写接口**，也是 `RolesGuard` fail-open
   * 之下唯一能拦住创作者的地方 —— e2e 对它有专门的越权断言。
   */
  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN)
  @LogAction({ action: 'SORT_DRAMA', targetType: 'drama' })
  @Put('dramas/:id/sort')
  updateSort(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateSortDto,
  ): Promise<DramaVo> {
    return this.content.updateSort(admin, id, dto);
  }

  /** 标记完结 / 连载中。不影响任何鉴权判定，所以任何状态都可改、双向 */
  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.CREATOR)
  @LogAction({ action: 'FINISH_DRAMA', targetType: 'drama' })
  @Put('dramas/:id/finish')
  updateFinish(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateFinishDto,
  ): Promise<DramaVo> {
    return this.content.updateFinish(admin, id, dto);
  }

  /**
   * 调整免费集数。**仅超管** —— 转化率杠杆，创作者不能自己调
   * （否则会偷偷把免费集数改到 0 来逼付费）。
   *
   * ⚠️ 这是**钱相关**的操作，但走的是 `@LogAction` 而不是 Service 写
   * before/after —— 见 5.16 的说明（改价同理）。
   */
  // ⚠️ **这里不标 `@LogAction`** —— 钱相关的操作要记 before/after，
  //    而拦截器只有请求体、拿不到变更前的值（`s00` §6.3 第 3 条）。
  //    日志由 Service 显式写。
  @RequireRole(AdminRole.SUPER_ADMIN)
  @Put('dramas/:id/free-episodes')
  updateFreeEpisodes(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateFreeEpisodesDto,
  ): Promise<DramaVo> {
    return this.content.updateFreeEpisodes(admin, id, dto);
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
  /**
   * 增量集提交审核（批量）。
   *
   * ⚠️ 归属校验是**整体**的：任一 id 不属于调用者可操作的剧就整体拒绝，
   * 不能「跳过查不到的」—— 那会让越权混入变成静默的部分成功。
   */
  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.CREATOR)
  @LogAction({ action: 'SUBMIT_EPISODE', targetType: 'drama_episode' })
  @Post('episodes/submit')
  submitEpisodes(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Body() dto: SubmitEpisodesDto,
  ): Promise<SubmitEpisodesVo> {
    return this.content.submitEpisodes(admin, dto);
  }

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

  /**
   * 剧集重排。⚠️ 必须是**本剧全部剧集的一个排列**（见 5.8 的三个坑）。
   *
   * ⚠️ 路径参数是**剧的 id**，所以 `targetType` 是 `drama`
   * （同 `POST /dramas/:id/episodes` 的理由）。
   */
  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.CREATOR)
  @LogAction({ action: 'REORDER_EPISODE', targetType: 'drama' })
  @Put('dramas/:id/episodes/reorder')
  @HttpCode(200)
  async reorderEpisodes(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReorderEpisodesDto,
  ): Promise<void> {
    await this.content.reorderEpisodes(admin, id, dto);
  }
}
