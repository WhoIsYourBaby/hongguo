import 'package:flutter/material.dart';
import 'package:get/get.dart';

import '../../../core/network/models/trade_models.dart';
import '../../../core/theme/yemei_colors.dart';
import '../../../core/theme/yemei_radius.dart';
import '../../../core/theme/yemei_spacing.dart';
import '../../../core/theme/yemei_typography.dart';
import '../trade_format.dart';
import '../trade_widgets.dart';
import 'coin_wallet_logic.dart';

/// 金币钱包 —— 对应 `specs/trade_coin_wallet.yaml`，视觉按
/// `design/od/trade_coin_wallet.html`，数据接真实 c07。
///
/// ## 契约硬线
/// 金币**永不过期、不可提现、不可转赠** → 本页**不出现任何提现 / 转账 / 赠与入口**。
/// 流水金额正负号与 `change` 一致（正数入账 / 负数出账），**不取反**；
/// `balanceAfter` 是逐笔核对的快照。
class CoinWalletView extends GetView<CoinWalletLogic> {
  const CoinWalletView({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: YemeiColors.ink,
      appBar: TradeAppBar(title: '金币钱包', onBack: Get.back),
      body: Obx(() {
        final state = controller.state;
        // Obx 闭包内直接读 Rx
        final loading = state.loading.value;
        final guest = state.guest.value;
        final error = state.error.value;
        final balance = state.balance.value;
        final totalRecharged = state.totalRecharged.value;
        final totalConsumed = state.totalConsumed.value;
        final ledger = state.ledger.toList();
        final hasMore = state.hasMore;
        final loadingMore = state.loadingMore.value;
        final loadMoreError = state.loadMoreError.value;

        if (loading) return const TradeSkeletonPage(rows: 3);
        if (guest) {
          return TradeStateView(
            key: const Key('wallet-guest'),
            icon: Icons.lock_outline,
            title: '登录后查看钱包',
            description: '未登录不会请求钱包接口。登录完成后回到本页。',
            primaryLabel: '去登录',
            onPrimary: controller.goLogin,
            secondaryLabel: '返回',
            onSecondary: Get.back,
          );
        }
        if (error != null && ledger.isEmpty) {
          return TradeStateView(
            key: const Key('wallet-error'),
            icon: Icons.error_outline,
            title: '钱包没能加载出来',
            description: error,
            primaryLabel: '重试',
            onPrimary: controller.retry,
          );
        }

        return RefreshIndicator(
          color: YemeiColors.accentHover,
          backgroundColor: YemeiColors.raised,
          onRefresh: controller.refreshList,
          child: NotificationListener<ScrollNotification>(
            onNotification: (notification) {
              final metrics = notification.metrics;
              if (metrics.axis != Axis.vertical) return false;
              if (metrics.pixels >= metrics.maxScrollExtent - 240) {
                controller.loadMore();
              }
              return false;
            },
            child: ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: const EdgeInsets.fromLTRB(
                YemeiSpacing.md,
                YemeiSpacing.compact,
                YemeiSpacing.md,
                YemeiSpacing.lg,
              ),
              children: [
                // ── balance_card ──
                TradeCard(
                  key: const Key('wallet-balance-card'),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text(
                        '当前金币余额',
                        style: TextStyle(
                          color: YemeiColors.muted,
                          fontSize: 13,
                        ),
                      ),
                      const SizedBox(height: YemeiSpacing.snug),
                      Text.rich(
                        TextSpan(
                          children: [
                            TextSpan(
                              text: balance == null
                                  ? '—'
                                  : formatCoin(balance),
                              style: YemeiTypography.monoOf(fontSize: 32),
                            ),
                            const TextSpan(
                              text: ' 金币',
                              style: TextStyle(
                                color: YemeiColors.muted,
                                fontSize: 13,
                              ),
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(height: YemeiSpacing.roomy),
                      Row(
                        children: [
                          _BalanceStat(
                            label: '累计充值',
                            value: totalRecharged == null
                                ? null
                                : formatCoin(totalRecharged),
                          ),
                          const SizedBox(width: YemeiSpacing.xl),
                          _BalanceStat(
                            label: '累计消耗',
                            value: totalConsumed == null
                                ? null
                                : formatCoin(totalConsumed),
                          ),
                        ],
                      ),
                      const SizedBox(height: YemeiSpacing.roomy),
                      const Text(
                        '金币永久有效，用于解锁付费剧集；每一笔变动都能在下方逐笔核对。不可提现、不可转赠。',
                        style: TextStyle(
                          color: YemeiColors.muted,
                          fontSize: 12,
                          height: 1.6,
                        ),
                      ),
                      const SizedBox(height: YemeiSpacing.compact),
                      SizedBox(
                        width: double.infinity,
                        child: FilledButton(
                          key: const Key('wallet-recharge-btn'),
                          onPressed: controller.openRecharge,
                          style: tradePrimaryButtonStyle,
                          child: const Text('充值金币'),
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: YemeiSpacing.cozy),
                // ── ledger_list ──
                TradeSectionTitle(
                  '金币流水',
                  trailing: Text(
                    ledger.isEmpty ? '' : '共 ${state.total.value} 笔',
                    style: const TextStyle(
                      color: YemeiColors.muted,
                      fontSize: 12,
                    ),
                  ),
                ),
                const SizedBox(height: YemeiSpacing.roomy),
                if (ledger.isEmpty)
                  TradeStateView(
                    key: const Key('wallet-empty-ledger'),
                    icon: Icons.receipt_long_outlined,
                    title: '还没有金币变动记录',
                    description: '充值或解锁剧集后，这里会逐笔列出。',
                    primaryLabel: '去充值',
                    onPrimary: controller.openRecharge,
                  )
                else
                  TradeCard(
                    padding: const EdgeInsets.symmetric(
                      horizontal: YemeiSpacing.md,
                    ),
                    child: Column(
                      children: [
                        for (var i = 0; i < ledger.length; i++) ...[
                          if (i > 0)
                            const Divider(
                              height: 1,
                              thickness: 1,
                              color: YemeiColors.line,
                            ),
                          _LedgerRow(item: ledger[i]),
                        ],
                      ],
                    ),
                  ),
                if (ledger.isNotEmpty) ...[
                  const SizedBox(height: YemeiSpacing.compact),
                  _LedgerFooter(
                    hasMore: hasMore,
                    loadingMore: loadingMore,
                    loadMoreError: loadMoreError,
                    onRetry: controller.loadMore,
                  ),
                ],
              ],
            ),
          ),
        );
      }),
    );
  }
}

class _BalanceStat extends StatelessWidget {
  const _BalanceStat({required this.label, required this.value});

  final String label;
  final String? value;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          label,
          style: const TextStyle(color: YemeiColors.muted, fontSize: 12),
        ),
        const SizedBox(height: YemeiSpacing.hair),
        Text(
          // 接口没给就显示「—」，**不用 0 冒充**
          value ?? '—',
          style: YemeiTypography.monoOf(fontSize: 14),
        ),
      ],
    );
  }
}

/// 单条流水（类型 / 时间 / 正负金额 / 该笔后余额 / 备注）。
class _LedgerRow extends StatelessWidget {
  const _LedgerRow({required this.item});

