import { Body, Controller, Post } from '@nestjs/common';

import { CurrentUser } from '../../common/decorators/auth.decorators.js';
import type { CurrentUserEntity } from '../../common/auth/current-actor.js';
import { UploadService, type SignedUploadVo } from './upload.service.js';
import { SignUploadDto } from './dto/upload.dto.js';

/**
 * C 端上传接口。前缀 `/api/user/upload`。
 *
 * ⚠️ **不标 `@RequireRole()`，也标不了** —— `RolesGuard` 只作用于
 * `/api/admin/*`，C 端请求它直接放过（见 `roles.guard.ts`）。
 * 本接口的鉴权完全由全局 `UserAuthGuard` 负责：**没有 `@Public()` 即需登录**。
 *
 * 场景白名单是第二道：`resolveScene` 按 `end: 'user'` 过滤，
 * 后台专属的 `drama_cover` 拿不到 C 端来（`10403`）。
 */
@Controller('user/upload')
export class UserUploadController {
  constructor(private readonly upload: UploadService) {}

  /**
   * 通用场景：反馈配图。
   *
   * ⚠️ `@CurrentUser()` 的返回类型是 `CurrentUserEntity | null` ——
   * 因为它在 `@OptionalAuth()` 下会给出 `null`。本接口没有 `@OptionalAuth()`，
   * 所以守卫保证非空；**`null` 只会在此处被误加 `@Public()` 时出现**。
   * 那种情况下不能放行（会拿 `null.id` 拼出 `feedback/null/` 前缀），
   * 所以由 Service 显式抛 `20003`，与 `@CurrentAdmin()` 的防御性检查同构。
   */
  @Post('sign')
  signScene(
    @CurrentUser() user: CurrentUserEntity | null,
    @Body() dto: SignUploadDto,
  ): Promise<SignedUploadVo> {
    return this.upload.signUserScene(user, dto);
  }
}
