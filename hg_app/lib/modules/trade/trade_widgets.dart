import 'package:flutter/material.dart';

import '../../core/theme/yemei_colors.dart';
import '../../core/theme/yemei_radius.dart';
import '../../core/theme/yemei_spacing.dart';
import '../../core/theme/yemei_typography.dart';

/// B3 交易模块共用的夜魅小部件（顶栏 / 卡片 / 状态块 / 骨架 / 提示条 / 按钮样式）。
///
/// 刻意放在模块内（`lib/modules/trade/**`）而不是 `core/widgets` —— `core` 是单写者资源。
/// 四页共用同一套形态，避免每页各写一遍同一段夜魅样式。

/// 顶栏：44×44 返回位 + 居中衬线标题（稿子 kit 的 `.appbar`）。
class TradeAppBar extends StatelessWidget implements PreferredSizeWidget {
  const TradeAppBar({super.key, required this.title, this.onBack});

  final String title;
  final VoidCallback? onBack;

  @override
  Size get preferredSize => const Size.fromHeight(58);

  @override
  Widget build(BuildContext context) {
    return AppBar(
      backgroundColor: YemeiColors.ink,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      centerTitle: true,
      leadingWidth: 44,
      leading: onBack == null
          ? null
          : Center(
              child: IconButton(
                onPressed: onBack,
                iconSize: 24,
                color: YemeiColors.silver,
                tooltip: '返回',
                icon: const Icon(Icons.chevron_left),
              ),
            ),
      title: Text(
        title,
        style: const TextStyle(
          fontFamily: YemeiTypography.displayFamily,
          fontFamilyFallback: YemeiTypography.displayFallback,
          fontSize: 20,
          height: 1.2,
          letterSpacing: 20 * 0.08,
          fontWeight: FontWeight.w400,
          color: YemeiColors.text,
        ),
      ),
    );
  }
}

/// 面/卡片容器（稿子 `.card`：`--surface` 底 + 1px `--line` + 16 圆角 + 16 内边距）。
class TradeCard extends StatelessWidget {
  const TradeCard({
    super.key,
    required this.child,
    this.padding,
    this.color,
    this.borderColor,
  });

  final Widget child;
  final EdgeInsetsGeometry? padding;
  final Color? color;
  final Color? borderColor;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: padding ?? const EdgeInsets.all(YemeiSpacing.md),
      decoration: BoxDecoration(
        color: color ?? YemeiColors.surface,
        borderRadius: YemeiRadius.all(YemeiRadius.large),
        border: Border.all(color: borderColor ?? YemeiColors.line),
      ),
      child: child,
    );
  }
}

/// 区块小标题（稿子 `.card-title` / `.block-title`：silver + 字距）。
class TradeSectionTitle extends StatelessWidget {
  const TradeSectionTitle(this.text, {super.key, this.trailing});

  final String text;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        Text(
          text,
          style: const TextStyle(
            color: YemeiColors.silver,
            fontSize: 15,
            letterSpacing: 15 * 0.08,
          ),
        ),
        const Spacer(),
        ?trailing,
      ],
    );
  }
}

/// 状态块（稿子 `.state`：图标 + 标题 + 说明 + 动作）。
///
/// 四页的 `guest` / `empty` / `error` / `not_found` 态共用它 —— 规格对这几态的要求
/// 都是「一段说明 + 一两个出口」，没必要各页各写一遍。
class TradeStateView extends StatelessWidget {
  const TradeStateView({
    super.key,
    required this.icon,
    required this.title,
    required this.description,
    this.primaryLabel,
    this.onPrimary,
    this.secondaryLabel,
    this.onSecondary,
  });

