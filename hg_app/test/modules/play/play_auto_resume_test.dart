// 播放页「自动续播」(`/play/:dramaId`) 测试 —— 对应 `specs/play_player.yaml`
// 的 `route_arguments` / `auto_resume` 与 `acceptance_criteria`。
//
// 覆盖产品口径（2026-10）：
//   ① 只有剧场 / 榜单 / 搜索 / 我的收藏四个入口走 `/play/:dramaId`（只给剧）；
//   ② 有历史 → 该集；**已看完（> 0.9）→ 重看该集（从 0）**；无历史 / 历史集下线 → 第 1 集；
//   ③ 无可播集 / 剧不存在 → 整页兜底态，**且不请求播放凭证**；
//   ④ 显式带集的老入口行为不变（另见 `play_player_view_test.dart`）。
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

  /// 通过**自动续播模式**的真实路由 `/play/:dramaId` 起页面。
  ///
  /// `boot()` 在续播模式下要串行做三件事（详情 → 解析起播 → 凭证 → 起播），
  /// 所以多 pump 几轮让微任务跑完（用 `pumpAndSettle` 会被 5 秒进度定时器拖住）。
  Future<PlayPlayerLogic> pumpResume(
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

  /// 两集都在线的常规夹具（时长都设 60 秒，便于算「已看完」）。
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

  group('resolveAutoResumeStart（纯函数）', () {
    test('有未看完的历史 → 用该集 + seek 到 resumeProgressMs', () {
      final start = resolveAutoResumeStart(
        detailFixture(
          resumeEpisodeId: 7280,
          resumeProgressMs: 20000,
          episodes: twoEpisodes(),
        ),
      );
      expect(start?.episodeId, 7280);
      expect(start?.startPositionMs, 20000);
    });

    test('⚠️ 已看完（进度比 > 0.9）→ **重看该集**（起播位归 0，不 seek 到结尾）', () {
      final start = resolveAutoResumeStart(
        detailFixture(
          resumeEpisodeId: 7280,
          resumeProgressMs: 55000, // 55000 / 60000 = 0.9167 > 0.9
          episodes: twoEpisodes(),
        ),
      );
      expect(start?.episodeId, 7280);
      expect(start?.startPositionMs, 0);
    });

    test('无历史（含未登录）→ 第 1 集、从 0 开始', () {
      final start = resolveAutoResumeStart(
        detailFixture(resumeProgressMs: 20000, episodes: twoEpisodes()),
      );
      expect(start?.episodeId, 7279);
      expect(start?.startPositionMs, 0);
    });

    test('⚠️ 历史集已不在 episodes（下架/未过审）→ 第 1 集、从 0 开始', () {
      final start = resolveAutoResumeStart(
        detailFixture(
          resumeEpisodeId: 9999,
          resumeProgressMs: 20000,
          episodes: twoEpisodes(),
        ),
      );
      expect(start?.episodeId, 7279);
      expect(start?.startPositionMs, 0);
    });

    test('一集可播的都没有（episodes 为空）→ null（调用方走兜底态）', () {
      expect(resolveAutoResumeStart(detailFixture(episodes: const [])), isNull);
    });
  });

  // ══════════════════════════ 整页行为 ══════════════════════════

  testWidgets('有历史：起播**历史那一集**并 seek 到历史位置', (tester) async {
    final engine = FakePlaybackEngine();
    final api = credentialEchoApi();

    await pumpResume(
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

    expect(api.credentialCalls.first, 7280, reason: '凭证必须取历史那一集，不是第 1 集');
    expect(engine.seekCalls, [const Duration(seconds: 20)]);
    expect(engine.loadedUrls, ['http://api.test/playlist/7280?token=t']);
    // ⚠️ 规格 `auto_resume.source`：起播依据来自**本页的 c03 详情**，
    //    **不额外请求** c05 观看历史
    expect(api.historyCalls, isEmpty, reason: '自动续播不得额外请求观看历史');
  });

  testWidgets('⚠️ 自动续播忽略 caller 的 startPositionMs（只认本页解析的起播位）', (tester) async {
    final engine = FakePlaybackEngine();
    final api = credentialEchoApi();

    await pumpResume(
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
      // 规格 `route_arguments.startPositionMs`：**自动续播模式不接受这个 key**
      arguments: const <String, dynamic>{'startPositionMs': 12345},
    );

    expect(api.credentialCalls.first, 7280);
    expect(
      engine.seekCalls,
      [const Duration(seconds: 20)],
      reason: '用历史位置 20s，而不是 caller 传的 12.345s',
    );
  });

  testWidgets('⚠️ 已看完：仍播该集但**从 0 开始**（重看，不 seek 到结尾）', (tester) async {
    final engine = FakePlaybackEngine();
    final api = credentialEchoApi();

    await pumpResume(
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

    expect(api.credentialCalls.first, 7280);
    expect(engine.seekCalls, isEmpty);
    expect(engine.loadedUrls, isNotEmpty, reason: '确实起播了（不是真空通过）');
  });

  testWidgets('无历史：第 1 集、不 seek（未登录走同一条）', (tester) async {
    final engine = FakePlaybackEngine();
    final api = credentialEchoApi();

    await pumpResume(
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

    await pumpResume(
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

    await pumpResume(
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

    await pumpResume(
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

  testWidgets('⚠️ 显式带集（`/play/:dramaId/:episodeId`）不消费观看记录：行为不变', (tester) async {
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

    await pumpResume(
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
