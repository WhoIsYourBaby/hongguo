// 播放页「首集起播」(`/play/:dramaId`) 测试 —— 对应 `specs/play_player.yaml`
// 的 `route_arguments` / `first_episode` 与 `acceptance_criteria`。
//
// 覆盖产品口径（2026-10-09）：
//   ① 只有剧场 / 榜单 / 搜索 / 我的收藏四个入口走 `/play/:dramaId`（只给剧）；
//   ② 这四处**不消费观看记录**：无论 c03 详情带不带 `resumeEpisodeId` / `resumeProgressMs`，
//      一律**第 1 集、起播位 0**；caller 传 `startPositionMs` 也不认；
//   ③ 无可播集 / 剧不存在 → 整页兜底态，**且不请求播放凭证**；
//   ④ 显式带集的老入口行为不变（`/play/:dramaId/:episodeId` 的显式续播另见
//      `play_player_view_test.dart`）。
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/core/network/api_exception.dart';
import 'package:hg_app/core/network/models/content_models.dart';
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

  /// 通过**首集起播模式**的真实路由 `/play/:dramaId` 起页面。
  ///
  /// `boot()` 在首集模式下要串行做三件事（详情 → 解析首集 → 凭证 → 起播），
  /// 所以多 pump 几轮让微任务跑完（用 `pumpAndSettle` 会被 5 秒进度定时器拖住）。
  Future<PlayPlayerLogic> pumpFirstEpisode(
    WidgetTester tester, {
    required FakeContentApi contentApi,
    FakePlayApi? playApi,
    FakePlaybackEngine? engine,
    String route = '/play/4485',
    Map<String, dynamic>? arguments,
  }) async {
    usePhoneSurface(tester);
    final logic = PlayPlayerLogic(
      api: playApi ?? FakePlayApi(),
      contentApi: contentApi,
      engine: engine ?? FakePlaybackEngine(),
      isLoggedIn: () => false,
    );
    await tester.pumpWidget(
      GetMaterialApp(
        // `initialRoute` 没法带 arguments：要验参数就先落占位页再 push
        initialRoute: arguments == null ? route : '/boot',
        getPages: [
          GetPage(
            name: '/boot',
            page: () => const Scaffold(body: Text('boot')),
          ),
          GetPage(
            name: '/play/:dramaId',
            page: () => const PlayPlayerView(),
            binding: BindingsBuilder(() => Get.put<PlayPlayerLogic>(logic)),
          ),
        ],
      ),
    );
    if (arguments != null) {
      unawaited(Get.toNamed<dynamic>(route, arguments: arguments));
    }
    for (var i = 0; i < 6; i++) {
      await tester.pump();
    }
    return logic;
  }

  /// 两集都在线的常规夹具（时长都设 60 秒）。
  List<EpisodeItem> twoEpisodes() => [
    epFixture(id: 7279, epNo: 1, durationMs: 60000, isFree: true, canPlay: true),
    epFixture(id: 7280, epNo: 2, durationMs: 60000, canPlay: true),
  ];

  /// 凭证按**请求到的集**回放（否则 `currentEpisode` 对不上集号）。
  ///
  /// ⚠️ `credentialCalls` 里可能有**第二次**调用：D7 轻提示会预取 `nextEpisodeId`
  /// （`_prefetchNext`），断言一律只看 `first` —— 那才是真正起播的那一集。
  FakePlayApi credentialEchoApi() => FakePlayApi(
    onCredential: (id) async => ok(
      credentialFixture(episodeId: id, epNo: id == 7280 ? 2 : 1),
    ),
  );

  // ══════════════════════════ 起播决策（纯函数） ══════════════════════════

  group('resolveFirstEpisodeId（纯函数）', () {
    test('⚠️ 详情带续播字段也照样取**第 1 集**（不消费观看记录）', () {
      final episodeId = resolveFirstEpisodeId(
        detailFixture(
          resumeEpisodeId: 7280,
          resumeProgressMs: 20000,
          episodes: twoEpisodes(),
        ),
      );
      expect(episodeId, 7279, reason: 'resumeEpisodeId 命中也不该被采纳');
    });

    test('无历史（含未登录）→ 第 1 集', () {
      expect(
        resolveFirstEpisodeId(detailFixture(episodes: twoEpisodes())),
        7279,
      );
    });

    test('⚠️ 历史集已不在 episodes（下架/未过审）→ 仍然第 1 集', () {
      expect(
        resolveFirstEpisodeId(
          detailFixture(
            resumeEpisodeId: 9999,
            resumeProgressMs: 20000,
            episodes: twoEpisodes(),
          ),
        ),
        7279,
      );
    });

    test('一集可播的都没有（episodes 为空）→ null（调用方走兜底态）', () {
      expect(resolveFirstEpisodeId(detailFixture(episodes: const [])), isNull);
    });
  });

  // ══════════════════════════ 整页行为 ══════════════════════════

  testWidgets('⚠️ 有历史：仍起播**第 1 集**且不 seek（改口径前会续播第 2 集 20s）', (tester) async {
    final engine = FakePlaybackEngine();
    final api = credentialEchoApi();

    await pumpFirstEpisode(
      tester,
      contentApi: FakeContentApi(
        onDetail: (_) async => ok(
          detailFixture(
            resumeEpisodeId: 7280,
            resumeProgressMs: 20000,
            episodes: twoEpisodes(),
          ),
        ),
      ),
      playApi: api,
      engine: engine,
    );

    expect(api.credentialCalls.first, 7279, reason: '凭证必须取第 1 集，不是历史那一集');
    expect(engine.seekCalls, isEmpty, reason: '起播位恒为 0，不得按观看记录 seek');
    expect(engine.loadedUrls, ['http://api.test/playlist/7279?token=t']);
    // ⚠️ 起播依据来自**本页的 c03 详情**，**不额外请求** c05 观看历史
    expect(api.historyCalls, isEmpty, reason: '首集起播不得额外请求观看历史');
  });

  testWidgets('⚠️ 已看完的历史（进度比 > 0.9）也不影响：仍第 1 集、不 seek', (tester) async {
    final engine = FakePlaybackEngine();
    final api = credentialEchoApi();

    await pumpFirstEpisode(
      tester,
      contentApi: FakeContentApi(
        onDetail: (_) async => ok(
          detailFixture(
            resumeEpisodeId: 7280,
            resumeProgressMs: 58000,
            episodes: twoEpisodes(),
          ),
        ),
      ),
      playApi: api,
      engine: engine,
    );

    expect(api.credentialCalls.first, 7279);
    expect(engine.seekCalls, isEmpty);
    expect(engine.loadedUrls, isNotEmpty, reason: '确实起播了（不是真空通过）');
  });

  testWidgets('⚠️ 忽略 caller 的 startPositionMs（本模式不吃这个 key）', (tester) async {
    final engine = FakePlaybackEngine();
    final api = credentialEchoApi();

    await pumpFirstEpisode(
      tester,
      contentApi: FakeContentApi(
        onDetail: (_) async => ok(
          detailFixture(
            resumeEpisodeId: 7280,
            resumeProgressMs: 20000,
            episodes: twoEpisodes(),
          ),
        ),
      ),
      playApi: api,
      engine: engine,
      // 规格 `route_arguments.startPositionMs`：**首集起播模式不接受这个 key**
      arguments: const <String, dynamic>{'startPositionMs': 12345},
    );

    expect(api.credentialCalls.first, 7279);
    expect(engine.seekCalls, isEmpty, reason: 'caller 传的 12.345s 必须被忽略');
    expect(engine.loadedUrls, isNotEmpty, reason: '确实起播了（不是真空通过）');
  });

  testWidgets('无历史：第 1 集、不 seek（未登录走同一条）', (tester) async {
    final engine = FakePlaybackEngine();
    final api = credentialEchoApi();

    await pumpFirstEpisode(
      tester,
      contentApi: FakeContentApi(
        onDetail: (_) async => ok(detailFixture(episodes: twoEpisodes())),
      ),
      playApi: api,
      engine: engine,
    );

    expect(api.credentialCalls.first, 7279);
    expect(engine.seekCalls, isEmpty);
  });

  testWidgets('⚠️ 无可播集：整页兜底态，且**不请求播放凭证**', (tester) async {
    final api = credentialEchoApi();

    await pumpFirstEpisode(
      tester,
      contentApi: FakeContentApi(
        onDetail: (_) async => ok(detailFixture(episodes: const [])),
      ),
      playApi: api,
    );

    expect(find.byKey(const Key('play-blocked')), findsOneWidget);
    expect(find.text('暂无可播放的剧集'), findsOneWidget);
    expect(api.credentialCalls, isEmpty, reason: '连播哪一集都没定，绝不能取凭证');
  });

  testWidgets('⚠️ 20601（剧不存在/已下架）：兜底态 + 「返回」，**不请求凭证**', (tester) async {
    final api = credentialEchoApi();

    await pumpFirstEpisode(
      tester,
      contentApi: FakeContentApi(
        onDetail: (_) async =>
            throw const BizException(code: 20601, message: '剧不存在或已下架'),
      ),
      playApi: api,
    );

    expect(find.byKey(const Key('play-blocked')), findsOneWidget);
    // 标题与说明都用了服务端 message → 至少出现一次即可
    expect(find.text('剧不存在或已下架'), findsWidgets);
    expect(find.text('返回'), findsOneWidget, reason: '不可重试 → 主按钮是「返回」');
    expect(api.credentialCalls, isEmpty);
  });

  testWidgets('详情拉取失败（网络）：兜底态**可重试**，重试成功后正常起播', (tester) async {
    final engine = FakePlaybackEngine();
    final api = credentialEchoApi();
    var detailCalls = 0;

    await pumpFirstEpisode(
      tester,
      contentApi: FakeContentApi(
        onDetail: (_) async {
          detailCalls += 1;
          if (detailCalls == 1) throw StateError('boom');
          return ok(detailFixture(episodes: twoEpisodes()));
        },
      ),
      playApi: api,
      engine: engine,
    );

    expect(find.byKey(const Key('play-blocked')), findsOneWidget);
    expect(find.text('重试'), findsOneWidget, reason: '网络失败 → 可重试');
    expect(api.credentialCalls, isEmpty);

    await tester.tap(find.byKey(const Key('play-system-primary')));
    for (var i = 0; i < 6; i++) {
      await tester.pump();
    }

    expect(detailCalls, 2);
    expect(find.byKey(const Key('play-blocked')), findsNothing);
    expect(api.credentialCalls.first, 7279);
    expect(engine.loadedUrls, isNotEmpty);
  });

  testWidgets('⚠️ 显式带集（`/play/:dramaId/:episodeId`）行为不变：播传进来的那一集', (tester) async {
    usePhoneSurface(tester);
    final engine = FakePlaybackEngine();
    final api = credentialEchoApi();
    final logic = PlayPlayerLogic(
      api: api,
      contentApi: FakeContentApi(
        onDetail: (_) async => ok(
          detailFixture(
            resumeEpisodeId: 7280,
            resumeProgressMs: 20000,
            episodes: twoEpisodes(),
          ),
        ),
      ),
      engine: engine,
      isLoggedIn: () => false,
    );
    await tester.pumpWidget(
      GetMaterialApp(
        initialRoute: '/play/4485/7279',
        getPages: [
          GetPage(
            name: '/play/:dramaId/:episodeId',
            page: () => const PlayPlayerView(),
            binding: BindingsBuilder(() => Get.put<PlayPlayerLogic>(logic)),
          ),
        ],
      ),
    );
    for (var i = 0; i < 4; i++) {
      await tester.pump();
    }

    expect(api.credentialCalls.first, 7279, reason: '显式选集模式：播传进来的那一集');
    expect(engine.seekCalls, isEmpty, reason: '没有 startPositionMs 就从 0 开始');
    expect(engine.loadedUrls, isNotEmpty, reason: '确实起播了（不是真空通过）');
  });

  testWidgets('⚠️ `/play/0`（dramaId 非法）：整页兜底态，**不请求凭证**', (tester) async {
    final api = credentialEchoApi();

    await pumpFirstEpisode(
      tester,
      route: '/play/0',
      contentApi: FakeContentApi(
        onDetail: (_) async => ok(detailFixture(episodes: twoEpisodes())),
      ),
      playApi: api,
    );

    expect(find.byKey(const Key('play-blocked')), findsOneWidget);
    expect(find.text('剧不存在或已下架'), findsOneWidget);
    expect(api.credentialCalls, isEmpty, reason: '连剧都定不下来，绝不能取凭证');
  });
}
