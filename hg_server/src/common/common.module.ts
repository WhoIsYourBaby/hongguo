import { Global, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';

import { JwtKeyService } from './auth/jwt-key.service.js';
import { SysConfigService } from './config/sys-config.service.js';
import { SensitiveWordService } from './config/sensitive-word.service.js';
import { CosService } from './storage/cos.service.js';
import { StsService } from './storage/sts.service.js';

/**
 * 共享基础设施模块。
 *
 * `JwtModule` 用空配置注册 —— 密钥**按用途在签发/校验时显式传入**
 * （C 端用 `JWT_SECRET_C`，B 端用 `JWT_SECRET_B`，播放列表用 `PLAYLIST_SECRET`）。
 * 不设默认密钥，避免某处忘了指定就用了错的密钥。
 *
 * 守卫不在本模块 provide —— 它们通过 `APP_GUARD` 在 `AppModule` 注册，
 * 因为全局守卫的执行顺序由注册顺序决定。
 */
@Global()
@Module({
  imports: [JwtModule.register({})],
  providers: [
    JwtKeyService,
    SysConfigService,
    SensitiveWordService,
    CosService,
    StsService,
  ],
  exports: [
    JwtModule,
    JwtKeyService,
    SysConfigService,
    SensitiveWordService,
    CosService,
    StsService,
  ],
})
export class CommonModule {}
