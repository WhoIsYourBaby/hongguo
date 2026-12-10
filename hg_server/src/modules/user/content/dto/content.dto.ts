import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Min } from 'class-validator';

import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  PageQueryDto,
} from '../../../../common/dto/pagination.dto.js';

/**
 * `/dramas` 的 `sort` 取值 —— **S0-3b 已冻结**，见 `docs/c03-content.md` §2.2。
 *
 * ⚠️ 只有 3 个取值。`rising` / `finished` 是**榜单专有维度**（`GET /rankings`），
 *    不在剧场列表里重复 —— 不要"顺手"补上。
 */
export const DRAMA_SORTS = ['default', 'hot', 'newest'] as const;
export type DramaSort = (typeof DRAMA_SORTS)[number];

/**
 * `/rankings` 的 `type` 取值 —— **S0-3 已冻结**，见 `docs/c03-content.md` §2.1。
 *
 * ⚠️ 不是 schema 里的枚举（没有「榜单类型」表），用小写 ASCII。
 *    `newest` 不用 `new` —— `new` 在 TS/Dart 里是关键字。
 */
export const RANKING_TYPES = ['hot', 'rising', 'newest', 'finished'] as const;
export type RankingType = (typeof RANKING_TYPES)[number];

/** 夹到 [min, max]；非数字回落 fallback。与 `PageQueryDto` 同口径 */
function clampInt(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  const n = Number.parseInt(String(value), 10);
  if (Number.isNaN(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

/**
 * `GET /dramas` 的查询参数（c03-content.md §2.2）。
 *
 * 四个参数（`categoryId` / `tagId` / `sort` / 分页）**正交可自由组合**：
 * 先过滤 → 再排序 → 最后分页。
 *
 * ⚠️ `categoryId` / `tagId` **不传 = 「全部」**（取消筛选就是不带参数）。
 *    带了就必须是正整数 —— 空串 / `0` / 非数字都会被拦成 `10001`，
 *    而不是被静默当成「全部」（那会让客户端以为筛选生效了）。
 */
export class ListDramasDto extends PageQueryDto {
  /** 分类筛选，`category.id`；不传 = 全部分类 */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  categoryId?: number;

  /** 标签筛选，`tag.id`；不传 = 全部标签 */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  tagId?: number;

  /**
   * 排序方式；**不传 = `default`**，非法取值 → `10001`（HTTP 400）。
   *
   * ⚠️ 与 `drama.sort` 列同名但语义不同 —— 这是「排序方式」枚举字符串，
   *    `drama.sort` 是运营权重（Int）。两者都出现在 `default` 口径里。
   */
  @IsOptional()
  @IsIn(DRAMA_SORTS, {
    message: `sort 只能是 ${DRAMA_SORTS.join(' / ')}`,
  })
  sort: DramaSort = 'default';
}

/**
 * `GET /rankings` 的查询参数（c03-content.md §2.1）。
 *
 * ⚠️ `type` **必填**：缺失或非法 → `10001` + HTTP 400（不是默认成 hot）。
 *    榜单是可切换的显式入口，猜一个默认值会静默展示错的数据。
 *
 * ⚠️ `limit` 是**夹取**不是报错（同全局分页上限，见 `s00-common.md` 8.2）：
 *    默认 20、上限 100、下限 1，非数字回落默认值。
 */
export class RankingQueryDto {
  @IsIn(RANKING_TYPES, {
    message: `type 只能是 ${RANKING_TYPES.join(' / ')}`,
  })
  type!: RankingType;

  @IsOptional()
  @Transform(({ value }) =>
    clampInt(value, 1, MAX_PAGE_SIZE, DEFAULT_PAGE_SIZE),
  )
  @IsInt()
  limit: number = DEFAULT_PAGE_SIZE;
}
