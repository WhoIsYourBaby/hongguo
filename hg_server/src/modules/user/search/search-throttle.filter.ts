import {
  Catch,
  HttpStatus,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import type { Response } from 'express';

import {
  EC,
  ERROR_MESSAGE,
} from '../../../common/constants/error-code.js';

/**
 * 把**本模块路由**的限流异常映射成 `21101`。
 *
 * ⚠️ 为什么需要它（这是一处**契约与全局基础设施的冲突**，不是装饰）：
 *
 * | 事实来源 | 超限时该返回什么 |
 * |---|---|
 * | `docs/c08-search.md` §5.7 + §六（`21101` 是本模块的码） | **`21101 搜索过于频繁`** |
 * | `docs/s00-common.md` 5.4 + `AllExceptionsFilter`（`ThrottlerException` → 429） | `20006 操作过于频繁`（**全局硬编码**） |
 *
 * `@Throttle` 走的是 `ThrottlerGuard` → `ThrottlerException`(429) → 全局过滤器
 * 一律输出 `20006`。所以「用 `@Throttle`」+「超限返回 `21101`」在不改 `common`
 * 的前提下无法同时成立 —— 这个**控制器级**过滤器只覆盖 search 控制器：
 * 全局 `20006` 的行为**原样保留**，其它模块不受影响。
 *
 * ⚠️ **HTTP 仍是 429**（不是压成 200）：限流是框架级拒绝，网关/CDN 要按状态码
 *    处理；这与 s00「框架级拒绝保留语义化状态码（400/404/429）」一致，
 *    App 契约也接受 `code == 21101 或 HTTP 429`（`content_search.yaml` rate_limited）。
 */
@Catch(ThrottlerException)
export class SearchThrottleFilter implements ExceptionFilter {
  catch(_exception: ThrottlerException, host: ArgumentsHost): void {
    host
      .switchToHttp()
      .getResponse<Response>()
      .status(HttpStatus.TOO_MANY_REQUESTS)
      .json({
        code: EC.SEARCH_TOO_FREQUENT,
        message: ERROR_MESSAGE[EC.SEARCH_TOO_FREQUENT],
        data: null,
      });
  }
}
