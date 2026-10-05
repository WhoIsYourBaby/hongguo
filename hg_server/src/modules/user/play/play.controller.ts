import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Query,
  StreamableFile,
} from '@nestjs/common';

import type { CurrentUserEntity } from '../../../common/auth/current-actor.js';
import {
  CurrentUser,
  OptionalAuth,
  Public,
} from '../../../common/decorators/auth.decorators.js';
import type { CursorResult } from '../../../common/dto/pagination.dto.js';
import { CursorQueryDto } from '../../../common/dto/pagination.dto.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import { EC } from '../../../common/constants/error-code.js';
import { ReportHistoryDto } from './dto/play.dto.js';
import {
  UserPlayService,
  type PlayCredentialVo,
  type PlayHistoryVo,
} from './play.service.js';

/**
 * C 端播放（`c05-play`）。前缀 `/api/user/play`。
 *
 * ---
 *
 * ## ⚠️ 两个 token 接口必须显式标 `@Public()`
 *
 * 播放器（`video_player` / ExoPlayer / hls.js）请求 m3u8 与密钥时
 * **不带 `Authorization` 头**，凭证只能放 query。而 `UserAuthGuard` 对
 * 「没有 `Authorization` 头、且没标 `@Public()` / `@OptionalAuth()`」的请求
 * **直接抛 `20003`** —— 漏标的话接口**永远走不到 token 校验**。
 *
 * **为什么不是 `@OptionalAuth()`**：它表达的是「带了 JWT 就解析、没带也放行」，
 * 而这两个接口的 `uid` **只能来自 query token**，与请求头无关。标成
 * `@OptionalAuth()` 会把「没带 JWT」和「没带 query token」两种失败混成一种。
 *
 * ## ⚠️ 这两个接口返回 `StreamableFile`
 *
 * 全局 `ResponseInterceptor` 只放行 `StreamableFile`，`string` 与 `Buffer`
 * 都会被包成 `{code, message, data}` —— 播放器收到 JSON，HLS 立刻失败。
 * （`c05-play` 5.3.1 与 `s00` 5.1 都列出 `@Res()` 与 `StreamableFile`
 * 两种可行写法，本模块统一用后者：传 `Buffer` 时框架会补 `Content-Length`。）
 *
 * ## ⚠️ 播放凭证接口是「可选登录」不是「需登录」
 *
 * 未登录用户也要能看免费集（转化漏斗第一环）。进度上报与观看历史
 * 仍然需要登录 —— 未登录没有历史可存。
 */
@Controller('user/play')
export class UserPlayController {
  constructor(private readonly play: UserPlayService) {}

  /**
   * ① 获取播放凭证（付费闸门）。**可选登录**。
   *
   * ⚠️ 付费墙随 `code: 0` 返回（`canPlay: false` + `paywall{}`），不是错误码。
   */
  @OptionalAuth()
  @Get('episodes/:id')
  episodes(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: CurrentUserEntity | null,
  ): Promise<PlayCredentialVo> {
    return this.play.issuePlayback(user, id);
  }

  /**
   * ② 下发改写后的 m3u8。**`@Public()` + query token**。
   *
   * ⚠️ `Cache-Control: no-store` —— 每个用户的签名不同，CDN 不能缓存。
   */
  @Public()
  @Get('playlist/:episodeId')
  @Header('Cache-Control', 'no-store')
  async playlist(
    @Param('episodeId', ParseIntPipe) episodeId: number,
    @Query('token') token?: string,
  ): Promise<StreamableFile> {
    const body = await this.play.servePlaylist(episodeId, token);
    return new StreamableFile(Buffer.from(body, 'utf8'), {
      type: 'application/vnd.apple.mpegurl',
    });
  }

  /**
   * ③ 下发 16 字节 AES-128 密钥。**`@Public()` + query token**。
   *
   * ⚠️ `Content-Type: application/octet-stream` + `no-store`，
   *    响应体是**裸二进制**（不是 JSON，也不是 base64）。
   */
  @Public()
  @Get('key/:episodeId')
  @Header('Cache-Control', 'no-store')
  async key(
    @Param('episodeId', ParseIntPipe) episodeId: number,
    @Query('token') token?: string,
  ): Promise<StreamableFile> {
    const buf = await this.play.getKey(episodeId, token);
    return new StreamableFile(buf, {
      type: 'application/octet-stream',
      length: buf.length,
    });
  }

  /** ④ 上报观看进度。**需登录** */
  @Post('history')
  @HttpCode(200)
  report(
    @CurrentUser() user: CurrentUserEntity | null,
    @Body() dto: ReportHistoryDto,
  ): Promise<{ ok: true }> {
    return this.play.reportHistory(this.requireUserId(user), dto);
  }

  /** ⑤ 观看历史（游标分页）。**需登录** */
  @Get('history')
  history(
    @CurrentUser() user: CurrentUserEntity | null,
    @Query() query: CursorQueryDto,
  ): Promise<CursorResult<PlayHistoryVo>> {
    return this.play.listHistory(this.requireUserId(user), query);
  }

  /** ⑥ 删除当前用户在该剧的观看记录（幂等）。**需登录** */
  @Delete('history/:dramaId')
  removeOne(
    @CurrentUser() user: CurrentUserEntity | null,
    @Param('dramaId', ParseIntPipe) dramaId: number,
  ): Promise<{ ok: true }> {
    return this.play.deleteHistory(this.requireUserId(user), dramaId);
  }

  /** ⑦ 清空当前用户全部观看历史。**需登录** */
  @Delete('history')
  clear(
    @CurrentUser() user: CurrentUserEntity | null,
  ): Promise<{ ok: true }> {
    return this.play.clearHistory(this.requireUserId(user));
  }

  /**
   * 需登录接口的兜底。
   *
   * ⚠️ 正常路径上 `UserAuthGuard` 已经拦掉了匿名请求，这里**不会再触发**；
   * 但 `@CurrentUser()` 的返回类型本来就是 `| null`（它同时服务于
   * `@OptionalAuth()` 的路由），不加这一步的话漏标就是 `user.id` 上的 500。
   * 失败关闭（`20003`），与守卫的码一致。
   */
  private requireUserId(user: CurrentUserEntity | null): number {
    if (!user) throw new BizException(EC.UNAUTHORIZED);
    return user.id;
  }
}
