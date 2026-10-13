import { Transform, Type } from 'class-transformer';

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
 * 查询参数上的布尔值解析：`'true'` / `'1'` → `true`、`'false'` / `'0'` → `false`、
 * 空串 → `undefined`（= 未选择）、**其它一律原样返回**交给 `@IsBoolean()` 报字段级错误。
 *
 * 抽成纯函数是为了能被直接断言 —— 装饰器那一半的行为依赖编译期元数据，
 * 在本仓库的 vitest（esbuild）下**复现不出来**，见 `OptionalBooleanQuery`。
 */
export function parseOptionalBoolean(value: unknown): unknown {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    if (v === '') return undefined;
    if (v === 'true' || v === '1') return true;
    if (v === 'false' || v === '0') return false;
  }
  return value;
}

/**
 * 查询参数上的可选布尔值。
 *
 * ## ⚠️⚠️ 为什么不能只写 `@IsOptional() @IsBoolean()`（这是一个 fail-open 事故）
 *
 * 全局 `ValidationPipe` 开了 `enableImplicitConversion`，而
 * `tsconfig.json` 的 `emitDecoratorMetadata: true` 让每个被装饰的属性
 * 都带上 `design:type` 元数据。class-transformer 的隐式转换分支是：
 *
 * ```js
 * else if (targetType === Boolean && !isMap) return Boolean(value);   // ← 就是这里
 * ```
 *
 * 它不是「解析布尔」，而是 **JS 的 `Boolean()`**，于是字符串 `'false'`
 * 是**非空字符串** → `Boolean('false') === true`。实测（tsc 编译后运行，
 * 即生产路径）：
 *
 * | 传入 | `@IsBoolean()` 得到 | 后果 |
 * |---|---|---|
 * | `?isVip=false` | `true` | **筛选条件整个反过来** |
 * | `?isVip=0` | `true` | 同上 |
 * | `?isVip=`（前端清空筛选的常态） | `false` | 悄悄筛成「非会员」 |
 * | `?isVip=abc` | `true` | 垃圾输入静默变成「会员」 |
 *
 * 而且 **`@Transform` 救不了**：隐式转换发生在自定义 transform **之前**
 * （实测 `[transform saw] true boolean`），transform 拿到的已经是坏值，
 * `@IsBoolean()` 也拦不住 —— `true` 是合法布尔。
 *
 * ## 修法：先让 class-transformer「看不见」Boolean 类型
 *
 * `@Type(() => String)` 显式指定类型后，隐式转换分支不再执行
 * （它是 `else if`，只在没有显式类型时才走），原始字符串才活着到达 transform。
 *
 * ## ⚠️ 为什么两个装饰器要**绑在一个函数里**
 *
 * 只写 `@Transform(...)` 而漏掉 `@Type(() => String)`，编译、typecheck、
 * 以及**本项目全部 vitest 用例**都会通过 —— 因为 vitest 走 esbuild，
 * **不产出 `design:type` 元数据**，隐式转换根本不触发（实测：值原样是字符串）。
 * 也就是说这个 bug **只在生产/`nest build` 路径上出现**，本地测试全绿。
 *
 * 绑在一起之后，调用方没有「只加一半」的机会。DTO 侧只需再补一个
 * `@IsBoolean()` 负责拒绝非法值。
 *
 * > 验证方式（本仓库的单测复现不了，只能这样验）：
 * > `npx tsc <probe>.ts --emitDecoratorMetadata --experimentalDecorators
 * > --target ES2023 --module commonjs` 之后 `node` 跑编译产物。
 */
export function OptionalBooleanQuery(): PropertyDecorator {
  return (target: object, propertyKey: string | symbol): void => {
    // ⚠️ 顺序无所谓，但**两个都必须有** —— 原因见上面的长注释
    Type(() => String)(target, propertyKey);
    Transform(({ value }: { value: unknown }) => parseOptionalBoolean(value))(
      target,
      propertyKey,
    );
  };
}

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
