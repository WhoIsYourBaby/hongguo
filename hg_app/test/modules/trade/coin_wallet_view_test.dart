// 金币钱包 widget 测试 —— 对应 `specs/trade_coin_wallet.yaml`。
//
// 重点：① 余额与接口一致；② 流水**正负号与 change 一致**（不取反）；
//       ③ 每种类型都有中文文案；④ 空流水空态但余额照常；
//       ⑤ 翻页只追加、到底「没有更多了」；⑥ 不出现提现/转账/赠与入口。
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/core/network/models/trade_models.dart';
import 'package:hg_app/modules/trade/coin_wallet/coin_wallet_logic.dart';
import 'package:hg_app/modules/trade/coin_wallet/coin_wallet_view.dart';

import '../fake_content_api.dart' show ok, pageOf;
import 'fake_trade_api.dart';

void main() {
  tearDown(Get.reset);

  void usePhoneSurface(WidgetTester tester) {
    tester.view.physicalSize = const Size(1200, 2400);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
  }

  Future<CoinWalletLogic> pumpWallet(
    WidgetTester tester,
    FakeTradeApi api, {
    bool loggedIn = true,
  }) async {
    usePhoneSurface(tester);
    final logic = CoinWalletLogic(api, isLoggedIn: () => loggedIn);
    Get.put<CoinWalletLogic>(logic);
    await tester.pumpWidget(const GetMaterialApp(home: CoinWalletView()));
    await tester.pumpAndSettle();
    return logic;
  }

  testWidgets('余额与接口一致；流水类型中文 + 正负号不取反', (tester) async {
    final api = FakeTradeApi(
      onCoinAccount: () async => ok(coinAccountFixture(balance: 176)),
      onCoinLedger: (_, _, _) async => ok(
        pageOf([
          ledgerFixture(
            id: 1,
            change: -12,
            balanceAfter: 176,
            type: CoinLedgerType.unlock,
            remark: '《你好少年》第 2 集',
          ),
          ledgerFixture(
            id: 2,
            change: 188,
            balanceAfter: 188,
            type: CoinLedgerType.recharge,
          ),
        ], total: 2),
      ),
    );
    await pumpWallet(tester, api);

    expect(find.textContaining('176'), findsWidgets);
    expect(find.text('解锁剧集'), findsOneWidget);
    expect(find.text('充值'), findsOneWidget);
    // 正负号直接来自 change
    expect(find.text('-12'), findsOneWidget);
    expect(find.text('+188'), findsOneWidget);
    // balanceAfter 快照
    expect(find.text('余额 176'), findsOneWidget);
    expect(find.text('余额 188'), findsOneWidget);
    // 累计
    expect(find.text('累计充值'), findsOneWidget);
    expect(find.text('累计消耗'), findsOneWidget);
  });

  // ⚠️ 说明：模型层把 `type` 解成枚举，**未知线格式取值会在解析时抛错**
  //（`trade_models` 的枚举是严格映射，core 不可改）→ 这里只能覆盖 `type == null`
  //（服务端没给类型）的兜底文案，做不到「展示未知类型原文」。已写入交付报告。
  testWidgets('类型缺失时用中性文案，不出现「未知」字样', (tester) async {
    final api = FakeTradeApi(
      onCoinLedger: (_, _, _) async => ok(
        pageOf([
          ledgerFixture(id: 9, change: 5, balanceAfter: 5, type: null),
        ]),
      ),
    );
    await pumpWallet(tester, api);

    expect(find.text('金币变动'), findsOneWidget);
    expect(find.textContaining('未知'), findsNothing);
  });

  testWidgets('未登录：先登录、**不请求钱包接口**', (tester) async {
    final api = FakeTradeApi();
    await pumpWallet(tester, api, loggedIn: false);

    expect(find.byKey(const Key('wallet-guest')), findsOneWidget);
    expect(api.coinAccountCalls, 0);
    expect(api.ledgerCalls, isEmpty);
  });

  testWidgets('空流水：空态 + 余额仍正常展示', (tester) async {
    final api = FakeTradeApi(
      onCoinAccount: () async => ok(coinAccountFixture(balance: 88)),
      onCoinLedger: (_, _, _) async => ok(pageOf(const <CoinLedgerItem>[])),
    );
    await pumpWallet(tester, api);

    expect(find.byKey(const Key('wallet-empty-ledger')), findsOneWidget);
    expect(find.textContaining('88'), findsWidgets, reason: '余额区仍展示');
  });

  testWidgets('翻页：只追加、到底展示「没有更多了」', (tester) async {
    final api = FakeTradeApi(
      onCoinAccount: () async => ok(coinAccountFixture(balance: 30)),
      onCoinLedger: (_, page, _) async => page == 1
          ? ok(
              pageOf([
                ledgerFixture(
                  id: 1,
                  change: -10,
                  balanceAfter: 30,
                  type: CoinLedgerType.unlock,
                ),
              ], total: 2),
            )
          : ok(
              pageOf([
                ledgerFixture(
                  id: 2,
                  change: 40,
                  balanceAfter: 40,
                  type: CoinLedgerType.recharge,
                ),
              ], total: 2, page: 2),
            ),
    );
    final logic = await pumpWallet(tester, api);

    expect(logic.state.ledger.length, 1);
    expect(logic.state.hasMore, isTrue);

    await logic.loadMore();
    await tester.pumpAndSettle();

    expect(logic.state.ledger.length, 2, reason: '追加而不是替换');
    expect(api.ledgerCalls.length, 2);
    expect(find.text('没有更多了'), findsOneWidget);

    // 到底后再点也不会发请求
    await logic.loadMore();
    await tester.pumpAndSettle();
    expect(api.ledgerCalls.length, 2);
  });

  testWidgets('页面不出现提现 / 转账 / 赠送入口', (tester) async {
    final api = FakeTradeApi();
    await pumpWallet(tester, api);

    for (final word in ['提现', '转账', '赠送', '转赠']) {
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
