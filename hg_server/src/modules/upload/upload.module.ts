import { Module } from '@nestjs/common';

import { AdminUploadController } from './admin-upload.controller.js';
import { UserUploadController } from './user-upload.controller.js';
import { UploadService } from './upload.service.js';

/**
 * 上传模块（`s01-upload`，`00-OVERVIEW` 的第 17 号共享模块）。
 *
 * **C 端与 B 端共用一个 Service、一个模块，靠两个 Controller 分端** ——
 * 除了路由前缀与鉴权，两侧的 `sts` 逻辑完全同构（同一张场景表、
 * 同一次 `StsService` 签发）。拆成两个模块会让场景表出现两份。
 *
 * 放在 `modules/upload/` 而不是 `modules/admin/upload/`：
 * 它同时服务两端，归属任何一侧都会让另一侧反向依赖。
 *
 * `CosService` / `StsService` 由 `@Global` 的 `CommonModule` 提供，无需在此 import。
 */
@Module({
  controllers: [AdminUploadController, UserUploadController],
  providers: [UploadService],
  exports: [UploadService],
})
export class UploadModule {}
