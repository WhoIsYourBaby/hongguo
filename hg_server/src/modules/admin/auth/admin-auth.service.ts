import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import bcrypt from 'bcryptjs';

import { PrismaService } from '../../../prisma/prisma.service.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import { EC } from '../../../common/constants/error-code.js';
import {
  BCRYPT_ROUNDS,
  checkPassword,
  passwordProblemMessage,
} from '../../../common/constants/password-policy.js';
import { JwtKeyService } from '../../../common/auth/jwt-key.service.js';
import { permissionsOf } from '../../../common/constants/permissions.js';
import type { AdminJwtPayload } from '../../../common/auth/jwt-payload.js';
import type { CurrentAdminEntity } from '../../../common/auth/current-actor.js';
import type { AdminRole } from '../../../generated/prisma/enums.js';
import type { AdminLoginDto, ChangePasswordDto } from './dto/admin-auth.dto.js';

/**
 * 用于时序侧信道防护的假哈希 —— 见 `c01` 的同类说明。
 * 账号不存在时若不跑 compare，耗时会明显偏短，可被用来枚举后台账号。
 */
const DUMMY_HASH = bcrypt.hashSync('timing-attack-equalizer', BCRYPT_ROUNDS);

export interface AdminVo {
  id: number;
  username: string;
  nickname: string;
  avatar: string | null;
  role: AdminRole;
}

export interface AdminMeVo extends AdminVo {
  /** 前端用它渲染菜单与按钮级权限 */
  permissions: string[];
  /** 仍在用初始密码 —— 前端应强制跳转改密页 */
  mustChangePassword: boolean;
}

export interface AdminAuthResult {
  token: string;
  admin: AdminVo;
}

/**
 * B 端认证。
 *
 * ⚠️ **只查 `admin_user` 表** —— C 端登录走 `c01-auth`。
 *    两边**不共用任何查询代码**，这是分表方案的核心收益。
 */
@Injectable()
export class AdminAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly keys: JwtKeyService,
  ) {}

  async login(dto: AdminLoginDto): Promise<AdminAuthResult> {
    const admin = await this.prisma.adminUser.findUnique({
      where: { username: dto.username },
    });

    if (!admin) {
      await bcrypt.compare(dto.password, DUMMY_HASH); // 抹平时序差异
      // 「账号不存在」与「密码错误」返回同一个码，避免被枚举
      throw new BizException(EC.ADMIN_BAD_CREDENTIALS);
    }

    const ok = await bcrypt.compare(dto.password, admin.passwordHash);
    if (!ok) throw new BizException(EC.ADMIN_BAD_CREDENTIALS);

    if (admin.status === 'DISABLED') throw new BizException(EC.ADMIN_DISABLED);

    await this.prisma.adminUser.update({
      where: { id: admin.id },
      data: { lastLoginAt: new Date() },
    });

    return this.buildAuthResult(admin);
  }

  /**
   * 当前账号 + 权限。
   *
   * ⚠️ `menus`（前端动态路由）**暂不返回** —— 菜单树与前端路由表一一对应，
   * 要等管理后台的路由定下来才能生成。现在硬编码一份只会是错的。
   * `permissions` 是权威值，前端可先据此自行组织菜单。
   */
  me(admin: CurrentAdminEntity): AdminMeVo {
    return {
      ...toAdminVo(admin),
      permissions: permissionsOf(admin.role),
      mustChangePassword: admin.passwordChangedAt === null,
    };
  }

  /**
   * 改自己的密码。**必须先验旧密码**。
   *
   * 超管重置**他人**密码走 `b02-account`。
   */
  async changePassword(
    admin: CurrentAdminEntity,
    dto: ChangePasswordDto,
  ): Promise<{ ok: boolean }> {
    // ⚠️ 守卫注入的 admin **不含 passwordHash**（见 current-actor.ts），
    //    需要校验密码的场景自己查一次
    const record = await this.prisma.adminUser.findUnique({
      where: { id: admin.id },
      select: { passwordHash: true },
    });
    if (!record) throw new BizException(EC.ADMIN_SELF_NOT_FOUND);

    const ok = await bcrypt.compare(dto.oldPassword, record.passwordHash);
    if (!ok) throw new BizException(EC.OLD_PASSWORD_WRONG);

    const problem = checkPassword(dto.newPassword);
    if (problem) {
      throw new BizException(
        EC.ADMIN_WEAK_PASSWORD,
        passwordProblemMessage(problem),
      );
    }

    const same = await bcrypt.compare(dto.newPassword, record.passwordHash);
    if (same) throw new BizException(EC.PASSWORD_UNCHANGED);

    const passwordHash = await bcrypt.hash(dto.newPassword, BCRYPT_ROUNDS);

    await this.prisma.adminUser.update({
      where: { id: admin.id },
      data: { passwordHash, passwordChangedAt: new Date() },
    });

    // ⚠️ **不要在这里再写一条 admin_operation_log** ——
    //    控制器上的 `@LogAction` 已经写了。写两条会让审计日志重复计数。
    //    也不要把它放进事务：日志插入失败不该让改密回滚
    //    （违反 s00-common 6.3 的「日志失败不影响业务」约束）。
    return { ok: true };
  }

  // ────────────────────────── 内部 ──────────────────────────

  private async buildAuthResult(admin: {
    id: number;
    username: string;
    nickname: string;
    avatar: string | null;
    role: AdminRole;
  }): Promise<AdminAuthResult> {
    const token = await this.jwt.signAsync(
      {
        sub: admin.id,
        type: 'admin',
        // ⚠️ token 里的 role 只用于前端展示。
        //    真正的鉴权在 AdminAuthGuard 里**回查数据库** —— 否则超管被降级后，
        //    他的旧 token 在 7 天内仍是超管。
        role: admin.role,
      } satisfies AdminJwtPayload,
      { secret: this.keys.adminSecret, expiresIn: this.keys.expiresIn },
    );

    return { token, admin: toAdminVo(admin) };
  }
}

/** 转 VO。**绝不能把 passwordHash 带出去** */
export function toAdminVo(admin: {
  id: number;
  username: string;
  nickname: string;
  avatar: string | null;
  role: AdminRole;
}): AdminVo {
  return {
    id: admin.id,
    username: admin.username,
    nickname: admin.nickname,
    avatar: admin.avatar,
    role: admin.role,
  };
}
