import 'package:flutter/material.dart';
import 'package:get/get.dart';

import '../../../core/network/models/trade_models.dart';
import '../../../core/theme/yemei_colors.dart';
import '../../../core/theme/yemei_radius.dart';
import '../../../core/theme/yemei_spacing.dart';
import '../../../core/theme/yemei_typography.dart';
import '../trade_format.dart';
import '../trade_widgets.dart';
import 'coin_recharge_logic.dart';
import 'coin_recharge_state.dart';

/// 金币充值 —— 对应 `specs/trade_coin_recharge.yaml`，视觉按
/// `design/od/trade_coin_recharge.html`，数据接真实 c07。
///
/// ## 关键语义
/// - **付款金额（分）与到账金币是两个独立字段**：展示与核对都用服务端返回值；
/// - **模拟支付**：按钮与说明写明（服务端支付渠道目前只有模拟这一种）；
/// - **成功后必须另拉余额**（支付响应不含余额），页面直接展示**新余额**；
/// - 未登录不得创建订单；档位为空时**不展示支付按钮**。
class CoinRechargeView extends GetView<CoinRechargeLogic> {
  const CoinRechargeView({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: YemeiColors.ink,
      appBar: TradeAppBar(title: '金币充值', onBack: Get.back),
      body: Obx(() {
        final state = controller.state;
        // Obx 必须在闭包内直接读 Rx（B1 的教训）
        final loading = state.loading.value;
        final guest = state.guest.value;
        final error = state.error.value;
        final plans = state.plans.toList();
        final selectedId = state.selectedPlanId.value;
        final balance = state.balance.value;
        final paid = state.paid.value;
        final busy = state.busy;
        final payError = state.payError.value;
        final orderNo = state.orderNo.value;
        final successCoin = state.successCoinAmount.value;
        final successBalance = state.successBalance.value;
        final payableCents = state.payableCents;
        CoinPlan? selected;
        for (final plan in plans) {
          if (plan.id == selectedId) selected = plan;
        }
        selected ??= plans.isEmpty ? null : plans.first;

        final showPayBar =
            !loading && !guest && error == null && !paid && plans.isNotEmpty;

        return Column(
          children: [
            Expanded(
              child: _body(
                loading: loading,
                guest: guest,
                error: error,
                plans: plans,
                selected: selected,
                selectedId: selectedId,
                balance: balance,
                paid: paid,
                payError: payError,
                orderNo: orderNo,
                successCoin: successCoin,
                successBalance: successBalance,
              ),
            ),
            if (showPayBar)
              TradePayBar(
                label: '支付 ${formatYuan(payableCents)}',
                amount: formatYuan(payableCents),
                note: '模拟支付，不产生真实扣款；支付失败可用同一订单重试。',
                busy: busy,
                enabled: selected != null,
                onPay: controller.pay,
              ),
          ],
        );
      }),
    );
  }

