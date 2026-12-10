// B3（付费闭环）widget 测试共用的假 TradeApi 与数据夹具。
//
// ⚠️ 文件名**不带 `_test`** —— 它不是用例，只被 `*_test.dart` import。
import 'dart:async';

import 'package:hg_app/core/network/api_envelope.dart';
import 'package:hg_app/core/network/models/content_models.dart';
import 'package:hg_app/core/network/models/trade_models.dart';
import 'package:hg_app/core/network/trade_api.dart';

import '../fake_content_api.dart' show ok, pageOf;

/// `implements TradeApi` 的假实现：只回放预设结果，**不发任何真实请求**。
///
/// 每个方法都留了可注入 handler，并记录调用参数/次数 —— 付费链路的关键断言
/// （「只下一次单」「重试复用同一 orderNo」「到账后是否重新拉余额」）都靠这些记录。
class FakeTradeApi implements TradeApi {
  FakeTradeApi({
    this.onVipPlans,
    this.onCoinPlans,
    this.onCreateVipOrder,
    this.onCreateCoinOrder,
    this.onMockPay,
    this.onOrders,
    this.onCoinAccount,
    this.onCoinLedger,
    this.onUnlock,
  });

  final Future<ApiEnvelope<List<VipPlan>>> Function()? onVipPlans;
  final Future<ApiEnvelope<List<CoinPlan>>> Function()? onCoinPlans;
  final Future<ApiEnvelope<CreateOrderResult>> Function(
    Map<String, dynamic> body,
  )?
  onCreateVipOrder;
  final Future<ApiEnvelope<CreateOrderResult>> Function(
    Map<String, dynamic> body,
  )?
  onCreateCoinOrder;
  final Future<ApiEnvelope<MockPayResult>> Function(String orderNo)? onMockPay;
  final Future<ApiEnvelope<PagedData<OrderItem>>> Function(
    String? type,
    int page,
    int pageSize,
  )?
  onOrders;
  final Future<ApiEnvelope<CoinAccount>> Function()? onCoinAccount;
  final Future<ApiEnvelope<PagedData<CoinLedgerItem>>> Function(
    String? type,
    int page,
    int pageSize,
  )?
  onCoinLedger;
  final Future<ApiEnvelope<UnlockResult>> Function(Map<String, dynamic> body)?
  onUnlock;

  // ── 调用记录 ──
  int vipPlansCalls = 0;
  int coinPlansCalls = 0;
  int coinAccountCalls = 0;
  int mockPayCalls = 0;
  final createVipOrderBodies = <Map<String, dynamic>>[];
  final createCoinOrderBodies = <Map<String, dynamic>>[];
  final mockPaidOrderNos = <String>[];
  final ordersCalls = <({String? type, int page, int pageSize})>[];
  final ledgerCalls = <({String? type, int page, int pageSize})>[];
  final unlockBodies = <Map<String, dynamic>>[];

  @override
  Future<ApiEnvelope<List<VipPlan>>> vipPlans() {
    vipPlansCalls++;
    return onVipPlans?.call() ?? Future.value(ok(vipPlanFixtures));
  }

  @override
  Future<ApiEnvelope<List<CoinPlan>>> coinPlans() {
    coinPlansCalls++;
    return onCoinPlans?.call() ?? Future.value(ok(coinPlanFixtures));
  }

  @override
  Future<ApiEnvelope<CreateOrderResult>> createVipOrder(
    Map<String, dynamic> body,
  ) {
    createVipOrderBodies.add(body);
    return onCreateVipOrder?.call(body) ??
        Future.value(
          ok(
            const CreateOrderResult(
              orderNo: 'VIP20261006001',
              amountCents: 10000,
              days: 30,
              status: OrderStatus.created,
            ),
          ),
        );
  }

  @override
  Future<ApiEnvelope<CreateOrderResult>> createCoinOrder(
    Map<String, dynamic> body,
  ) {
    createCoinOrderBodies.add(body);
    return onCreateCoinOrder?.call(body) ??
        Future.value(
          ok(
            const CreateOrderResult(
              orderNo: 'COIN20261006001',
              amountCents: 6000,
              coinAmount: 600,
              status: OrderStatus.created,
            ),
          ),
        );
  }