  final CoinLedgerItem item;

  @override
  Widget build(BuildContext context) {
    final income = item.change > 0;
    return Padding(
      key: Key('wallet-ledger-${item.id}'),
      padding: const EdgeInsets.symmetric(vertical: YemeiSpacing.compact),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            width: 38,
            height: 38,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: YemeiColors.quiet,
              borderRadius: YemeiRadius.all(YemeiRadius.thumbnail),
            ),
            child: Icon(
              income ? Icons.add_circle_outline : Icons.remove_circle_outline,
              size: 19,
              color: income ? YemeiColors.success : YemeiColors.silver,
            ),
          ),
          const SizedBox(width: YemeiSpacing.compact),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Text(
                      ledgerTypeLabel(item.type),
                      style: const TextStyle(
                        color: YemeiColors.text,
                        fontSize: 14.5,
                      ),
                    ),
                    const SizedBox(width: YemeiSpacing.snug),
                    Text(
                      income ? '入账' : '支出',
                      style: TextStyle(
                        color: income
                            ? YemeiColors.success
                            : YemeiColors.muted,
                        fontSize: 11,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: YemeiSpacing.hair),
                Text(
                  formatDateTime(item.createdAt),
                  style: YemeiTypography.monoOf(
                    fontSize: 11.5,
                    color: YemeiColors.muted,
                  ),
                ),
                if ((item.remark ?? '').isNotEmpty) ...[
                  const SizedBox(height: YemeiSpacing.hair),
                  Text(
                    item.remark!,
                    style: const TextStyle(
                      color: YemeiColors.muted,
                      fontSize: 11.5,
                      height: 1.5,
                    ),
                  ),
                ],
              ],
            ),
          ),
          const SizedBox(width: YemeiSpacing.snug),
          Column(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Text(
                // ⚠️ 正负号直接来自 change，不取反
                formatCoinSigned(item.change),
                style: YemeiTypography.monoOf(
                  fontSize: 15,
                  color: income ? YemeiColors.success : YemeiColors.text,
                ),
              ),
              const SizedBox(height: YemeiSpacing.hair),
              Text(
                '余额 ${formatCoin(item.balanceAfter)}',
                style: YemeiTypography.monoOf(
                  fontSize: 11,
                  color: YemeiColors.muted,
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _LedgerFooter extends StatelessWidget {
  const _LedgerFooter({
    required this.hasMore,
    required this.loadingMore,
    required this.loadMoreError,
    required this.onRetry,
  });

  final bool hasMore;
  final bool loadingMore;
  final String? loadMoreError;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    final Widget child;
    if (loadMoreError != null) {
      child = Row(
        key: const Key('wallet-load-more-error'),
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Flexible(
            child: Text(
              loadMoreError!,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(
                color: YemeiColors.muted,
                fontSize: 12.5,
              ),
            ),
          ),
          TextButton(onPressed: onRetry, child: const Text('重试')),
        ],
      );
    } else if (loadingMore) {
      child = const Row(
        key: Key('wallet-loading-more'),
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          SizedBox(
            width: 15,
            height: 15,
            child: CircularProgressIndicator(
              strokeWidth: 2,
              color: YemeiColors.accentHover,
              backgroundColor: YemeiColors.quiet,
            ),
          ),
          SizedBox(width: YemeiSpacing.compact),
          Text(
            '正在加载…',
            style: TextStyle(color: YemeiColors.muted, fontSize: 12.5),
          ),
        ],
      );
    } else if (!hasMore) {
      child = const Text(
        '没有更多了',
        key: Key('wallet-no-more'),
        style: TextStyle(
          color: YemeiColors.muted,
          fontSize: 12.5,
          letterSpacing: 12.5 * 0.06,
        ),
      );
    } else {
      child = const SizedBox.shrink();
    }
    return Container(
      constraints: const BoxConstraints(minHeight: 56),
      alignment: Alignment.center,
      child: child,
    );
  }
}