  Widget _body({
    required bool loading,
    required bool guest,
    required String? error,
    required List<CoinPlan> plans,
    required CoinPlan? selected,
    required int? selectedId,
    required int? balance,
    required bool paid,
    required String? payError,
    required String? orderNo,
    required int? successCoin,
    required int? successBalance,
  }) {
    if (loading) return const TradeSkeletonPage(rows: 4);
    if (guest) {
      return TradeStateView(
        key: const Key('recharge-guest'),
        icon: Icons.lock_outline,
        title: '登录后充值金币',
        description: '未登录不会创建订单。登录完成后回到本页继续充值。',
        primaryLabel: '去登录',
        onPrimary: controller.goLogin,
        secondaryLabel: '返回',
        onSecondary: Get.back,
      );
    }
    if (error != null) {
      return TradeStateView(
        key: const Key('recharge-error'),
        icon: Icons.error_outline,
        title: '充值档位没能加载出来',
        description: error,
        primaryLabel: '重试',
        onPrimary: controller.load,
      );
    }
    if (paid) {
      return _PaidResult(
        coinAmount: successCoin,
        balance: successBalance,
        orderNo: orderNo,
        onBack: Get.back,
      );
    }
    if (plans.isEmpty) {
      return TradeStateView(
        key: const Key('recharge-empty'),
        icon: Icons.savings_outlined,
        title: '暂无可充值的档位',
        description: '服务端当前未下发可充值的档位，请稍后重试。',
        primaryLabel: '重试',
        onPrimary: controller.load,
        secondaryLabel: '返回',
        onSecondary: Get.back,
      );
    }

    return ListView(
      padding: const EdgeInsets.fromLTRB(
        YemeiSpacing.md,
        YemeiSpacing.compact,
        YemeiSpacing.md,
        YemeiSpacing.lg,
      ),
      children: [
        // balance_header：余额 + 汇率 + 用途
        TradeCard(
          key: const Key('recharge-balance'),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text(
                '当前金币余额',
                style: TextStyle(color: YemeiColors.muted, fontSize: 13),
              ),
              const SizedBox(height: YemeiSpacing.snug),
              Text.rich(
                TextSpan(
                  children: [
                    TextSpan(
                      text: balance == null ? '—' : formatCoin(balance),
                      style: YemeiTypography.monoOf(fontSize: 30),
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
              Text(
                coinPerYuanNote,
                style: const TextStyle(
                  color: YemeiColors.silver,
                  fontSize: 12.5,
                ),
              ),
              const SizedBox(height: YemeiSpacing.hair),
              const Text(
                '金币用于解锁单集，长期有效、不可提现、不可转赠；充值后余额即时更新。',
                style: TextStyle(
                  color: YemeiColors.muted,
                  fontSize: 12,
                  height: 1.6,
                ),
              ),
            ],
          ),
        ),
        const SizedBox(height: YemeiSpacing.cozy),
        TradeSectionTitle('选择充值档位'),
        const SizedBox(height: YemeiSpacing.roomy),
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            for (var i = 0; i < plans.length; i++) ...[
              if (i > 0) const SizedBox(width: YemeiSpacing.roomy),
              Expanded(
                child: _CoinPlanCard(
                  plan: plans[i],
                  selected: plans[i].id == selectedId,
                  onTap: () => controller.select(plans[i].id),
                ),
              ),
            ],
          ],
        ),
        const SizedBox(height: YemeiSpacing.md),
        Text(
          '共 ${plans.length} 档可充值，到账金币以服务端返回为准（含赠送）。',
          style: const TextStyle(
            color: YemeiColors.muted,
            fontSize: 12,
            height: 1.6,
          ),
        ),
        if (payError != null) ...[
          const SizedBox(height: YemeiSpacing.cozy),
          TradeNotice(
            key: const Key('recharge-pay-notice'),
            message: payError,
            footnote: orderNo == null
                ? null
                : '已保留订单号 $orderNo，重试支付复用该订单，不会新建订单。',
            actionLabel: orderNo == null ? null : '重试支付',
            onAction: controller.retryPay,
          ),
        ],
      ],
    );
  }
}

/// 充值成功（`success_paid`：展示到账金币 + **刷新后的新余额**）。
class _PaidResult extends StatelessWidget {
  const _PaidResult({
    required this.coinAmount,
    required this.balance,
    required this.orderNo,
    required this.onBack,
  });

  final int? coinAmount;
  final int? balance;
  final String? orderNo;
  final VoidCallback onBack;