  @override
  Future<ApiEnvelope<MockPayResult>> mockPay(String orderNo) {
    mockPayCalls++;
    mockPaidOrderNos.add(orderNo);
    return onMockPay?.call(orderNo) ??
        Future.value(
          ok(
            MockPayResult(
              status: OrderStatus.paid,
              vipExpireAt: DateTime.utc(2026, 11, 5, 12),
            ),
          ),
        );
  }

  @override
  Future<ApiEnvelope<PagedData<OrderItem>>> orders({
    String? type,
    int? page,
    int? pageSize,
  }) {
    final call = (
      type: type,
      page: page ?? 1,
      pageSize: pageSize ?? 20,
    );
    ordersCalls.add(call);
    return onOrders?.call(call.type, call.page, call.pageSize) ??
        Future.value(ok(pageOf(const <OrderItem>[])));
  }

  @override
  Future<ApiEnvelope<CoinAccount>> coinAccount() {
    coinAccountCalls++;
    return onCoinAccount?.call() ??
        Future.value(ok(const CoinAccount(balance: 0)));
  }

  @override
  Future<ApiEnvelope<PagedData<CoinLedgerItem>>> coinLedger({
    String? type,
    int? page,
    int? pageSize,
  }) {
    final call = (
      type: type,
      page: page ?? 1,
      pageSize: pageSize ?? 20,
    );
    ledgerCalls.add(call);
    return onCoinLedger?.call(call.type, call.page, call.pageSize) ??
        Future.value(ok(pageOf(const <CoinLedgerItem>[])));
  }

  @override
  Future<ApiEnvelope<UnlockResult>> unlock(Map<String, dynamic> body) {
    unlockBodies.add(body);
    return onUnlock?.call(body) ??
        Future.value(
          ok(const UnlockResult(unlocked: true, coinCost: 38, balance: 12)),
        );
  }
}

/// 与现网一致的两档参考：月卡 10000 分/30 天；600 金币 = 6000 分。
const vipPlanFixtures = <VipPlan>[
  VipPlan(id: 1, name: '月卡', days: 30, priceCents: 10000),
];

const coinPlanFixtures = <CoinPlan>[
  CoinPlan(id: 1, name: '常用包', coinAmount: 600, priceCents: 6000),
];

/// 金币账户夹具。
CoinAccount coinAccountFixture({
  int balance = 100,
  int totalRecharged = 300,
  int totalConsumed = 200,
}) => CoinAccount(
  balance: balance,
  totalRecharged: totalRecharged,
  totalConsumed: totalConsumed,
);

/// VIP 订单（`days` 有值，`coinAmount` 显式为 null）。
OrderItem vipOrderFixture({
  String orderNo = 'VIP1',
  String planName = '月卡',
  int amountCents = 10000,
  OrderStatus status = OrderStatus.paid,
  int? days = 30,
  DateTime? createdAt,
  DateTime? paidAt,
}) => OrderItem(
  orderNo: orderNo,
  orderType: OrderType.vip,
  planId: 1,
  planName: planName,
  amountCents: amountCents,
  status: status,
  payChannel: PayChannel.mock,
  paidAt: paidAt,
  createdAt: createdAt ?? DateTime.utc(2026, 10, 6, 4),
  days: days,
  startAt: DateTime.utc(2026, 10, 6),
  endAt: DateTime.utc(2026, 11, 5),
);

/// 金币订单（`coinAmount` 有值，`days` 显式为 null）。
OrderItem coinOrderFixture({
  String orderNo = 'COIN1',
  int amountCents = 6000,
  int coinAmount = 600,
  OrderStatus status = OrderStatus.paid,
  DateTime? createdAt,
}) => OrderItem(
  orderNo: orderNo,
  orderType: OrderType.coin,
  planId: 1,
  planName: '常用包',
  amountCents: amountCents,
  status: status,
  payChannel: PayChannel.mock,
  createdAt: createdAt ?? DateTime.utc(2026, 10, 5, 4),
  paidAt: status == OrderStatus.paid ? DateTime.utc(2026, 10, 5, 4) : null,
  coinAmount: coinAmount,
);

/// 流水夹具（`change` 正数入账 / 负数出账）。
CoinLedgerItem ledgerFixture({
  required int id,
  required int change,
  required int balanceAfter,
  required CoinLedgerType? type,
  String? remark,
  DateTime? createdAt,
}) => CoinLedgerItem(
  id: id,
  change: change,
  balanceAfter: balanceAfter,
  type: type,
  remark: remark,
  createdAt: createdAt ?? DateTime.utc(2026, 10, 5, 13, 14),
);
