import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';

import { LogAction } from '../../../common/decorators/log-action.decorator.js';
import { RequireRole } from '../../../common/decorators/require-role.decorator.js';
import type { PageResult } from '../../../common/dto/pagination.dto.js';
import { AdminRole } from '../../../generated/prisma/enums.js';
import {
  AdminBannerService,
  type BannerVo,
} from './admin-banner.service.js';
import {
  CreateBannerDto,
  ListBannersDto,
  UpdateBannerDto,
} from './dto/banner.dto.js';

/**
 * 运营位维护。前缀 `/api/admin/content`。
 *
 * ⚠️ **写接口给 `SUPER_ADMIN` + `ADMIN`，不含 `CREATOR`** ——
 * 运营位是**流量分配权**（首页轮播、开屏、弹窗），
 * 与 `drama.sort` 的推荐加权同类。给创作者等于让他们给自己买广告位。
 *
 * ⚠️ `RolesGuard` 是 fail-open 的，所以每个写接口都逐个标了 `@RequireRole`。
 */
@Controller('admin/content')
export class AdminBannerController {
  constructor(private readonly banner: AdminBannerService) {}

  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN, AdminRole.CREATOR)
  @Get('banners')
  listBanners(@Query() query: ListBannersDto): Promise<PageResult<BannerVo>> {
    return this.banner.listBanners(query);
  }

  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN)
  @LogAction({ action: 'CREATE_BANNER', targetType: 'banner' })
  @Post('banners')
  createBanner(@Body() dto: CreateBannerDto): Promise<BannerVo> {
    return this.banner.createBanner(dto);
  }

  /**
   * 编辑运营位。**部分更新**。
   *
   * ⚠️ 只传 `linkType: 'NONE'` 会把 `linkValue` **一并清空** ——
   * 想把「带链接的 banner」改成「纯图片」只需传这一个字段。
   */
  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN)
  @LogAction({ action: 'UPDATE_BANNER', targetType: 'banner' })
  @Put('banners/:id')
  updateBanner(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateBannerDto,
  ): Promise<BannerVo> {
    return this.banner.updateBanner(id, dto);
  }

  /** 删除运营位。**没有引用保护** —— 它不被任何表引用 */
  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN)
  @LogAction({ action: 'DELETE_BANNER', targetType: 'banner' })
  @Delete('banners/:id')
  @HttpCode(200)
  async deleteBanner(@Param('id', ParseIntPipe) id: number): Promise<void> {
    await this.banner.deleteBanner(id);
  }
}
