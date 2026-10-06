import 'package:get/get.dart';

import '../../../core/constants/error_code.dart';
import '../../../core/network/account_api.dart';
import '../../../core/network/api_exception.dart';
import '../../../core/network/dio_client.dart';
import '../../../core/network/models/trade_models.dart';
import '../../../core/network/trade_api.dart';
import '../../../core/session/session_controller.dart';
import '../trade_routes.dart';
import 'order_list_state.dart';

/// 我的订单逻辑 —— 对应 `specs/trade_order_list.yaml`，接真实 c07。
///
/// ## 规格硬线
/// 1. **未登录不请求订单接口**，先登录（`redirect` 回本页）。
/// 2. **渲染顺序 = 服务端顺序**（`createdAt DESC`），客户端**不重排**。
/// 3. **只有 `CREATED` 订单提供「继续支付」**；对同一 `orderNo` 支付是**幂等**的
///    （服务端只发货一次）→ 连点不会重复发货。
/// 4. **没有退款 / 取消订单接口** → 页面不出现这些入口。
/// 5. `21006`（订单不属于当前账号）单独成态并刷新列表。
class OrderListLogic extends GetxController {
  OrderListLogic(
    this._api, {
    AccountApi? accountApi,
    bool Function()? isLoggedIn,
    String? typeFilter,
  }) : _accountApi = accountApi,
       _isLoggedIn = isLoggedIn ?? _defaultIsLoggedIn {
    if (typeFilter != null && typeFilter.isNotEmpty) {
      state.typeFilter.value = typeFilter;
    }
  }

  final TradeApi _api;
  final AccountApi? _accountApi;
  final bool Function() _isLoggedIn;

  final state = OrderListState();

  int _seq = 0;

  static bool _defaultIsLoggedIn() =>
      Get.isRegistered<SessionController>() &&
      Get.find<SessionController>().isLoggedIn;

  @override
  void onInit() {
    super.onInit();
    // 页面也可能通过路由参数带 type（规格 route_arguments.type）
    final arg = Get.arguments;
    if (state.typeFilter.value == null && arg is Map && arg['type'] is String) {
      state.typeFilter.value = arg['type'] as String;
    }
    load();
  }

  Future<void> load() async {
    if (!_isLoggedIn()) {
      state.loading.value = false;
      state.guest.value = true;
      return;
    }
    state.guest.value = false;
    state.notMine.value = false;
    state.loading.value = true;
    state.error.value = null;
    state.loadMoreError.value = null;
    final seq = ++_seq;
    try {
      final paged = (await _api.orders(
        type: state.typeFilter.value,
        page: 1,
        pageSize: state.pageSize.value,
      )).unwrap();
      if (seq != _seq) return; // 迟到响应丢弃
      state.orders.assignAll(paged.list); // 不重排
      state.total.value = paged.total;
      state.page.value = paged.page;
      state.pageSize.value = paged.pageSize;
      state.error.value = null;
    } on BizException catch (e) {
      if (seq != _seq) return;
      if (e.isUnauthorized) {
        state.guest.value = true;
      } else if (e.code == ErrorCode.orderNotOwned) {
        state.notMine.value = true;
      } else {
        state.error.value = e.message;
      }
    } catch (e) {
      if (seq != _seq) return;
      state.error.value = describeError(e);
    } finally {
      if (seq == _seq) state.loading.value = false;
    }
  }

  Future<void> refreshList() async {
    if (!_isLoggedIn()) {
      state.guest.value = true;
      return;
    }
    state.refreshing.value = true;
    final seq = ++_seq;
    try {
      final paged = (await _api.orders(
        type: state.typeFilter.value,
        page: 1,
        pageSize: state.pageSize.value,
      )).unwrap();
      if (seq != _seq) return;
      state.orders.assignAll(paged.list);
      state.total.value = paged.total;
      state.page.value = paged.page;
      state.pageSize.value = paged.pageSize;
      state.error.value = null;
      state.notMine.value = false;
    } catch (e) {
      if (seq != _seq) return;
      Get.snackbar('刷新失败', describeError(e));
    } finally {
      if (seq == _seq) state.refreshing.value = false;
    }
  }

  Future<void> loadMore() async {
    if (state.loadingMore.value || state.loading.value) return;
    if (!state.hasMore) return;
    state.loadingMore.value = true;
    state.loadMoreError.value = null;
    final seq = _seq;
    try {
      final paged = (await _api.orders(
        type: state.typeFilter.value,
        page: state.page.value + 1,
        pageSize: state.pageSize.value,
      )).unwrap();
      if (seq != _seq) return;
      state.orders.addAll(paged.list); // 追加
      state.total.value = paged.total;
      state.page.value = paged.page;
      state.pageSize.value = paged.pageSize;
    } catch (e) {
      if (seq != _seq) return;
      state.loadMoreError.value = describeError(e);
    } finally {
      if (seq == _seq) state.loadingMore.value = false;
    }
  }

  Future<void> retry() => load();

  void goLogin() {
    Get.toNamed('/login', arguments: {'redirect': orderListRoute});
  }

  /// 继续支付（**对同一 orderNo**，服务端幂等只发货一次）。
  Future<void> payOrder(OrderItem order) async {
    if (!OrderListState.canContinuePay(order)) return;
    if (state.payingOrderNo.value != null) return; // 单一进行中
    state.payingOrderNo.value = order.orderNo;
    state.payError.value = null;
    try {
      final result = (await _api.mockPay(order.orderNo)).unwrap();
      if (result.status == OrderStatus.paid) {
        // 成功后刷新该订单状态与金额（直接重拉第一页，服务端是唯一事实来源）
        await _reloadFirstPage();
        await _refreshProfile();
      } else {
        state.payError.value = '支付未完成，请稍后再试';
      }
    } on BizException catch (e) {
      if (e.code == ErrorCode.orderNotOwned) {
        state.notMine.value = true;
        await _reloadFirstPage();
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
      state.payingOrderNo.value = null;
    }
  }

  Future<void> _reloadFirstPage() async {
    try {
      final paged = (await _api.orders(
        type: state.typeFilter.value,
        page: 1,
        pageSize: state.pageSize.value,
      )).unwrap();
      state.orders.assignAll(paged.list);
      state.total.value = paged.total;
      state.page.value = paged.page;
      state.pageSize.value = paged.pageSize;
    } catch (_) {
      // 刷新失败保留当前列表（订单状态以服务端为准，下次刷新再同步）
    }
  }

  /// 支付成功后刷新个人资料缓存（会员状态）。
  Future<void> _refreshProfile() async {
    final api = _accountApi;
    if (api == null || !Get.isRegistered<SessionController>()) return;
    try {
      Get.find<SessionController>().updateUserFromProfile(
        (await api.profile()).unwrap(),
      );
    } catch (_) {
      // 忽略：不影响「订单已支付」
    }
  }
}
