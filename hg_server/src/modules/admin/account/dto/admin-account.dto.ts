import {
  IsEnum,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

import { PASSWORD_MAX_LENGTH } from '../../../../common/constants/password-policy.js';
import { PageQueryDto } from '../../../../common/dto/pagination.dto.js';
import { AccountStatus, AdminRole } from '../../../../generated/prisma/enums.js';
import { IsOptionalButNotNull } from '../../../../common/dto/optional.decorator.js';

/**
 * 创建后台账号（创作者 / 管理员共用）。
 *
 * ⚠️ **`role` 在这里不限制取值** —— 见 `docs/b02-account.md` 5.2③。
 * 若写成 `@IsIn([AdminRole.ADMIN])`，`SUPER_ADMIN` 会被 `ValidationPipe`
 * 拦成 `10001`（HTTP 400），**请求根本到不了 Service**，
 * `20304` 永远触发不了，客户端也拿不到「不允许创建超级管理员」这个原因。
 *
 * 真正的防线是 Service：**写入的角色取自服务端常量，绝不写 `dto.role`**。
 */
export class CreateAccountDto {
  /** 同 `c01-auth` 的用户名规则，便于前端复用同一套校验 */
  @IsString()
  @Length(3, 32, { message: '用户名长度需在 3–32 字符之间' })
  @Matches(/^[a-zA-Z0-9_]+$/, { message: '用户名只能包含字母、数字和下划线' })
  username!: string;

  /**
   * 初始密码。**只校验形态，强度由 Service 校验并抛 `20306`** ——
   * 写在 DTO 的 `@Matches` 里会被拦成通用的 `10001`，
   * 客户端拿不到「密码强度不足」的具体提示（同 `c01` / `b01`）。
   */
  @IsString()
  @MinLength(1)
  @MaxLength(PASSWORD_MAX_LENGTH)
  password!: string;

  /**
   * ⚠️ **必填**。schema 里 `nickname` 是 NOT NULL，
   * DTO 不强制的话会在数据库层报错，最终变成 500 而不是 10001。
   */
  @IsString()
  @Length(1, 64, { message: '昵称长度需在 1–64 字符之间' })
  nickname!: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  remark?: string;

  /**
   * 期望创建的角色的。
   *
   * ⚠️ 传了就必须与本接口允许的角色一致，否则 `20304`。
   * **它不参与写入** —— Service 用服务端常量，见类注释。
   */
  @IsOptional()
  @IsEnum(AdminRole)
  role?: AdminRole;
}

/** 列表查询：分页 + 关键词 + 状态 */
export class ListAccountsDto extends PageQueryDto {
  /** 对 `username` 或 `nickname` 做模糊匹配 */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  keyword?: string;

  @IsOptional()
  @IsEnum(AccountStatus)
  status?: AccountStatus;
}

/**
 * 编辑。**部分更新** —— 只传要改的字段。
 *
 * ⚠️ 两个字段都是可选是有意的：只改备注时不该被迫把昵称也传一遍。
 * 但**两个都不传**时 Service 会直接返回当前值，不产生无意义的写。
 *
 * ⚠️ **没有 `role` 字段，永远也不会有** —— 见 `docs/b02-account.md` 5.2①。
 */
export class UpdateAccountDto {
  /**
   * ⚠️ **不能传 `null`** —— `admin_user.nickname` 是 NOT NULL 列。
   *
   * 表单清空后按 `null` 序列化是常见的客户端行为，`@IsOptional()` 会放行它，
   * 然后 `data: { nickname: null }` 让 Prisma 抛 `PrismaClientValidationError`
   * （**没有 `code`**）→ 全局过滤器兜底成 `90001` + HTTP 500。
   * 见 `docs/s00-common.md` §8.5。
   */
  @IsOptionalButNotNull()
  @IsString()
  @Length(1, 64, { message: '昵称长度需在 1–64 字符之间' })
  nickname?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  remark?: string;
}

/** 禁用 / 启用 */
export class UpdateStatusDto {
  @IsEnum(AccountStatus)
  status!: AccountStatus;
}

/** 重置密码。新密码由超管指定 —— 服务端不生成、也不回显 */
export class ResetPasswordDto {
  @IsString()
  @MinLength(1)
  @MaxLength(PASSWORD_MAX_LENGTH)
  password!: string;
}