  @override
  Widget build(BuildContext context) {
    return ListView(
      key: const Key('recharge-paid'),
      padding: const EdgeInsets.fromLTRB(
        YemeiSpacing.md,
        YemeiSpacing.xl,
        YemeiSpacing.md,
        YemeiSpacing.lg,
      ),
      children: [
        Center(
          child: Container(
            width: 58,
            height: 58,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: YemeiColors.accentSoft,
              shape: BoxShape.circle,
              border: Border.all(color: YemeiColors.accentHover),
            ),
            child: const Icon(Icons.check, size: 26, color: YemeiColors.text),
          ),
        ),
        const SizedBox(height: YemeiSpacing.compact),
        const Text(
          '充值成功',
          textAlign: TextAlign.center,
          style: TextStyle(
            color: YemeiColors.text,
            fontSize: 21,
            letterSpacing: 21 * 0.08,
          ),
        ),
        const SizedBox(height: YemeiSpacing.roomy),
        TradeCard(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text(
                '本次到账',
                style: TextStyle(color: YemeiColors.muted, fontSize: 12.5),
              ),
              const SizedBox(height: YemeiSpacing.tight),
              Text(
                '+${coinAmount == null ? '—' : formatCoin(coinAmount!)} 金币',
                style: YemeiTypography.monoOf(fontSize: 20),
              ),
              const SizedBox(height: YemeiSpacing.compact),
              const Divider(height: 1, thickness: 1, color: YemeiColors.line),
              const SizedBox(height: YemeiSpacing.compact),
              const Text(
                '当前余额（已重新拉取）',
                style: TextStyle(color: YemeiColors.muted, fontSize: 12.5),
              ),
              const SizedBox(height: YemeiSpacing.tight),
              Text(
                balance == null ? '—' : '${formatCoin(balance!)} 金币',
                style: YemeiTypography.monoOf(fontSize: 20),
              ),
              if (orderNo != null) ...[
                const SizedBox(height: YemeiSpacing.compact),
                Text(
                  '订单号 $orderNo',
                  style: const TextStyle(
                    color: YemeiColors.muted,
                    fontSize: 11.5,
                  ),
                ),
              ],
            ],
          ),
        ),
        const SizedBox(height: YemeiSpacing.lg),
        FilledButton(
          onPressed: onBack,
          style: tradePrimaryButtonStyle,
          child: const Text('返回'),
        ),
      ],
    );
  }
}

/// 充值档位卡（稿子 `.plan`：金币数 + 档位名 + 价格 + 赠送标签 + 选中勾）。
class _CoinPlanCard extends StatelessWidget {
  const _CoinPlanCard({
    required this.plan,
    required this.selected,
    required this.onTap,
  });

  final CoinPlan plan;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      key: Key('coin-plan-${plan.id}'),
      onTap: onTap,
      borderRadius: YemeiRadius.all(YemeiRadius.medium),
      child: Container(
        constraints: const BoxConstraints(minHeight: 118),
        padding: const EdgeInsets.all(YemeiSpacing.cozy),
        decoration: BoxDecoration(
          color: selected ? YemeiColors.accentSoft : YemeiColors.surface,
          borderRadius: YemeiRadius.all(YemeiRadius.medium),
          border: Border.all(
            color: selected ? YemeiColors.accentHover : YemeiColors.line,
          ),
        ),
        child: Stack(
          children: [
            Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  // 到账金币 = 服务端 coinAmount（已含赠送），标签只做提示
                  formatCoin(plan.coinAmount),
                  style: YemeiTypography.monoOf(fontSize: 20),
                ),
                if (plan.bonusCoin > 0) ...[
                  const SizedBox(height: YemeiSpacing.snug),
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: YemeiSpacing.snug,
                      vertical: 2,
                    ),
                    decoration: BoxDecoration(
                      color: YemeiColors.quiet,
                      borderRadius: YemeiRadius.all(YemeiRadius.badge),
                    ),
                    child: Text(
                      '含赠送 ${plan.bonusCoin}',
                      style: const TextStyle(
                        color: YemeiColors.silver,
                        fontSize: 11,
                      ),
                    ),
                  ),
                ],
                const SizedBox(height: YemeiSpacing.snug),
                Text(
                  plan.name,
                  style: const TextStyle(
                    color: YemeiColors.silver,
                    fontSize: 12.5,
                  ),
                ),
                const SizedBox(height: YemeiSpacing.hair),
                Text(
                  formatYuan(plan.priceCents),
                  style: YemeiTypography.monoOf(
                    fontSize: 13,
                    color: YemeiColors.text,
                  ),
                ),
              ],
            ),
            if (selected)
              const Positioned(
                top: 0,
                right: 0,
                child: Icon(
                  Icons.check,
                  size: 14,
                  color: YemeiColors.accentHover,
                ),
              ),
          ],
        ),
      ),
    );
  }
}
