import { Injectable } from '@nestjs/common';
import bcrypt from 'bcryptjs';

import { PrismaService } from '../../../prisma/prisma.service.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import { EC } from '../../../common/constants/error-code.js';
import {
  BCRYPT_ROUNDS,
  checkPassword,
  passwordProblemMessage,
} from '../../../common/constants/password-policy.js';
import { pageResult, type PageResult } from '../../../common/dto/pagination.dto.js';
import { isNotFound, isUniqueViolationOn } from '../../../common/prisma-error.js';
import {
  AccountStatus,
  AdminRole,
  AuditStatus,
  ShelfStatus,
} from '../../../generated/prisma/enums.js';
import type { AdminUser } from '../../../generated/prisma/client.js';
import type {
  CreateAccountDto,
  ListAccountsDto,
  ResetPasswordDto,
  UpdateAccountDto,
  UpdateStatusDto,
} from './dto/admin-account.dto.js';

/** 后台账号的对外形状。**绝不能包含 `passwordHash`** */
export interface AccountVo {
  id: number;
  username: string;
  nickname: string;
  role: AdminRole;
  status: AccountStatus;
  remark: string | null;
  createdBy: number | null;
  createdAt: Date;
  lastLoginAt: Date | null;
}

/** 创作者作品统计 */
export interface CreatorStatsVo {
  dramaCount: number;
  onlineCount: number;
  pendingCount: number;
  rejectedCount: number;
  totalEpisodes: number;
  totalPlayCount: number;
  totalVideoSize: number;
}

/**
 * 后台账号管理（`b02-account`）。
 *
 * ⚠️ **本模块是「发号」模块** —— 它创建能进后台的账号、能重置它们的密码，
 * 是全系统权限最高的写面。因此每个写接口都必须约束**目标**是谁，
 * 不能只约束**调用者**是超管（见 `docs/b02-account.md` 5.3）。
 */
@Injectable()
export class AdminAccountService {
  constructor(private readonly prisma: PrismaService) {}

  // ────────────────────────── 查询 ──────────────────────────

  async listCreators(query: ListAccountsDto): Promise<PageResult<AccountVo>> {
    return this.listByRole(AdminRole.CREATOR, query);
  }

  async listAdmins(query: ListAccountsDto): Promise<PageResult<AccountVo>> {
    return this.listByRole(AdminRole.ADMIN, query);
  }

  /**
   * 创作者作品统计。
   *
   * ⚠️ **前四个桶不是同一维度**（见 `docs/b02-account.md` §二）：
   * `onlineCount` 看 `shelfStatus`，`pendingCount` / `rejectedCount` 看
   * `auditStatus`，所以三者之和**不一定等于** `dramaCount` ——
   * 一部 `APPROVED` 但已下架的剧不属于任何一个桶。这是刻意的。
   */
  async creatorStats(id: number): Promise<CreatorStatsVo> {
    await this.loadTarget(id, AdminRole.CREATOR, null);

    const byCreator = { creatorId: id };

    const [
      dramaCount,
      onlineCount,
      pendingCount,
      rejectedCount,
      episodeAgg,
      playAgg,
    ] = await Promise.all([
      this.prisma.drama.count({ where: byCreator }),
      this.prisma.drama.count({
        where: { ...byCreator, shelfStatus: ShelfStatus.ONLINE },
      }),
      this.prisma.drama.count({
        where: { ...byCreator, auditStatus: AuditStatus.PENDING },
      }),
      this.prisma.drama.count({
        where: { ...byCreator, auditStatus: AuditStatus.REJECTED },
      }),
      // 集数与总大小都要 join 到 drama 才拿得到 creatorId
      this.prisma.dramaEpisode.aggregate({
        _count: { _all: true },
        _sum: { videoSize: true },
        where: { drama: byCreator },
      }),
      // ⚠️ 播放量取**剧级** `drama.playCount`，不要用集级 —— 两者口径不同，
      //    混用会让「总播放量」和创作者看到的作品列表对不上
      this.prisma.drama.aggregate({
        _sum: { playCount: true },
        where: byCreator,
      }),
    ]);

    return {
      dramaCount,
      onlineCount,
      pendingCount,
      rejectedCount,
      totalEpisodes: episodeAgg._count._all,
      totalPlayCount: playAgg._sum.playCount ?? 0,
      // BigInt → Number：量级是字节数，远小于 2^53；
      // 且 bootstrap.ts 已全局给 BigInt.prototype.toJSON 打了补丁
      totalVideoSize: Number(episodeAgg._sum.videoSize ?? 0n),
    };
  }

  // ────────────────────────── 创建 ──────────────────────────

