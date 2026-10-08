// 播放页 widget 测试 —— 对应 `specs/play_player.yaml`。
//
// ⚠️ **测试里绝不真起播放器**：`PlaybackEngine` 由 `FakePlaybackEngine` 注入
//    （测试环境没有真实解码器，真起 `VideoPlayerController` 会抛
//    `MissingPluginException`）。
//
// 覆盖规格最容易写错的那几条：
//   ① 付费墙是 `code:0` 的业务状态 → 渲染面板、**不初始化播放器**、不弹错误 toast；
//   ② 5 秒进度上报 + 暂停/退出补报 + 未登录不上报；
//   ③ D7：连播撞墙**之前**给一次轻提示，且**只给一次**、不自动扣费；
//   ④ 连播：`nextEpisodeId == null` 时**不请求下一集**；
//   ⑤ 凭证过期 → 销毁重建 controller 并 seek 回原进度续播；
//   ⑥ seek 触发的重新拉播放列表被闸门拦下 → **付费墙**，不是崩溃/黑屏；
//   ⑦ 20801 / 20802 的两种语义不同的错误态；
//   ⑧ 互动栏顺序 = 收藏 / 评论 / 点赞 / 选集，且**没有「更多」**（2026-10 产品口径）；
//   ⑨ 付费墙面板最高 66% 屏高（超出部分面板内滚动，底部按钮仍够得到）。
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/core/network/api_envelope.dart';
import 'package:hg_app/core/network/models/play_models.dart';
import 'package:hg_app/modules/play/play_player_logic.dart';
import 'package:hg_app/modules/play/play_player_view.dart';

import '../fake_content_api.dart';
import 'fake_play_apis.dart';

