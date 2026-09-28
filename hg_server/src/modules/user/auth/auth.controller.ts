import { Body, Controller, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';

import { Public } from '../../../common/decorators/auth.decorators.js';
import { THROTTLE } from '../../../common/throttle.js';
import { UserAuthService, type AuthResult } from './auth.service.js';
import {
  LoginDto,
  RefreshTokenDto,
  RegisterDto,
} from './dto/auth.dto.js';

/**
 * C 端认证。前缀 `/api/user/auth`。
 *
 * ⚠️ 「当前用户资料」**不在本模块** —— 见 `c02-account` 的
 *    `GET /api/user/account/profile`。本模块只管**认证**（你是谁），
 *    不管**资料**（你叫什么、有多少金币）。
 */
@Controller('user/auth')
export class UserAuthController {
  constructor(private readonly auth: UserAuthService) {}

  /**
   * 注册。
   *
   * ⚠️ **限流是必须的** —— 账号密码注册没有验证码，是脚本刷号的重灾区。
   * 同 IP 每小时 5 次。这是 MVP 阶段唯一的防刷手段。
   */
  @Public()
  @Throttle({ default: THROTTLE.REGISTER })
  @Post('register')
  register(@Body() dto: RegisterDto): Promise<AuthResult> {
    return this.auth.register(dto);
  }

  /** 登录。同 IP 每分钟 10 次，防撞库 */
  @Public()
  @Throttle({ default: THROTTLE.LOGIN })
  @Post('login')
  login(@Body() dto: LoginDto): Promise<AuthResult> {
    return this.auth.login(dto);
  }

  /**
   * 续签：拿旧 token 换新的。允许已过期 7 天内的 token。
   *
   * ⚠️ **必须限流** —— 见 `THROTTLE.REFRESH` 的说明。
   */
  @Public()
  @Throttle({ default: THROTTLE.REFRESH })
  @Post('refresh')
  refresh(@Body() dto: RefreshTokenDto): Promise<AuthResult> {
    return this.auth.refresh(dto.token);
  }

  /**
   * 登出。
   *
   * ⚠️ **这是空实现** —— 无状态 JWT 无法真正失效，它只是给客户端
   * 一个「清理本地 token」的明确信号。
   *
   * 代价：无法主动踢人下线。要做到「封禁立即生效」需要 Redis 黑名单（M2）；
   * 不过用户**被禁用**时，`UserAuthGuard` 每次请求回查数据库就能拦住。
   */
  @Post('logout')
  logout(): { ok: boolean } {
    return { ok: true };
  }
}