  async createCreator(
    dto: CreateAccountDto,
    currentAdminId: number,
  ): Promise<AccountVo> {
    return this.create(dto, AdminRole.CREATOR, currentAdminId);
  }

  async createAdmin(
    dto: CreateAccountDto,
    currentAdminId: number,
  ): Promise<AccountVo> {
    return this.create(dto, AdminRole.ADMIN, currentAdminId);
  }

  // ────────────────────────── 编辑 ──────────────────────────

  async updateCreator(
    id: number,
    dto: UpdateAccountDto,
    currentAdminId: number,
  ): Promise<AccountVo> {
    return this.update(id, AdminRole.CREATOR, dto, currentAdminId);
  }

  async updateAdmin(
    id: number,
    dto: UpdateAccountDto,
    currentAdminId: number,
  ): Promise<AccountVo> {
    return this.update(id, AdminRole.ADMIN, dto, currentAdminId);
  }

  // ────────────────────────── 禁用 / 启用 ──────────────────────────

  async updateCreatorStatus(
    id: number,
    dto: UpdateStatusDto,
    currentAdminId: number,
  ): Promise<{ ok: boolean }> {
    return this.updateStatus(id, AdminRole.CREATOR, dto, currentAdminId);
  }

  async updateAdminStatus(
    id: number,
    dto: UpdateStatusDto,
    currentAdminId: number,
  ): Promise<{ ok: boolean }> {
    return this.updateStatus(id, AdminRole.ADMIN, dto, currentAdminId);
  }

  // ────────────────────────── 重置密码 ──────────────────────────

  async resetCreatorPassword(
    id: number,
    dto: ResetPasswordDto,
    currentAdminId: number,
  ): Promise<{ ok: boolean }> {
    return this.resetPassword(id, AdminRole.CREATOR, dto, currentAdminId);
  }

  async resetAdminPassword(
    id: number,
    dto: ResetPasswordDto,
    currentAdminId: number,
  ): Promise<{ ok: boolean }> {
    return this.resetPassword(id, AdminRole.ADMIN, dto, currentAdminId);
  }

  // ────────────────────────── 内部 ──────────────────────────

