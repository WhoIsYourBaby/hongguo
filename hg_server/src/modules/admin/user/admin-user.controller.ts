import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Put,
  Query,
} from '@nestjs/common';

import { LogAction } from '../../../common/decorators/log-action.decorator.js';
import { RequireRole } from '../../../common/decorators/require-role.decorator.js';
// ⚠️ `PageResult` 是类型（`import type` 没问题）；**DTO 类是值导入** ——
//    写成 `import type` 会让 `design:paramtypes` 变成 `Object`，
//    Nest 的 ValidationPipe 于是静默跳过转换，`query.take` 变 `undefined`
//    → Prisma 报 `Argument 'take' is missing` → HTTP 500。
//    完整事故说明见 `dto/admin-user.dto.ts` 的 `ListUserOrdersDto`。
import type { PageResult } from '../../../common/dto/pagination.dto.js';
import { AdminRole } from '../../../generated/prisma/enums.js';
import {
  AdminUserService,
  type UserDetailVo,
  type UserLedgerVo,
  type UserOrderVo,
  type UserUnlockVo,
  type UserVo,
} from './admin-user.service.js';
import {
  ListUserLedgerDto,
  ListUserOrdersDto,
  ListUserUnlocksDto,
  ListUsersDto,
  ResetUserPasswordDto,
  UpdateUserStatusDto,
} from './dto/admin-user.dto.js';

/**
 * C 端用户管理。前缀 `/api/admin/user`（契约 `docs/b05-user.md`，7 条路由）。
 *
 * ## ⚠️ `@RequireRole` 挂在**类**上，不是逐方法挂
 *
 * `RolesGuard` 是 **fail-open** 的 —— 没有 `@RequireRole` 元数据就放行。
 * 逐方法标注意味着「7 个接口每一个都记得加」，漏一个，
 * `ADMIN` / `CREATOR` 就能列出全体 C 端用户、封禁他们、重置他们的密码、
 * 看他们的订单与流水。类级装饰器让「全模块仅超管」由结构保证，而不是靠记性。
 *
 * 对应前端权限串 `user:manage`（`PERM.USER_MANAGE`）—— 它在
 * `PERMISSIONS_NEVER_FOR_ADMIN` 名单里，只有超管经通配符展开获得。
 * `b05` §一 也是这么写的：**全模块仅 `SUPER_ADMIN`**。
 *
 * ⚠️ **「重置密码」没有改变这条边界** —— 它是超管的补救入口（帮忘记密码的
 * 用户换一个能登录的密码），不是给 ADMIN 开的新一档权限。真要放开必须同时改
 * 三处（类级 `@RequireRole`、`permissions.ts` 的 `PERMISSIONS_NEVER_FOR_ADMIN`、
 * 前端路由 `meta.roles`），缺一处就会「菜单看得见、点进去 403」
 * 或更糟的「菜单看不见、接口能调」。
 *
 * ## 路由数
 *
 * | 方法 | 路径 | 性质 |
 * |---|---|---|
 * | GET | `users` | 只读 |
 * | GET | `users/:id` | 只读 |
 * | PUT | `users/:id/status` | 写（封禁/解封） |
 * | PUT | `users/:id/password` | 写（重置密码） |
 * | GET | `users/:id/orders` | 只读 |
 * | GET | `users/:id/unlocks` | 只读 |
 * | GET | `users/:id/ledger` | 只读 |
 *
 * 7 条里有 5 条是 `GET`，只有 2 条带 `@LogAction` ——
 * 查账不留痕是刻意的（同 `b09-income`）：运营一天查十次用户，
 * 不该在 `admin_operation_log` 里灌十行。
 *
 * ⚠️ **阶段 2 的补偿两条**（`PUT users/:id/coin`、`PUT users/:id/vip`）
 * 不在这里 —— 它们需要 `ADJUST_COIN` / `ADJUST_VIP` 日志与事务语义，
 * 见 `b05` §5.2 / §5.3 / §5.4。
 */
@RequireRole(AdminRole.SUPER_ADMIN)
@Controller('admin/user')
export class AdminUserController {
  constructor(private readonly users: AdminUserService) {}

  /** 用户列表。`?keyword=&status=&isVip=&page=&pageSize=` */
  @Get('users')
  listUsers(@Query() query: ListUsersDto): Promise<PageResult<UserVo>> {
    return this.users.listUsers(query);
  }

  @Get('users/:id')
  getUserDetail(@Param('id', ParseIntPipe) id: number): Promise<UserDetailVo> {
    return this.users.getUserDetail(id);
  }

  /**
   * 封禁 / 解封。
   *
   * ⚠️ 服务端**不动任何关联数据**（订单 / 解锁 / 流水全部保留，`b05` §七），
   * 也不需要「踢下线」—— 无状态 JWT 没有会话表，靠 `UserAuthGuard`
   * 每次请求回查 `status` 生效。
   *
   * `action` 沿用 `b02` 的 `TOGGLE_STATUS`（`targetType: 'user'` 与之区分）——
   * 日志里按 action 检索时两个模块的语义一致，都是「启停账号」。
   */
  @LogAction({ action: 'TOGGLE_STATUS', targetType: 'user' })
  @Put('users/:id/status')
  updateStatus(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateUserStatusDto,
  ): Promise<{ ok: boolean }> {
    return this.users.updateStatus(id, dto);
  }

  /**
   * 重置密码（`b05` §5.11）。新密码由超管指定，服务端不生成、不回显。
   *
   * ⚠️ **重置不是止损手段**：无状态 JWT 无法主动失效，该用户已签发的 token
   * 仍然可用（C 端 7 天有效、可续签到首次登录起 30 天）。账号疑似被盗要
   * **封禁**，不是重置密码 —— 界面文案必须说出来（同 `b02` §9）。
   *
   * `action` 沿用 `b02` 的 `RESET_PASSWORD`，`targetType: 'user'` 与之区分。
   * 请求体里的 `password` 由 `OperationLogInterceptor` 按字段名脱敏成 `***`
   * （`SENSITIVE_KEYS` 与 `/pass/i` 兜底模式都命中），**不会进审计库**。
   */
  @LogAction({ action: 'RESET_PASSWORD', targetType: 'user' })
  @Put('users/:id/password')
  resetPassword(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ResetUserPasswordDto,
  ): Promise<{ ok: boolean }> {
    return this.users.resetUserPassword(id, dto);
  }

  /** 该用户的订单（VIP 单 + 金币单**合并分页**） */
  @Get('users/:id/orders')
  listOrders(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: ListUserOrdersDto,
  ): Promise<PageResult<UserOrderVo>> {
    return this.users.listOrders(id, query);
  }

  /** 该用户的解锁记录（只读） */
  @Get('users/:id/unlocks')
  listUnlocks(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: ListUserUnlocksDto,
  ): Promise<PageResult<UserUnlockVo>> {
    return this.users.listUnlocks(id, query);
  }

  /** 该用户的金币流水（只读） */
  @Get('users/:id/ledger')
  listLedger(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: ListUserLedgerDto,
  ): Promise<PageResult<UserLedgerVo>> {
    return this.users.listLedger(id, query);
  }
}
