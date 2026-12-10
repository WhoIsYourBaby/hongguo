/// 播放/历史页共用的展示格式化。
///
/// ⚠️ 全部是**纯函数**（可单测、无副作用）。时长用 `mm:ss`，金额一律**分 → 元**。
///
/// ⚠️ **计数格式化全仓有五份，各自对齐自己的 OD 稿，是有意为之、不要合并**：
/// 本文件的 `formatCount`、`theater_view.formatPlayCount`、`ranking_view._formatCount`、
/// `search_view._formatPlays`、`drama_detail_view._formatCount`。
/// 合并必然让至少两页违背自己的稿子（视觉稿是视觉的事实来源）。
library;

import '../../core/format/money.dart' as money;

/// 毫秒 → `mm:ss`（超过 1 小时给 `h:mm:ss`）。
String formatClock(int milliseconds) {
  if (milliseconds <= 0) return '00:00';
  final total = (milliseconds / 1000).floor();
  final hours = total ~/ 3600;
  final minutes = (total % 3600) ~/ 60;
  final seconds = total % 60;
  final mm = minutes < 10 ? '0$minutes' : '$minutes';
  final ss = seconds < 10 ? '0$seconds' : '$seconds';
  if (hours > 0) return '$hours:$mm:$ss';
  return '$mm:$ss';
}

/// 计数折「万」——**本模块专用**。
///
/// ⚠️ 依据本页稿 `design/od/play_player.html:633` 的 `fmtCount`：**只有「万」、没有「亿」**
/// （1 亿会显示成 `10000万` —— 那是稿子的行为，不是 bug）。
/// **不要**与剧详情页的 `_formatCount` 合并：那份有「亿」分支，去尾零规则也不同。
/// （原注释写「与 B1 剧详情页的 `_formatPlayCount` 同口径」是错的 ——
/// 那个函数名早已不存在，且两页口径并不同。）
String formatCount(int count) {
  if (count < 0) return '0';
  if (count >= 10000) {
    final value = count / 10000;
    final text = value.toStringAsFixed(1);
    return '${text.endsWith('.0') ? text.substring(0, text.length - 2) : text}万';
  }
  return '$count';
}

/// 分 → `¥29.00`（**金额字段单位是分**，`play_paywall_sheet` 明确要求除以 100）。
///
/// ⚠️ 实现**下沉到 `core/format/money.dart`**（唯一实现），本函数只保留口吻注释。
String formatYuan(int cents) => money.formatYuan(cents);

/// 进度比 → `42%`（0–100 取整）。
String formatPercent(double ratio) {
  final clamped = ratio.clamp(0.0, 1.0);
  return '${(clamped * 100).round()}%';
}

/// 观看历史里那个进度条文案：`已看 42%` / `已看完`。
String formatProgressLabel({
  required int progressMs,
  required int durationMs,
  double finishedRatio = 0.9,
}) {
  if (durationMs <= 0) return '继续观看';
  final ratio = (progressMs / durationMs).clamp(0.0, 1.0);
  if (ratio > finishedRatio) return '已看完';
  if (ratio <= 0) return '尚未开始';
  return '已看 ${formatPercent(ratio)}';
}

/// 相对时间：`刚刚` / `N 分钟前` / `N 小时前` / `昨天` / `N 天前` / `yyyy-MM-dd`。
///
/// ⚠️ `updatedAt` 是 UTC，**必须先转本地**（`toLocal()`）再比。
/// 传 `now` 是为了可测（不在内部直接读时钟）。
String formatRelativeTime(DateTime? at, {DateTime? now}) {
  if (at == null) return '';
  final current = now ?? DateTime.now();
  final local = at.toLocal();
  final diff = current.difference(local);
  if (diff.isNegative || diff.inMinutes < 1) return '刚刚';
  if (diff.inMinutes < 60) return '${diff.inMinutes} 分钟前';
  if (diff.inHours < 24) return '${diff.inHours} 小时前';
  if (diff.inDays == 1) return '昨天';
  if (diff.inDays < 30) return '${diff.inDays} 天前';
  final y = local.year.toString().padLeft(4, '0');
  final m = local.month.toString().padLeft(2, '0');
  final d = local.day.toString().padLeft(2, '0');
  return '$y-$m-$d';
}

/// 播放倍速档位（产品口径 2026-10）——**顺序即倍速面板里的显示顺序**。
///
/// ⚠️ 倍速是**纯客户端能力**：服务端没有任何倍速接口，倍速不上报、不落库、
/// 不进观看记录（`docs/specs/play_player.yaml` 的 `speed_control`）。
const List<double> playbackSpeedOptions = <double>[0.75, 1.0, 1.25, 1.5, 2.0, 3.0];

/// 倍速标签：`0.75x` / `1.0x` / `1.25x` / `1.5x` / `2.0x` / `3.0x`。
///
/// 两位小数的档位保留两位（`0.75` / `1.25`），其余保留一位 —— 默认档的口径是
/// **`1.0x`**（不是 `1x`）：按钮与面板上「当前档」的文字必须逐字一致。
String formatPlaybackSpeed(double speed) {
  final twoDecimals = speed.toStringAsFixed(2);
  final label = twoDecimals.endsWith('0')
      ? speed.toStringAsFixed(1)
      : twoDecimals;
  return '${label}x';
}