  final IconData icon;
  final String title;
  final String description;
  final String? primaryLabel;
  final VoidCallback? onPrimary;
  final String? secondaryLabel;
  final VoidCallback? onSecondary;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(
        horizontal: YemeiSpacing.xl,
        vertical: YemeiSpacing.xxl,
      ),
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Icon(icon, size: 34, color: YemeiColors.muted),
          const SizedBox(height: YemeiSpacing.compact),
          Text(
            title,
            textAlign: TextAlign.center,
            style: const TextStyle(
              color: YemeiColors.text,
              fontSize: 17,
              letterSpacing: 17 * 0.04,
            ),
          ),
          const SizedBox(height: YemeiSpacing.compact),
          Text(
            description,
            textAlign: TextAlign.center,
            style: const TextStyle(
              color: YemeiColors.muted,
              fontSize: 13,
              height: 1.65,
            ),
          ),
          if (primaryLabel != null) ...[
            const SizedBox(height: YemeiSpacing.lg),
            SizedBox(
              width: double.infinity,
              child: FilledButton(
                onPressed: onPrimary,
                style: tradePrimaryButtonStyle,
                child: Text(primaryLabel!),
              ),
            ),
          ],
          if (secondaryLabel != null) ...[
            const SizedBox(height: YemeiSpacing.snug),
            TextButton(
              onPressed: onSecondary,
              style: tradeGhostButtonStyle,
              child: Text(secondaryLabel!),
            ),
          ],
        ],
      ),
    );
  }
}

/// 提示条（稿子 `.notice`：`--raised` 底 + 左侧酒红点 + 正文）。
class TradeNotice extends StatelessWidget {
  const TradeNotice({
    super.key,
    required this.message,
    this.footnote,
    this.actionLabel,
    this.onAction,
  });

  final String message;
  final String? footnote;
  final String? actionLabel;
  final VoidCallback? onAction;

