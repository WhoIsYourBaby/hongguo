import 'package:get/get.dart';

import '../../../core/constants/error_code.dart';
import '../../../core/network/account_api.dart';
import '../../../core/network/api_exception.dart';
import '../../../core/network/dio_client.dart';
import '../../../core/network/models/trade_models.dart';
import '../../../core/network/trade_api.dart';
import '../../../core/session/session_controller.dart';
import '../trade_routes.dart';
import 'vip_plans_state.dart';

/// 开通会员逻辑 —— 对应 `specs/trade_vip_plans.yaml`，接真实 c07。
///
/// ## 规格硬线
/// 1. **未登录不创建订单**（`guest`：先登录再展示套餐与支付）。商品列表本身也**需登录**
///    —— 拿到 `20003` 要走登录流程，**不能**渲染成「列表为空」。
/// 2. **下单与支付是两步、且只下一次单**：`pay_failed` / `error_throttled_or_network`
///    都要求**复用同一个 `orderNo`** 重试支付，不得新建订单。
/// 3. **模拟支付不跳过状态机**：只有 `status == PAID` 才算成功（发货在服务端同一事务里）。
/// 4. **续费是在到期时间上叠加**，不是重置 —— 文案按此表达（真实到期时间以响应为准）。
/// 5. 客户端**不重排**服务端返回的套餐顺序（`sort` 由服务端保证）。
class VipPlansLogic extends GetxController {
  VipPlansLogic(
    this._api, {
    AccountApi? accountApi,
    SessionController? session,
    bool Function()? isLoggedIn,
  }) : _accountApi = accountApi,
       _session = session,
       _isLoggedIn = isLoggedIn ?? _defaultIsLoggedIn;

  final TradeApi _api;
  final AccountApi? _accountApi;
  final SessionController? _session;
  final bool Function() _isLoggedIn;

  final state = VipPlansState();

  static bool _defaultIsLoggedIn() =>
      Get.isRegistered<SessionController>() &&
      Get.find<SessionController>().isLoggedIn;

  @override
  void onInit() {
    super.onInit();
    load();
  }

  /// 拉套餐（公开入口；未登录直接切 `guest`，**不发请求**）。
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
    _syncVipStatus();
    try {
      final plans = (await _api.vipPlans()).unwrap();
      state.plans.assignAll(plans); // 不重排：顺序由服务端 sort 决定
      if (plans.isNotEmpty) {
        final selected = state.selectedPlanId.value;
        final exists = selected != null && plans.any((p) => p.id == selected);
        if (!exists) state.selectedPlanId.value = plans.first.id; // 默认选中第一档
      }
    } on BizException catch (e) {
      if (e.isUnauthorized) {
        // ⚠️ 商品列表需登录：这是「未登录」，不是「没有套餐」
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

  /// 选择套餐（下单/支付进行中不可切换）。
  void select(int planId) {
    if (state.busy) return;
    if (state.selectedPlanId.value == planId) return;
    state.selectedPlanId.value = planId;
    // 换了套餐 → 之前创建的订单作废（避免付到旧套餐上）
    state.orderNo.value = null;
    state.orderAmountCents.value = null;
    state.payError.value = null;
  }

  /// 去登录（带 redirect 回本页）。
  void goLogin() {
    Get.toNamed('/login', arguments: {'redirect': vipPlansRoute});
  }

  /// 下单 + 支付（`submitting_order` → `paying` → `success_paid`）。
  ///
  /// ⚠️ 连点防线：`busy` 一旦置位就直接返回（view 同时禁用按钮）。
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
        final created = (await _api.createVipOrder({'planId': plan.id})).unwrap();
        orderNo = created.orderNo;
        state.orderNo.value = orderNo;
        state.orderAmountCents.value = created.amountCents;
        state.orderDays.value = created.days ?? plan.days;
        state.submitting.value = false;
      }
      // 支付（重试时复用同一 orderNo，服务端幂等只发货一次）
      state.paying.value = true;
      final result = (await _api.mockPay(orderNo)).unwrap();
      if (result.status == OrderStatus.paid) {
        state.paid.value = true;
        state.successExpireAt.value = result.vipExpireAt;
        state.successPlanName.value = '${plan.name} · ${plan.days} 天';
        state.successAmountCents.value =
            state.orderAmountCents.value ?? plan.priceCents;
        await _refreshProfile();
        _syncVipStatus();
      } else {
        // 支付未完成：保留订单号供重试，文案用服务端 message 的位置
        state.payError.value = '支付未完成，请稍后对同一订单重试';
      }
    } on BizException catch (e) {
      if (e.isUnauthorized) {
        state.guest.value = true;
      }
      if (e.code == ErrorCode.orderNotOwned) {
        // 21006：订单无效 → 回到套餐选择态，允许重新下单
        state.orderNo.value = null;
        state.orderAmountCents.value = null;
        state.payError.value = '${e.message}（请重新选择套餐下单）';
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

  /// 失败后重试支付（**同一订单号**，不新建订单）。
  Future<void> retryPay() => pay();

  /// 支付成功后刷新个人资料缓存（`isVip` / `vipExpireAt`）。
  Future<void> _refreshProfile() async {
    final api = _accountApi;
    final session = _session;
    if (api == null || session == null) return;
    try {
      session.updateUserFromProfile((await api.profile()).unwrap());
    } catch (_) {
      // 刷新失败不影响「支付已成功」这个事实
    }
  }

  void _syncVipStatus() {
    final user = Get.isRegistered<SessionController>()
        ? Get.find<SessionController>().user
        : null;
    state.isVip.value = user?.isVip ?? false;
    state.vipExpireAt.value = user?.vipExpireAt;
  }
}
