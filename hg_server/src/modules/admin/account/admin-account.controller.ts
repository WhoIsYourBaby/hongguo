import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';

import { CurrentAdmin } from '../../../common/decorators/auth.decorators.js';
import { LogAction } from '../../../common/decorators/log-action.decorator.js';
import { RequireRole } from '../../../common/decorators/require-role.decorator.js';
import type { CurrentAdminEntity } from '../../../common/auth/current-actor.js';
import type { PageResult } from '../../../common/dto/pagination.dto.js';
import { AdminRole } from '../../../generated/prisma/enums.js';
import {
  AdminAccountService,
  type AccountVo,
  type CreatorStatsVo,
} from './admin-account.service.js';
import {
  CreateAccountDto,
  ListAccountsDto,
  ResetPasswordDto,
  UpdateAccountDto,
  UpdateStatusDto,
} from './dto/admin-account.dto.js';

/**
 * 后台账号管理。前缀 `/api/admin/account`。
 *
 * ⚠️ **`@RequireRole` 挂在类上，不是逐方法挂。**
 *
 * `RolesGuard` 是 **fail-open** 的 —— 没有 `@RequireRole` 元数据就放行。
 * 逐方法标注意味着「11 个接口每一个都记得加」，漏一个，`ADMIN` / `CREATOR`
 * 就能列出管理员、禁用账号、重置密码。类级装饰器让「全模块仅超管」
 * 由结构保证，而不是靠记性。
 *
 * 对应前端权限串 `account:manage`（`PERM.ACCOUNT_MANAGE`，
 * 仅超管经通配符展开获得）。
 */
@RequireRole(AdminRole.SUPER_ADMIN)
@Controller('admin/account')
export class AdminAccountController {
  constructor(private readonly accounts: AdminAccountService) {}

  // ────────────────────────── 创作者 ──────────────────────────

  @Get('creators')
  listCreators(
    @Query() query: ListAccountsDto,
  ): Promise<PageResult<AccountVo>> {
    return this.accounts.listCreators(query);
  }

  @Get('creators/:id/stats')
  creatorStats(@Param('id', ParseIntPipe) id: number): Promise<CreatorStatsVo> {
    return this.accounts.creatorStats(id);
  }

  /**
   * ⚠️ **创建接口的 `targetId` 会是 `null`** —— 拦截器只有请求体，
   * 拿不到刚创建的 id。「谁建的号」靠 `admin_user.createdBy` 追溯。
   */
  @LogAction({ action: 'CREATE_CREATOR', targetType: 'admin_user' })
  @Post('creators')
  createCreator(
    @Body() dto: CreateAccountDto,
    @CurrentAdmin() admin: CurrentAdminEntity,
  ): Promise<AccountVo> {
    return this.accounts.createCreator(dto, admin.id);
  }

  @LogAction({ action: 'UPDATE_CREATOR', targetType: 'admin_user' })
  @Put('creators/:id')
  updateCreator(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateAccountDto,
    @CurrentAdmin() admin: CurrentAdminEntity,
  ): Promise<AccountVo> {
    return this.accounts.updateCreator(id, dto, admin.id);
  }

  @LogAction({ action: 'TOGGLE_STATUS', targetType: 'admin_user' })
  @Put('creators/:id/status')
  updateCreatorStatus(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateStatusDto,
    @CurrentAdmin() admin: CurrentAdminEntity,
  ): Promise<{ ok: boolean }> {
    return this.accounts.updateCreatorStatus(id, dto, admin.id);
  }

  /**
   * ⚠️ **重置密码不等于止损** —— 无状态 JWT 无法失效，
   * 目标已签发的会话在 7 天内仍然可用。账号疑似被盗要先**禁用**。
   */
  @LogAction({ action: 'RESET_PASSWORD', targetType: 'admin_user' })
  @Put('creators/:id/password')
  resetCreatorPassword(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ResetPasswordDto,
    @CurrentAdmin() admin: CurrentAdminEntity,
  ): Promise<{ ok: boolean }> {
    return this.accounts.resetCreatorPassword(id, dto, admin.id);
  }

  // ────────────────────────── 管理员 ──────────────────────────

  @Get('admins')
  listAdmins(@Query() query: ListAccountsDto): Promise<PageResult<AccountVo>> {
    return this.accounts.listAdmins(query);
  }

  @LogAction({ action: 'CREATE_ADMIN', targetType: 'admin_user' })
  @Post('admins')
  createAdmin(
    @Body() dto: CreateAccountDto,
    @CurrentAdmin() admin: CurrentAdminEntity,
  ): Promise<AccountVo> {
    return this.accounts.createAdmin(dto, admin.id);
  }

  @LogAction({ action: 'UPDATE_ADMIN', targetType: 'admin_user' })
  @Put('admins/:id')
  updateAdmin(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateAccountDto,
    @CurrentAdmin() admin: CurrentAdminEntity,
  ): Promise<AccountVo> {
    return this.accounts.updateAdmin(id, dto, admin.id);
  }

  @LogAction({ action: 'TOGGLE_STATUS', targetType: 'admin_user' })
  @Put('admins/:id/status')
  updateAdminStatus(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateStatusDto,
    @CurrentAdmin() admin: CurrentAdminEntity,
  ): Promise<{ ok: boolean }> {
    return this.accounts.updateAdminStatus(id, dto, admin.id);
  }

  @LogAction({ action: 'RESET_PASSWORD', targetType: 'admin_user' })
  @Put('admins/:id/password')
  resetAdminPassword(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ResetPasswordDto,
    @CurrentAdmin() admin: CurrentAdminEntity,
  ): Promise<{ ok: boolean }> {
    return this.accounts.resetAdminPassword(id, dto, admin.id);
  }
}
