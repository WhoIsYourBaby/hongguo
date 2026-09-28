import { Body, Controller, Get, Post, Put } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';

import { Public, CurrentAdmin } from '../../../common/decorators/auth.decorators.js';
import { LogAction } from '../../../common/decorators/log-action.decorator.js';
import { THROTTLE } from '../../../common/throttle.js';
import type { CurrentAdminEntity } from '../../../common/auth/current-actor.js';
import {
  AdminAuthService,
  type AdminAuthResult,
  type AdminMeVo,
} from './admin-auth.service.js';
import { AdminLoginDto, ChangePasswordDto } from './dto/admin-auth.dto.js';

/**
 * B 端认证。前缀 `/api/admin/auth`。
 *
 * ⚠️ C 端令牌打不到这里 —— 两个守卫用的密钥不同（`JWT_SECRET_C` / `JWT_SECRET_B`），
 *    且 payload 的 `type` 字段是第二道防线。
 */
@Controller('admin/auth')
export class AdminAuthController {
  constructor(private readonly auth: AdminAuthService) {}

  /**
   * 登录。
   *
   * **只做 IP 限流，不做账号锁定** —— 账号锁定会被恶意撞库用来锁死正常账号。
   */
  @Public()
  @Throttle({ default: THROTTLE.ADMIN_LOGIN })
  @Post('login')
  login(@Body() dto: AdminLoginDto): Promise<AdminAuthResult> {
    return this.auth.login(dto);
  }

  /**
   * 登出。**空实现** —— 无状态 JWT 无法真正失效，只是给客户端清理本地 token 的信号。
   *
   * ⚠️ 这也意味着「重置密码后旧 token 仍然可用」。界面上必须向超管明示这一点，
   *    否则会误以为「改了密码就安全了」。
   */
  @Post('logout')
  logout(): { ok: boolean } {
    return { ok: true };
  }

  /** 当前账号 + 权限列表 */
  @Get('me')
  me(@CurrentAdmin() admin: CurrentAdminEntity): AdminMeVo {
    return this.auth.me(admin);
  }

  /** 改自己的密码。超管重置**他人**密码走 `b02-account` */
  @LogAction({ action: 'CHANGE_OWN_PASSWORD', targetType: 'admin_user' })
  @Put('password')
  changePassword(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Body() dto: ChangePasswordDto,
  ): Promise<{ ok: boolean }> {
    return this.auth.changePassword(admin, dto);
  }
}
