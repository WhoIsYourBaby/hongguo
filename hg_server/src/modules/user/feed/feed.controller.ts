import { Controller, Get, Query } from '@nestjs/common';

import type { CurrentUserEntity } from '../../../common/auth/current-actor.js';
import {
  CurrentUser,
  OptionalAuth,
} from '../../../common/decorators/auth.decorators.js';
import type { CursorResult } from '../../../common/dto/pagination.dto.js';
import { FeedQueryDto } from './dto/feed.dto.js';
import { FeedService, type FeedItemVo } from './feed.service.js';

/**
 * c04-feed · 推荐流。前缀 `/api/user/feed`。
 *
 * ⚠️ **可选登录**（`@OptionalAuth()`）：匿名必须能刷 feed（转化漏斗第一环），
 *    但**带了无效 token 一律 20003 拒绝、绝不降级匿名**（`s00-common.md` 3.2）——
 *    这条由守卫实现，控制器只需标对装饰器。
 */
@Controller('user/feed')
export class FeedController {
  constructor(private readonly feed: FeedService) {}

  @OptionalAuth()
  @Get()
  getFeed(
    @CurrentUser() user: CurrentUserEntity | null,
    @Query() query: FeedQueryDto,
  ): Promise<CursorResult<FeedItemVo>> {
    return this.feed.getFeed(user, query);
  }
}
