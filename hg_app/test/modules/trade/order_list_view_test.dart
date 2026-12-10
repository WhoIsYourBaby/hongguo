// 我的订单 widget 测试 —— 对应 `specs/trade_order_list.yaml`。
//
// 重点：① 混排两类订单、金额分转元、状态中文；
//       ② **只有 CREATED 订单有「继续支付」**；
//       ③ 继续支付走**同一 orderNo**（服务端幂等），成功后列表刷新；
//       ④ 连点只支付一次；⑤ 未登录不请求接口；⑥ 不出现退款/取消/删除入口。
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/core/network/api_envelope.dart';
import 'package:hg_app/core/network/api_exception.dart';
import 'package:hg_app/core/network/models/trade_models.dart';
import 'package:hg_app/modules/trade/order_list/order_list_logic.dart';
import 'package:hg_app/modules/trade/order_list/order_list_view.dart';

import '../fake_content_api.dart' show ok, pageOf;
import 'fake_trade_api.dart';

void main() {
  tearDown(Get.reset);

  void usePhoneSurface(WidgetTester tester) {
    tester.view.physicalSize = const Size(1200, 2400);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
  }

  Future<OrderListLogic> pumpOrders(
    WidgetTester tester,
    FakeTradeApi api, {
    bool loggedIn = true,
  }) async {
    usePhoneSurface(tester);
    final logic = OrderListLogic(api, isLoggedIn: () => loggedIn);
    Get.put<OrderListLogic>(logic);
    await tester.pumpWidget(const GetMaterialApp(home: OrderListView()));
    await tester.pumpAndSettle();
    return logic;
  }

  testWidgets('混排两类：金额分转元、状态中文、只有待支付有「继续支付」', (tester) async {
    final api = FakeTradeApi(
      onOrders: (_, _, _) async => ok(
        pageOf([
          vipOrderFixture(
            orderNo: 'VIP1',
            status: OrderStatus.created,
            amountCents: 10000,
          ),
          coinOrderFixture(
            orderNo: 'COIN1',
            status: OrderStatus.paid,
            amountCents: 6000,
          ),
        ], total: 2),
      ),
    );
    await pumpOrders(tester, api);

    expect(find.text('月卡 · 30 天'), findsOneWidget);
    expect(find.text('600 金币'), findsOneWidget);
    expect(find.text('¥100.00'), findsOneWidget); // 分 → 元
    expect(find.text('¥60.00'), findsOneWidget);
    expect(find.text('待支付'), findsOneWidget);
    expect(find.text('已支付'), findsOneWidget);
    // ⚠️ 只有 CREATED 提供继续支付
    expect(find.byKey(const Key('order-pay-VIP1')), findsOneWidget);
    expect(find.byKey(const Key('order-pay-COIN1')), findsNothing);
  });

  testWidgets('⚠️ 继续支付：走同一 orderNo，成功后列表立即刷新为已支付', (tester) async {
    var ordersCalls = 0;
    final api = FakeTradeApi(
      onOrders: (_, _, _) async {
        ordersCalls++;
        // 第一次：待支付；支付成功后再拉：已支付
        return ok(
          pageOf([
            vipOrderFixture(
              orderNo: 'VIP1',
              status: ordersCalls == 1
                  ? OrderStatus.created
                  : OrderStatus.paid,
            ),
          ], total: 1),
        );
      },
    );
    await pumpOrders(tester, api);

    expect(find.byKey(const Key('order-pay-VIP1')), findsOneWidget);

    await tester.tap(find.byKey(const Key('order-pay-VIP1')));
    await tester.pumpAndSettle();

    expect(api.mockPaidOrderNos, ['VIP1']);
    expect(api.ordersCalls.length, 2, reason: '支付成功后重拉第一页');
    expect(find.byKey(const Key('order-pay-VIP1')), findsNothing);
    expect(find.text('已支付'), findsOneWidget);
  });

  testWidgets('⚠️ 连点继续支付：只支付 1 次（幂等只发货一次）', (tester) async {
    final pending = Completer<ApiEnvelope<MockPayResult>>();
    final api = FakeTradeApi(
      onOrders: (_, _, _) async => ok(
        pageOf([
          vipOrderFixture(orderNo: 'VIP1', status: OrderStatus.created),
        ], total: 1),
      ),
      onMockPay: (_) => pending.future,
    );
    await pumpOrders(tester, api);

    await tester.tap(find.byKey(const Key('order-pay-VIP1')));
    await tester.pump();
    await tester.tap(
      find.byKey(const Key('order-pay-VIP1')),
      warnIfMissed: false,
    );
    await tester.pump();

    expect(api.mockPayCalls, 1);
    expect(api.mockPaidOrderNos, ['VIP1']);

    pending.complete(ok(const MockPayResult(status: OrderStatus.paid)));
    await tester.pumpAndSettle();
  });

  testWidgets('未登录：先登录、**不请求订单接口**', (tester) async {
    final api = FakeTradeApi();
    await pumpOrders(tester, api, loggedIn: false);

    expect(find.byKey(const Key('orders-guest')), findsOneWidget);
    expect(api.ordersCalls, isEmpty);
  });

  testWidgets('空态：给充值 / 会员两个引导入口', (tester) async {
    final api = FakeTradeApi(
      onOrders: (_, _, _) async => ok(pageOf(const <OrderItem>[])),
    );
    await pumpOrders(tester, api);

    expect(find.byKey(const Key('orders-empty')), findsOneWidget);
    expect(find.text('去充值金币'), findsOneWidget);
    expect(find.text('开通会员'), findsOneWidget);
  });

  testWidgets('页面不出现退款 / 取消订单 / 删除订单入口', (tester) async {
    final api = FakeTradeApi(
      onOrders: (_, _, _) async => ok(
        pageOf([vipOrderFixture(orderNo: 'VIP1')], total: 1),
      ),
    );
    await pumpOrders(tester, api);

    for (final word in ['退款', '取消订单', '删除订单']) {
      expect(
        find.ancestor(
          of: find.textContaining(word),
          matching: find.byType(ButtonStyleButton),
        ),
        findsNothing,
        reason: '不出现「$word」入口',
      );
    }
  });

  testWidgets('⚠️ 21006（订单不属于当前账号）：单独成态并可刷新', (tester) async {
    final api = FakeTradeApi(
      onOrders: (_, _, _) async => throw const BizException(
        code: 21006,
        message: '该订单无效或不属于当前账号',
      ),
    );
    await pumpOrders(tester, api);

    expect(find.byKey(const Key('orders-not-mine')), findsOneWidget);
  });
}
