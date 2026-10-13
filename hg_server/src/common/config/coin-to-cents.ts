/**
 * 金币 → 分（`coin_per_yuan` 的换算）。
 *
 * ⚠️ **本函数是唯一实现**，`b09-creator-income`（创作者收入）与
 * `b08-system`（收入榜）共用。原先是 `b09` 服务文件里的私有函数，
 * `b08` 也要同一口径时按 `s00-common` 第七节的约定上提到 `common/` ——
 * 抄第二份必然漂移（同样的理由见 `query-transforms.ts` 的抬头）。
 *
 * ⚠️ **先合计再折算一次**（不是逐条 floor 后累加）—— 逐条折算会把
 * 每条的小数部分各扔掉一次，1000 条解锁能丢掉几十金币对应的钱，
 * 而两个页面的数字还会互相对不上（概览按合计、明细按逐条）。
 *
 * ⚠️ 只有**向下取整**：单位是分，宁可少算一分也不虚报。
 */

/** `coin_per_yuan` 取不到时的兜底（与 `config-schema.ts` 的默认值一致） */
export const DEFAULT_COIN_PER_YUAN = 10;

/** 金币 → 分。**纯函数，单测直接打它。** */
export function coinToCents(coins: number, coinPerYuan: number): number {
  if (!Number.isFinite(coins) || coins <= 0) return 0;
  const rate =
    Number.isFinite(coinPerYuan) && coinPerYuan >= 1
      ? coinPerYuan
      : DEFAULT_COIN_PER_YUAN;
  return Math.floor((coins * 100) / rate);
}
