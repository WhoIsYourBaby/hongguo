import 'package:flutter/material.dart';
import 'package:get/get.dart';

import '../../../core/network/models/trade_models.dart';
import '../../../core/theme/yemei_colors.dart';
import '../../../core/theme/yemei_radius.dart';
import '../../../core/theme/yemei_spacing.dart';
import '../../../core/theme/yemei_typography.dart';
import '../trade_format.dart';
import '../trade_routes.dart';
import '../trade_widgets.dart';
import 'order_list_logic.dart';
import 'order_list_state.dart';

/// 我的订单 —— 对应 `specs/trade_order_list.yaml`，视觉按
/// `design/od/trade_order_list.html`，数据接真实 c07。
///
/// ## 契约硬线
/// - 金额一律 `amountCents / 100`（不出现未换算的分值）；
/// - **只有 `CREATED` 订单有「继续支付」**，已支付/已取消都没有；
/// - **没有退款 / 取消订单接口** → 页面不出现这些入口；
/// - **订单号只作为纯文本展示**，不做可点击链接 / 深链；
/// - 混排两类订单（VIP 单的 `coinAmount`、COIN 单的 `days` 都是**显式 null**）。
class OrderListView extends GetView<OrderListLogic> {
  const OrderListView({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: YemeiColors.ink,
      appBar: TradeAppBar(title: '我的订单', onBack: Get.back),
      body: Obx(() {
        final state = controller.state;
        // Obx 闭包内直接读 Rx
        final loading = state.loading.value;
        final guest = state.guest.value;
        final notMine = state.notMine.value;
        final error = state.error.value;
        final orders = state.orders.toList();
        final total = state.total.value;
        final hasMore = state.hasMore;
        final loadingMore = state.loadingMore.value;
        final loadMoreError = state.loadMoreError.value;
        final payingOrderNo = state.payingOrderNo.value;
        final payError = state.payError.value;

        if (loading) return const TradeSkeletonPage(rows: 3);
        if (guest) {
          return TradeStateView(
            key: const Key('orders-guest'),
            icon: Icons.person_outline,
            title: '登录后查看订单',
            description: '订单只能由本人查看，登录后回到本页。',
            primaryLabel: '登录 / 注册',
            onPrimary: controller.goLogin,
          );
        }
        if (notMine) {
          return TradeStateView(
            key: const Key('orders-not-mine'),
            icon: Icons.error_outline,
            title: '订单无效',
            description: '该订单无效或不属于当前账号。',
            primaryLabel: '刷新列表',
            onPrimary: controller.retry,
          );
        }
        if (error != null && orders.isEmpty) {
          return TradeStateView(
            key: const Key('orders-error'),
            icon: Icons.error_outline,
            title: '订单没能加载出来',
            description: error,
            primaryLabel: '重试',
            onPrimary: controller.retry,
          );
        }
        if (orders.isEmpty) {
          return TradeStateView(
            key: const Key('orders-empty'),
            icon: Icons.receipt_long_outlined,
            title: '还没有订单记录',
            description: '开通会员可享购剧折扣，充值金币可解锁单集。',
            primaryLabel: '去充值金币',
            onPrimary: () => openTradeRoute(
              coinRechargeRoute,
              arguments: {'from': 'orders'},
              label: '金币充值页',
            ),
            secondaryLabel: '开通会员',
            onSecondary: () => openTradeRoute(
              vipPlansRoute,
              arguments: {'from': 'orders'},
              label: '开通会员页',
            ),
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
                TradeSectionTitle(
                  state.typeFilter.value == OrderQueryType.vip
                      ? '会员订单'
                      : (state.typeFilter.value == OrderQueryType.coin
                            ? '金币订单'
                            : '全部订单'),
                  trailing: Text(
                    '共 $total 笔',
                    style: const TextStyle(
                      color: YemeiColors.muted,
                      fontSize: 12,
                    ),
                  ),
                ),
                const SizedBox(height: YemeiSpacing.roomy),
                if (payError != null) ...[
                  TradeNotice(
                    key: const Key('orders-pay-notice'),
                    message: payError,
                    footnote: '订单仍为待支付，可稍后再次尝试（对同一订单支付是幂等的）。',
                  ),
                  const SizedBox(height: YemeiSpacing.compact),
                ],
                for (final order in orders) ...[
                  _OrderCard(
                    order: order,
                    paying: payingOrderNo == order.orderNo,
                    busy: payingOrderNo != null,
                    onPay: () => controller.payOrder(order),
                  ),
                  const SizedBox(height: YemeiSpacing.compact),
                ],
                _OrderFooter(
                  hasMore: hasMore,
                  loadingMore: loadingMore,
                  loadMoreError: loadMoreError,
                  onRetry: controller.loadMore,
                ),
              ],
            ),
          ),
        );
      }),
    );
  }
}

/// 订单卡（混排两类：按类型取字段；不适用的字段是**显式 null**）。
class _OrderCard extends StatelessWidget {
  const _OrderCard({
    required this.order,
    required this.paying,
    required this.busy,
    required this.onPay,
  });