  @override
  Widget build(BuildContext context) {
    return TradeCard(
      color: YemeiColors.raised,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(
                width: 7,
                height: 7,
                margin: const EdgeInsets.only(top: YemeiSpacing.snug),
                decoration: const BoxDecoration(
                  color: YemeiColors.accentHover,
                  shape: BoxShape.circle,
                ),
              ),
              const SizedBox(width: YemeiSpacing.xs),
              Expanded(
                child: Text(
                  message,
                  style: const TextStyle(
                    color: YemeiColors.text,
                    fontSize: 13.5,
                    height: 1.6,
                  ),
                ),
              ),
            ],
          ),
          if (footnote != null) ...[
            const SizedBox(height: YemeiSpacing.snug),
            Text(
              footnote!,
              style: const TextStyle(
                color: YemeiColors.muted,
                fontSize: 11.5,
                height: 1.6,
              ),
            ),
          ],
          if (actionLabel != null) ...[
            const SizedBox(height: YemeiSpacing.xs),
            Align(
              alignment: Alignment.centerRight,
              child: TextButton(
                onPressed: onAction,
                child: Text(actionLabel!),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

/// 骨架块（静态，**不带 shimmer 扫光**）。
///
/// ⚠️ 理由同 B1：动画会让 `pumpAndSettle()` 在测试里永不收敛（骨架一直转 = 一直调度帧），
/// 而这些页面都可能被 pump 进整壳测试。结构与尺寸照稿，只少扫光。
class TradeSkeletonBox extends StatelessWidget {
  const TradeSkeletonBox({
    super.key,
    this.width = double.infinity,
    this.height = 12,
    this.radius = YemeiRadius.badge,
  });

  final double width;
  final double height;
  final double radius;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: width,
      height: height,
      decoration: BoxDecoration(
        color: YemeiColors.quiet,
        borderRadius: YemeiRadius.all(radius),
      ),
    );
  }
}

/// 首屏骨架（卡片 + 若干行）。
class TradeSkeletonPage extends StatelessWidget {
  const TradeSkeletonPage({super.key, this.rows = 3});

  final int rows;

  @override
  Widget build(BuildContext context) {
    return ListView(
      key: const Key('trade-skeleton'),
      padding: const EdgeInsets.all(YemeiSpacing.md),
      children: [
        const TradeSkeletonBox(height: 96, radius: YemeiRadius.large),
        const SizedBox(height: YemeiSpacing.md),
        for (var i = 0; i < rows; i++) ...[
          const TradeSkeletonBox(height: 64, radius: YemeiRadius.large),
          const SizedBox(height: YemeiSpacing.xs),
        ],
      ],
    );
  }
}

/// 主按钮（稿子 `.btn .btn-primary`：min-height 44、12 圆角、14px）。
final ButtonStyle tradePrimaryButtonStyle = FilledButton.styleFrom(
  backgroundColor: YemeiColors.accent,
  foregroundColor: YemeiColors.text,
  disabledBackgroundColor: YemeiColors.accentSoft,
  disabledForegroundColor: YemeiColors.muted,
  minimumSize: const Size.fromHeight(44),
  shape: const RoundedRectangleBorder(borderRadius: YemeiRadius.card),
  textStyle: const TextStyle(fontSize: 14, fontWeight: FontWeight.w500),
);

/// 次级按钮（稿子 `.btn`：1px `--line` 描边、透明底）。
final ButtonStyle tradeOutlineButtonStyle = OutlinedButton.styleFrom(
  foregroundColor: YemeiColors.text,
  side: const BorderSide(color: YemeiColors.line),
  minimumSize: const Size.fromHeight(44),
  shape: const RoundedRectangleBorder(borderRadius: YemeiRadius.card),
  textStyle: const TextStyle(fontSize: 14),
);

/// 幽灵按钮（稿子 `.btn-ghost`）。
final ButtonStyle tradeGhostButtonStyle = TextButton.styleFrom(
  foregroundColor: YemeiColors.silver,
  minimumSize: const Size(0, 44),
  textStyle: const TextStyle(fontSize: 13),
);

/// 底部固定操作条（稿子 `.pay-bar`：`--surface` 底 + 上 1px `--line` + 安全区）。
class TradePayBar extends StatelessWidget {
  const TradePayBar({
    super.key,
    required this.label,
    required this.amount,
    required this.note,
    required this.onPay,
    this.busy = false,
    this.enabled = true,
  });

  /// 按钮文案（如「立即支付」/「支付」）。
  final String label;

  /// 应付金额（已格式化，如 `¥100.00`）。
  final String amount;

  /// 按钮下方/左侧的说明（如「模拟支付，不产生真实扣款」）。
  final String note;

  final VoidCallback onPay;
  final bool busy;
  final bool enabled;

  @override
  Widget build(BuildContext context) {
    final bottomInset = MediaQuery.paddingOf(context).bottom;
    return Container(
      padding: EdgeInsets.fromLTRB(
        YemeiSpacing.md,
        YemeiSpacing.roomy,
        YemeiSpacing.md,
        YemeiSpacing.compact + bottomInset,
      ),
      decoration: BoxDecoration(
        color: YemeiColors.surface.withValues(alpha: 0.96),
        border: const Border(top: BorderSide(color: YemeiColors.line)),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            children: [
              const Text(
                '应付金额',
                style: TextStyle(color: YemeiColors.muted, fontSize: 13),
              ),
              const Spacer(),
              Text(
                amount,
                style: YemeiTypography.monoOf(fontSize: 18),
              ),
            ],
          ),
          const SizedBox(height: YemeiSpacing.roomy),
          SizedBox(
            width: double.infinity,
            child: FilledButton(
              key: const Key('trade-pay-btn'),
              onPressed: (busy || !enabled) ? null : onPay,
              style: tradePrimaryButtonStyle,
              child: busy
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(
                        strokeWidth: 2,
                        color: YemeiColors.text,
                        backgroundColor: YemeiColors.quiet,
                      ),
                    )
                  : Text(label),
            ),
          ),
          const SizedBox(height: YemeiSpacing.snug),
          Text(
            note,
            textAlign: TextAlign.center,
            style: const TextStyle(
              color: YemeiColors.muted,
              fontSize: 11.5,
              height: 1.5,
            ),
          ),
        ],
      ),
    );
  }
}
