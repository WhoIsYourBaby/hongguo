import { Controller, Get, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';

import { Public } from '../../../common/decorators/auth.decorators.js';
import { THROTTLE } from '../../../common/throttle.js';
import { UserAppService } from './app.service.js';

/**
 * C 端 App 分发（官网下载）。前缀 `/api/user/app`。
 *
 * - `GET /android` → `@Public()`，302 到 fir 短期 APK URL
 * - 无需登录；给 `hg_website` 按钮与二维码用
 */
@Controller('user/app')
export class UserAppController {
  constructor(private readonly app: UserAppService) {}

  /**
   * Android APK 直链。**手动 `@Res()`** —— 全局 ResponseInterceptor
   * 会把普通返回值包成 `{code,message,data}`，302 必须自己写响应头。
   */
  @Public()
  @Throttle({ default: THROTTLE.ANDROID_DOWNLOAD })
  @Get('android')
  async android(@Res() res: Response): Promise<void> {
    const apkUrl = await this.app.resolveAndroidApkUrl();
    res.setHeader('Cache-Control', 'no-store');
    res.redirect(302, apkUrl);
  }
}
