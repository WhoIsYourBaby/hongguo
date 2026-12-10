import 'package:get/get.dart';

import '../../../core/network/models/trade_models.dart';

/// 开通会员页状态 —— 对应 `specs/trade_vip_plans.yaml`。
class VipPlansState {
  /// 首屏骨架。
  final loading = true.obs;

  /// 整页错误（服务端 message 优先）。
  final error = RxnString();

  /// 未登录（规格 `guest`：**先登录再展示套餐与支付**，不得创建订单）。
  ///
  /// ⚠️ 有两种来源：进页面时本地就无 token；或接口返回 `20003`（商品列表**需登录**）
  /// —— 后者**不能**渲染成「列表为空」。
  final guest = false.obs;

  final plans = <VipPlan>[].obs;
  final selectedPlanId = RxnInt();

  /// 下单中（`submitting_order`）。
  final submitting = false.obs;

  /// 支付中（`paying`）。
  final paying = false.obs;

  /// 支付失败提示（服务端 message 优先）；**保留订单号**供同一订单重试。
  final payError = RxnString();

  /// 已创建的订单号（失败重试时复用，**不新建订单**）。
  final orderNo = RxnString();

  /// 下单响应里快照下来的应付金额（分）与天数。
  final orderAmountCents = RxnInt();
  final orderDays = RxnInt();

  /// 支付成功（`success_paid`）。
  final paid = false.obs;
  final successExpireAt = Rxn<DateTime>();
  final successPlanName = RxnString();
  final successAmountCents = RxnInt();

  /// 当前会员状态（来自全局会话的用户摘要，用于「续费在到期时间上叠加」的文案）。
  final isVip = false.obs;
  final vipExpireAt = Rxn<DateTime>();

  /// 任何请求进行中（按钮禁用 + 套餐不可切换）。
  bool get busy => submitting.value || paying.value;

  VipPlan? get selectedPlan {
    final id = selectedPlanId.value;
    if (id == null) return null;
    for (final plan in plans) {
      if (plan.id == id) return plan;
    }
    return plans.isEmpty ? null : plans.first;
  }

  /// 应付金额（分）：**优先用下单响应里服务端给的快照**，没下单时用选中套餐的价格。
  int get payableCents =>
      orderAmountCents.value ?? selectedPlan?.priceCents ?? 0;

  /// 「续费将在到期时间上叠加」的**预估**新到期时间（仅用于文案）。
  ///
  /// 规则（照后端实测语义）：会员未过期 → 在**当前到期时间**上加 days；
  /// 已过期/非会员 → 从现在起加 days。**支付成功后的真实到期时间以服务端返回为准**。
  DateTime? estimatedExpireAfter(VipPlan plan) {
    final now = DateTime.now();
    final current = vipExpireAt.value;
    final base = (isVip.value && current != null && current.isAfter(now))
        ? current
        : now;
    return base.add(Duration(days: plan.days));
  }
}
