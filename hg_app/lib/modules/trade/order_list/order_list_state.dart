import 'package:get/get.dart';

import '../../../core/network/models/trade_models.dart';

/// 我的订单页状态 —— 对应 `specs/trade_order_list.yaml`。
class OrderListState {
  final loading = true.obs;
  final error = RxnString();

  /// 未登录（`guest`：先登录并 redirect 回本页，**不请求订单接口**）。
  final guest = false.obs;

  /// `21006`：订单无效 / 不属于当前账号。
  final notMine = false.obs;

  /// `type` 筛选（`VIP` / `COIN`；null = 两类混排）。来自路由参数，页面不重排。
  final typeFilter = RxnString();

  final orders = <OrderItem>[].obs;

  /// 服务端回显的分页信息。
  final total = 0.obs;
  final page = 1.obs;
  final pageSize = 20.obs;

  final loadingMore = false.obs;
  final refreshing = false.obs;
  final loadMoreError = RxnString();

  /// 正在「继续支付」的订单号（禁止连点；**同一订单幂等**）。
  final payingOrderNo = RxnString();

  /// 支付失败提示（服务端 message 优先），订单仍为待支付。
  final payError = RxnString();

  bool get hasMore => orders.length < total.value;

  /// 只有 `CREATED` 订单提供「继续支付」（已支付 / 已取消都没有）。
  static bool canContinuePay(OrderItem order) =>
      order.status == OrderStatus.created;
}
