/// 个人中心用到的**纯函数**格式化（可单测、无副作用）。
///
/// ⚠️ 刻意**不** import `trade/trade_format.dart`：那里是交易/钱包页的格式化，
/// 跨模块 import 会把两个批次的 UI 绑在一起（同 `play_paywall_panel.dart` 里的取舍）。
/// 这里只有两个函数，实现口径与 trade 保持一致（千分位 / `yyyy-MM-dd`）。
library;

/// 金币（整数）→ 千分位：`1240` → `1,240`。
///
/// 金币是**服务端派生值**（`profile.coinBalance`），本函数只负责显示，不做任何换算。
String formatProfileCoin(int coins) {
  final negative = coins < 0;
  final text = coins.abs().toString();
  final buffer = StringBuffer();
  for (var i = 0; i < text.length; i++) {
    if (i > 0 && (text.length - i) % 3 == 0) buffer.write(',');
    buffer.write(text[i]);
  }
  return negative ? '-$buffer' : '$buffer';
}

/// 本地时区 `yyyy-MM-dd`（无 `intl` 依赖，手写补零）。
///
/// `vipExpireAt` 是 UTC ISO 串 → 展示前必须 `toLocal()`（规格 `states.success`：
/// 「vipExpireAt 转换为本地时区展示到期日」）。
String formatProfileDate(DateTime? time) {
  if (time == null) return '—';
  final local = time.toLocal();
  final y = local.year.toString().padLeft(4, '0');
  final mo = local.month.toString().padLeft(2, '0');
  final d = local.day.toString().padLeft(2, '0');
  return '$y-$mo-$d';
}
