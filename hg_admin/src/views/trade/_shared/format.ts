/**
 * 交易模块的展示层格式化。纯函数。
 *
 * ⚠️ **只做「分 → 元」这一件事**，不要往这里塞业务口径
 * （统计口径属于服务端，见 `b06-trade` §5.4）。
 */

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
 * `null` / `undefined` → `—`（`s00-common` §8.1：空值要给可读占位，不是空白）。
 */
export function fmtYuan(cents: number | null | undefined): string {
  if (cents == null) return "—";
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}¥${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}
