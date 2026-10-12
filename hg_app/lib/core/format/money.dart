/// 金额格式化的**唯一实现**（单位一律是**分**）。
///
/// 为什么放 `core/format/`：付费墙、播放页、交易/钱包页都要展示同一份服务端金额，
/// 以前各模块各写一份（`play_format` / `trade_format` / 付费墙组件），口径只能靠人肉对齐。
/// 共用件（UI 与格式化）一律**下沉到 core**，模块之间不互相 import。
///
/// 两个函数的差别只在「`¥` 与数字是否同一段文本」：
/// - [formatYuan] —— `¥100.00`（负数写成 `-¥1.00`），用于整段展示；
/// - [formatYuanPlain] —— `100.00`（**不带符号**），用于设计稿里 `¥` / 「元」单独排版的场合。
library;

/// 分 → `¥100.00`（负数 `-¥1.00`）。
String formatYuan(int cents) {
  final sign = cents < 0 ? '-' : '';
  return '$sign¥${formatYuanPlain(cents)}';
}

/// 分 → `100.00`（**不带 `¥`、不带符号**，固定两位小数）。
///
/// 取绝对值是刻意的：调用方要么另配符号，要么展示的本来就是「差价 / 余额」这类非负数。
String formatYuanPlain(int cents) {
  final abs = cents.abs();
  final yuan = abs ~/ 100;
  final fen = abs % 100;
  return '$yuan.${fen < 10 ? '0$fen' : '$fen'}';
}

/// **会员价文案的唯一实现** —— 详情页「单集解锁」、选集面板说明行、付费墙价格行共用。
///
/// ⚠️ `vipPriceCoin == 0` **不是**「花 0 金币买一集」，而是**该剧对会员免费**
///    （剧级折扣 `vipDiscount = 0`）—— 统一印「**会员免费**」（产品口径 2026-10）：
///    比「会员 0 金币」准确，也比长句短。
///    绝不允许印成「会员 0 金币 / 会员价 0 金币」：那读起来像要付 0 币，
///    与运营在后台配的「0 折」也对不上。
///
/// [prefix] 保留各处既有称谓（详情页与选集面板叫「会员」，付费墙叫「会员价」）；
/// 免费这一种情况两种称谓都收敛成同一句话。
String memberPriceText(int vipPriceCoin, {String prefix = '会员'}) {
  if (vipPriceCoin <= 0) return '会员免费';
  return '$prefix $vipPriceCoin 金币';
}
