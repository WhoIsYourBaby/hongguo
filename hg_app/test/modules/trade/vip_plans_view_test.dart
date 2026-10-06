// 开通会员 widget 测试 —— 对应 `specs/trade_vip_plans.yaml`。
//
// 重点守「付费链路最容易假绿」的几条：
//   ① 未登录 / 20003 → 走登录，**不是「列表为空」**，且不创建订单；
//   ② 只下一次单；支付失败重试**复用同一 orderNo**；
//   ③ 连点只触发一次下单 + 一次支付；
//   ④ 续费是**在到期时间上叠加**（10 天 + 30 天 = 40 天）；
//   ⑤ 套餐为空时不展示支付按钮。
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/core/network/api_envelope.dart';
import 'package:hg_app/core/network/api_exception.dart';
import 'package:hg_app/core/network/dio_client.dart';
import 'package:hg_app/core/network/models/auth_models.dart';
import 'package:hg_app/core/network/models/trade_models.dart';
import 'package:hg_app/core/session/session_controller.dart';
import 'package:hg_app/modules/trade/vip_plans/vip_plans_logic.dart';
import 'package:hg_app/modules/trade/vip_plans/vip_plans_view.dart';

import '../fake_content_api.dart' show ok;
import 'fake_trade_api.dart';

void main() {
  tearDown(Get.reset);

  void usePhoneSurface(WidgetTester tester) {
    tester.view.physicalSize = const Size(1200, 2400);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
  }

  Future<VipPlansLogic> pumpVip(
    WidgetTester tester,
    FakeTradeApi api, {
    bool loggedIn = true,
  }) async {
    usePhoneSurface(tester);
    final logic = VipPlansLogic(api, isLoggedIn: () => loggedIn);
    Get.put<VipPlansLogic>(logic);
    await tester.pumpWidget(const GetMaterialApp(home: VipPlansView()));
    await tester.pumpAndSettle();
    return logic;
  }

  testWidgets('未登录：走登录态且**不发任何请求**', (tester) async {
    final api = FakeTradeApi();
    await pumpVip(tester, api, loggedIn: false);

    expect(find.byKey(const Key('vip-guest')), findsOneWidget);
    expect(api.vipPlansCalls, 0);
    expect(api.createVipOrderBodies, isEmpty);
  });

  testWidgets('⚠️ 商品列表 20003：按「未登录」处理，不是「暂无套餐」', (tester) async {
    final api = FakeTradeApi(
      onVipPlans: () async =>
          throw const BizException(code: 20003, message: '登录状态已失效，请重新登录'),
    );
    await pumpVip(tester, api);

    expect(find.byKey(const Key('vip-guest')), findsOneWidget);
    expect(find.byKey(const Key('vip-empty')), findsNothing);
    expect(api.vipPlansCalls, 1);
  });

  testWidgets('成功：价格分转元、默认选中第一档、应付金额一致', (tester) async {
    final api = FakeTradeApi();
    final logic = await pumpVip(tester, api);

    expect(find.text('¥100.00'), findsWidgets); // 10000 分 → 100.00 元
    expect(logic.state.selectedPlanId.value, 1);
    expect(logic.state.plans.length, 1);
    expect(find.byKey(const Key('vip-plan-1')), findsOneWidget);
    // 支付按钮文案体现模拟支付
    expect(find.textContaining('模拟支付'), findsWidgets);
  });

  testWidgets('支付成功：先下单再支付，展示服务端返回的新到期时间', (tester) async {
    final api = FakeTradeApi();
    final logic = await pumpVip(tester, api);

    await tester.tap(find.byKey(const Key('trade-pay-btn')));
    await tester.pumpAndSettle();

    expect(api.createVipOrderBodies.length, 1);
    expect(api.createVipOrderBodies.first['planId'], 1);
    expect(api.mockPaidOrderNos, ['VIP20261006001']);
    expect(find.byKey(const Key('vip-paid')), findsOneWidget);
    expect(find.text('支付成功'), findsOneWidget);
    expect(logic.state.paid.value, isTrue);
    expect(logic.state.successExpireAt.value, isNotNull);
  });

  testWidgets('⚠️ 支付失败：保留订单号，重试**复用同一订单**（不新建）', (tester) async {
    var mockCalls = 0;
    final api = FakeTradeApi(
      onMockPay: (_) async {
        mockCalls++;
        if (mockCalls == 1) {
          throw const HttpFailure(statusCode: 500, message: '服务异常，请稍后重试');
        }
        return ok(
          MockPayResult(
            status: OrderStatus.paid,
            vipExpireAt: DateTime.utc(2026, 11, 5, 12),
          ),
        );
      },
    );
    await pumpVip(tester, api);

    await tester.tap(find.byKey(const Key('trade-pay-btn')));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('vip-pay-notice')), findsOneWidget);
    expect(find.textContaining('服务异常，请稍后重试'), findsWidgets);
    expect(api.createVipOrderBodies.length, 1, reason: '只允许下一单');

    await tester.tap(find.text('重试支付'));
    await tester.pumpAndSettle();

    expect(api.createVipOrderBodies.length, 1, reason: '重试不得新建订单');
    expect(api.mockPaidOrderNos, ['VIP20261006001', 'VIP20261006001']);
    expect(find.byKey(const Key('vip-paid')), findsOneWidget);
  });

  testWidgets('⚠️ 连点支付：只下 1 单、只支付 1 次', (tester) async {
    final pending = Completer<ApiEnvelope<MockPayResult>>();
    final api = FakeTradeApi(onMockPay: (_) => pending.future);
    await pumpVip(tester, api);

    // 连点 3 次（第一次进入在途后两次应被 logic 的 busy 挡住）
    await tester.tap(find.byKey(const Key('trade-pay-btn')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('trade-pay-btn')), warnIfMissed: false);
    await tester.pump();
    await tester.tap(find.byKey(const Key('trade-pay-btn')), warnIfMissed: false);
    await tester.pump();

    expect(api.createVipOrderBodies.length, 1);
    expect(api.mockPayCalls, 1);

    pending.complete(
      ok(
        MockPayResult(
          status: OrderStatus.paid,
          vipExpireAt: DateTime.utc(2026, 11, 5, 12),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('vip-paid')), findsOneWidget);
  });

  testWidgets('套餐为空：不展示支付按钮', (tester) async {
    final api = FakeTradeApi(onVipPlans: () async => ok(const <VipPlan>[]));
    await pumpVip(tester, api);

    expect(find.byKey(const Key('vip-empty')), findsOneWidget);
    expect(find.byKey(const Key('trade-pay-btn')), findsNothing);
  });

  testWidgets('⚠️ 续费在到期时间上叠加：剩 10 天 + 30 天 = 40 天（不是从今天重算）', (tester) async {
    final client = DioClient.create();
    final session = SessionController(client);
    Get.put<SessionController>(session);
    final expire = DateTime.now().add(const Duration(days: 10));
    session.updateUser(
      UserBrief(
        id: 1,
        nickname: '会员用户',
        isVip: true,
        vipExpireAt: expire,
      ),
    );

    final api = FakeTradeApi();
    final logic = await pumpVip(tester, api);

    expect(logic.state.isVip.value, isTrue);
    final estimated = logic.state.estimatedExpireAfter(vipPlanFixtures.first);
    expect(estimated, isNotNull);
    expect(estimated!.difference(expire).inDays, 30, reason: '叠加 30 天');

    // 文案明确表达「叠加」而不是重算
    expect(
      find.textContaining('续费将在到期时间上叠加', findRichText: true),
      findsOneWidget,
    );
    expect(
      find.textContaining('不是从今天重新计算', findRichText: true),
      findsOneWidget,
    );
  });

  testWidgets('页面不出现自动续费 / 退款 / 取消订单入口', (tester) async {
    final api = FakeTradeApi();
    await pumpVip(tester, api);

    expect(find.textContaining('自动续费'), findsNothing);
    expect(find.textContaining('退款'), findsNothing);
    expect(find.textContaining('取消订单'), findsNothing);
  });
}
