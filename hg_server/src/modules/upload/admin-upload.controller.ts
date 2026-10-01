import { Body, Controller, Get, Param, ParseIntPipe, Post } from '@nestjs/common';

import { CurrentAdmin } from '../../common/decorators/auth.decorators.js';
import { RequireRole } from '../../common/decorators/require-role.decorator.js';
import type { CurrentAdminEntity } from '../../common/auth/current-actor.js';
import { AdminRole } from '../../generated/prisma/enums.js';
import {
  UploadService,
  type CompleteEpisodeUploadVo,
  type EpisodeMediaStatusVo,
  type InitEpisodeUploadVo,
  type SignedFilesVo,
  type SignedUploadVo,
} from './upload.service.js';
import {
  CompleteEpisodeUploadDto,
  InitEpisodeUploadDto,
  SignEpisodeFilesDto,
  SignUploadDto,
} from './dto/upload.dto.js';

/**
 * B 端上传接口。前缀 `/api/admin/upload`。
 *
 * ⚠️ **`@RequireRole` 挂在类上，且只给 SUPER_ADMIN / CREATOR。**
 *
 * `RolesGuard` 是 **fail-open** 的（没元数据就放行），所以逐方法标注意味着
 * 「五个接口每一个都记得加」，漏一个就让 `ADMIN` 拿到内容上传权。
 * 类级装饰器让「本模块不接受 ADMIN」由结构保证。
 *
 * 为什么排除 `ADMIN`：职责分离。`ADMIN` 有审核权，
 * 再有上传权就能自己传片自己过审（同 `b03-content`）。
 *
 * ⚠️ 本模块**不写操作审计**（没有 `@LogAction`）—— `s00-common` §6.4 的
 * 高危操作清单里没有上传。若将来要把「谁给哪一集传了片」纳入审计，
 * 在这里加 `@LogAction` 即可。
 */
@RequireRole(AdminRole.SUPER_ADMIN, AdminRole.CREATOR)
@Controller('admin/upload')
export class AdminUploadController {
  constructor(private readonly upload: UploadService) {}

  /**
   * 对**已存在的剧集**开一次上传会话（定前缀 + 发 `uploadToken`）。
   *
   * ⚠️ 本接口**不创建剧集记录** —— 建行是 `b03-content` 的
   * `POST /dramas/:id/episodes` 的职责。
   */
  @Post('episode/init')
  initEpisode(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Body() dto: InitEpisodeUploadDto,
  ): Promise<InitEpisodeUploadVo> {
    return this.upload.initEpisodeUpload(admin, dto);
  }

  /**
   * 校验切片完整性，通过则把该集置为 `READY`。
   *
   * ⚠️ 校验失败时**正常返回 `code != 0` + HTTP 200**（本项目的统一约定），
   * `data` 里带 `mediaStatus: INVALID` 与 `missing` 列表，客户端据此补传。
   */
  @Post('episode/complete')
  completeEpisode(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Body() dto: CompleteEpisodeUploadDto,
  ): Promise<CompleteEpisodeUploadVo> {
    return this.upload.completeEpisodeUpload(admin, dto);
  }

  /** 查询该集的媒体状态。权限与归属校验同 `init`（不属于当前创作者 → `10408`） */
  @Get('episode/:id/status')
  episodeStatus(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<EpisodeMediaStatusVo> {
    return this.upload.episodeMediaStatus(admin, id);
  }

  /**
   * 给一批文件签发**预签名 PUT URL**。
   *
   * ⚠️ 与 `init` 分开是**刻意的**：URL 有效期（30 分钟）短于 `uploadToken`（2 小时），
   * 过期后客户端要拿**同一个 token** 再调一次这里换新 URL —— 重新 `init` 会生成
   * 新前缀，已传的文件全成孤儿。见 `UploadService.signEpisodeFiles`。
   *
   * ⚠️ **这也是 `*.key` 红线的服务端那道闸**：清单里出现密钥文件 → `10420`，
   * 一条 URL 都不签。
   */
  @Post('episode/sign')
  signEpisodeFiles(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Body() dto: SignEpisodeFilesDto,
  ): Promise<SignedFilesVo> {
    return this.upload.signEpisodeFiles(admin, dto);
  }

  /** 通用场景：封面图等。`scene` 合法性由 Service 判（`10403`） */
  @Post('sign')
  signScene(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Body() dto: SignUploadDto,
  ): Promise<SignedUploadVo> {
    return this.upload.signAdminScene(admin, dto);
  }
}
