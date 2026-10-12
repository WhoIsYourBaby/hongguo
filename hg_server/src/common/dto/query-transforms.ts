import { Transform } from 'class-transformer';

import type { Prisma } from '../../generated/prisma/client.js';

/**
 * 查询参数的公共变换器 + 日期区间工具（**单一事实来源**）。
 *
 * 抽取来源是 `admin/trade` 的 `dto/trade.dto.ts` 与 `admin-trade-order.service.ts`
 * 里的同名私有实现 —— `b09-income` 需要**逐字相同**的行为
 * （空串当未选、`endDate` 含当天），抄第二份必然漂移，所以上提到 `common`。
 * `b06` 已改为直接引用本文件（行为未变，由它的 `.spec.ts` 继续守着）。
 *
 * 只放**跨模块共用的纯逻辑**，不放任何业务口径 ——
 * 「哪些收入算数、按什么时间字段聚合」属于各模块自己的文档。
 */

/** 一天毫秒数 */
const DAY_MS = 86_400_000;

/**
 * 空串 / 纯空白 → `undefined`。
 *
 * 后台表格没选筛选时前端往往就发空串（`?status=&page=1`）。若让
 * `@IsEnum()` / `@IsString()` 拦成 `10001`，运营会看到「参数不合法」
 * 而实际什么都没填 —— 所以**空值必须当作「未选择」**。
 */
export const BlankToUndefined = (): PropertyDecorator =>
  Transform(({ value }: { value: unknown }) => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  });

/**
 * 日期端点：字符串 → `Date`，空串 → `undefined`，
 * **非法值原样返回**交给 `@IsDate()`（这样报错信息里能带上字段名 ——
 * `validationExceptionFactory` 会把字段树拍平）。
 */
export const ToOptionalDate = (): PropertyDecorator =>
  Transform(({ value }: { value: unknown }) => {
    if (value === undefined || value === null) return undefined;
    if (value instanceof Date) return value;
    if (typeof value === 'string' && value.trim() === '') return undefined;
    const parsed = new Date(String(value));
    return Number.isNaN(parsed.getTime()) ? value : parsed;
  });

/**
 * `startDate` / `endDate` → Prisma 区间。
 *
 * ## ⚠️ `endDate` 传「日期」时按**含当天**处理
 *
 * 后台日期选择器给的是 `2026-09-30`（= `2026-09-30T00:00:00.000Z`）。
 * 直接当上界会**把当天 00:00 之后产生的记录全部漏掉** —— 对账时会出现
 * 「明明有 20 单，筛选出 0 单」这种极难自查的问题。
 * 所以落在 UTC 零点的 `endDate` 自动补到当天 `23:59:59.999Z`。
 *
 * 时间语义沿用 Prisma 的 **UTC 读写**口径（库里的 `DATETIME` 是 UTC 墙上时间，
 * 见 `c07-trade` 里 `UTC_TIMESTAMP()` 那段实测记录）。
 */
export function dateRange(
  start?: Date,
  end?: Date,
): Prisma.DateTimeFilter | undefined {
  if (!start && !end) return undefined;
  const filter: Prisma.DateTimeFilter = {};
  if (start) filter.gte = start;
  if (end) {
    const atMidnightUtc =
      end.getUTCHours() === 0 &&
      end.getUTCMinutes() === 0 &&
      end.getUTCSeconds() === 0 &&
      end.getUTCMilliseconds() === 0;
    filter.lte = atMidnightUtc ? new Date(end.getTime() + DAY_MS - 1) : end;
  }
  return filter;
}
