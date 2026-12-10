// 金币充值 widget 测试 —— 对应 `specs/trade_coin_recharge.yaml`。
//
// 重点：① 未登录不创建订单；② **到账金额用服务端 coinAmount**（不自己相加）；
//       ③ 支付成功后**必须另拉 coinAccount** 刷新余额；④ 连点只产生一笔到账；
//       ⑤ 档位为空不展示支付按钮；⑥ 不出现退款/提现/转赠。
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/core/network/api_envelope.dart';
import 'package:hg_app/core/network/api_exception.dart';
import 'package:hg_app/core/network/models/trade_models.dart';
import 'package:hg_app/modules/trade/coin_recharge/coin_recharge_logic.dart';
import 'package:hg_app/modules/trade/coin_recharge/coin_recharge_view.dart';

import '../fake_content_api.dart' show ok;
import 'fake_trade_api.dart';

void main() {
  tearDown(Get.reset);

  void usePhoneSurface(WidgetTester tester) {
    tester.view.physicalSize = const Size(1200, 2400);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
  }

  Future<CoinRechargeLogic> pumpRecharge(
    WidgetTester tester,
    FakeTradeApi api, {
    bool loggedIn = true,
  }) async {
    usePhoneSurface(tester);
    final logic = CoinRechargeLogic(api, isLoggedIn: () => loggedIn);
    Get.put<CoinRechargeLogic>(logic);
    await tester.pumpWidget(const GetMaterialApp(home: CoinRechargeView()));
    await tester.pumpAndSettle();
    return logic;
  }

  testWidgets('未登录：走登录态、**不创建订单**、不请求商品列表', (tester) async {
    final api = FakeTradeApi();
    await pumpRecharge(tester, api, loggedIn: false);

    expect(find.byKey(const Key('recharge-guest')), findsOneWidget);
    expect(api.coinPlansCalls, 0);
    expect(api.createCoinOrderBodies, isEmpty);
  });

  testWidgets('平衡：档位与价格分转元、余额来自接口', (tester) async {
    final api = FakeTradeApi(
      onCoinAccount: () async => ok(coinAccountFixture(balance: 120)),
    );
    await pumpRecharge(tester, api);

    expect(find.text('¥60.00'), findsWidgets); // 6000 分
    expect(find.textContaining('120'), findsWidgets); // 余额
    expect(find.text('1 元 = 10 金币'), findsOneWidget);
  });

  testWidgets('⚠️ 到账金币用服务端 coinAmount（不自己把 coinAmount+bonusCoin 相加）', (tester) async {
    // 档位：600 + 赠送 100（客户端相加会得到 700）；
    // 但服务端订单快照给的是 650 → 必须显示 650。
    final api = FakeTradeApi(
      onCoinPlans: () async => ok(const [
        CoinPlan(
          id: 2,
          name: '超值包',
          coinAmount: 600,
          bonusCoin: 100,
          priceCents: 6000,
        ),
      ]),
      onCreateCoinOrder: (_) async => ok(
        const CreateOrderResult(
          orderNo: 'COIN9',
          amountCents: 6000,
          coinAmount: 650,
          status: OrderStatus.created,
        ),
      ),
      onCoinAccount: () async => ok(coinAccountFixture(balance: 770)),
    );
    await pumpRecharge(tester, api);

    await tester.tap(find.byKey(const Key('trade-pay-btn')));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('recharge-paid')), findsOneWidget);
    expect(find.text('+650 金币'), findsOneWidget, reason: '以服务端订单快照为准');
    expect(find.text('+700 金币'), findsNothing, reason: '不得自行相加');
  });

  testWidgets('⚠️ 支付成功后**重新拉余额**并展示新余额（不是充值前的旧值）', (tester) async {
    var balanceCalls = 0;
    final api = FakeTradeApi(
      onCoinAccount: () async {
        balanceCalls++;
        // 首屏 0 → 发货后 600（服务端在 mock-pay 里发货）
        return ok(coinAccountFixture(balance: balanceCalls == 1 ? 0 : 600));
      },
    );
    await pumpRecharge(tester, api);

    await tester.tap(find.byKey(const Key('trade-pay-btn')));
    await tester.pumpAndSettle();

    expect(api.coinAccountCalls, 2, reason: '首屏 1 次 + 支付成功后 1 次');
    expect(find.byKey(const Key('recharge-paid')), findsOneWidget);
    expect(find.textContaining('600 金币'), findsWidgets, reason: '展示刷新后的余额');
    expect(find.text('+600 金币'), findsOneWidget);
  });

  testWidgets('⚠️ 连点支付：只下 1 单、只支付 1 次', (tester) async {
    final pending = Completer<ApiEnvelope<MockPayResult>>();
    final api = FakeTradeApi(onMockPay: (_) => pending.future);
    await pumpRecharge(tester, api);

    await tester.tap(find.byKey(const Key('trade-pay-btn')));
    await tester.pump();
    await tester.tap(
      find.byKey(const Key('trade-pay-btn')),
      warnIfMissed: false,
    );
    await tester.pump();
    await tester.tap(
      find.byKey(const Key('trade-pay-btn')),
      warnIfMissed: false,
    );
    await tester.pump();

    expect(api.createCoinOrderBodies.length, 1);
    expect(api.mockPayCalls, 1);

    pending.complete(
      ok(const MockPayResult(status: OrderStatus.paid)),
    );
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('recharge-paid')), findsOneWidget);
  });

  testWidgets('支付失败：保留订单号，重试复用同一订单', (tester) async {
    var calls = 0;
    final api = FakeTradeApi(
      onMockPay: (_) async {
        calls++;
        if (calls == 1) {
          throw const HttpFailure(statusCode: 500, message: '服务异常，请稍后重试');
        }
        return ok(const MockPayResult(status: OrderStatus.paid));
      },
    );
    await pumpRecharge(tester, api);

    await tester.tap(find.byKey(const Key('trade-pay-btn')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('recharge-pay-notice')), findsOneWidget);
    expect(api.createCoinOrderBodies.length, 1);

    await tester.tap(find.text('重试支付'));
    await tester.pumpAndSettle();
    expect(api.createCoinOrderBodies.length, 1, reason: '重试不新建订单');
    expect(api.mockPaidOrderNos, ['COIN20261006001', 'COIN20261006001']);
  });

  testWidgets('档位为空：不展示支付按钮', (tester) async {
    final api = FakeTradeApi(onCoinPlans: () async => ok(const <CoinPlan>[]));
    await pumpRecharge(tester, api);

    expect(find.byKey(const Key('recharge-empty')), findsOneWidget);
    expect(find.byKey(const Key('trade-pay-btn')), findsNothing);
  });

  testWidgets('页面不出现退款 / 提现 / 转赠入口', (tester) async {
    final api = FakeTradeApi();
    await pumpRecharge(tester, api);

    // ⚠️ 断言「没有入口」而不是「没有这几个字」：页面里那句
    //「金币…不可提现、不可转赠」是**契约声明**，本来就该出现。
    for (final word in ['退款', '提现', '转赠', '转账']) {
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

}
