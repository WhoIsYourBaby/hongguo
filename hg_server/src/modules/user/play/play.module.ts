import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';

import { UserPlayController } from './play.controller.js';
import { UserPlayService } from './play.service.js';

/**
 * 播放 + 付费闸门（`c05-play`）。
 *
 * ⚠️ **本模块不导出任何判定 Service 给别的模块用。**
 *    与 `c07-trade` 之间没有代码依赖：那边直接用共享纯函数
 *    `common/access/can-play.ts` 加自己查表，注入本模块会形成
 *    「没人调用的死代码 + 看起来存在模块间调用」的错觉（`c05-play` 第四节）。
 *    同理 `b04-audit` 的审核预览用**它自己的**端点与 `rewritePlaylist`
 *    纯函数，不引用本模块。
 *
 * `exports` 保留 `UserPlayService` 只是为了将来可能的集成测试能拿到它，
 * **不代表有跨模块消费方**；真正共享的只有 `common/` 下那两个纯函数。
 *
 * ⚠️ `JwtModule` 空配置 —— 密钥在 `signAsync` / `verifyAsync` 时逐次传入
 *    （`playlistSecret` 走 `JwtKeyService`，同 `s01-upload` / `b04-audit` 的做法）。
 */
@Module({
  imports: [JwtModule.register({})],
  controllers: [UserPlayController],
  providers: [UserPlayService],
  exports: [UserPlayService],
})
export class UserPlayModule {}
