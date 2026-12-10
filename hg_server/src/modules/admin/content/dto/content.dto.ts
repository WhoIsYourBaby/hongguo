import { Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsArray,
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
  AuditStatus,
  FinishStatus,
  ShelfStatus,
} from '../../../../generated/prisma/enums.js';

/**
 * 内容管理的请求体。
 *
 * ⚠️ **本文件里所有「业务」判定一律不写在 DTO 里。**
 *
 * 「剧当前状态能不能改这个字段」「定价是否已锁定」这类问题由 Service 判并抛
 * `20410` / `20411`。写进 DTO 的 `@ValidateIf` 会被 `ValidationPipe` 拦成
 * 通用的 `10001`（HTTP 400），**请求根本到不了 Service**，客户端拿不到
 * 具体原因。这与 `b02-account` 的 `role`、`s01-upload` 的 `scene` 是同一条规则。
 *
 * ⚠️ **`videoUrl` 不在任何 DTO 里，也不会有。**
 * 它是 `s01-upload` 的 `complete` 独占写入的字段；本模块的编辑接口只改元数据。
 * 一旦给 DTO 开了它，5.1 的换片判据就没有执行点了。
 */

// ────────────────────────── 剧 ──────────────────────────

export class CreateDramaDto {
  @IsString()
  @Length(1, 128, { message: '标题长度需在 1–128 字符之间' })
  title!: string;

  /**
   * 封面：**桶内相对路径**，如 `cover/42/abc.jpg`（见 5.3.1）。
   *
   * ⚠️ 可选，且为空时显式落 `''` —— `drama.cover` 是 NOT NULL，
   * 但创作者可以先建草稿、后传封面。提交审核时才强制要求（`20403`）。
   */
  @IsOptionalButNotNull()
  @IsString()
  @MaxLength(512)
  cover?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  categoryId?: number;

  /** 标签 id 列表。**整体替换**语义（传了就覆盖，不传则不动） */
  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  tagIds?: number[];

  /**
   * 单集售价（金币）。不传则取 `sys_config` 的 `default_episode_price_coin`（默认 8）。
   */
  @IsOptionalButNotNull()
  @IsInt()
  @Min(1)
  episodePriceCoin?: number;

  /**
   * 会员折扣（折，0–10）：0 = 会员免费看该剧，10 = 会员全额付费。
   * 不传则取 `sys_config` 的 `default_vip_discount`（默认 0 = 会员免费）。
   *
   * ⚠️ 越界（<0 / >10）由 DTO 拦成 `10001`（400）；「现在还能不能改」由
   *    Service 判并抛 `20411`（与定价同组同锁）。
   */
  @IsOptionalButNotNull()
  @IsInt()
  @Min(0)
  @Max(10)
  vipDiscount?: number;

  /** 免费试看集数。不传则取 `sys_config` 的 `default_free_episode_count`（默认 2） */
  @IsOptionalButNotNull()
  @IsInt()
  @Min(0)
  freeEpisodeCount?: number;

  /**
   * VIP 免费截止集数：有效 VIP 且 `epNo <= 本值` 的付费集对会员免费。
   * `0` = 关闭该功能；**不传也落 0**（无 `sys_config` 默认值，存量剧语义即 0）。
   *
   * ⚠️ 不加上限 —— 上限是「现算的 `totalEpisodes`」，只能在 Service 判并抛
   *    `20425`；写进 DTO 会变成通用的 `10001`（400）。建剧时**不校验**
   *    （此刻一集都没有，同 `freeEpisodeCount` 的现状）。
   */
  @IsOptionalButNotNull()
  @IsInt()
  @Min(0)
  vipFreeEpisodeCount?: number;
}

/**
 * 编辑剧。**部分更新** —— 只传要改的字段。
 *
 * ⚠️ 每个字段的**可编辑性**按 5.1 的矩阵判，全部在 Service 里：
 *
 * | 字段 | 何时可改 |
 * |---|---|
 * | `title` / `description` / `cover` / `categoryId` / `tagIds` | 剧 `auditStatus ∈ {DRAFT, REJECTED}` |
 * | `episodePriceCoin` | 同上 **且** `publishedAt IS NULL`（硬规则 2，否则 `20411`） |
 * | `vipDiscount` | 同 `episodePriceCoin` —— 同属钱组、**共用 `20411`** |
 * | `vipFreeEpisodeCount` | 同 `episodePriceCoin` —— 同属钱组、**共用 `20411`**；另限 `<= totalEpisodes`（`20425`） |
 * | `freeEpisodeCount` | 同上 **且** `publishedAt IS NULL`（否则 `20410`，只能走超管接口） |
 */
export class UpdateDramaDto {
  @IsOptionalButNotNull()
  @IsString()
  @Length(1, 128, { message: '标题长度需在 1–128 字符之间' })
  title?: string;

  @IsOptionalButNotNull()
  @IsString()
  @MaxLength(512)
  cover?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  categoryId?: number;

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  tagIds?: number[];

  @IsOptionalButNotNull()
  @IsInt()
  @Min(1)
  episodePriceCoin?: number;

  /**
   * 会员折扣（折，0–10）：0 = 会员免费看该剧，10 = 会员全额付费。
   *
   * ⚠️ 越界（<0 / >10）由 DTO 拦成 `10001`（400）；「现在还能不能改」由
   *    Service 判并抛 `20411`（与定价同组同锁）。
   */
  @IsOptionalButNotNull()
  @IsInt()
  @Min(0)
  @Max(10)
  vipDiscount?: number;

