import 'package:get/get.dart';
import 'package:flutter/material.dart';

import '../../../core/network/models/trade_models.dart';
import '../../../core/theme/yemei_colors.dart';
import '../../../core/theme/yemei_radius.dart';
import '../../../core/theme/yemei_spacing.dart';
import '../../../core/theme/yemei_typography.dart';
import '../trade_format.dart';
import '../trade_widgets.dart';
import 'vip_plans_logic.dart';

/// 开通会员 —— 对应 `specs/trade_vip_plans.yaml`，视觉按 `design/od/trade_vip_plans.html`，
/// 数据接真实 c07（`TradeApi`）。
///
/// ## 关键语义
/// - **未登录不创建订单**：`guest` 态先登录（商品列表本身也需登录，`20003` **不是**「列表为空」）；
/// - **下单 + 支付两步、只下一次单**：失败重试复用同一 `orderNo`；
/// - **模拟支付**：按钮与说明都写明「模拟支付，不产生真实扣款」
///   （服务端 `PayChannel` 目前只有模拟这一种取值，见 `trade_api.dart`）；
/// - **续费在到期时间上叠加**：状态区明确写「当前到期 X → 本次续费后到期 Y，不是从今天重新计算」。
class VipPlansView extends GetView<VipPlansLogic> {
  const VipPlansView({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: YemeiColors.ink,
      appBar: TradeAppBar(title: '开通会员', onBack: Get.back),
      body: Obx(() {
        final state = controller.state;
        // ⚠️ Obx 只订阅闭包内直接读到的 Rx（子 widget 的读取不算）→ 先快照成纯值。
        final loading = state.loading.value;
        final guest = state.guest.value;
        final error = state.error.value;
        final plans = state.plans.toList();
        final selectedId = state.selectedPlanId.value;
        final paid = state.paid.value;
        final busy = state.busy;
        final payError = state.payError.value;
        final orderNo = state.orderNo.value;
        final successExpireAt = state.successExpireAt.value;
        final successPlanName = state.successPlanName.value;
        final successAmountCents = state.successAmountCents.value;
        final isVip = state.isVip.value;
        final vipExpireAt = state.vipExpireAt.value;
        final payableCents = state.payableCents;
        VipPlan? selected;
        for (final plan in plans) {
          if (plan.id == selectedId) selected = plan;
        }
        selected ??= plans.isEmpty ? null : plans.first;

        final showPayBar = !loading && !guest && error == null && !paid && plans.isNotEmpty;

        return Column(
          children: [
            Expanded(
              child: _body(
                context: context,
                loading: loading,
                guest: guest,
                error: error,
                plans: plans,
                selected: selected,
                selectedId: selectedId,
                paid: paid,
                isVip: isVip,
                vipExpireAt: vipExpireAt,
                payError: payError,
                orderNo: orderNo,
                successExpireAt: successExpireAt,
                successPlanName: successPlanName,
                successAmountCents: successAmountCents,
              ),
            ),
            if (showPayBar)
              TradePayBar(
                label: '立即支付 ${formatYuan(payableCents)}',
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
    required BuildContext context,
    required bool loading,
    required bool guest,
    required String? error,
    required List<VipPlan> plans,
    required VipPlan? selected,
    required int? selectedId,
    required bool paid,
    required bool isVip,
    required DateTime? vipExpireAt,
    required String? payError,
    required String? orderNo,
    required DateTime? successExpireAt,
    required String? successPlanName,
    required int? successAmountCents,
  }) {
    if (loading) return const TradeSkeletonPage(rows: 3);
    if (guest) {
      return TradeStateView(
        key: const Key('vip-guest'),
        icon: Icons.lock_outline,
        title: '登录后开通会员',
        description: '未登录不会创建订单。登录完成后回到本页继续开通。',
        primaryLabel: '去登录',
        onPrimary: controller.goLogin,
        secondaryLabel: '返回',
        onSecondary: Get.back,
      );
    }
    if (error != null) {
      return TradeStateView(
        key: const Key('vip-error'),
        icon: Icons.error_outline,
        title: '套餐没能加载出来',
        description: error,
        primaryLabel: '重试',
        onPrimary: controller.load,
      );
    }
    if (paid) {
      return _PaidResult(
        expireAt: successExpireAt,
        planName: successPlanName,
        orderNo: orderNo,
        amountCents: successAmountCents,
        onBack: Get.back,
      );
    }
    if (plans.isEmpty) {
      return TradeStateView(
        key: const Key('vip-empty'),
        icon: Icons.card_membership_outlined,
        title: '暂无可用套餐',
        description: '服务端当前未下发可开通的套餐，请稍后重试。',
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
        _StatusHeader(
          isVip: isVip,
          vipExpireAt: vipExpireAt,
          selected: selected,
          estimatedExpire: selected == null
              ? null
              : controller.state.estimatedExpireAfter(selected),
        ),
        const SizedBox(height: YemeiSpacing.cozy),
        TradeSectionTitle('选择套餐'),
        const SizedBox(height: YemeiSpacing.roomy),
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            for (var i = 0; i < plans.length; i++) ...[
              if (i > 0) const SizedBox(width: YemeiSpacing.roomy),
              Expanded(
                child: _PlanCard(
                  plan: plans[i],
                  selected: plans[i].id == selectedId,
                  recommended: i == 0, // 服务端 sort 最靠前 → 作为推荐档
                  onTap: () => controller.select(plans[i].id),
                ),
              ),
            ],
          ],
        ),
        const SizedBox(height: YemeiSpacing.cozy),
        const _BenefitsCard(),
        if (payError != null) ...[
          const SizedBox(height: YemeiSpacing.cozy),
          TradeNotice(
            key: const Key('vip-pay-notice'),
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

/// 当前会员状态（稿子 `#statusSection`：标题 + 标签 + 一行说明 + 续费叠加说明）。
class _StatusHeader extends StatelessWidget {
  const _StatusHeader({
    required this.isVip,
    required this.vipExpireAt,
    required this.selected,
    required this.estimatedExpire,
  });

  final bool isVip;
  final DateTime? vipExpireAt;
  final VipPlan? selected;
  final DateTime? estimatedExpire;

  @override
  Widget build(BuildContext context) {
    final active = isVip && (vipExpireAt?.isAfter(DateTime.now()) ?? false);
    return TradeCard(
      key: const Key('vip-status-header'),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  active ? '会员有效期至 ${formatDate(vipExpireAt)}' : '尚未开通会员',
                  style: const TextStyle(
                    color: YemeiColors.text,
                    fontSize: 17,
                    height: 1.35,
                    letterSpacing: 17 * 0.04,
                  ),
                ),
              ),
              Container(
                padding: const EdgeInsets.symmetric(
                  horizontal: YemeiSpacing.snug + 3,
                  vertical: 3,
                ),
                decoration: BoxDecoration(
                  borderRadius: YemeiRadius.circle,
                  border: Border.all(color: YemeiColors.line),
                ),
                child: Text(
                  active ? '会员' : '非会员',
                  style: const TextStyle(
                    color: YemeiColors.silver,
                    fontSize: 11,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: YemeiSpacing.roomy),
          const Text(
            // ⚠️ 2026-10-12 起「会员通看全站」已不成立：会员只在剧的
            //    `vipDiscount` 折后价为 0 时免费，否则按折后价扣币（can-play.ts）。
            //    文案不得再承诺「全站通看 / 不消耗金币」。
            '会员购剧享折扣价，另有会员专属免费剧集；解锁永久有效。',
            style: TextStyle(
              color: YemeiColors.muted,
              fontSize: 13,
              height: 1.65,
            ),
          ),
          // 续费叠加：「当前到期 X → 本次续费后到期 Y」，明确不是从今天重新计算
          if (active && selected != null && estimatedExpire != null) ...[
            const SizedBox(height: YemeiSpacing.roomy),
            Text.rich(
              TextSpan(
                style: const TextStyle(
                  color: YemeiColors.silver,
                  fontSize: 13,
                  height: 1.75,
                ),
                children: [
                  const TextSpan(text: '续费将在到期时间上叠加：当前到期 '),
                  TextSpan(
                    text: formatDate(vipExpireAt),
                    style: YemeiTypography.monoOf(fontSize: 13),
                  ),
                  TextSpan(text: '，本次续费 ${selected!.days} 天后到期 '),
                  TextSpan(
                    text: formatDate(estimatedExpire),
                    style: YemeiTypography.monoOf(fontSize: 13),
                  ),
                  const TextSpan(text: '，不是从今天重新计算。'),
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }
}

/// 支付成功结果（稿子 `#resultState`）。
class _PaidResult extends StatelessWidget {
  const _PaidResult({
    required this.expireAt,
    required this.planName,
    required this.orderNo,
    required this.amountCents,
    required this.onBack,
  });

  final DateTime? expireAt;
  final String? planName;
  final String? orderNo;
  final int? amountCents;
  final VoidCallback onBack;

  @override
  Widget build(BuildContext context) {
    return ListView(
      key: const Key('vip-paid'),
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
            child: const Icon(
              Icons.check,
              size: 26,
              color: YemeiColors.text,
            ),
          ),
        ),
        const SizedBox(height: YemeiSpacing.compact),
        const Text(
          '支付成功',
          textAlign: TextAlign.center,
          style: TextStyle(
            color: YemeiColors.text,
            fontSize: 21,
            letterSpacing: 21 * 0.08,
          ),
        ),
        const SizedBox(height: YemeiSpacing.xs),
        Text.rich(
          TextSpan(
            style: const TextStyle(
              color: YemeiColors.muted,
              fontSize: 13,
              height: 1.6,
            ),
            children: [
              const TextSpan(text: '会员有效期至 '),
              TextSpan(
                text: formatDateTime(expireAt),
                style: YemeiTypography.monoOf(fontSize: 13),
              ),
            ],
          ),
          textAlign: TextAlign.center,
        ),
        if (expireAt == null) ...[
          const SizedBox(height: YemeiSpacing.snug),
          const Text(
            '（服务端未返回到期时间，可在「我的」页下拉刷新后再确认）',
            textAlign: TextAlign.center,
            style: TextStyle(color: YemeiColors.muted, fontSize: 12),
          ),
        ],
        const SizedBox(height: YemeiSpacing.lg),
        TradeCard(
          child: Column(
            children: [
              _KvRow(label: '套餐', value: planName ?? '—'),
              const Divider(height: 1, thickness: 1, color: YemeiColors.line),
              _KvRow(label: '订单号', value: orderNo ?? '—', mono: true),
              const Divider(height: 1, thickness: 1, color: YemeiColors.line),
              _KvRow(
                label: '实付金额',
                value: amountCents == null ? '—' : formatYuan(amountCents!),
                mono: true,
              ),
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

class _KvRow extends StatelessWidget {
  const _KvRow({required this.label, required this.value, this.mono = false});

  final String label;
  final String value;
  final bool mono;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: YemeiSpacing.roomy),
      child: Row(
        children: [
          Text(
            label,
            style: const TextStyle(color: YemeiColors.muted, fontSize: 13),
          ),
          const SizedBox(width: YemeiSpacing.compact),
          Expanded(
            child: Align(
              alignment: Alignment.centerRight,
              child: Text(
                value,
                style: mono
                    ? YemeiTypography.monoOf(
                        fontSize: 13,
                        color: YemeiColors.text,
                      )
                    : const TextStyle(
                        color: YemeiColors.text,
                        fontSize: 14,
                      ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// 会员权益（稿子 `#benefitsSection`）。
class _BenefitsCard extends StatelessWidget {
  const _BenefitsCard();

  static const _rows = <(IconData, String)>[
    (Icons.ondemand_video_outlined, '付费剧集享会员折扣价，另有会员专属免费剧集。'),
    (Icons.monetization_on_outlined, '金币解锁仍是永久有效的另一种方式。'),
  ];

  @override
  Widget build(BuildContext context) {
    return TradeCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const TradeSectionTitle('会员权益'),
          const SizedBox(height: YemeiSpacing.roomy),
          for (var i = 0; i < _rows.length; i++) ...[
            if (i > 0)
              const Divider(height: 1, thickness: 1, color: YemeiColors.line),
            Padding(
              padding: const EdgeInsets.symmetric(vertical: YemeiSpacing.roomy),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Icon(_rows[i].$1, size: 18, color: YemeiColors.silver),
                  const SizedBox(width: YemeiSpacing.roomy),
                  Expanded(
                    child: Text(
                      _rows[i].$2,
                      style: const TextStyle(
                        color: YemeiColors.text,
                        fontSize: 13.5,
                        height: 1.62,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }
}

/// 套餐卡片（稿子 `.plan-card`：3 档并排、选中 = 酒红描边 + 浅酒底 + 右上勾）。
class _PlanCard extends StatelessWidget {
  const _PlanCard({
    required this.plan,
    required this.selected,
    required this.recommended,
    required this.onTap,
  });

  final VipPlan plan;
  final bool selected;
  final bool recommended;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final perDayCents = (plan.priceCents / plan.days).round();
    return InkWell(
      key: Key('vip-plan-${plan.id}'),
      onTap: onTap,
      borderRadius: YemeiRadius.all(YemeiRadius.medium),
      child: Container(
        constraints: const BoxConstraints(minHeight: 122),
        padding: const EdgeInsets.fromLTRB(
          YemeiSpacing.cozy,
          YemeiSpacing.compact,
          YemeiSpacing.cozy,
          YemeiSpacing.compact,
        ),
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
              children: [
                SizedBox(
                  height: 15,
                  child: recommended
                      ? Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: YemeiSpacing.xs,
                          ),
                          decoration: BoxDecoration(
                            color: YemeiColors.accent,
                            borderRadius: YemeiRadius.circle,
                          ),
                          child: const Text(
                            '推荐',
                            style: TextStyle(
                              color: YemeiColors.text,
                              fontSize: 10,
                              height: 15 / 10,
                              letterSpacing: 1,
                            ),
                          ),
                        )
                      : null,
                ),
                const SizedBox(height: YemeiSpacing.snug),
                Text(
                  plan.name,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    color: selected ? YemeiColors.text : YemeiColors.silver,
                    fontSize: 15,
                    letterSpacing: 15 * 0.06,
                  ),
                ),
                const SizedBox(height: YemeiSpacing.hair),
                Text(
                  '${plan.days} 天',
                  style: const TextStyle(
                    color: YemeiColors.muted,
                    fontSize: 12,
                  ),
                ),
                const SizedBox(height: YemeiSpacing.snug),
                Text(
                  formatYuan(plan.priceCents),
                  style: YemeiTypography.monoOf(fontSize: 16),
                ),
                const SizedBox(height: YemeiSpacing.hair),
                Text(
                  '折合 ¥${formatYuanPlain(perDayCents)}/天',
                  style: const TextStyle(
                    color: YemeiColors.muted,
                    fontSize: 10.5,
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
