import { Controller, Get, Param, ParseIntPipe, Query } from '@nestjs/common';

import type { CurrentUserEntity } from '../../../common/auth/current-actor.js';
import type { PageResult } from '../../../common/dto/pagination.dto.js';
import {
  CurrentUser,
  OptionalAuth,
  Public,
} from '../../../common/decorators/auth.decorators.js';
import {
  ContentService,
  type CategoryVo,
  type DramaCardVo,
  type DramaDetailVo,
  type TagVo,
} from './content.service.js';
import { ListDramasDto, RankingQueryDto } from './dto/content.dto.js';

/**
 * C 端内容查询。前缀 `/api/user/content`（`docs/c03-content.md`）。
 *
 * 鉴权口径（§2 接口清单）：
 * - `categories` / `tags` / `rankings` → `@Public()`（完全公开，不需要任何 token）
 * - `dramas` / `dramas/:id` → `@OptionalAuth()`（未登录也能浏览，用于提转化）
 *
 * ⚠️ **本模块是纯只读的**，没有任何写接口 —— 收藏 / 点赞 / 评论的**写**操作
 *    都在 `c06-interaction`。这里**绝不返回播放地址**（见 `ContentService`）。
 */
@Controller('user/content')
export class ContentController {
  constructor(private readonly content: ContentService) {}

  /** 分类列表。无请求参数，裸数组 */
  @Public()
  @Get('categories')
  listCategories(): Promise<CategoryVo[]> {
    return this.content.listCategories();
  }

  /** 标签列表。无请求参数，裸数组；**没有 `icon` 字段** */
  @Public()
  @Get('tags')
  listTags(): Promise<TagVo[]> {
    return this.content.listTags();
  }

  /**
   * 榜单。裸数组（**不是 `{list}`**），元素与 `/dramas` 的卡片同构。
   *
   * ⚠️ `type` 必填、缺失或非法 → `10001` + HTTP 400。
   */
  @Public()
  @Get('rankings')
  listRankings(@Query() query: RankingQueryDto): Promise<DramaCardVo[]> {
    return this.content.listRankings(query.type, query.limit);
  }

  /**
   * 剧列表。`categoryId` / `tagId` / `sort` / 分页四个参数正交可组合。
   *
   * 放在 `dramas/:id` **之前** —— 否则 `dramas` 会先撞上带参路由。
   */
  @OptionalAuth()
  @Get('dramas')
  listDramas(@Query() query: ListDramasDto): Promise<PageResult<DramaCardVo>> {
    return this.content.listDramas(query);
  }

  /**
   * 剧详情。不存在 / 未过审 / 已下架统一 `20601`。
   *
   * `@CurrentUser()` 在 `@OptionalAuth()` 下未登录时是 `null` ——
   * 此时 `isFavorite` 为 `null`、非免费集的 `canPlay` 为 `false`。
   */
  @OptionalAuth()
  @Get('dramas/:id')
  getDrama(
    @CurrentUser() user: CurrentUserEntity | null,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<DramaDetailVo> {
    return this.content.getDrama(user, id);
  }
}
