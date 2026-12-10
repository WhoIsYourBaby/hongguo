import { Type } from 'class-transformer';
import {
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

import { PASSWORD_MAX_LENGTH } from '../../../../common/constants/password-policy.js';

export class RegisterDto {
  @IsString()
  @Length(3, 32, { message: '用户名长度需在 3–32 字符之间' })
  @Matches(/^[a-zA-Z0-9_]+$/, { message: '用户名只能包含字母、数字和下划线' })
  username!: string;

  /**
   * ⚠️ 这里**只校验形态**，强度（长度/全数字/字节数）由 Service 校验。
   *
   * 强度放在 DTO 的 `@Matches` 里的话，会被 `ValidationPipe` 拦成
   * 通用的 `10001 请求参数不合法` —— 客户端拿不到「密码强度不足」的具体提示。
   * 契约要求返回 `20005`，见 `docs/c01-auth.md`。
   */
  @IsString()
  @MinLength(1)
  @MaxLength(PASSWORD_MAX_LENGTH)
  password!: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  nickname?: string;

  /** 可选。填了就记录邀请关系；无效则拒绝注册（不静默忽略） */
  @IsOptional()
  @IsString()
  @MaxLength(16)
  inviteCode?: string;
}

/**
 * 登录时上报的设备信息。
 *
 * 见 `docs/c01-auth.md` 三、数据表 —— `user_device`：登录时上报设备
 * （**可选，失败不阻断**）。`c02-account` 另有独立的设备上报接口，
 * 两处共用 `UNIQUE(userId, deviceId)` 做 upsert，重复上报是幂等的。
 */
export class DeviceDto {
  @IsString()
  @MaxLength(128)
  deviceId!: string;

  /** `ios` / `android` / `web` 等。存 VarChar(16)，不做枚举约束以便将来扩端 */
  @IsString()
  @MaxLength(16)
  platform!: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  model?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  pushToken?: string;
}

export class LoginDto {
  @IsString()
  @MaxLength(32)
  username!: string;

  @IsString()
  @MaxLength(PASSWORD_MAX_LENGTH)
  password!: string;

  /** 可选。带了就顺手记一次设备，见 `DeviceDto` */
  @IsOptional()
  @ValidateNested()
  @Type(() => DeviceDto)
  device?: DeviceDto;
}

export class RefreshTokenDto {
  @IsString()
  token!: string;
}
