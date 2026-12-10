import { Type } from 'class-transformer';
import {
  IsDate,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import { IsOptionalButNotNull } from '../../../../common/dto/optional.decorator.js';
import { PageQueryDto } from '../../../../common/dto/pagination.dto.js';
import {
  BannerPosition,
  EnabledStatus,
  LinkType,
} from '../../../../generated/prisma/enums.js';

/**
 * 运营位（Banner）的请求体。
 *
 * ⚠️ **`linkType` 与 `linkValue` 的一致性不在这里判** —— 它是业务规则
 * （`linkType = DRAMA` 时 `linkValue` 必须是**真实存在**的剧 id，要查库），
 * 写进 DTO 会被 `ValidationPipe` 拦成 `10001`。由 Service 抛 `20421`。
 *
 * ⚠️ **时间窗也不在这里判**（`endAt` 必须晚于 `startAt` → `20422`），
 * 理由同上：`@ValidateIf` 交叉字段校验在 DTO 里做，客户端拿不到具体原因。
 */

/** `linkValue` 的最大长度。与 `banner.link_value` 的 `VARCHAR(512)` 对齐 */
const LINK_VALUE_MAX = 512;

export class CreateBannerDto {
  @IsString()
  @Length(1, 128, { message: '标题长度需在 1–128 字符之间' })
  title!: string;

  /**
   * 图片：**桶内相对路径**，形如 `banner/abc.jpg`。
   *
   * ⚠️ 与 `drama.cover` 同构，但**前缀不带 adminId** ——
   * 运营位是全平台的编排资源，不像剧那样按创作者分目录。
   */
  @IsString()
  @Length(1, LINK_VALUE_MAX)
  image!: string;

  @IsEnum(BannerPosition)
  position!: BannerPosition;

  @IsOptionalButNotNull()
  @IsEnum(LinkType)
  linkType?: LinkType;

  @IsOptional()
  @IsString()
  @MaxLength(LINK_VALUE_MAX)
  linkValue?: string;

  @IsOptionalButNotNull()
  @IsInt()
  @Min(-9999)
  @Max(9999)
  sort?: number;

  @IsOptionalButNotNull()
  @IsEnum(EnabledStatus)
  status?: EnabledStatus;

  /** 投放开始时间。为空 = 立即生效 */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  startAt?: Date;

  /** 投放结束时间。为空 = 长期有效 */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  endAt?: Date;
}

/** 编辑运营位。**部分更新** */
export class UpdateBannerDto {
  @IsOptionalButNotNull()
  @IsString()
  @Length(1, 128, { message: '标题长度需在 1–128 字符之间' })
  title?: string;

  @IsOptionalButNotNull()
  @IsString()
  @Length(1, LINK_VALUE_MAX)
  image?: string;

  @IsOptionalButNotNull()
  @IsEnum(BannerPosition)
  position?: BannerPosition;

  @IsOptionalButNotNull()
  @IsEnum(LinkType)
  linkType?: LinkType;

  /**
   * ⚠️ **部分更新下的 `linkValue` 有个陷阱**：`linkType` 与 `linkValue`
   * 是**一对**，只传其中一个会得到自相矛盾的组合（比如原有的
   * `linkType = NONE` 配上新传的 `linkValue = 'https://…'`）。
   *
   * Service 的解法是：**把「改动后的最终态」组装出来再整体校验**，
   * 而不是只看请求体里传了什么 —— 见 `admin-banner.service.ts` 的
   * `resolveLink()`。这样「只改 linkValue」和「只改 linkType」都能被正确判。
   */
  @IsOptional()
  @IsString()
  @MaxLength(LINK_VALUE_MAX)
  linkValue?: string;

  @IsOptionalButNotNull()
  @IsInt()
  @Min(-9999)
  @Max(9999)
  sort?: number;

  @IsOptionalButNotNull()
  @IsEnum(EnabledStatus)
  status?: EnabledStatus;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  startAt?: Date;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  endAt?: Date;
}

/**
 * 运营位列表查询。
 *
 * ⚠️ **不带 `status` 过滤时返回全部**（含 `DISABLED`）—— 这是管理端，
 * 运营要能看到并重新启用被禁用的项。
 *
 * ⚠️ **这里也**不按时间窗过滤 —— 管理端要看全量排期（含已过期、未开始的），
 * 否则运营改不了一个已经过期的 banner。C 端口径是另一回事。
 */
export class ListBannersDto extends PageQueryDto {
  @IsOptional()
  @IsEnum(BannerPosition)
  position?: BannerPosition;

  @IsOptional()
  @IsEnum(EnabledStatus)
  status?: EnabledStatus;

  @IsOptional()
  @IsEnum(LinkType)
  linkType?: LinkType;
}
