// 付费墙解锁 widget 测试 —— 对应 `specs/play_paywall_sheet.yaml`（B3 接真实 c07）。
//
// 重点守「看起来成功、其实是假的」那几条：
//   ① 解锁请求**只带 episodeId**（价格由服务端定，客户端不传价）；
//   ② 解锁成功后**必须重新取播放凭证**（不能本地直接放行）；
//   ③ 余额不足（21001）→ 卡片保留 + 充值引导，且不重取凭证；
//   ④ 连点只发一次解锁请求（防重复扣费）；
//   ⑤ 21005 内容不可播 → 关闭卡片 + 不可播态（未扣费）；
//   ⑥ 未登录 → 先走登录，不发解锁请求。
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/core/network/api_envelope.dart';
import 'package:hg_app/core/network/api_exception.dart';
import 'package:hg_app/core/network/models/trade_models.dart';
import 'package:hg_app/core/network/trade_api.dart';
import 'package:hg_app/modules/play/play_player_logic.dart';
import 'package:hg_app/modules/play/play_player_view.dart';

import '../fake_content_api.dart';
import '../trade/fake_trade_api.dart';
import 'fake_play_apis.dart';

void main() {
  tearDown(Get.reset);

  void usePhoneSurface(WidgetTester tester) {
    tester.view.physicalSize = const Size(1200, 2400);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
  }

  /// 付费墙 = **公共提醒卡**（`core/widgets/paywall/paywall_notice.dart`），
  /// 卡内最高 66% 屏高、超出部分卡内滚动 → 靠下的元素（金额行 / 脚注 /「暂不解锁」）
  /// 可能落在视口外，直接 `tap` 会打空（只留一条 warnIfMissed 警告）。
  /// 所以点之前先把目标滚进可视区。
  Future<void> scrollPanelTo(WidgetTester tester, Key key) async {
    await tester.ensureVisible(find.byKey(key));
    await tester.pumpAndSettle();
  }

  Future<FakePlayApi> pumpPaywall(
    WidgetTester tester, {
    required FakeTradeApi tradeApi,
    required FakePlayApi playApi,
    bool loggedIn = true,
    FakePlaybackEngine? engine,
    String route = '/play/4485/7279',
    Map<String, dynamic>? arguments,
  }) async {
    usePhoneSurface(tester);
    final playbackEngine = engine ?? FakePlaybackEngine();
    final logic = PlayPlayerLogic(
      api: playApi,
      contentApi: FakeContentApi(
        onDetail: (_) async => ok(dramaDetailFixture()),
      ),
      engine: playbackEngine,
      isLoggedIn: () => loggedIn,
    );
    // 付费墙的解锁 logic 从 DI 取 TradeApi
    Get.put<TradeApi>(tradeApi);
    await tester.pumpWidget(
      GetMaterialApp(
        // `initialRoute` 没法带 arguments：要验参数就先落占位页再 push
        initialRoute: arguments == null ? route : '/boot',
        getPages: [
          if (arguments != null)
            GetPage(
              name: '/boot',
              page: () => const Scaffold(body: Text('boot')),
            ),
          GetPage(
            name: '/play/:dramaId/:episodeId',
            page: () => const PlayPlayerView(),
            binding: BindingsBuilder(() => Get.put<PlayPlayerLogic>(logic)),
          ),
          // 首集起播模式（`/play/:dramaId`）：本文件用它守「解锁后不得沿用 caller 的续播位」
          GetPage(
            name: '/play/:dramaId',
            page: () => const PlayPlayerView(),
            binding: BindingsBuilder(() => Get.put<PlayPlayerLogic>(logic)),
          ),
          GetPage(
            name: '/login',
            page: () => const Scaffold(body: Text('login')),
          ),
        ],
      ),
    );
    if (arguments != null) {
      unawaited(Get.toNamed<dynamic>(route, arguments: arguments));
    }
    await tester.pump();
    await tester.pump();
    await tester.pump();
    return playApi;
  }

  /// 与 [pumpPaywall] 同构，但**先落 `/boot` 再 push 播放页** —— 这样「返回键有没有被拦住」
  /// 才能被测出来（播放页若是首帧路由，pop 成功与否棋面都一样）。
  Future<FakePlayApi> pumpPaywallWithBackRoute(
    WidgetTester tester, {
    required FakeTradeApi tradeApi,
    required FakePlayApi playApi,
    bool loggedIn = true,
  }) async {
    usePhoneSurface(tester);
    final engine = FakePlaybackEngine();
    final logic = PlayPlayerLogic(
      api: playApi,
      contentApi: FakeContentApi(
        onDetail: (_) async => ok(dramaDetailFixture()),
      ),
      engine: engine,
      isLoggedIn: () => loggedIn,
    );
    Get.put<TradeApi>(tradeApi);
    await tester.pumpWidget(
      GetMaterialApp(
        initialRoute: '/boot',
        getPages: [
          GetPage(
            name: '/boot',
            page: () => const Scaffold(body: Text('boot')),
          ),
          GetPage(
            name: '/play/:dramaId/:episodeId',
            page: () => const PlayPlayerView(),
            binding: BindingsBuilder(() => Get.put<PlayPlayerLogic>(logic)),
          ),
          GetPage(
            name: '/login',
            page: () => const Scaffold(body: Text('login')),
          ),
        ],
      ),
    );
    unawaited(Get.toNamed<dynamic>('/play/4485/7279'));
    for (var i = 0; i < 4; i++) {
      await tester.pump();
    }
    return playApi;
  }

  /// 第一次给「不可播 + 付费墙（余额充足）」，之后可播 —— 模拟解锁后闸门放行。
  FakePlayApi playableAfterUnlock() {
    var calls = 0;
    return FakePlayApi(
      onCredential: (_) async {
        calls++;
        if (calls == 1) {
          return ok(
            credentialFixture(
              canPlay: false,
              paywall: paywallFixture(coinBalance: 100),
            ),
          );
        }
        return ok(credentialFixture());
      },
    );
  }

  testWidgets('⚠️ 够付：**一次点击即解锁**（无二次确认）→ 只传 episodeId → 成功后重取凭证', (tester) async {
    final playApi = playableAfterUnlock();
    final trade = FakeTradeApi();
    await pumpPaywall(tester, tradeApi: trade, playApi: playApi);

    expect(find.byKey(const Key('play-paywall-notice')), findsOneWidget);
    expect(find.byKey(const Key('play-paywall-unlock')), findsOneWidget);

    // 产品口径 2026-10：点一次直接解锁（不再有 confirm 环节）
    await scrollPanelTo(tester, const Key('play-paywall-unlock'));
    await tester.tap(find.byKey(const Key('play-paywall-unlock')));
    await tester.pumpAndSettle();
    expect(find.text('确认解锁'), findsNothing);

    // ⚠️ 请求体只有 episodeId：不传价格
    expect(trade.unlockBodies.length, 1);
    expect(trade.unlockBodies.single, {'episodeId': 7279});
    // ⚠️ 解锁成功后重新取凭证（不是本地放行）。
    // 只数**本集**的凭证请求：另有 1 次是 D7 预取下一集（7280），与本断言无关。
    expect(playApi.credentialCalls.where((id) => id == 7279).length, 2);
    expect(find.byKey(const Key('play-paywall-notice')), findsNothing);
  });

  testWidgets('⚠️ 首集起播 + caller 传 startPositionMs：解锁后仍从**第 1 集的 0 秒**起播', (tester) async {
    final engine = FakePlaybackEngine();
    final playApi = playableAfterUnlock();
    final trade = FakeTradeApi();
    await pumpPaywall(
      tester,
      tradeApi: trade,
      playApi: playApi,
      engine: engine,
      route: '/play/4485',
      // 规格 `first_episode`：本模式**忽略** startPositionMs（起播位恒为 0）
      arguments: const <String, dynamic>{'dramaId': 4485, 'startPositionMs': 12345},
    );

    expect(find.byKey(const Key('play-paywall-notice')), findsOneWidget);
    expect(playApi.credentialCalls.first, 7279, reason: '首集起播：取的是第 1 集');

    await scrollPanelTo(tester, const Key('play-paywall-unlock'));
    await tester.tap(find.byKey(const Key('play-paywall-unlock')));
    await tester.pumpAndSettle();

    expect(engine.loadedUrls, isNotEmpty, reason: '解锁后确实起播了（不是真空通过）');
    expect(
      engine.seekCalls,
      isEmpty,
      reason: '引擎从未起来时的兜底位也必须是 0 —— 绝不能沿用 caller 传的 12.345s',
    );
  });

  testWidgets('⚠️ 余额不足（21001）：卡片保留 + 充值引导，且**不重取凭证**', (tester) async {
    final playApi = playableAfterUnlock();
    final trade = FakeTradeApi(
      onUnlock: (_) async =>
          throw const BizException(code: 21001, message: '金币余额不足'),
    );
    await pumpPaywall(tester, tradeApi: trade, playApi: playApi);

    await scrollPanelTo(tester, const Key('play-paywall-unlock'));
    await tester.tap(find.byKey(const Key('play-paywall-unlock')));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('play-paywall-notice')), findsOneWidget);
    expect(find.byKey(const Key('play-paywall-short-note')), findsOneWidget);
    expect(find.textContaining('余额不足'), findsWidgets);
    expect(
      playApi.credentialCalls.where((id) => id == 7279).length,
      1,
      reason: '没解锁成功就不该重取凭证',
    );
    // ⚠️ 充值引导由**同一枚** `-unlock` 按钮承担：不再有独立的 `-recharge`
    //    （否则余额不足时会并排出现两枚一模一样的「去充值」）
    expect(find.byKey(const Key('play-paywall-recharge')), findsNothing);
    expect(find.text('去充值'), findsOneWidget);
  });

  testWidgets('⚠️ 连点解锁：只发 1 次请求（防重复扣费）', (tester) async {
    final pending = Completer<ApiEnvelope<UnlockResult>>();
    final playApi = playableAfterUnlock();
    final trade = FakeTradeApi(onUnlock: (_) => pending.future);
    await pumpPaywall(tester, tradeApi: trade, playApi: playApi);

    await scrollPanelTo(tester, const Key('play-paywall-unlock'));
    await tester.tap(find.byKey(const Key('play-paywall-unlock')));
    await tester.pump();

    // 在途：再点解锁（按钮已禁用 → 不发请求）
    await tester.tap(
      find.byKey(const Key('play-paywall-unlock')),
      warnIfMissed: false,
    );
    await tester.pump();
    expect(trade.unlockBodies.length, 1);
    expect(find.byKey(const Key('play-paywall-processing')), findsOneWidget);

    pending.complete(
      ok(const UnlockResult(unlocked: true, coinCost: 38, balance: 62)),
    );
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('play-paywall-notice')), findsNothing);
  });

  testWidgets('⚠️ 解锁在途：物理返回键**不许离开播放页**（防「钱扣了没画面」）', (tester) async {
    final pending = Completer<ApiEnvelope<UnlockResult>>();
    final playApi = playableAfterUnlock();
    final trade = FakeTradeApi(onUnlock: (_) => pending.future);
    // 先落 `/boot` 再 push 播放页：这样一旦 pop 成功，播放页会真的消失（否则测不出拦截）
    await pumpPaywallWithBackRoute(tester, tradeApi: trade, playApi: playApi);

    expect(find.byKey(const Key('play-frame')), findsOneWidget);

    await scrollPanelTo(tester, const Key('play-paywall-unlock'));
    await tester.tap(find.byKey(const Key('play-paywall-unlock')));
    await tester.pump();
    expect(find.byKey(const Key('play-paywall-processing')), findsOneWidget);

    // 在途按物理返回键 → PopScope 拦下，页面还在（并给一句解释）
    await tester.binding.handlePopRoute();
    // ⚠️ 不能用 `pumpAndSettle`：在途时进度指示是无限动画，永远 settle 不了
    await tester.pump();
    await tester.pump();
    expect(
      find.byKey(const Key('play-frame')),
      findsOneWidget,
      reason: '解锁在途不许误离 —— 否则用户「钱扣了、没看到结果」',
    );

    // 请求结束后恢复正常：卡片收起（返回键随之解锁，交给正常导航）
    pending.complete(
      ok(const UnlockResult(unlocked: true, coinCost: 38, balance: 62)),
    );
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('play-paywall-notice')), findsNothing);

    // 让「解锁处理中」那句轻提示的计时器走完，避免测试结束时留下 pending timer
    await tester.pump(const Duration(seconds: 4));
    await tester.pumpAndSettle();
  });

  testWidgets('⚠️ 21005 内容不可播：关闭卡片 + 不可播态（未扣费）', (tester) async {
    final playApi = playableAfterUnlock();
    final trade = FakeTradeApi(
      onUnlock: (_) async =>
          throw const BizException(code: 21005, message: '本集暂不可观看'),
    );
    await pumpPaywall(tester, tradeApi: trade, playApi: playApi);

    await scrollPanelTo(tester, const Key('play-paywall-unlock'));
    await tester.tap(find.byKey(const Key('play-paywall-unlock')));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('play-paywall-notice')), findsNothing);
    expect(find.byKey(const Key('play-gone')), findsOneWidget);
    expect(
      playApi.credentialCalls.where((id) => id == 7279).length,
      1,
      reason: '不可播不重取凭证',
    );
  });

  testWidgets('未登录点解锁：先走登录，**不发解锁请求**', (tester) async {
    final playApi = playableAfterUnlock();
    final trade = FakeTradeApi();
    await pumpPaywall(
      tester,
      tradeApi: trade,
      playApi: playApi,
      loggedIn: false,
    );

    await scrollPanelTo(tester, const Key('play-paywall-unlock'));
    await tester.tap(find.byKey(const Key('play-paywall-unlock')));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('play-login-dialog')), findsOneWidget);
    expect(trade.unlockBodies, isEmpty);
    expect(find.byKey(const Key('play-paywall-notice')), findsOneWidget);
  });

  testWidgets('余额不足时解锁按钮变成充值引导（B2 回归：键与文案保持）', (tester) async {
    final playApi = FakePlayApi(
      onCredential: (_) async => ok(
        credentialFixture(
          canPlay: false,
          paywall: paywallFixture(coinBalance: 5),
        ),
      ),
    );
    final trade = FakeTradeApi();
    await pumpPaywall(
      tester,
      tradeApi: trade,
      playApi: playApi,
      loggedIn: false,
    );

    expect(find.text('去充值'), findsWidgets);
    await scrollPanelTo(tester, const Key('play-paywall-unlock'));
    await tester.tap(find.byKey(const Key('play-paywall-unlock')));
    await tester.pump();
    // 未登录 → 登录拦截；**不扣费、不弹确认**
    expect(find.byKey(const Key('play-login-dialog')), findsOneWidget);
    expect(find.text('确认解锁'), findsNothing);
  });
}
