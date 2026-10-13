/**
 * 看板的**时区与日期桶**工具（`docs/b08-system.md` 5.6 / 5.7）。
 *
 * ## 为什么把 +08:00 写死，而不是用「服务器本地时区」
 *
 * 契约要求「今日」按 **Asia/Shanghai** 切分。若依赖进程 TZ
 * （`new Date().getHours()` / `toLocaleDateString('zh-CN')` 这类写法），
 * 部署环境一旦忘了设 `TZ=Asia/Shanghai`，**「今日新增」在早上 8 点前会整体
 * 算到前一天** —— 而且没有任何报错，运营看到的数字就是这么错着。
 * 这里把偏移量写死，结果与进程 TZ 无关，也能被单测钉死。
 *
 * ⚠️ 上海自 1991 年起不再使用夏令时，固定 `+08:00` 是安全的。
 * 若将来接入非中国区业务，这里必须改成真正的时区库（`dayjs` 已装）。
 *
 * ## 两个方向的时间语义，别混
 *
 * | 用途 | 表示 |
 * |---|---|
 * | 传给 Prisma / 原生 SQL 的**区间端点** | 本文件算出的 **UTC 瞬间**（`Date`） |
 * | 原生 SQL 里**按上海日切分** | `DATE_ADD(col, INTERVAL 8 HOUR)` 后再 `DATE()` |
 * | 响应里的**日期字符串** | `YYYY-MM-DD`（上海日历日） |
 *
 * 库里 `datetime` 存的是 **UTC 墙上时间**（Prisma 的读写口径，
 * 见 `c07-trade` 里 `UTC_TIMESTAMP()` 那段实测记录），所以上面三条是自洽的：
 * 端点用 UTC 瞬间比较，分桶时把列先平移回上海墙上时间再取日期。
 *
 * ⚠️ 时间戳**传输格式**仍是 ISO 8601 UTC（`s00-common` 8.1）——
 * 本文件只管**聚合口径**，不改传输格式。
 */

/** 上海相对 UTC 的固定偏移 */
export const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

/** 与 SQL 侧 `INTERVAL 8 HOUR` 保持一致的「平移回上海墙上时间」的写法说明 */
export const SHANGHAI_SQL_SHIFT_NOTE =
  'DATE_ADD(col, INTERVAL 8 HOUR)（与 SHANGHAI_OFFSET_MS 同源，改一处必须改两处）';

const DAY_MS = 24 * 60 * 60 * 1000;

const DAY_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** 某个瞬间落在**上海日历**的哪一天 → `YYYY-MM-DD` */
export function shanghaiDayKey(at: Date): string {
  return new Date(at.getTime() + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10);
}

/** 上海日历日的**左端点**（UTC 瞬间）。`2026-10-13 00:00 +08` → `2026-10-12T16:00Z` */
export function shanghaiDayStart(at: Date): Date {
  return shanghaiDayStartOfKey(shanghaiDayKey(at));
}

/** 指定上海日历日的左端点（UTC 瞬间） */
export function shanghaiDayStartOfKey(key: string): Date {
  if (!DAY_KEY_PATTERN.test(key)) {
    throw new Error(`非法日期键：${key}（要求 YYYY-MM-DD）`);
  }
  return new Date(Date.parse(`${key}T00:00:00.000Z`) - SHANGHAI_OFFSET_MS);
}

/** 日期键 + N 天（跨月 / 跨年由 `Date` 自己处理） */
export function addDays(at: Date, days: number): Date {
  return new Date(at.getTime() + days * DAY_MS);
}

/** 一个日期键的下一天（用于 `[start, end)` 的右端点） */
export function nextDayKey(key: string): string {
  return shanghaiDayKey(addDays(shanghaiDayStartOfKey(key), 1));
}

/**
 * `days` 天的窗口（含今天）：
 * `[start, end)` 是给 Prisma 用的 UTC 半开区间，`keys` 是按时间升序的日期键。
 *
 * ⚠️ 右端点是**开区间**（明天 00:00）而不是今天 23:59:59.999 ——
 * 后者会漏掉 23:59:59.9995 这类毫秒尾巴（`datetime(3)` 存不下，
 * 但一旦列精度提高就成了漏数据）。半开区间是唯一没有这个缝的写法。
 */
export function shanghaiDayWindow(
  days: number,
  now: Date = new Date(),
): { start: Date; end: Date; keys: string[] } {
  const todayStart = shanghaiDayStart(now);
  const end = addDays(todayStart, 1);
  const start = addDays(todayStart, 1 - days);
  const keys: string[] = [];
  for (let i = 0; i < days; i += 1) {
    keys.push(shanghaiDayKey(addDays(start, i)));
  }
  return { start, end, keys };
}

/**
 * 把原生 SQL 返回的「日期」列规范成 `YYYY-MM-DD`。
 *
 * 虽然 SQL 侧统一用 `DATE_FORMAT(..., '%Y-%m-%d')` 保证拿到字符串，
 * 但驱动 / 版本变化时 `DATE()` 可能回一个 `Date`（UTC 零点）——
 * 直接 `String()` 会得到 `Mon Sep 14 2026 ...` 这种不可用的键，
 * 而**分桶补零**靠的是键相等，键一旦不一致就会「所有天都是 0」。
 */
export function toDayKey(value: unknown): string | null {
  if (typeof value === 'string') {
    const key = value.slice(0, 10);
    return DAY_KEY_PATTERN.test(key) ? key : null;
  }
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return null;
}