  final OrderItem order;
  final bool paying;
  final bool busy;
  final VoidCallback onPay;

  @override
  Widget build(BuildContext context) {
    final isVip = order.isVip;
    final summary = isVip
        ? '${order.planName ?? '会员套餐'} · ${order.days ?? 0} 天'
        : '${formatCoin(order.coinAmount ?? 0)} 金币';
    return TradeCard(
      key: Key('order-${order.orderNo}'),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(
                padding: const EdgeInsets.symmetric(
                  horizontal: YemeiSpacing.snug + 2,
                  vertical: 2,
                ),
                decoration: BoxDecoration(
                  color: isVip ? YemeiColors.accentSoft : YemeiColors.quiet,
                  borderRadius: YemeiRadius.all(YemeiRadius.badge),
                ),
                child: Text(
                  orderTypeLabel(order.orderType),
                  style: TextStyle(
                    color: isVip ? YemeiColors.text : YemeiColors.silver,
                    fontSize: 11,
                  ),
                ),
              ),
              const Spacer(),
              _StatusPill(status: order.status),
            ],
          ),
          const SizedBox(height: YemeiSpacing.roomy),
          Row(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Expanded(
                child: Text(
                  summary,
                  style: const TextStyle(
                    color: YemeiColors.text,
                    fontSize: 15,
                    height: 1.4,
                  ),
                ),
              ),
              Text(
                // ⚠️ 分 → 元
                formatYuan(order.amountCents),
                style: YemeiTypography.monoOf(fontSize: 18),
              ),
            ],
          ),
          const SizedBox(height: YemeiSpacing.compact),
          _MetaLine(
            label: '下单时间',
            value: formatDateTime(order.createdAt),
          ),
          if (order.isPaid)
            _MetaLine(label: '支付时间', value: formatDateTime(order.paidAt)),
          if (isVip && order.startAt != null && order.endAt != null)
            _MetaLine(
              label: '有效期',
              value:
                  '${formatDate(order.startAt)} ~ ${formatDate(order.endAt)}',
            ),
          _MetaLine(label: '订单号', value: order.orderNo, mono: true),
          const SizedBox(height: YemeiSpacing.xs),
          Text(
            '支付渠道：${payChannelLabel(order.payChannel)}',
            style: const TextStyle(color: YemeiColors.muted, fontSize: 11.5),
          ),
          if (OrderListState.canContinuePay(order)) ...[
            const SizedBox(height: YemeiSpacing.roomy),
            SizedBox(
              width: double.infinity,
              child: FilledButton(
                key: Key('order-pay-${order.orderNo}'),
                onPressed: (busy && !paying) ? null : onPay,
                style: tradePrimaryButtonStyle,
                child: paying
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(
                          strokeWidth: 2,
                          color: YemeiColors.text,
                          backgroundColor: YemeiColors.quiet,
                        ),
                      )
                    : const Text('继续支付'),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _MetaLine extends StatelessWidget {
  const _MetaLine({
    required this.label,
    required this.value,
    this.mono = false,
  });

  final String label;
  final String value;
  final bool mono;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(top: YemeiSpacing.tight),
      child: Row(
        children: [
          Text(
            label,
            style: const TextStyle(color: YemeiColors.muted, fontSize: 12),
          ),
          const SizedBox(width: YemeiSpacing.roomy),
          Expanded(
            child: Align(
              alignment: Alignment.centerRight,
              child: Text(
                value,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: mono
                    ? YemeiTypography.monoOf(
                        fontSize: 12,
                        color: YemeiColors.silver,
                      )
                    : const TextStyle(
                        color: YemeiColors.silver,
                        fontSize: 12,
                      ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// 状态标签（待支付 / 已支付 / 已取消）。
class _StatusPill extends StatelessWidget {
  const _StatusPill({required this.status});

  final OrderStatus? status;

  @override
  Widget build(BuildContext context) {
    final (color, background) = switch (status) {
      OrderStatus.created => (YemeiColors.text, YemeiColors.accentSoft),
      OrderStatus.paid => (YemeiColors.success, YemeiColors.quiet),
      OrderStatus.cancelled => (YemeiColors.muted, YemeiColors.quiet),
      null => (YemeiColors.muted, YemeiColors.quiet),
    };
    return Container(
      padding: const EdgeInsets.symmetric(
        horizontal: YemeiSpacing.snug + 2,
        vertical: 2,
      ),
      decoration: BoxDecoration(
        color: background,
        borderRadius: YemeiRadius.all(YemeiRadius.badge),
      ),
      child: Text(
        orderStatusLabel(status),
        style: TextStyle(color: color, fontSize: 11, height: 1.5),
      ),
    );
  }
}

class _OrderFooter extends StatelessWidget {
  const _OrderFooter({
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
        key: const Key('orders-load-more-error'),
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
        key: Key('orders-loading-more'),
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
        key: Key('orders-no-more'),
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
