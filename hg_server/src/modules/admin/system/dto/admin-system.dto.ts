import { Transform } from 'class-transformer';
import {
  IsDate,
  IsDefined,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

import { PageQueryDto } from '../../../../common/dto/pagination.dto.js';
import {
  BlankToUndefined,
  ToOptionalDate,
} from '../../../../common/dto/query-transforms.js';

/**
 * `b08-system` 的入参 DTO。
 *
 * ⚠️ **业务判定不写在 DTO 里**（`s00-common` 与 `b06` 同款约定）：
 * 「这个 key 能不能改」「这个角色能不能看这个 metric」是**业务规则**，
 * 必须在 Service 里判并返回本模块的码（`21501` / `21502` / `20102`），
 * 写进 DTO 会被全局管道拦成通用的 `10001` + HTTP 400，前端无从区分。
 * DTO 只管**形态**（类型、枚举、范围夹取）。
 */

/** 趋势曲线的指标（`GET /stats/trend?metric=`） */
export enum TrendMetric {
  /** 每日**去重观看用户数**（与概览的 `playToday` 同口径） */
  PLAY = 'play',
  /** 每日新增用户数 */
  USER = 'user',
  /** 每日收入（**分**）：VIP 单 + 金币单，按 `paid_at` */
  REVENUE = 'revenue',
  /** 每日金币解锁笔数 */
  UNLOCK = 'unlock',
  /** 每日新增评论数 */
  COMMENT = 'comment',
}

/** Top 榜单的排序依据（`GET /stats/top?metric=`） */
export enum TopMetric {
  /** 按 `drama.play_count` */
  PLAY = 'play',
  /** 按 `drama.favorite_count` */
  FAVORITE = 'favorite',
  /** 按剧维度汇总的金币解锁收入（**分**） */
  REVENUE = 'revenue',
}

/** 重算范围（`POST /stats/rebuild-counts`） */
export enum RebuildScope {
  ALL = 'all',
  DRAMA = 'drama',
  EPISODE = 'episode',
  COMMENT = 'comment',
}

export const TREND_DAYS_DEFAULT = 30;
export const TREND_DAYS_MAX = 90;
export const TOP_LIMIT_DEFAULT = 10;
export const TOP_LIMIT_MAX = 50;

/** 夹到 [min, max]；非数字回落 fallback（与 `PageQueryDto` 同款：夹取而不是报错） */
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

/** `PUT /configs/:key` */
export class UpdateConfigDto {
  /**
   * 新取值。
   *
   * 形态交给 Service 按 `CONFIG_SCHEMA` 判（返回 `21501` + 具体原因），
   * 所以这里只保证「传了」：
   *
   * | 配置项类型 | 接受的形态 |
   * |---|---|
   * | `int` | `8` / `'8'` / `' 8 '` |
   * | `bool` | `true` / `false` / `'true'` / `'false'` |
   *
   * ⚠️ **布尔项必须接受真正的 `true`**。前端复选框提交的就是布尔值，
   * 若只认字符串，运营会看到「取值必须是 true 或 false」——
   * 明明传的就是 `true`。Service 侧先归一化再校验。
   *
   * ⚠️ 不能写成 `@IsString() @IsNumber() @IsBoolean()`：class-validator
   * 对多个类型装饰器是 **AND** 语义，三者同时成立不可能，所有请求都会 400。
   */
  @IsDefined({ message: 'value 不能为空' })
  value!: string | number | boolean;
}

/** `GET /logs` */
export class ListOperationLogsDto extends PageQueryDto {
  /** 操作人（后台账号 id，精确） */
  @IsOptional()
  @Transform(
    ({ value }) => clampInt(value, 1, Number.MAX_SAFE_INTEGER, 0) || undefined,
  )
  @IsInt()
  adminUserId?: number;

  /** 动作码，精确匹配（`UPDATE_CONFIG` / `DRAMA_OFFLINE` …） */
  @IsOptional()
  @BlankToUndefined()
  @IsString()
  @MaxLength(64)
  action?: string;

  /** 目标类型，精确匹配（`drama` / `episode` / `user` / `sys_config` …） */
  @IsOptional()
  @BlankToUndefined()
  @IsString()
  @MaxLength(32)
  targetType?: string;

  /** 目标 id，精确匹配 */
  @IsOptional()
  @Transform(
    ({ value }) => clampInt(value, 1, Number.MAX_SAFE_INTEGER, 0) || undefined,
  )
  @IsInt()
  targetId?: number;

  /** 按 `created_at` 区间（**不含**时分秒时表示「含当天」） */
  @IsOptional()
  @ToOptionalDate()
  @IsDate()
  startDate?: Date;

  @IsOptional()
  @ToOptionalDate()
  @IsDate()
  endDate?: Date;
}

/** `GET /stats/trend` */
export class StatsTrendDto {
  /**
   * ⚠️ **声明成可选**：前端清空筛选时发的是 `?metric=`（空串），
   * `BlankToUndefined` 会把它压成 `undefined`，而 property initializer
   * 在 `plainToInstance` 里会被这个 `undefined` **覆盖掉**。
   * 所以默认值在 Service 取（`query.metric ?? TrendMetric.PLAY`），
   * 不能指望 DTO 的初始值 —— 类型上也不该声称它一定存在。
   */
  @IsOptional()
  @BlankToUndefined()
  @IsEnum(TrendMetric)
  metric?: TrendMetric;

  /**
   * 天数（含今天）。默认 30、上限 90。
   *
   * ⚠️ 与分页一致：**夹取而不是报错** —— 前端传 `days=365` 按 90 处理，
   * 免得一个笔误让整张图打不开。
   */
  @IsOptional()
  @Transform(({ value }) =>
    clampInt(value, 1, TREND_DAYS_MAX, TREND_DAYS_DEFAULT),
  )
  @IsInt()
  days?: number;
}

/** `GET /stats/top` */
export class StatsTopDto {
  @IsOptional()
  @BlankToUndefined()
  @IsEnum(TopMetric)
  metric?: TopMetric;

  /** 榜单条数。默认 10、上限 50（同样是夹取） */
  @IsOptional()
  @Transform(({ value }) =>
    clampInt(value, 1, TOP_LIMIT_MAX, TOP_LIMIT_DEFAULT),
  )
  @IsInt()
  limit?: number;
}

/** `POST /stats/rebuild-counts` */
export class RebuildCountsDto {
  /** 不传 / 空串 = `all`（默认值同样在 Service 取，理由见 `StatsTrendDto.metric`） */
  @IsOptional()
  @BlankToUndefined()
  @IsEnum(RebuildScope)
  scope?: RebuildScope;
}
