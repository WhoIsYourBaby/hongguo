/**
 * 展示层的格式化。都是纯函数。
 *
 * ⚠️ **服务端下发的时间是 ISO 字符串**（`2026-09-28T10:00:00.000Z`），
 * 不是 `Date` 对象 —— 类型上按 `string` 声明、展示时用这里的函数。
 */

/**
 * ISO 时间 → `YYYY-MM-DD HH:mm:ss`（本地时区）。
 *
 * ⚠️ 服务端下发的是 **UTC**，`new Date()` 之后浏览器会自动转本地时区 ——
 * 这是我们要的（运营看的是本地时间）。但**不要**用字符串切片糊弄，
 * 那样会把 UTC 直接当本地时间显示，东八区会差 8 小时。
 */
export function fmtTime(v: string | null | undefined): string {
  if (!v) return "—";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ` +
    `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
  );
}

/** 只到分钟。列表里空间紧张时用 */
export function fmtDate(v: string | null | undefined): string {
  if (!v) return "—";
  return fmtTime(v).slice(0, 10);
}

/**
 * 毫秒 → `mm:ss`。
 *
 * ⚠️ 剧集时长**可能为 0**（`s01-upload` 的 `complete` 之前），
 * 显示 `00:00` 而不是 `—` —— 因为 0 是「还没量出来」，不是「没有这个字段」。
 */
export function fmtDurationMs(ms: number | null | undefined): string {
  if (ms == null) return "—";
  const total = Math.floor(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/** 字节 → 可读体积。`EpisodeVo.videoSize` 是 number（BigInt 已序列化过） */
export function fmtBytes(bytes: number | null | undefined): string {
  if (bytes == null) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(1)} ${units[i]}`;
}

/**
 * 等待时长（小时，服务端已算好 `waitHours`）→ 可读文案。
 *
 * ⚠️ **不要在前端用 `submittedAt` 重算** —— 服务端算的是「进入 PENDING 的时刻」，
 * 前端拿 `createdAt` 之类去算会得出不同的数（而且它不是这个字段的含义）。
 */
export function fmtWaitHours(hours: number | null | undefined): string {
  if (hours == null) return "—";
  if (hours < 1) return `${Math.round(hours * 60)} 分钟`;
  if (hours < 24) return `${hours.toFixed(1)} 小时`;
  return `${(hours / 24).toFixed(1)} 天`;
}

/**
 * 整数「分」→ `¥12.34`。
 *
 * ## ⚠️ 用整除 + 取余，不用 `(cents / 100).toFixed(2)`
 *
 * `/100` 是浮点除法、`toFixed` 的取整又依赖二进制表示 —— 对「分」这种
 * 本来就精确的整数，走一趟浮点没有任何好处，只是把「结果是否精确」
 * 变成一个需要推理的问题。整数运算没有这个歧义。
 *
 * ⚠️ 服务端只给整数分（`b06` §5.6「金额一律用分」），前端**只做展示换算**，
 * 绝不拿它做浮点累加（那正是契约禁止服务端做的事，前端同样不该做）。
 *
 * ⚠️ 入参先 `Math.round` 到整数分。这不是为了宽容，而是**防串味**：
 * 上游若把「元」（`12.9`）当「分」传进来，不做这一步会渲染出
 * `¥0.12.9` 这种**畸形字符串**；取整后至少是 `¥0.13`，金额错得可见、可查。
 * 对契约内的整数输入，这两者完全等价。
 *
 * `null` / `undefined` → `—`（`s00-common` §8.1：空值要给可读占位，不是空白）。
 *
 * ⚠️ **2026-10-12 从 `views/trade/_shared/format.ts` 上提**：`b09` 的创作者收入页
 * 也要用它，而「一个模块抄一份金额格式化」必然漂移。
 * 那边保留同名再导出，`views/trade/**` 的四处 import 不用改。
 */
export function fmtYuan(cents: number | null | undefined): string {
  if (cents == null) return "—";
  const rounded = Math.round(cents);
  const sign = rounded < 0 ? "-" : "";
  const abs = Math.abs(rounded);
  return `${sign}¥${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}
