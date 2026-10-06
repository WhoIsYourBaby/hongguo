import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Query,
} from '@nestjs/common';

import type { CurrentUserEntity } from '../../../common/auth/current-actor.js';
import { CurrentUser } from '../../../common/decorators/auth.decorators.js';
import type { PageResult } from '../../../common/dto/pagination.dto.js';
import type { CursorResult } from '../../../common/dto/pagination.dto.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import { EC } from '../../../common/constants/error-code.js';
import {
  CreateCommentDto,
  CreateReportDto,
  DramaIdDto,
  EpisodeIdDto,
  ListCommentsDto,
  ListFavoritesDto,
} from './dto/interaction.dto.js';
import {
  UserInteractionService,
  type CommentCreatedVo,
  type CommentVo,
  type FavoriteCheckVo,
  type FavoriteDramaVo,
  type FavoriteStateVo,
  type LikeStateVo,
  type OkVo,
} from './interaction.service.js';

/**
 * C 端互动（`c06-interaction`）。前缀 `/api/user/interaction`。
 *
 * **12 个接口全部需要登录**（收藏/点赞/评论/举报都是「我」的动作）：
 * 没有 `@Public()` / `@OptionalAuth()` —— `UserAuthGuard` 缺 token 直接 `20003`。
 *
 * 维度（**别记混**）：收藏 = **剧**；点赞 = **集**；评论 = **集**；点赞评论 = 评论。
 *
 * 分页口径：收藏列表是**页码型** `{list,total,page,pageSize}`；
 * 评论列表是**游标型** `{list,nextCursor,hasMore}`（评论持续新增，页码会重复）。
 */
@Controller('user/interaction')
export class UserInteractionController {
  constructor(private readonly interaction: UserInteractionService) {}

  // ────────────────────────── 收藏（剧维度）──────────────────────────

  /** 收藏一部剧（幂等；返回**变更后**的 `favoriteCount`） */
  @Post('favorites')
  @HttpCode(200)
  addFavorite(
    @CurrentUser() user: CurrentUserEntity | null,
    @Body() dto: DramaIdDto,
  ): Promise<FavoriteStateVo> {
    return this.interaction.addFavorite(this.requireUserId(user), dto);
  }

  /** 取消收藏（幂等） */
  @Delete('favorites/:dramaId')
  removeFavorite(
    @CurrentUser() user: CurrentUserEntity | null,
    @Param('dramaId', ParseIntPipe) dramaId: number,
  ): Promise<FavoriteStateVo> {
    return this.interaction.removeFavorite(this.requireUserId(user), dramaId);
  }

  /** 我的收藏（页码型分页；已下架的剧不展示但记录保留） */
  @Get('favorites')
  listFavorites(
    @CurrentUser() user: CurrentUserEntity | null,
    @Query() query: ListFavoritesDto,
  ): Promise<PageResult<FavoriteDramaVo>> {
    return this.interaction.listFavorites(this.requireUserId(user), query);
  }

  /** 是否已收藏（详情页收藏按钮初始化用） */
  @Get('favorites/:dramaId')
  isFavorited(
    @CurrentUser() user: CurrentUserEntity | null,
    @Param('dramaId', ParseIntPipe) dramaId: number,
  ): Promise<FavoriteCheckVo> {
    return this.interaction.isFavorited(this.requireUserId(user), dramaId);
  }

  // ────────────────────────── 点赞（集维度）──────────────────────────

  /** 点赞一集（幂等；返回**变更后**的 `likeCount`） */
  @Post('likes')
  @HttpCode(200)
  addLike(
    @CurrentUser() user: CurrentUserEntity | null,
    @Body() dto: EpisodeIdDto,
  ): Promise<LikeStateVo> {
    return this.interaction.addLike(this.requireUserId(user), dto);
  }

  /** 取消点赞一集（幂等） */
  @Delete('likes/:episodeId')
  removeLike(
    @CurrentUser() user: CurrentUserEntity | null,
    @Param('episodeId', ParseIntPipe) episodeId: number,
  ): Promise<LikeStateVo> {
    return this.interaction.removeLike(this.requireUserId(user), episodeId);
  }

  // ────────────────────────── 评论（集维度）──────────────────────────

  /** 评论列表（游标分页 + 三层可见性） */
  @Get('comments')
  listComments(
    @CurrentUser() user: CurrentUserEntity | null,
    @Query() query: ListCommentsDto,
  ): Promise<CursorResult<CommentVo>> {
    return this.interaction.listComments(this.requireUserId(user), query);
  }

  /** 发评论（开关 / 可见性 / 空 / 超长 / 敏感词 五道校验） */
  @Post('comments')
  @HttpCode(200)
  createComment(
    @CurrentUser() user: CurrentUserEntity | null,
    @Body() dto: CreateCommentDto,
  ): Promise<CommentCreatedVo> {
    return this.interaction.createComment(this.requireUserId(user), dto);
  }

  /** 删除自己的评论（软删除；别人的 → `20902`；幂等） */
  @Delete('comments/:id')
  deleteComment(
    @CurrentUser() user: CurrentUserEntity | null,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<OkVo> {
    return this.interaction.deleteComment(this.requireUserId(user), id);
  }

  /** 点赞评论（幂等；返回**变更后**的 `likeCount`） */
  @Post('comments/:id/like')
  @HttpCode(200)
  likeComment(
    @CurrentUser() user: CurrentUserEntity | null,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<LikeStateVo> {
    return this.interaction.likeComment(this.requireUserId(user), id);
  }

  /** 取消点赞评论（幂等） */
  @Delete('comments/:id/like')
  unlikeComment(
    @CurrentUser() user: CurrentUserEntity | null,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<LikeStateVo> {
    return this.interaction.unlikeComment(this.requireUserId(user), id);
  }

  // ────────────────────────── 举报 ──────────────────────────

  /** 举报内容（重复 → `20903`，举报自己的评论 → `20904`） */
  @Post('reports')
  @HttpCode(200)
  createReport(
    @CurrentUser() user: CurrentUserEntity | null,
    @Body() dto: CreateReportDto,
  ): Promise<OkVo> {
    return this.interaction.createReport(this.requireUserId(user), dto);
  }

  /** 需登录接口的兜底（正常路径上守卫已拦掉匿名；失败关闭，码与守卫一致） */
  private requireUserId(user: CurrentUserEntity | null): number {
    if (!user) throw new BizException(EC.UNAUTHORIZED);
    return user.id;
  }
}
