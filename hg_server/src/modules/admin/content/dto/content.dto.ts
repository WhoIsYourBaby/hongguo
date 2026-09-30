import { Type } from 'class-transformer';
import {
  IsArray,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Length,
  MaxLength,
  Min,
} from 'class-validator';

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
  @IsOptional()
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
  @IsOptional()
  @IsInt()
  @Min(1)
  episodePriceCoin?: number;

  /** 免费试看集数。不传则取 `sys_config` 的 `default_free_episode_count`（默认 2） */
  @IsOptional()
  @IsInt()
  @Min(0)
  freeEpisodeCount?: number;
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
 * | `freeEpisodeCount` | 同上 **且** `publishedAt IS NULL`（否则 `20410`，只能走超管接口） |
 */
export class UpdateDramaDto {
  @IsOptional()
  @IsString()
  @Length(1, 128, { message: '标题长度需在 1–128 字符之间' })
  title?: string;

  @IsOptional()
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

  @IsOptional()
  @IsInt()
  @Min(1)
  episodePriceCoin?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  freeEpisodeCount?: number;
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
