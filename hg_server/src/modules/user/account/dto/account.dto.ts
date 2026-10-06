import { IsArray, IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * `PUT /api/user/account/profile` —— **本期只支持改昵称**（`docs/c02-account.md` 5.1）。
 */
export class UpdateProfileDto {
  /**
   * ⚠️ 这里**只校验形态**（字符串 + 不超 DB 列宽 64）；「1–20 字符」的规则放在
   * Service 里判 —— 写进 DTO 会被 `ValidationPipe` 拦成通用的 `10001`（HTTP 400），
   * 客户端就拿不到契约要求的 `20202`。同 `c01` 的密码强度处理。
   */
  @IsString()
  @MaxLength(64)
  nickname!: string;

  /**
   * ⚠️ **必须显式声明**。全局 `ValidationPipe` 开了 `whitelist: true`，
   * 没有校验装饰器的字段会被**静默剥掉** —— 那样客户端提交头像会「成功」
   * 但什么都没发生（B4 的表单会以为头像已保存）。声明出来才能按契约回 `20203`。
   */
  @IsOptional()
  avatar?: unknown;
}

/**
 * `POST /api/user/account/devices` —— 设备上报（幂等）。
 *
 * ⚠️ 与 `c01` 的 `DeviceDto` **字段完全一致但刻意各写一份**：两处共用的是
 * `user_device` 表与 `UNIQUE(userId, deviceId)` 语义，不是 DTO 类型。
 * 让 `account` import `auth` 的 DTO 会把两个模块的演进绑在一起。
 */
export class DeviceReportDto {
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

/**
 * `POST /api/user/account/feedback` —— 提交意见反馈。
 *
 * 图片是**已上传到 COS 的 URL 数组**（`feedback/{userId}/` 前缀，最多 3 张）。
 * 这里的 `@IsArray()` 只保证「是个数组」；**归属前缀 / 宿主 / 张数的真正校验**
 * 在 `feedback-image.ts` 里做（纯函数，有单测），因为它需要的规则比 DTO 表达能力更强。
 */
export class CreateFeedbackDto {
  @IsString()
  @MaxLength(1000)
  content!: string;

  @IsOptional()
  @IsArray()
  images?: unknown[];

  @IsOptional()
  @IsString()
  @MaxLength(128)
  contact?: string;
}
