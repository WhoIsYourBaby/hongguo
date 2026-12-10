import { SetMetadata } from '@nestjs/common';
import type { AdminRole } from '../../generated/prisma/enums.js';

export const REQUIRE_ROLE_KEY = 'auth:requireRole';

/**
 * 角色校验（**仅 B 端**）。**多角色是 OR 语义** —— 满足任一即通过。
 *
 * ```ts
 * @RequireRole(AdminRole.SUPER_ADMIN)                          // 单角色
 * @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.CREATOR)       // 文档里的「SUPER_ADMIN / CREATOR」
 * ```
 *
 * 文档里出现的 `ADMIN+` 指「SUPER_ADMIN 或 ADMIN」，写法同上。
 */
export const RequireRole = (
  ...roles: AdminRole[]
): MethodDecorator & ClassDecorator => SetMetadata(REQUIRE_ROLE_KEY, roles);