  @IsOptionalButNotNull()
  @IsInt()
  @Min(0)
  freeEpisodeCount?: number;

  /**
   * VIP 免费截止集数（同 `CreateDramaDto`）。
   *
   * ⚠️ 与 `episodePriceCoin` / `vipDiscount` **同组同锁**：`publishedAt` 非空后
   *    改它报 `20411`（永久锁定，没有超管后门接口）。
   */
  @IsOptionalButNotNull()
  @IsInt()
  @Min(0)
  vipFreeEpisodeCount?: number;
}

/** 剧列表查询 */
export class ListDramasDto extends PageQueryDto {
  /** 对 `title` 模糊匹配 */
  @IsOptional()
  @IsString()
  @MaxLength(128)
  keyword?: string;

  @IsOptional()
  @IsEnum(AuditStatus)
  auditStatus?: AuditStatus;

  @IsOptional()
  @IsEnum(ShelfStatus)
  shelfStatus?: ShelfStatus;

  @IsOptional()
  @IsEnum(FinishStatus)
  finishStatus?: FinishStatus;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  categoryId?: number;
}

// ────────────────────────── 剧集 ──────────────────────────

/**
 * 新增集。
 *
 * ⚠️ **`epNo` 不在 DTO 里** —— 由服务端按 `max(epNo) + 1` 生成（见 5.14）。
 * 客户端传它既会撞 `UNIQUE(dramaId, epNo)`，也会与「顺序由 `reorder` 决定」
 * 这件事冲突。
 */
export class CreateEpisodeDto {
  @IsOptional()
  @IsString()
  @Length(1, 128, { message: '单集标题长度需在 1–128 字符之间' })
  title?: string;
}

/**
 * 编辑单集。**只有标题**。
 *
 * ⚠️ `videoUrl` / `isFree` / `epNo` / 任何状态字段都不在这里：
 *   · `videoUrl` 由 `s01-upload` 的 `complete` 独占写入
 *   · `isFree` 由 `Drama.freeEpisodeCount` 派生（见 5.2）
 *   · `epNo` 由 `reorder` 调整（见 5.8）
 */
export class UpdateEpisodeDto {
  @IsOptional()
  @IsString()
  @Length(1, 128, { message: '单集标题长度需在 1–128 字符之间' })
  title?: string;
}

/** 剧集列表查询 */
export class ListEpisodesDto extends PageQueryDto {
  @IsOptional()
  @IsEnum(AuditStatus)
  auditStatus?: AuditStatus;
}

// ────────────────────────── 状态流转（批 2）──────────────────────────

/**
 * 上下架。**仅超管**。
 *
 * ⚠️ 服务端会**联动剧集**：只改 `drama.shelfStatus` 的话剧集仍是 `ONLINE`，
 * 而 `c05-play` 的播放闸门只校验剧集级状态 —— **下架后内容照播**。
 * 下架是处置违规内容的唯一手段，失效即合规事故（见 5.10）。
 */
export class UpdateShelfDto {
  @IsEnum(ShelfStatus)
  shelfStatus!: ShelfStatus;
}

/**
 * 推荐加权。**ADMIN + 超管**（`drama:sort`），创作者不可（自我推广）。
 *
 * ⚠️ **必须带上界。** `drama.sort` 在 MySQL 里是 32 位有符号 `Int`，
 * 传 `3000000000` 会由数据库抛错 → 全局过滤器统一压成 `90002`
 * 「数据库操作异常」+ HTTP 500，运营只会以为"没保存成功"。
 * 负值则会让 `c04-feed` 的打分被反向拉低。
 *
 * 区间取 ±9999 —— 它是**相对权重**，没有量纲，四位数字够任何编排场景用。
 */
export class UpdateSortDto {
  @IsInt()
  @Min(-9999)
  @Max(9999)
  sort!: number;
}

/** 标记完结 / 连载中。**任何状态都可改，双向**（不影响任何鉴权判定） */
export class UpdateFinishDto {
  @IsEnum(FinishStatus)
  finishStatus!: FinishStatus;
}

/**
 * 调整免费集数。**仅超管**（转化率杠杆，见 5.1 硬规则 3）。
 *
 * ⚠️ 上限是**现算**的 `totalEpisodes`，不读派生列 —— 见 5.4 的 `20406` 说明。
 */
export class UpdateFreeEpisodesDto {
  @IsInt()
  @Min(0)
  freeEpisodeCount!: number;
}

/**
 * 增量集提交审核（批量）。
 *
 * ⚠️ 形状与 `s01-upload` §四 ⑤ 已写死的一致 —— 那边的上传流程结束就是调它。
 *
 * ⚠️ 归属校验是**整体**的：任一 id 不属于调用者可操作的剧就整体拒绝（`20416`），
 * 不能「跳过查不到的」—— 那会让「A 提交时混进 B 的集」变成静默的部分成功。
 */
export class SubmitEpisodesDto {
  @IsArray()
  @ArrayNotEmpty()
  @IsInt({ each: true })
  ids!: number[];
}

/**
 * 剧集重排。
 *
 * ⚠️ 必须是**本剧全部剧集的一个排列** —— 少了、多了、有重复、混进别人的，
 * 一律 `20410`。只传一部分的话，其余集会永久留在 `epNo` 的偏移区间里，
 * 而 `isFree` 是按 `epNo` 判的（见 5.8）。
 */
export class ReorderEpisodesDto {
  @IsArray()
  @ArrayNotEmpty()
  @IsInt({ each: true })
  episodeIds!: number[];
}