  private async listByRole(
    role: AdminRole,
    query: ListAccountsDto,
  ): Promise<PageResult<AccountVo>> {
    const where = {
      role,
      ...(query.status ? { status: query.status } : {}),
      ...(query.keyword
        ? {
            OR: [
              { username: { contains: query.keyword } },
              { nickname: { contains: query.keyword } },
            ],
          }
        : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.adminUser.findMany({
        where,
        // 显式 select 而不是靠 VO 函数兜底 —— 少一个字段就少一次泄漏机会
        select: ACCOUNT_SELECT,
        orderBy: { createdAt: 'desc' },
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.adminUser.count({ where }),
    ]);

    return pageResult(rows.map(toAccountVo), total, query);
  }

  private async create(
    dto: CreateAccountDto,
    role: AdminRole,
    currentAdminId: number,
  ): Promise<AccountVo> {
    /**
     * ⚠️ **角色不一致 → `20304`**（见 `docs/b02-account.md` 5.2③）。
     *
     * 这个检查放在 Service 而不是 DTO 的 `@IsIn` 上，是因为 DTO 层的
     * 校验失败会变成通用的 `10001 请求参数不合法`，客户端拿不到
     * 「不允许创建超级管理员账号」这个具体原因。
     */
    // ⚠️ 用 `!= null` 而不是 `!== undefined`：JSON 里显式传 `"role": null`
    //    会穿过 `@IsOptional()`（它同时放过 undefined 和 null），
    //    用 `!== undefined` 判断会把 null 当成「指定了一个非法角色」，
    //    报出 `20304 不允许创建超级管理员账号` —— 错误码对，但文案驴唇不对马嘴。
    if (dto.role != null && dto.role !== role) {
      throw new BizException(EC.SUPER_ADMIN_CREATION_FORBIDDEN);
    }

    this.assertPasswordStrength(dto.password);

    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);

    try {
      const created = await this.prisma.adminUser.create({
        data: {
          username: dto.username,
          passwordHash,
          nickname: dto.nickname,
          remark: dto.remark ?? null,
          // ⚠️ **角色取自参数（最终来自服务端常量），绝不写 `dto.role`** ——
          //    写 dto.role 就是一台超管铸造机，见 5.2②
          role,
          createdBy: currentAdminId,
          // ⚠️ `null` = 仍在用初始密码 → `b01` 的 `/me` 会返回
          //    `mustChangePassword: true`。**这是本模块唯一能让
          //    「超管知道的密码」失效的机制**，绝不能省
          passwordChangedAt: null,
        },
        select: ACCOUNT_SELECT,
      });
      return toAccountVo(created);
    } catch (e: unknown) {
      // 唯一约束才是仲裁者，不要「先查再建」——那有竞态
      if (isUniqueViolationOn(e, 'username')) {
        throw new BizException(EC.ADMIN_USERNAME_TAKEN);
      }
      throw e;
    }
  }

  private async update(
    id: number,
    expectedRole: AdminRole,
    dto: UpdateAccountDto,
    currentAdminId: number,
  ): Promise<AccountVo> {
    const target = await this.loadTarget(id, expectedRole, currentAdminId);

    /**
     * 两个字段都没传 → 无意义的写，直接把已加载的目标转成 VO 返回。
     *
     * ⚠️ **不要在这里再查一次库**：`loadTarget` 已经拿到整行了，
     * 多查一次既多一次往返，又是本文件里唯一可能抛 `P2025` 的读路径。
     * `toAccountVo` 只挑白名单字段，所以从整行转换不会泄漏 `passwordHash`。
     */
    if (dto.nickname === undefined && dto.remark === undefined) {
      return toAccountVo(target);
    }

    const updated = await this.writeOrNotFound(() =>
      this.prisma.adminUser.update({
        where: { id },
        data: {
          ...(dto.nickname !== undefined ? { nickname: dto.nickname } : {}),
          ...(dto.remark !== undefined ? { remark: dto.remark } : {}),
        },
        select: ACCOUNT_SELECT,
      }),
    );
    return toAccountVo(updated);
  }

  /** 幂等：重复禁用 / 重复启用都返回成功，不报错 */
  private async updateStatus(
    id: number,
    expectedRole: AdminRole,
    dto: UpdateStatusDto,
    currentAdminId: number,
  ): Promise<{ ok: boolean }> {
    const target = await this.loadTarget(id, expectedRole, currentAdminId);

    if (target.status === dto.status) return { ok: true };

    await this.writeOrNotFound(() =>
      this.prisma.adminUser.update({
        where: { id },
        data: { status: dto.status },
      }),
    );
    return { ok: true };
  }

  private async resetPassword(
    id: number,
    expectedRole: AdminRole,
    dto: ResetPasswordDto,
    currentAdminId: number,
  ): Promise<{ ok: boolean }> {
    await this.loadTarget(id, expectedRole, currentAdminId);

    this.assertPasswordStrength(dto.password);

    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);

    /**
     * ⚠️ **「必须是 ACTIVE」这个条件写进 `WHERE`，不要先读再判。**
     *
     * 先 `loadTarget` 读一次、判断 `status === DISABLED`、再写，是两次独立往返。
     * 中间若并发执行了 `PUT /:id/status {DISABLED}`，两个请求会**都成功** ——
     * 实测 5/5 复现：账号最终是 DISABLED，但密码已经被重置了。
     * 「已禁用账号不允许重置密码」这条规则就被绕过去了。
     *
     * 把条件放进 `updateMany` 的 `where` 里，判断与写入变成**一条原子语句**：
     * 账号在写入瞬间不是 ACTIVE 就影响 0 行，此时再回头区分
     * 「被禁用了」还是「被删了」。
     */
    const result = await this.writeOrNotFound(() =>
      this.prisma.adminUser.updateMany({
        where: { id, status: AccountStatus.ACTIVE },
        data: {
          passwordHash,
          // ⚠️ 重置 = 回到「初始密码」态：目标是被人指定的密码，
          //    首次登录后应被要求改掉。**不要把这里改成 new Date()** ——
          //    那样超管手上的密码会永久有效
          passwordChangedAt: null,
        },
      }),
    );

    if (result.count === 0) {
      // 0 行有两种可能，必须分开报 —— 前端对这两者的处理完全不同
      const still = await this.prisma.adminUser.findUnique({
        where: { id },
        select: { id: true },
      });
      if (!still) throw new BizException(EC.ADMIN_NOT_FOUND);
      throw new BizException(EC.ADMIN_ACCOUNT_DISABLED);
    }

    // ⚠️ 重置密码**不会**终止目标已签发的会话（无状态 JWT，见 5.9）。
    //    界面必须向超管讲清楚：账号疑似被盗要先**禁用**，不是重置密码。
    return { ok: true };
  }

