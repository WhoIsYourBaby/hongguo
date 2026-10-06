/// 交易/钱包页共用的**纯函数**格式化（可单测、无副作用）。
///
/// ⚠️ 两个单位别混：`amountCents` / `priceCents` 是**分**（`formatYuan`），
/// `coinAmount` / `balance` / `change` / `coinCost` 是**金币**（`formatCoin`）。
library;

import '../../core/network/models/trade_models.dart';

/// 分 → `¥100.00`（金额字段单位是分，展示必须除以 100）。
String formatYuan(int cents) {
  final sign = cents < 0 ? '-' : '';
  final abs = cents.abs();
  final yuan = abs ~/ 100;
  final fen = abs % 100;
  final fenText = fen < 10 ? '0$fen' : '$fen';
  return '$sign¥$yuan.$fenText';
}

/// 分 → `100.00`（不带符号，用于设计稿里 `¥` 与数字分开排版的场合）。
String formatYuanPlain(int cents) {
  final abs = cents.abs();
  final yuan = abs ~/ 100;
  final fen = abs % 100;
  return '$yuan.${fen < 10 ? '0$fen' : '$fen'}';
}

/// 金币（整数）→ 千分位：`1240` → `1,240`。
String formatCoin(int coins) {
  final negative = coins < 0;
  final text = coins.abs().toString();
  final buffer = StringBuffer();
  for (var i = 0; i < text.length; i++) {
    if (i > 0 && (text.length - i) % 3 == 0) buffer.write(',');
    buffer.write(text[i]);
  }
  return negative ? '-$buffer' : '$buffer';
}

/// 带符号的金币变动：`+100` / `-12`（**正负号必须与 `change` 一致，不取反**）。
String formatCoinSigned(int change) {
  final sign = change > 0 ? '+' : (change < 0 ? '-' : '');
  return '$sign${formatCoin(change.abs())}';
}

/// 本地时区 `yyyy-MM-dd HH:mm`（无 `intl` 依赖，手写补零）。
String formatDateTime(DateTime? time) {
  if (time == null) return '—';
  final local = time.toLocal();
  final y = local.year.toString().padLeft(4, '0');
  final mo = local.month.toString().padLeft(2, '0');
  final d = local.day.toString().padLeft(2, '0');
  final h = local.hour.toString().padLeft(2, '0');
  final mi = local.minute.toString().padLeft(2, '0');
  return '$y-$mo-$d $h:$mi';
}

/// 本地时区 `yyyy-MM-dd`。
String formatDate(DateTime? time) {
  if (time == null) return '—';
  final local = time.toLocal();
  final y = local.year.toString().padLeft(4, '0');
  final mo = local.month.toString().padLeft(2, '0');
  final d = local.day.toString().padLeft(2, '0');
  return '$y-$mo-$d';
}

/// 订单状态中文（未知 / null 不写成「未知」，用中性文案）。
String orderStatusLabel(OrderStatus? status) => switch (status) {
  OrderStatus.created => '待支付',
  OrderStatus.paid => '已支付',
  OrderStatus.cancelled => '已取消',
  null => '状态未知',
};

/// 订单类型中文。
String orderTypeLabel(OrderType? type) => switch (type) {
  OrderType.vip => '会员',
  OrderType.coin => '金币',
  null => '订单',
};

/// 金币流水类型中文（`REFUND` 保留但 MVP 不产生）。
String ledgerTypeLabel(CoinLedgerType? type) => switch (type) {
  CoinLedgerType.recharge => '充值',
  CoinLedgerType.unlock => '解锁剧集',
  CoinLedgerType.refund => '退款',
  CoinLedgerType.adminAdjust => '系统调整',
  null => '金币变动',
};

/// 支付渠道中文（服务端枚举目前只有模拟支付这一种取值）。
String payChannelLabel(PayChannel? channel) => switch (channel) {
  PayChannel.mock => '模拟支付',
  null => '—',
};

/// 枚举 → 线格式原文（用于「未知取值展示服务端原文」的兜底；模型里没有该字段时为 null）。
String? enumWireName(Object? value) {
  if (value == null) return null;
  final text = value.toString();
  final dot = text.lastIndexOf('.');
  return dot >= 0 ? text.substring(dot + 1) : text;
}
