/**
 * 会员实付单价（金币）—— **与 hg_server `vipCoinPrice` 同公式**：
 * `floor(price * discount / 10)`，向下取整、无小数。
 *
 * ⚠️ **本函数只用于后台表单的即时预览**。真正的扣费价由服务端算
 *    （`common/access/can-play.ts`），前端展示的价格一律以接口下发为准 ——
 *    这里算错只影响运营看到的提示，不影响用户账单。
 */
export function memberPriceCoin(
  episodePriceCoin: number,
  vipDiscount: number
): number {
  if (vipDiscount >= 10) return episodePriceCoin;
  if (vipDiscount <= 0) return 0;
  return Math.floor((episodePriceCoin * vipDiscount) / 10);
}
