import {
  Controller,
  Delete,
  Get,
  Query,
  UseFilters,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';

import type { CurrentUserEntity } from '../../../common/auth/current-actor.js';
import {
  CurrentUser,
  OptionalAuth,
  Public,
} from '../../../common/decorators/auth.decorators.js';
import { EC } from '../../../common/constants/error-code.js';
import type { PageResult } from '../../../common/dto/pagination.dto.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import { THROTTLE } from '../../../common/throttle.js';
import { SearchThrottleFilter } from './search-throttle.filter.js';
import {
  SearchService,
  type HotWordVo,
  type SearchHistoryVo,
} from './search.service.js';
import { SearchQueryDto } from './dto/search.dto.js';
import type { DramaCardVo } from '../content/content.service.js';

/**
 * C 端搜索。前缀 `/api/user/search`（`docs/c08-search.md`）。
 *
 * 鉴权口径（§2 接口清单）：
 * - `GET /search` → `@OptionalAuth()`（未登录能搜，但**不记历史**，§七）
 * - `GET /search/hot` → `@Public()`（App 初始态就要加载，不能要求登录）
 * - `GET/DELETE /search/history` → **需登录**（不标装饰器 = `UserAuthGuard` 拦）
 */
@Controller('user/search')
export class SearchController {
  constructor(private readonly search: SearchService) {}

  /**
   * 搜索。**限流比全局更紧**（§5.7：30 次/分/IP）。
   *
   * ⚠️ `@UseFilters(SearchThrottleFilter)` 把本路由的 429 输出成 `21101`
   *    而不是全局的 `20006` —— 完整理由见那个文件的头注释。
   *    控制器级过滤器只影响本控制器，全局过滤器行为不变。
   */
  @OptionalAuth()
  @Throttle({ default: THROTTLE.SEARCH })
  @UseFilters(SearchThrottleFilter)
  @Get()
  list(
    @CurrentUser() user: CurrentUserEntity | null,
    @Query() query: SearchQueryDto,
  ): Promise<PageResult<DramaCardVo>> {
    return this.search.search(query.q, user, query);
  }

  /** 热搜词。公开、无请求参数、裸数组 */
  @Public()
  @Get('hot')
  hot(): Promise<HotWordVo[]> {
    return this.search.listHotWords();
  }

  /** 我的搜索历史。需登录、无请求参数、裸数组（最多 20 条） */
  @Get('history')
  history(
    @CurrentUser() user: CurrentUserEntity | null,
  ): Promise<SearchHistoryVo[]> {
    return this.search.listHistory(this.requireUserId(user));
  }

  /** 清空我的搜索历史。需登录、幂等 */
  @Delete('history')
  clear(
    @CurrentUser() user: CurrentUserEntity | null,
  ): Promise<{ ok: true }> {
    return this.search.clearHistory(this.requireUserId(user));
  }

  /**
   * 需登录接口的兜底。
   *
   * ⚠️ 正常路径上 `UserAuthGuard` 已经拦掉匿名请求，这里**不会触发**；
   *    但 `@CurrentUser()` 的类型本来就是 `| null`（它同时服务于
   *    `@OptionalAuth()` 的路由），不兜底的话「漏标装饰器」会变成 `user.id` 上的 500。
   *    失败关闭（`20003`），与守卫的码一致（同 `play.controller` 的写法）。
   */
  private requireUserId(user: CurrentUserEntity | null): number {
    if (!user) throw new BizException(EC.UNAUTHORIZED);
    return user.id;
  }
}
