import 'package:get/get.dart';

import '../../../core/constants/error_code.dart';
import '../../../core/network/api_exception.dart';
import '../../../core/network/dio_client.dart';
import '../../../core/network/models/trade_models.dart';
import '../../../core/network/trade_api.dart';
import '../../../core/session/session_controller.dart';
import '../trade_routes.dart';
import 'coin_recharge_state.dart';

/// 金币充值逻辑 —— 对应 `specs/trade_coin_recharge.yaml`，接真实 c07。
///
/// ## 规格硬线
/// 1. **未登录不得创建订单**（`guest`：先登录；商品列表也需登录，`20003` 不是「空档位」）。
/// 2. **到账金额是服务端订单里的 `coinAmount`（已含赠送）** —— 客户端不自行相加。
/// 3. **充值成功后要拿余额必须另调 `coinAccount()`**（支付响应**不含余额**，见 `trade_api.dart`）。
/// 4. 失败重试**复用同一 `orderNo`**（服务端幂等，只发货一次）。
/// 5. 金币永不过期、不可提现/转赠 → 页面不出现任何相关入口。
class CoinRechargeLogic extends GetxController {
  CoinRechargeLogic(
    this._api, {
    bool Function()? isLoggedIn,
  }) : _isLoggedIn = isLoggedIn ?? _defaultIsLoggedIn;

  final TradeApi _api;
  final bool Function() _isLoggedIn;

  final state = CoinRechargeState();

  static bool _defaultIsLoggedIn() =>
      Get.isRegistered<SessionController>() &&
      Get.find<SessionController>().isLoggedIn;

  @override
  void onInit() {
    super.onInit();
    load();
  }

  Future<void> load() async {
    if (!_isLoggedIn()) {
      state.loading.value = false;
      state.guest.value = true;
      return;
    }
    state.guest.value = false;
    state.loading.value = true;
    state.error.value = null;
    state.payError.value = null;
    state.orderNo.value = null;
    state.orderAmountCents.value = null;
    try {
      // 档位与余额并发；余额失败不影响档位（分开处理）
      final plansFuture = _api.coinPlans();
      final balanceFuture = _api.coinAccount();
      final plans = (await plansFuture).unwrap();
      state.plans.assignAll(plans);
      if (plans.isNotEmpty) {
        final selected = state.selectedPlanId.value;
        final exists = selected != null && plans.any((p) => p.id == selected);
        if (!exists) state.selectedPlanId.value = plans.first.id;
      }
      try {
        state.balance.value = (await balanceFuture).unwrap().balance;
      } catch (_) {
        // 余额拉失败就保持旧值（null → 显示「—」），不阻断档位展示
      }
    } on BizException catch (e) {
      if (e.isUnauthorized) {
        state.guest.value = true;
      } else {
        state.error.value = e.message;
      }
    } catch (e) {
      state.error.value = describeError(e);
    } finally {
      state.loading.value = false;
    }
  }

  void select(int planId) {
    if (state.busy) return;
    if (state.selectedPlanId.value == planId) return;
    state.selectedPlanId.value = planId;
    state.orderNo.value = null;
    state.orderAmountCents.value = null;
    state.orderCoinAmount.value = null;
    state.payError.value = null;
  }

  void goLogin() {
    Get.toNamed('/login', arguments: {'redirect': coinRechargeRoute});
  }

  /// 下单 → 支付 → **重新拉余额**。
  Future<void> pay() async {
    if (state.busy) return;
    if (!_isLoggedIn()) {
      state.guest.value = true;
      return;
    }
    final plan = state.selectedPlan;
    if (plan == null) return;
    state.payError.value = null;
    try {
      var orderNo = state.orderNo.value;
      if (orderNo == null) {
        state.submitting.value = true;
        final created =
            (await _api.createCoinOrder({'planId': plan.id})).unwrap();
        orderNo = created.orderNo;
        state.orderNo.value = orderNo;
        state.orderAmountCents.value = created.amountCents;
        // ⚠️ 用服务端订单快照的 coinAmount（已含赠送），不自己相加
        state.orderCoinAmount.value = created.coinAmount;
        state.submitting.value = false;
      }
      state.paying.value = true;
      final result = (await _api.mockPay(orderNo)).unwrap();
      if (result.status == OrderStatus.paid) {
        state.paid.value = true;
        state.successCoinAmount.value =
            state.orderCoinAmount.value ?? plan.totalCoin;
        // ⚠️ 支付响应不返回余额 → 必须另调 coinAccount
        await refreshBalance();
        state.successBalance.value = state.balance.value;
      } else {
        state.payError.value = '支付未完成，请稍后对同一订单重试';
      }
    } on BizException catch (e) {
      if (e.isUnauthorized) state.guest.value = true;
      if (e.code == ErrorCode.orderNotOwned) {
        state.orderNo.value = null;
        state.orderAmountCents.value = null;
        state.payError.value = '${e.message}（请重新选择档位下单）';
      } else {
        state.payError.value = e.message;
      }
    } on HttpFailure catch (e) {
      state.payError.value = e.isThrottled
          ? ErrorCode.messageFor(ErrorCode.throttled)
          : e.message;
    } catch (e) {
      state.payError.value = describeError(e);
    } finally {
      state.submitting.value = false;
      state.paying.value = false;
    }
  }

  Future<void> retryPay() => pay();

  /// 重新拉余额（充值成功后 / 从充值页返回时都要刷）。
  Future<void> refreshBalance() async {
    try {
      final account = (await _api.coinAccount()).unwrap();
      state.balance.value = account.balance;
    } catch (_) {
      // 余额刷新失败不改写已知值（不伪造余额）
    }
  }
}
