import { IsString, MaxLength, MinLength } from 'class-validator';

import { PASSWORD_MAX_LENGTH } from '../../../../common/constants/password-policy.js';

export class AdminLoginDto {
  @IsString()
  @MaxLength(32)
  username!: string;

  @IsString()
  @MaxLength(PASSWORD_MAX_LENGTH)
  password!: string;
}

export class ChangePasswordDto {
  @IsString()
  @MaxLength(PASSWORD_MAX_LENGTH)
  oldPassword!: string;

  /**
   * 同 `c01`：DTO 只校验形态，强度由 Service 校验并返回 `20005`，
   * 否则会被 `ValidationPipe` 拦成 `10001`。
   */
  @IsString()
  @MinLength(1)
  @MaxLength(PASSWORD_MAX_LENGTH)
  newPassword!: string;
}
