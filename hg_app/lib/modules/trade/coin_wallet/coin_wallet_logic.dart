import 'package:get/get.dart';

import '../../../core/network/api_exception.dart';
import '../../../core/network/dio_client.dart';
import '../../../core/network/trade_api.dart';
import '../../../core/session/session_controller.dart';
import '../trade_routes.dart';
import 'coin_wallet_state.dart';

/// 金币钱包逻辑 —— 对应 `specs/trade_coin_wallet.yaml`，接真实 c07。
///
/// ## 规格硬线
/// 1. **未登录不请求接口**，先登录（`guest`）；`20003/20004` 由 core 统一登出后切 `guest`。
/// 2. **金额正负号与 `change` 一致**（正数入账 / 负数出账），不取反 —— 展示层直接用 `change`。
/// 3. **页码分页**：`page` / `pageSize` 以服务端回显为准；翻页**只追加**且**同一时刻只有一个请求**。
/// 4. 金币**永不过期、不可提现、不可转赠** → 页面不出现相关入口。
class CoinWalletLogic extends GetxController {
  CoinWalletLogic(
    this._api, {
    bool Function()? isLoggedIn,
  }) : _isLoggedIn = isLoggedIn ?? _defaultIsLoggedIn;

  final TradeApi _api;
  final bool Function() _isLoggedIn;

  final state = CoinWalletState();

  int _seq = 0;

  static bool _defaultIsLoggedIn() =>
      Get.isRegistered<SessionController>() &&
      Get.find<SessionController>().isLoggedIn;

  @override
  void onInit() {
    super.onInit();
    load();
  }

  /// 首屏：余额 + 第一页流水。
  Future<void> load() async {
    if (!_isLoggedIn()) {
      state.loading.value = false;
      state.guest.value = true;
      return;
    }
    state.guest.value = false;
    state.loading.value = true;
    state.error.value = null;
    state.loadMoreError.value = null;
    final seq = ++_seq;
    try {
      final balanceFuture = _api.coinAccount();
      final ledgerFuture = _api.coinLedger(page: 1, pageSize: state.pageSize.value);
      final account = (await balanceFuture).unwrap();
      final paged = (await ledgerFuture).unwrap();
      if (seq != _seq) return; // 迟到响应丢弃
      state.balance.value = account.balance;
      state.totalRecharged.value = account.totalRecharged;
      state.totalConsumed.value = account.totalConsumed;
      state.ledger.assignAll(paged.list);
      state.total.value = paged.total;
      state.page.value = paged.page;
      state.pageSize.value = paged.pageSize;
      state.error.value = null;
    } on BizException catch (e) {
      if (seq != _seq) return;
      if (e.isUnauthorized) {
        state.guest.value = true;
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

  /// 下拉刷新（余额 + 第一页流水，保留已加载内容直到新数据回来）。
  ///
  /// ⚠️ 刻意**不叫 `refresh()`**：`GetxController` 自带 `void refresh()`（内部 `update()`），
  /// 重名会把框架语义盖掉。
  Future<void> refreshList() async {
    if (!_isLoggedIn()) {
      state.guest.value = true;
      return;
    }
    state.refreshing.value = true;
    final seq = ++_seq;
    try {
      final account = (await _api.coinAccount()).unwrap();
      final paged =
          (await _api.coinLedger(page: 1, pageSize: state.pageSize.value)).unwrap();
      if (seq != _seq) return;
      state.balance.value = account.balance;
      state.totalRecharged.value = account.totalRecharged;
      state.totalConsumed.value = account.totalConsumed;
      state.ledger.assignAll(paged.list);
      state.total.value = paged.total;
      state.page.value = paged.page;
      state.pageSize.value = paged.pageSize;
      state.error.value = null;
    } catch (e) {
      if (seq != _seq) return;
      Get.snackbar('刷新失败', describeError(e));
    } finally {
      if (seq == _seq) state.refreshing.value = false;
    }
  }

  /// 上滑加载更多（追加；同一时刻只有一个请求）。
  Future<void> loadMore() async {
    if (state.loadingMore.value || state.loading.value) return;
    if (!state.hasMore) return; // 到底后不再请求
    state.loadingMore.value = true;
    state.loadMoreError.value = null;
    final seq = _seq;
    try {
      final paged = (await _api.coinLedger(
        page: state.page.value + 1,
        pageSize: state.pageSize.value,
      )).unwrap();
      if (seq != _seq) return;
      state.ledger.addAll(paged.list);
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
    Get.toNamed('/login', arguments: {'redirect': coinWalletRoute});
  }

  /// 去充值（`from = wallet`）；**等用户从充值页返回后**再刷新余额与流水。
  Future<void> openRecharge() async {
    if (!tradeRouteRegistered(coinRechargeRoute)) {
      Get.snackbar('提示', '金币充值页尚未注册路由，等 Lead 注册后即可进入');
      return;
    }
    await Get.toNamed(coinRechargeRoute, arguments: {'from': 'wallet'});
    await refreshList();
  }
}