  /**
   * 包住写操作，把「目标在 `loadTarget` 之后被并发删除」翻译成业务码。
   *
   * `loadTarget` 与写之间是两次独立的数据库往返，中间目标可能被删掉。
   * 此时 Prisma 抛 `P2025`，而 `AllExceptionsFilter` 会把它兜成
   * `90002 数据库操作异常` + HTTP 500。
   *
   * 写操作**确实**失败了（这是对的），但给客户端的错误码是错的 ——
   * 「账号不存在」和「数据库故障」对前端是两种完全不同的处理。
   */
  private async writeOrNotFound<T>(op: () => Promise<T>): Promise<T> {
    try {
      return await op();
    } catch (e: unknown) {
      if (isNotFound(e)) throw new BizException(EC.ADMIN_NOT_FOUND);
      throw e;
    }
  }

  /**
   * 加载并校验操作目标。
   *
   * ⚠️ **检查顺序有讲究**，四步缺一不可：
   *
   * | 顺序 | 条件 | 结果 |
   * |---|---|---|
   * | 1 | 不存在 | `20303` |
   * | 2 | 是自己 | `20301` |
   * | 3 | 是 `SUPER_ADMIN` | `20307` |
   * | 4 | 角色与本接口命名空间不符 | `20303` |
   *
   * 第 3 步必须在第 4 步**之前**：超管不属于任何一个命名空间，
   * 若先按「角色不符」判成 `20303`，就永远给不出 `20307` 这个
   * 明确得多的错误，前端也无法针对「不能动超管」做特殊提示。
   *
   * 第 2 步在第 3 步之前：超管操作自己应该得到 `20301`（不能对自己执行），
   * 而不是 `20307`。
   *
   * ⚠️ **角色不符也归为「不存在」**（`20303`）—— 拿创作者的 id 去调
   * `/admins/:id/password` 时，不该让对方探测到「这个 id 是个管理员」。
   */
  private async loadTarget(
    id: number,
    expectedRole: AdminRole,
    currentAdminId: number | null,
  ): Promise<AdminUser> {
    const target = await this.prisma.adminUser.findUnique({ where: { id } });

    if (!target) throw new BizException(EC.ADMIN_NOT_FOUND);

    if (currentAdminId !== null && target.id === currentAdminId) {
      // 超管改自己的密码走 `b01-auth` 的接口（要验旧密码）；
      // 禁自己会让系统少一个超管，重置自己的密码则绕过了旧密码校验
      throw new BizException(EC.CANNOT_OPERATE_SELF);
    }

    if (target.role === AdminRole.SUPER_ADMIN) {
      /**
       * ⚠️ **禁止超管之间互相操作**（见 `docs/b02-account.md` 5.3）。
       *
       * 不拦的话有两个后果：
       *   - **重置 = 铸造凭据**：A 重置 B 的密码就拿到了 B 的身份，
       *     之后所有审计记录都记在 B 名下，「不能创建超管」被整个绕过
       *   - **互相锁死**：A 禁 B 的同时 B 禁 A，两边都通过 → 零个活跃超管，
       *     而本模块全是超管门禁，只能改库恢复
       */
      throw new BizException(EC.SUPER_ADMIN_OPERATION_FORBIDDEN);
    }

    if (target.role !== expectedRole) {
      throw new BizException(EC.ADMIN_NOT_FOUND);
    }

    return target;
  }

  /**
   * 密码强度校验。
   *
   * ⚠️ **不在 DTO 里做** —— 那会被 `ValidationPipe` 拦成通用的
   * `10001 请求参数不合法`，客户端拿不到「密码强度不足」的具体提示。
   */
  private assertPasswordStrength(password: string): void {
    const problem = checkPassword(password);
    if (problem) {
      throw new BizException(
        EC.ACCOUNT_WEAK_PASSWORD,
        passwordProblemMessage(problem),
      );
    }
  }
}

/**
 * 列表 / 详情统一用这一份 select。
 *
 * ⚠️ **不要依赖 `toAccountVo` 兜底** —— 少写一个字段就少一次泄漏机会。
 * `admin_user` 上有 `passwordHash`，一旦有人把 `select` 换成整实体返回，
 * 哈希就出去了。
 */
const ACCOUNT_SELECT = {
  id: true,
  username: true,
  nickname: true,
  role: true,
  status: true,
  remark: true,
  createdBy: true,
  createdAt: true,
  lastLoginAt: true,
} as const;

/** 转 VO。与 `ACCOUNT_SELECT` 一一对应，**不含 `passwordHash`** */
export function toAccountVo(row: {
  id: number;
  username: string;
  nickname: string;
  role: AdminRole;
  status: AccountStatus;
  remark: string | null;
  createdBy: number | null;
  createdAt: Date;
  lastLoginAt: Date | null;
}): AccountVo {
  return {
    id: row.id,
    username: row.username,
    nickname: row.nickname,
    role: row.role,
    status: row.status,
    remark: row.remark,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    lastLoginAt: row.lastLoginAt,
  };
}
