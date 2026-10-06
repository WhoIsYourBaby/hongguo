import 'package:get/get.dart';

import '../../../core/network/models/trade_models.dart';

/// 金币充值页状态 —— 对应 `specs/trade_coin_recharge.yaml`。
class CoinRechargeState {
  final loading = true.obs;
  final error = RxnString();

  /// 未登录（`guest`：先登录，未登录不得创建订单）。商品列表本身也需登录。
  final guest = false.obs;

  final plans = <CoinPlan>[].obs;
  final selectedPlanId = RxnInt();

  /// 当前余额（金币）。来自 `coin-account`；充值成功后**必须重新拉取**。
  final balance = RxnInt();

  /// 下单中 / 支付中（`submitting_order` → `paying`）。
  final submitting = false.obs;
  final paying = false.obs;

  final payError = RxnString();

  /// 已创建订单号（失败重试复用，不新建订单）。
  final orderNo = RxnString();
  final orderAmountCents = RxnInt();

  /// 下单响应里的到账金币快照（**服务端已含赠送**）——重试支付时也要用同一份，不自己相加。
  final orderCoinAmount = RxnInt();

  /// 支付成功（`success_paid`）。
  final paid = false.obs;

  /// 本次到账金币（**服务端订单快照 `coinAmount`，已含赠送**，客户端不自行相加）。
  final successCoinAmount = RxnInt();

  /// 支付后重新拉到的余额。
  final successBalance = RxnInt();

  bool get busy => submitting.value || paying.value;

  CoinPlan? get selectedPlan {
    final id = selectedPlanId.value;
    if (id == null) return null;
    for (final plan in plans) {
      if (plan.id == id) return plan;
    }
    return plans.isEmpty ? null : plans.first;
  }

  int get payableCents =>
      orderAmountCents.value ?? selectedPlan?.priceCents ?? 0;
}

/// 汇率说明文案。
///
/// ⚠️ 规格要求「来自 `sys_config.coin_per_yuan`，请从服务端或常量取，不硬编码文案歧义」——
/// 但 C 端**没有配置下发接口**（`docs/03`），而换算本身由后端定价决定（前端不做换算），
/// 所以这里只作为**文案常量**，不参与任何金额计算。
const String coinPerYuanNote = '1 元 = 10 金币';