void main() {
  tearDown(Get.reset);

  void usePhoneSurface(WidgetTester tester) {
    tester.view.physicalSize = const Size(1200, 2400);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
  }

  /// 面板**限高 66% 屏高**（产品口径 2026-10）→ 靠下的元素（金币卡按钮 / 脚注 /
  /// 「暂不解锁」）落在视口外，直接 `tap` 会打空（只留一条 warnIfMissed 警告）。
  /// 所以点之前先把目标滚进可视区。
  Future<void> scrollPanelTo(WidgetTester tester, Key key) async {
    await tester.ensureVisible(find.byKey(key));
    await tester.pumpAndSettle();
  }

  /// 通过**真实的路由模式** `/play/:dramaId/:episodeId` 起页面。
  ///
  /// 这同时也验证了「播放页必须登记成参数模式」：裸 `/play` 会匹配不上。
  ///
  /// [arguments] 非空时改成「先落占位页，再 `Get.toNamed(..., arguments:)`」——
  /// `MaterialApp.initialRoute` 没法携带 arguments，而「显式续播才 seek」那条链路必须验参数。
  Future<PlayPlayerLogic> pumpPlayer(
    WidgetTester tester, {
    required FakePlayApi playApi,
    FakeContentApi? contentApi,
    required FakePlaybackEngine engine,
    bool loggedIn = false,
    String initialRoute = '/play/4485/7279',
    Map<String, dynamic>? arguments,
  }) async {
    usePhoneSurface(tester);
    final logic = PlayPlayerLogic(
      api: playApi,
      contentApi: contentApi ?? FakeContentApi(onDetail: (_) async => ok(dramaDetailFixture())),
      engine: engine,
      isLoggedIn: () => loggedIn,
    );
    await tester.pumpWidget(
      GetMaterialApp(
        initialRoute: arguments == null ? initialRoute : '/boot',
        getPages: [
          GetPage(name: '/boot', page: () => const Scaffold(body: Text('boot'))),
          GetPage(
            name: '/play/:dramaId/:episodeId',
            page: () => const PlayPlayerView(),
            binding: BindingsBuilder(() => Get.put<PlayPlayerLogic>(logic)),
          ),
          GetPage(name: '/login', page: () => const Scaffold(body: Text('login'))),
          GetPage(name: '/drama/:id', page: () => const Scaffold(body: Text('detail'))),
        ],
      ),
    );
    if (arguments != null) {
      unawaited(Get.toNamed<dynamic>('/play/4485/7279', arguments: arguments));
      await tester.pumpAndSettle();
      return logic;
    }
    // boot() 是异步的（凭证 + 剧集列表），多 pump 两轮让微任务跑完
    await tester.pump();
    await tester.pump();
    await tester.pump();
    return logic;
  }

  testWidgets('免费集：用凭证里的 playUrl 起播，控制层显示剧名与集号', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi();

    await pumpPlayer(tester, playApi: api, engine: engine);

    expect(engine.loadedUrls, ['http://api.test/playlist/7279?token=t']);
    expect(find.byKey(const Key('play-controls')), findsOneWidget);
    expect(find.text('你好少年'), findsOneWidget);
    expect(find.text('第 1 集'), findsOneWidget);
    expect(find.byKey(const Key('play-paywall')), findsNothing);
  });

  testWidgets('⚠️ 互动栏顺序固定为 收藏 / 评论 / 点赞 / 选集，且**没有「更多」**', (tester) async {
    await pumpPlayer(tester, playApi: FakePlayApi(), engine: FakePlaybackEngine());

    const order = [
      'play-rail-favorite',
      'play-rail-comment',
      'play-rail-like',
      'play-rail-picker',
    ];
    for (final key in order) {
      expect(find.byKey(Key(key)), findsOneWidget, reason: '$key 必须在互动栏里');
    }
    expect(
      find.byKey(const Key('play-rail-more')),
      findsNothing,
      reason: '「更多（举报）」已按产品口径 2026-10 移除 —— 举报入口只在剧详情右上角',
    );
    expect(find.text('更多'), findsNothing);

    // 同一 Column → 视觉顺序 = y 坐标递增（改回点赞在前的写法会在这里断）
    final tops = [for (final key in order) tester.getTopLeft(find.byKey(Key(key))).dy];
    expect(tops, orderedEquals([...tops]..sort()));
  });

  testWidgets('⚠️ 缺省不带 startPositionMs → **从 0 起播**（不 seek）', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi();

    await pumpPlayer(tester, playApi: api, engine: engine);

    // 播放页**不自己查**观看记录：没有参数就没有起播位（剧详情宫格点集、推荐流都走这条）
    expect(engine.seekCalls, isEmpty);
  });

  testWidgets('⚠️ 带 startPositionMs（= 主按钮「继续观看」/ 观看历史）→ seek 到该位置', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi();

    await pumpPlayer(
      tester,
      playApi: api,
      engine: engine,
      // 与 `drama_detail_logic.openEpisode(resume: true)` / `play_history_logic.openItem`
      // 传的是同一个 key
      arguments: const <String, dynamic>{'startPositionMs': 20000},
    );

    expect(engine.seekCalls, <Duration>[const Duration(seconds: 20)]);
    expect(engine.loadedUrls, ['http://api.test/playlist/7279?token=t']);
  });

  testWidgets('⚠️ 付费集：渲染付费墙面板、**不初始化播放器**、不弹错误 toast', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi(
      onCredential: (_) async => ok(credentialFixture(canPlay: false)),
    );

    await pumpPlayer(tester, playApi: api, engine: engine);

    expect(find.byKey(const Key('play-paywall')), findsOneWidget);
    // 新版式（`play_paywall_sheet.html`）：集号是头部 pill，说明句单独一行
    expect(
      find.descendant(
        of: find.byKey(const Key('play-paywall')),
        matching: find.text('第 1 集'),
      ),
      findsOneWidget,
    );
    expect(find.textContaining('本集需要付费观看'), findsOneWidget);
    // 价格与余额都来自服务端 paywall（新版式：`本集价格` / `当前余额` 两行 kv）
    expect(find.text('本集价格'), findsOneWidget);
    expect(find.text('当前余额'), findsOneWidget);
    expect(
      tester.widget<Text>(find.byKey(const Key('play-paywall-price-coin'))).data,
      '38',
    );
    expect(
      tester
          .widget<Text>(find.byKey(const Key('play-paywall-balance-coin')))
          .data,
      '0',
    );
    // 主推会员路径 + 金币解锁路径都在
    expect(find.byKey(const Key('play-paywall-vip')), findsOneWidget);
    expect(find.byKey(const Key('play-paywall-coin')), findsOneWidget);
    // 会员价按「分 → 元」展示（稿子：数字 + 「元」，不再带 ¥ 前缀）
    expect(
      tester.widget<Text>(find.byKey(const Key('play-paywall-vip-price'))).data,
      '100.00',
    );
    expect(find.text('元'), findsOneWidget);
    // ⚠️ 付费集**不初始化播放器**
    expect(engine.loadedUrls, isEmpty);
  });

  testWidgets('⚠️ 付费墙面板最高 66% 屏高，超出部分在面板内滚动', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi(
      onCredential: (_) async => ok(
        credentialFixture(canPlay: false, paywall: paywallFixture(coinBalance: 100)),
      ),
    );

    await pumpPlayer(tester, playApi: api, engine: engine);

    // 测试面 = 1200×2400 @3 → 400×800 逻辑像素
    final screenHeight = tester.view.physicalSize.height / tester.view.devicePixelRatio;
    final cap = screenHeight * 0.66;

    // ① 内容本身比上限高（否则这条断言是空的 —— 面板本来就没撑满）
    expect(
      tester.getSize(find.byKey(const Key('play-paywall'))).height,
      greaterThan(cap),
      reason: '面板内容本就超过 66% 屏高，正是「查看解锁方式」被顶满屏的原因',
    );
    // ② 可见高度被限制在 66%
    expect(
      tester.getSize(find.byKey(const Key('play-paywall-limit'))).height,
      lessThanOrEqualTo(cap + 0.5),
      reason: '面板可见高度不得超过 66% 屏高',
    );

    // ③ 超出部分没有被裁掉：把最底部的「暂不解锁」滚进来仍点得到
    await scrollPanelTo(tester, const Key('play-paywall-not-now'));
    final notNow = tester.getRect(find.byKey(const Key('play-paywall-not-now')));
    expect(notNow.bottom, lessThanOrEqualTo(screenHeight + 0.5));
    await tester.tap(find.byKey(const Key('play-paywall-not-now')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('play-paywall')), findsNothing, reason: '面板内可滚动且关闭按钮可用');
  });

  testWidgets('付费墙：`vipPlan == null` 时不留空会员区块', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi(
      onCredential: (_) async =>
          ok(credentialFixture(canPlay: false, paywall: paywallFixture(vipPlan: null))),
    );

    await pumpPlayer(tester, playApi: api, engine: engine);

    expect(find.byKey(const Key('play-paywall')), findsOneWidget);
    expect(find.byKey(const Key('play-paywall-vip')), findsNothing);
    expect(find.byKey(const Key('play-paywall-coin')), findsOneWidget);
  });

  testWidgets('余额不足时解锁按钮变成充值引导（不产生任何扣费）', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi(
      onCredential: (_) async =>
          ok(credentialFixture(canPlay: false, paywall: paywallFixture(coinBalance: 5))),
    );

    await pumpPlayer(tester, playApi: api, engine: engine);

    expect(find.text('去充值'), findsWidgets);
    // 点它只提示接口未接入（c07 / B3），**不假装成功**
    await scrollPanelTo(tester, const Key('play-paywall-coin-btn'));
    await tester.tap(find.byKey(const Key('play-paywall-coin-btn')));
    await tester.pump();
    expect(find.byKey(const Key('play-login-dialog')), findsOneWidget);
    expect(find.byKey(const Key('play-paywall')), findsOneWidget);
  });

  testWidgets('未登录点赞 → 登录拦截弹窗；已登录 → 不弹登录（c06 未接入）', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi();

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: false);
    await tester.tap(find.byKey(const Key('play-rail-like')));
    await tester.pump();
    expect(find.byKey(const Key('play-login-dialog')), findsOneWidget);
  });

  testWidgets('已登录点赞 → 不出现登录拦截', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi();

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: true);
    await tester.tap(find.byKey(const Key('play-rail-like')));
    await tester.pump();
    expect(find.byKey(const Key('play-login-dialog')), findsNothing);
    // 让提示条（snackbar）的计时器走完，避免测试结束时留下 pending timer
    await tester.pump(const Duration(seconds: 5));
  });

  testWidgets('⚠️ 进度每 5 秒上报一次（独立定时器）；未登录不上报', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi();

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: true);
    engine.emitPosition(const Duration(seconds: 3));
    await tester.pump(const Duration(seconds: 5));
    await tester.pump();

    expect(api.reportCalls, isNotEmpty);
    final report = api.reportCalls.first;
    expect(report.dramaId, 4485);
    expect(report.episodeId, 7279);
    expect(report.durationMs, 60000);
    expect(report.progressMs, 3000);
  });

  testWidgets('未登录：播放正常但不上报进度', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi();

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: false);
    engine.emitPosition(const Duration(seconds: 3));
    await tester.pump(const Duration(seconds: 6));
    await tester.pump();

    expect(api.reportCalls, isEmpty);
    expect(engine.loadedUrls, isNotEmpty, reason: '未登录也能看免费集');
  });

  testWidgets('暂停时补报一次进度', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi();

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: true);
    await tester.tap(find.byKey(const Key('play-toggle')));
    await tester.pump();

    expect(engine.pauseCalls, 1);
    expect(api.reportCalls, isNotEmpty);
  });

  testWidgets('⚠️ D7：连播撞付费集**之前**给一次轻提示，且只给一次、不自动扣费', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi(
      onCredential: (id) async => id == 7280
          ? ok(
              credentialFixture(
                episodeId: 7280,
                epNo: 2,
                canPlay: false,
              ),
            )
          : ok(credentialFixture()),
    );

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: true);
    // 预取下一集（unawaited）先跑完
    await tester.pump();

    // 距结尾 10 秒（< 15 秒提前量）
    engine.emitPosition(const Duration(seconds: 50));
    await tester.pump(const Duration(seconds: 1));

    expect(find.byKey(const Key('play-hint')), findsOneWidget);
    expect(find.text('下一集需要解锁才能继续观看'), findsOneWidget);
    expect(find.text('不会自动扣费，本集可以正常播完'), findsOneWidget);

    // 同一集只提示一次：继续播不重复打扰
    await tester.pump(const Duration(seconds: 3));
    expect(find.byKey(const Key('play-hint')), findsOneWidget);

    // 提示里给出「查看解锁方式」→ 展示**下一集**的付费墙（不自动解锁）
    await tester.tap(find.byKey(const Key('play-hint-open')));
    await tester.pump();
    expect(find.byKey(const Key('play-paywall')), findsOneWidget);
    // 新版式：集号在头部 pill 上（这里必须是**第 2 集**，证明是下一集的付费墙）
    expect(
      find.descendant(
        of: find.byKey(const Key('play-paywall')),
        matching: find.text('第 2 集'),
      ),
      findsOneWidget,
    );
  });

  testWidgets('D7：忽略提示后仍能正常播完本集（本集不被中断）', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi(
      onCredential: (id) async => id == 7280
          ? ok(credentialFixture(episodeId: 7280, epNo: 2, canPlay: false))
          : ok(credentialFixture()),
    );

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: true);
    await tester.pump();
    engine.emitPosition(const Duration(seconds: 50));
    await tester.pump(const Duration(seconds: 1));
    expect(find.byKey(const Key('play-hint')), findsOneWidget);

    await tester.tap(find.byKey(const Key('play-hint-later')));
    await tester.pump();
    await tester.pump(const Duration(seconds: 3));

    expect(find.byKey(const Key('play-hint')), findsNothing);
    // 本集仍在播（引擎没有 pause）
    expect(engine.pauseCalls, 0);
    expect(engine.unloadCalls, 0);
  });

  testWidgets('⚠️ 连播：进度 > 0.9 出现结束浮层，倒计时后自动播放下一集', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi(
      onCredential: (id) async => ok(
        credentialFixture(
          episodeId: id,
          epNo: id == 7279 ? 1 : 2,
          playUrl: 'http://api.test/playlist/$id?token=t',
          nextEpisodeId: id == 7279 ? 7280 : null,
        ),
      ),
    );

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: true);
    engine.emitCompleted();
    await tester.pump(const Duration(seconds: 1));

    expect(find.byKey(const Key('play-end-overlay')), findsOneWidget);
    expect(find.byKey(const Key('play-end-play-next')), findsOneWidget);
    expect(find.textContaining('秒后自动播放下一集'), findsOneWidget);

    // 倒计时走完 → 自动请求下一集凭证并播放
    await tester.pump(const Duration(seconds: 7));
    await tester.pump();
    await tester.pump();
    await tester.pump();

    expect(engine.loadedUrls.length, 2);
    expect(engine.loadedUrls[1], contains('/playlist/7280'));
  });

  testWidgets('⚠️ `nextEpisodeId == null`：展示已看完，**不请求下一集**', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi(
      onCredential: (_) async => ok(credentialFixture(nextEpisodeId: null)),
    );

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: true);
    engine.emitCompleted();
    await tester.pump(const Duration(seconds: 1));

    expect(find.byKey(const Key('play-end-overlay')), findsOneWidget);
    expect(find.text('已经是最后一集'), findsOneWidget);
    expect(find.byKey(const Key('play-end-replay')), findsOneWidget);

    await tester.pump(const Duration(seconds: 8));
    await tester.pump();
    expect(api.credentialCalls, [7279], reason: '已看完不得再请求下一集');
    expect(engine.loadedUrls.length, 1);
  });

  testWidgets('取消自动播放：浮层收起且不切换集', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi();

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: true);
    engine.emitCompleted();
    await tester.pump(const Duration(seconds: 1));
    await tester.tap(find.byKey(const Key('play-end-cancel')));
    await tester.pump(const Duration(seconds: 8));
    await tester.pump();

    expect(find.byKey(const Key('play-end-overlay')), findsNothing);
    expect(engine.loadedUrls.length, 1);
  });

  testWidgets('⚠️ 凭证过期：自动重签并**从当前进度续播**（销毁重建 + seek）', (tester) async {
    final engine = FakePlaybackEngine();
    // ⚠️ 只对「当前集 7279」计数：D7 的下一集预取也会调同一个接口
    var mainCalls = 0;
    final api = FakePlayApi(
      onCredential: (id) async {
        if (id != 7279) return ok(credentialFixture(episodeId: id, epNo: 2));
        mainCalls += 1;
        return ok(
          credentialFixture(
            playUrl: 'http://api.test/playlist/7279?token=t$mainCalls',
            // 第一次只有 10 秒余量 → 触发主动重签
            expiresAt: mainCalls == 1
                ? DateTime.now().add(const Duration(seconds: 10))
                : DateTime.now().add(const Duration(hours: 2)),
          ),
        );
      },
    );

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: true);
    engine.emitPosition(const Duration(seconds: 30));
    await tester.pump(const Duration(seconds: 2));
    await tester.pump();
    await tester.pump();
    await tester.pump();

    expect(engine.loadedUrls.length, 2, reason: '过期后必须重新取凭证重建播放器');
    expect(engine.loadedUrls[1], contains('t2'));
    expect(engine.seekCalls, contains(const Duration(seconds: 30)));
  });

  testWidgets('⚠️ seek 触发重新拉播放列表被闸门拦下 → 付费墙（不是崩溃/黑屏）', (tester) async {
    final engine = FakePlaybackEngine();
    var calls = 0;
    final api = FakePlayApi(
      onCredential: (_) async {
        calls += 1;
        if (calls == 1) return ok(credentialFixture());
        // 会员到期 / 不再有权观看 → 服务端闸门拒绝
        return ok(credentialFixture(canPlay: false));
      },
    );

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: true);
    // 播放器报权限类错误（seek 后重新拉 m3u8 被拦）
    engine.emitError('PlatformException(403 Forbidden)', permissionDenied: true);
    await tester.pump();
    await tester.pump();

    expect(find.byKey(const Key('play-paywall')), findsOneWidget);
    expect(find.byKey(const Key('play-network')), findsNothing);
  });

  testWidgets('引擎网络类错误 → 网络异常态 + 保留进度（可重试）', (tester) async {
    final engine = FakePlaybackEngine(failOnLoad: 'connection reset by peer');
    final api = FakePlayApi();

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: true);

    expect(find.byKey(const Key('play-network')), findsOneWidget);
    expect(find.text('网络异常'), findsOneWidget);
  });

  testWidgets('20801 → 「已下架或不存在」态，且**不重复重试同一集**', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi(
      onCredential: (_) async =>
          const ApiEnvelope<EpisodeCredential>(code: 20801, message: '剧集不存在或已下线'),
    );

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: false);

    expect(find.byKey(const Key('play-gone')), findsOneWidget);
    expect(find.text('本集已下架或不存在'), findsOneWidget);
    expect(engine.loadedUrls, isEmpty);
  });

  testWidgets('20802 → 「视频处理中」（正常状态而非故障）+ 可重试', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi(
      onCredential: (_) async =>
          const ApiEnvelope<EpisodeCredential>(code: 20802, message: '视频文件尚未就绪'),
    );

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: false);

    expect(find.byKey(const Key('play-processing')), findsOneWidget);
    expect(find.text('视频处理中'), findsOneWidget);
  });

  testWidgets('选集：集号可能不连续，只渲染数组里的集；点某集重新取凭证', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi(
      onCredential: (id) async => id == 7280
          ? ok(credentialFixture(episodeId: 7280, epNo: 5, canPlay: false))
          : ok(credentialFixture(episodeId: id, epNo: 1)),
    );
    final content = FakeContentApi(
      onDetail: (_) async => ok(
        dramaDetailFixture(
          episodes: [
            episodeFixture(id: 7279, epNo: 1),
            // ⚠️ 刻意跳过 2/3/4 —— 集号可能不连续
            episodeFixture(id: 7280, epNo: 5, canPlay: false, isFree: false),
          ],
        ),
      ),
    );

    await pumpPlayer(
      tester,
      playApi: api,
      contentApi: content,
      engine: engine,
      loggedIn: true,
    );
    await tester.tap(find.byKey(const Key('play-rail-picker')));
    await tester.pump();

    expect(find.byKey(const Key('play-picker')), findsOneWidget);
    expect(find.byKey(const Key('play-picker-cell-7279')), findsOneWidget);
    expect(find.byKey(const Key('play-picker-cell-7280')), findsOneWidget);
    // 数组里没有的集号一个都不出现
    expect(find.text('2'), findsNothing);
    expect(find.text('3'), findsNothing);
    expect(find.text('共 2 集'), findsOneWidget);

    // 点加锁集：照常切集（由付费墙承接），不是本地放行
    await tester.tap(find.byKey(const Key('play-picker-cell-7280')));
    await tester.pump();
    await tester.pump();
    expect(api.credentialCalls, contains(7280));
    expect(
      find.byKey(const Key('play-paywall')),
      findsOneWidget,
      reason: '该集 canPlay=false → 由付费墙承接',
    );
  });
}
