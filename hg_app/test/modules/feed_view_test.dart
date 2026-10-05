// 推荐流（沉浸式首页）widget 测试 —— 对应 `specs/feed_home.yaml`。
//
// 全部用**假 API + 假播放器**注入，**不发任何真实请求、不碰平台播放器**：
//   · `_FakeFeedApi`   —— c04 推荐流
//   · `_FakePlayApi`   —— c05 播放凭证 / 进度上报
//   · `_FakeContentApi` —— c03 详情（补首集 id / 简介 / 标签）
//   · `_FakePlayer`    —— 播放器（`video_player` 在 widget 测试里没有平台实现）
//
// 覆盖的关键态：加载 / 空库 / 首屏错误 / token 失效 / 起播 / 预取窗口 /
// 预取失败静默 / 单条失败（20802 文案）/ 付费墙不换剧 / 剧内连播 / 切后台 /
// 未登录不上报 + 登录后 5 秒节流。
import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/core/constants/error_code.dart';
import 'package:hg_app/core/network/api_envelope.dart';
import 'package:hg_app/core/network/api_exception.dart';
import 'package:hg_app/core/network/content_api.dart';
import 'package:hg_app/core/network/dio_client.dart';
import 'package:hg_app/core/network/models/auth_models.dart';
import 'package:hg_app/core/network/models/content_models.dart';
import 'package:hg_app/core/network/models/play_models.dart';
import 'package:hg_app/core/network/play_api.dart';
import 'package:hg_app/core/session/session_controller.dart';
import 'package:hg_app/core/storage/local_store.dart';
import 'package:hg_app/modules/feed/feed_api.dart';
import 'package:hg_app/modules/feed/feed_logic.dart';
import 'package:hg_app/modules/feed/feed_models.dart';
import 'package:hg_app/modules/feed/feed_player.dart';
import 'package:hg_app/modules/feed/feed_view.dart';
import 'package:shared_preferences/shared_preferences.dart';

ApiEnvelope<T> _ok<T>(T data) => ApiEnvelope<T>(
  code: ErrorCode.success,
  message: 'success',
  data: data,
);

FeedItem _item({
  required int id,
  required String title,
  String? cover,
  String? categoryName = '逆袭',
  int totalEpisodes = 2,
  int freeEpisodeCount = 1,
  String? finishStatus = 'ONGOING',
  int? resumeEpisodeId,
  int? resumeProgressMs,
}) => FeedItem(
  id: id,
  title: title,
  cover: cover,
  categoryName: categoryName,
  totalEpisodes: totalEpisodes,
  freeEpisodeCount: freeEpisodeCount,
  finishStatus: finishStatus,
  resumeEpisodeId: resumeEpisodeId,
  resumeProgressMs: resumeProgressMs,
  reason: '热门',
);

FeedPageData _page(
  List<FeedItem> list, {
  String? nextCursor,
  bool hasMore = false,
}) => FeedPageData(list: list, nextCursor: nextCursor, hasMore: hasMore);

EpisodeCredential _credential({
  required int episodeId,
  int epNo = 1,
  bool canPlay = true,
  String? playUrl,
  int? nextEpisodeId,
  Paywall? paywall,
  int durationMs = 30000,
}) => EpisodeCredential(
  episodeId: episodeId,
  epNo: epNo,
  durationMs: durationMs,
  playUrl: canPlay ? (playUrl ?? 'https://media.test/ep$episodeId/index.m3u8') : null,
  expiresAt: DateTime.now().add(const Duration(hours: 2)),
  canPlay: canPlay,
  nextEpisodeId: nextEpisodeId,
  paywall: paywall,
);

DramaDetail _detail({
  required int id,
  required String title,
  required List<EpisodeItem> episodes,
  String? description,
  List<DramaTagRef> tags = const <DramaTagRef>[],
}) => DramaDetail(
  id: id,
  title: title,
  description: description,
  tags: tags,
  totalEpisodes: episodes.length,
  episodes: episodes,
);

// ══════════════════════════ 假依赖 ══════════════════════════

class _FakeFeedApi implements FeedApi {
  _FakeFeedApi(this.onFeed);

  final Future<ApiEnvelope<FeedPageData>> Function(String? cursor, int? limit)
  onFeed;

  /// 调用记录（cursor 列表，`null` = 首页）。
  final cursorCalls = <String?>[];

  @override
  Future<ApiEnvelope<FeedPageData>> feed({String? cursor, int? limit}) {
    cursorCalls.add(cursor);
    return onFeed(cursor, limit);
  }
}

class _FakePlayApi implements PlayApi {
  _FakePlayApi(this.onCredential);

  final Future<ApiEnvelope<EpisodeCredential>> Function(int episodeId)
  onCredential;

  final credentialCalls = <int>[];
  final reportCalls = <ReportProgressRequest>[];

  @override
  Future<ApiEnvelope<EpisodeCredential>> episodeCredential(int id) {
    credentialCalls.add(id);
    return onCredential(id);
  }

  @override
  Future<ApiEnvelope<OkResult>> reportProgress(ReportProgressRequest body) async {
    reportCalls.add(body);
    return _ok(const OkResult(ok: true));
  }

  @override
  Future<ApiEnvelope<CursorData<PlayHistoryItem>>> history({
    String? cursor,
    int? limit,
  }) => throw UnimplementedError();

  @override
  Future<ApiEnvelope<OkResult>> deleteHistory(int dramaId) =>
      throw UnimplementedError();

  @override
  Future<ApiEnvelope<OkResult>> clearHistory() => throw UnimplementedError();
}

class _FakeContentApi implements ContentApi {
  _FakeContentApi([this.details = const <int, DramaDetail>{}]);

  final Map<int, DramaDetail> details;
  final detailCalls = <int>[];

  @override
  Future<ApiEnvelope<DramaDetail>> dramaDetail(int id) async {
    detailCalls.add(id);
    final detail = details[id];
    if (detail == null) {
      throw const BizException(
        code: ErrorCode.dramaUnavailable,
        message: '详情不存在',
      );
    }
    return _ok(detail);
  }

  @override
  Future<ApiEnvelope<List<CategoryItem>>> categories() =>
      throw UnimplementedError();

  @override
  Future<ApiEnvelope<List<TagItem>>> tags() => throw UnimplementedError();

  @override
  Future<ApiEnvelope<PagedData<DramaCard>>> dramas({
    int? categoryId,
    int? tagId,
    String? sort,
    int? page,
    int? pageSize,
  }) => throw UnimplementedError();

  @override
  Future<ApiEnvelope<List<DramaCard>>> rankings(String type, {int? limit}) =>
      throw UnimplementedError();
}

class _FakePlayer implements FeedPlayer {
  final _playback = ValueNotifier<FeedPlayback>(const FeedPlayback());

  final loads = <Uri>[];
  final startAt = <Duration>[];
  int playCalls = 0;
  int pauseCalls = 0;
  int disposeCalls = 0;

  @override
  ValueListenable<FeedPlayback> get playback => _playback;

  @override
  Future<void> load(Uri url, {Duration startAt = Duration.zero}) async {
    loads.add(url);
    this.startAt.add(startAt);
    _playback.value = FeedPlayback(
      position: startAt,
      duration: const Duration(seconds: 60),
      isInitialized: true,
      isPlaying: true,
    );
  }

  @override
  Future<void> play() async {
    playCalls++;
    final value = _playback.value;
    _playback.value = FeedPlayback(
      position: value.position,
      duration: value.duration,
      isInitialized: value.isInitialized,
      isPlaying: true,
    );
  }

  @override
  Future<void> pause() async {
    pauseCalls++;
    final value = _playback.value;
    _playback.value = FeedPlayback(
      position: value.position,
      duration: value.duration,
      isInitialized: value.isInitialized,
      isPlaying: false,
    );
  }

  @override
  Future<void> dispose() async {
    disposeCalls++;
  }

  @override
  Widget surface() => const SizedBox.expand(key: Key('fake-video-surface'));

  /// 模拟「这一集播完了」。
  void finishEpisode() {
    _playback.value = const FeedPlayback(
      position: Duration(seconds: 60),
      duration: Duration(seconds: 60),
      isInitialized: true,
      isPlaying: false,
      isCompleted: true,
    );
  }

  /// 模拟播放中（可驱动进度上报）。
  void playingAt(Duration position) {
    _playback.value = FeedPlayback(
      position: position,
      duration: const Duration(seconds: 60),
      isInitialized: true,
      isPlaying: true,
      isBuffering: false,
    );
  }
}

class _FakePlayerFactory implements FeedPlayerFactory {
  _FakePlayerFactory(this.player);

  final _FakePlayer player;
  int createCalls = 0;

  @override
  FeedPlayer create() {
    createCalls++;
    return player;
  }
}

// ══════════════════════════ 用例 ══════════════════════════

void main() {
  tearDown(Get.reset);

  void usePhoneSurface(WidgetTester tester) {
    tester.view.physicalSize = const Size(1200, 2400);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
  }

  /// 只注入网络与播放依赖，让 `FeedView` 自己装配 `FeedLogic`
  /// （与 App 的真实路径一致：Tab 子视图没有路由 Binding）。
  Future<_FakePlayer> pumpFeed(
    WidgetTester tester, {
    required _FakeFeedApi feed,
    required _FakePlayApi play,
    _FakeContentApi? content,
    SessionController? session,
    _FakePlayer? player,
  }) async {
    usePhoneSurface(tester);
    final fakePlayer = player ?? _FakePlayer();
    Get.put<FeedApi>(feed);
    Get.put<PlayApi>(play);
    if (content != null) Get.put<ContentApi>(content);
    if (session != null) Get.put<SessionController>(session);
    Get.put<FeedPlayerFactory>(_FakePlayerFactory(fakePlayer));

    await tester.pumpWidget(const GetMaterialApp(home: FeedView()));
    // 拉首页 → 解首集 → 取凭证 → 起播 → 预取，需要几拍
    await tester.pump();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 20));
    return fakePlayer;
  }

  Future<SessionController> loggedInSession() async {
    SharedPreferences.setMockInitialValues(<String, Object>{});
    await LocalStore.init();
    final session = SessionController(DioClient.create());
    await session.saveSession(
      const AuthSession(
        token: 'unit-test-token',
        user: UserBrief(id: 1, nickname: '测试用户'),
      ),
    );
    return session;
  }

  testWidgets('冷启动：起播第一条 + 上滑提示；到底后展示「没有更多了」', (tester) async {
    final feed = _FakeFeedApi(
      (_, _) async => _ok(_page([_item(id: 4485, title: '你好少年')])),
    );
    final play = _FakePlayApi(
      (id) async => _ok(_credential(episodeId: id)),
    );
    final content = _FakeContentApi({
      4485: _detail(
        id: 4485,
        title: '你好少年',
        episodes: const [EpisodeItem(id: 7279, epNo: 1, isFree: true, canPlay: true)],
        description: '现代灵魂穿越大景朝。',
      ),
    });

    final player = await pumpFeed(
      tester,
      feed: feed,
      play: play,
      content: content,
    );

    // 进入即起播（第一条的凭证来自 c05，播放地址交给播放器）
    expect(player.loads, hasLength(1));
    expect(player.loads.first.path, contains('/ep7279/'));
    // 剧名 / 眉标 / 上滑提示
    expect(find.text('你好少年'), findsOneWidget);
    expect(find.text('夜魅独播 · 第 1 集 / 共 2 集'), findsOneWidget);
    expect(find.text('上滑换剧'), findsOneWidget);
    // 无续播位 → 显示免费集数
    expect(find.text('前 1 集免费'), findsOneWidget);

    // 上滑 → 末页（hasMore:false）如实展示「没有更多了」，**不循环推荐**
    await tester.drag(find.byType(PageView), const Offset(0, -600));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('feed-end-state')), findsOneWidget);
    expect(find.text('没有更多了'), findsOneWidget);
    expect(find.text('去剧场'), findsOneWidget);
    // 到底后**不再发任何 feed 请求**
    expect(feed.cursorCalls, hasLength(1));
  });

  testWidgets('预取窗口恰好「当前 + 后 2 条」，第 4 条不预取', (tester) async {
    final feed = _FakeFeedApi(
      (_, _) async => _ok(
        _page([
          _item(id: 1, title: '剧一'),
          _item(id: 2, title: '剧二'),
          _item(id: 3, title: '剧三'),
          _item(id: 4, title: '剧四'),
          _item(id: 5, title: '剧五'),
        ]),
      ),
    );
    final play = _FakePlayApi((id) async => _ok(_credential(episodeId: id)));
    final content = _FakeContentApi({
      for (var i = 1; i <= 5; i++)
        i: _detail(
          id: i,
          title: '剧$i',
          episodes: [EpisodeItem(id: i * 100 + 1, epNo: 1, isFree: true, canPlay: true)],
        ),
    });

    await pumpFeed(tester, feed: feed, play: play, content: content);

    // 当前(101) + 后 2 条(201 / 301)，第 4 条(401) 绝不预取
    expect(play.credentialCalls, hasLength(3));
    expect(play.credentialCalls, containsAll(<int>[101, 201, 301]));
    expect(play.credentialCalls, isNot(contains(401)));
  });

  testWidgets('空库：如实空态，不造任何占位剧、也不取凭证', (tester) async {
    final feed = _FakeFeedApi((_, _) async => _ok(_page(const [])));
    final play = _FakePlayApi((id) async => _ok(_credential(episodeId: id)));

    final player = await pumpFeed(tester, feed: feed, play: play);

    expect(find.byKey(const Key('feed-empty-state')), findsOneWidget);
    expect(find.text('暂时没有内容'), findsOneWidget);
    expect(find.text('重试'), findsOneWidget);
    expect(player.loads, isEmpty);
    expect(play.credentialCalls, isEmpty);
  });

  testWidgets('首屏网络失败：整页错误态 + 重试后恢复', (tester) async {
    var failed = false;
    final feed = _FakeFeedApi((_, _) async {
      if (!failed) {
        failed = true;
        throw const NetworkFailure(message: '网络不可用，请检查网络后重试');
      }
      return _ok(_page([_item(id: 7, title: '重试成功剧')]));
    });
    final play = _FakePlayApi((id) async => _ok(_credential(episodeId: id)));
    final content = _FakeContentApi({
      7: _detail(
        id: 7,
        title: '重试成功剧',
        episodes: const [EpisodeItem(id: 71, epNo: 1, isFree: true, canPlay: true)],
      ),
    });

    await pumpFeed(tester, feed: feed, play: play, content: content);

    expect(find.byKey(const Key('feed-error-state')), findsOneWidget);
    expect(find.text('网络不可用，请检查网络后重试'), findsOneWidget);

    await tester.tap(find.text('重试'));
    await tester.pump();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 20));

    expect(find.byKey(const Key('feed-error-state')), findsNothing);
    expect(find.text('重试成功剧'), findsOneWidget);
  });

  testWidgets('token 失效（20003）：给「重新登录」入口，不静默转匿名', (tester) async {
    final feed = _FakeFeedApi(
      (_, _) async => throw const BizException(
        code: ErrorCode.unauthorized,
        message: '登录状态已失效，请重新登录',
      ),
    );
    final play = _FakePlayApi((id) async => _ok(_credential(episodeId: id)));

    await pumpFeed(tester, feed: feed, play: play);

    expect(find.byKey(const Key('feed-error-state')), findsOneWidget);
    expect(find.text('重新登录'), findsOneWidget);
    expect(find.text('重试'), findsNothing);
  });

  testWidgets('翻页：滑到倒数第 3 条才用原样游标请求下一批（提前加载、不空转）', (tester) async {
    final pageTwo = _item(id: 4, title: '剧四');
    final feed = _FakeFeedApi((cursor, _) async {
      if (cursor == null) {
        return _ok(
          _page(
            [
              _item(id: 1, title: '剧一'),
              _item(id: 2, title: '剧二'),
              _item(id: 3, title: '剧三'),
            ],
            nextCursor: 'eyJpZCI6M30',
            hasMore: true,
          ),
        );
      }
      return _ok(_page([pageTwo]));
    });
    final play = _FakePlayApi((id) async => _ok(_credential(episodeId: id)));
    final content = _FakeContentApi({
      for (var i = 1; i <= 4; i++)
        i: _detail(
          id: i,
          title: '剧$i',
          episodes: [EpisodeItem(id: i * 10 + 1, epNo: 1, isFree: true, canPlay: true)],
        ),
    });

    await pumpFeed(tester, feed: feed, play: play, content: content);

    // 首屏停在 index 0，还没到倒数第 3 条（3 条时阈值 = 0）——
    // 3 条剧、阈值 3：index 0 >= 3-3=0 成立，所以首屏就会提前拉一次，这是预期
    expect(feed.cursorCalls, hasLength(2));
    expect(feed.cursorCalls.last, 'eyJpZCI6M30'); // **原样回传服务端游标**

    // 末页此时应该是「正在加载下一条…」而不是「没有更多了」
    await tester.drag(find.byType(PageView), const Offset(0, -600));
    await tester.pumpAndSettle();
    await tester.drag(find.byType(PageView), const Offset(0, -600));
    await tester.pumpAndSettle();
    await tester.drag(find.byType(PageView), const Offset(0, -600));
    await tester.pumpAndSettle();
    expect(find.text('剧四'), findsOneWidget);
  });

  testWidgets('预取失败静默：当前条照播、不弹错、不显示错误卡', (tester) async {
    final feed = _FakeFeedApi(
      (_, _) async => _ok(
        _page([
          _item(id: 1, title: '好剧'),
          _item(id: 2, title: '坏剧'),
        ]),
      ),
    );
    final play = _FakePlayApi((id) async {
      if (id == 21) {
        throw const BizException(
          code: ErrorCode.videoNotReady,
          message: '视频处理中，请稍后再试',
        );
      }
      return _ok(_credential(episodeId: id));
    });
    final content = _FakeContentApi({
      1: _detail(
        id: 1,
        title: '好剧',
        episodes: const [EpisodeItem(id: 11, epNo: 1, isFree: true, canPlay: true)],
      ),
      2: _detail(
        id: 2,
        title: '坏剧',
        episodes: const [EpisodeItem(id: 21, epNo: 1, isFree: true, canPlay: true)],
      ),
    });

    final player = await pumpFeed(
      tester,
      feed: feed,
      play: play,
      content: content,
    );

    // 当前条（11）照常起播；第 2 条的预取失败**没有任何可见后果**
    expect(player.loads, hasLength(1));
    expect(find.byKey(const Key('feed-item-error')), findsNothing);
    expect(find.text('视频处理中，请稍后再试'), findsNothing);
  });

  testWidgets('单条失败：20802 用「视频处理中」文案 + 可重试 / 可上滑跳过', (tester) async {
    final feed = _FakeFeedApi(
      (_, _) async => _ok(
        _page([
          _item(id: 1, title: '好剧'),
          _item(id: 2, title: '坏剧'),
        ]),
      ),
    );
    final play = _FakePlayApi((id) async {
      if (id == 21) {
        throw const BizException(
          code: ErrorCode.videoNotReady,
          message: '视频处理中，请稍后再试',
        );
      }
      return _ok(_credential(episodeId: id));
    });
    final content = _FakeContentApi({
      1: _detail(
        id: 1,
        title: '好剧',
        episodes: const [EpisodeItem(id: 11, epNo: 1, isFree: true, canPlay: true)],
      ),
      2: _detail(
        id: 2,
        title: '坏剧',
        episodes: const [EpisodeItem(id: 21, epNo: 1, isFree: true, canPlay: true)],
      ),
    });

    await pumpFeed(tester, feed: feed, play: play, content: content);
    await tester.drag(find.byType(PageView), const Offset(0, -600));
    await tester.pumpAndSettle();

    expect(find.text('视频处理中，请稍后再试'), findsOneWidget);
    expect(find.text('重试该条'), findsOneWidget);
    expect(find.text('也可以上滑跳过'), findsOneWidget);
  });

  testWidgets('付费墙：canPlay:false → 不换剧、不起播，如实展示价格与余额', (tester) async {
    final feed = _FakeFeedApi(
      (_, _) async => _ok(_page([_item(id: 4485, title: '你好少年')])),
    );
    final play = _FakePlayApi(
      (id) async => _ok(
        _credential(
          episodeId: id,
          epNo: 2,
          canPlay: false,
          paywall: const Paywall(
            dramaId: 4485,
            dramaTitle: '你好少年',
            priceCoin: 60,
            coinBalance: 320,
          ),
        ),
      ),
    );
    final content = _FakeContentApi({
      4485: _detail(
        id: 4485,
        title: '你好少年',
        episodes: const [EpisodeItem(id: 7279, epNo: 1, isFree: true, canPlay: true)],
      ),
    });

    final player = await pumpFeed(
      tester,
      feed: feed,
      play: play,
      content: content,
    );

    expect(find.byKey(const Key('feed-paywall-notice')), findsOneWidget);
    expect(find.text('本集需解锁'), findsOneWidget);
    expect(find.textContaining('单集 60 金币'), findsOneWidget);
    expect(find.textContaining('当前余额 320 金币'), findsOneWidget);
    // 不换剧：还是这一条；也**没有**把无效地址交给播放器
    expect(find.text('你好少年'), findsOneWidget);
    expect(player.loads, isEmpty);

    // 点画面不会假装播放（`togglePlay()` 在付费墙态直接返回）
    unawaited(Get.find<FeedLogic>().togglePlay());
    await tester.pump();
    expect(player.loads, isEmpty);
  });

  testWidgets('剧内连播：nextEpisodeId 非空 → 取下一集继续播，不换剧', (tester) async {
    final feed = _FakeFeedApi(
      (_, _) async => _ok(_page([_item(id: 4485, title: '你好少年')])),
    );
    final play = _FakePlayApi(
      (id) async => _ok(
        _credential(
          episodeId: id,
          epNo: id == 7279 ? 1 : 2,
          nextEpisodeId: id == 7279 ? 7280 : null,
        ),
      ),
    );
    final content = _FakeContentApi({
      4485: _detail(
        id: 4485,
        title: '你好少年',
        episodes: const [EpisodeItem(id: 7279, epNo: 1, isFree: true, canPlay: true)],
      ),
    });

    final player = await pumpFeed(
      tester,
      feed: feed,
      play: play,
      content: content,
    );
    expect(player.loads, hasLength(1));
    expect(player.loads.first.path, contains('/ep7279/'));

    // 第 1 集播完 → 自动取 7280 并继续播（同一部剧）
    player.finishEpisode();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 20));

    expect(play.credentialCalls, contains(7280));
    expect(player.loads, hasLength(2));
    expect(player.loads.last.path, contains('/ep7280/'));
    // 仍停在这一条，没有换剧
    expect(find.text('你好少年'), findsOneWidget);
    expect(find.text('夜魅独播 · 第 2 集 / 共 2 集'), findsOneWidget);
  });

  testWidgets('剧集播完且无下一集：提示「上滑可换下一部」，不自动换剧', (tester) async {
    final feed = _FakeFeedApi(
      (_, _) async => _ok(
        _page([
          _item(id: 1, title: '剧一'),
          _item(id: 2, title: '剧二'),
        ]),
      ),
    );
    final play = _FakePlayApi((id) async => _ok(_credential(episodeId: id)));
    final content = _FakeContentApi({
      for (var i = 1; i <= 2; i++)
        i: _detail(
          id: i,
          title: '剧$i',
          episodes: [EpisodeItem(id: i * 10 + 1, epNo: 1, isFree: true, canPlay: true)],
        ),
    });

    final player = await pumpFeed(
      tester,
      feed: feed,
      play: play,
      content: content,
    );
    final loadsBefore = player.loads.length;

    player.finishEpisode();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 20));

    expect(find.text('已看完，上滑可换下一部'), findsOneWidget);
    // 没有自动换剧（没有新的 load），也没有跳到下一条
    expect(player.loads, hasLength(loadsBefore));
    expect(find.text('剧一'), findsOneWidget);
  });

  testWidgets('切后台暂停、回前台继续，且不自动跳下一条', (tester) async {
    final feed = _FakeFeedApi(
      (_, _) async => _ok(
        _page([
          _item(id: 1, title: '剧一'),
          _item(id: 2, title: '剧二'),
        ]),
      ),
    );
    final play = _FakePlayApi((id) async => _ok(_credential(episodeId: id)));
    final content = _FakeContentApi({
      for (var i = 1; i <= 2; i++)
        i: _detail(
          id: i,
          title: '剧$i',
          episodes: [EpisodeItem(id: i * 10 + 1, epNo: 1, isFree: true, canPlay: true)],
        ),
    });

    final player = await pumpFeed(
      tester,
      feed: feed,
      play: play,
      content: content,
    );
    final loadsBefore = player.loads.length;

    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    await tester.pump();
    expect(player.pauseCalls, greaterThanOrEqualTo(1));
    expect(Get.find<FeedLogic>().state.playing.value, isFalse);

    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pump();
    expect(Get.find<FeedLogic>().state.playing.value, isTrue);
    // 没有自动跳下一条（条数与下标都不变）
    expect(player.loads, hasLength(loadsBefore));
    expect(find.text('剧一'), findsOneWidget);
  });

  testWidgets('未登录不上报进度；登录后按 5 秒节流上报', (tester) async {
    final feed = _FakeFeedApi(
      (_, _) async => _ok(_page([_item(id: 1, title: '剧一')])),
    );
    final play = _FakePlayApi((id) async => _ok(_credential(episodeId: id)));
    final content = _FakeContentApi({
      1: _detail(
        id: 1,
        title: '剧一',
        episodes: const [EpisodeItem(id: 11, epNo: 1, isFree: true, canPlay: true)],
      ),
    });

    final player = await pumpFeed(
      tester,
      feed: feed,
      play: play,
      content: content,
    );

    // 匿名：进度上报接口需登录 → 一次都不发
    player.playingAt(const Duration(seconds: 10));
    await tester.pump();
    await tester.pump();
    expect(play.reportCalls, isEmpty);
  });

  testWidgets('登录后播放中上报一次，5 秒内重复推进不再上报', (tester) async {
    final session = await loggedInSession();
    final feed = _FakeFeedApi(
      (_, _) async => _ok(_page([_item(id: 1, title: '剧一')])),
    );
    final play = _FakePlayApi((id) async => _ok(_credential(episodeId: id)));
    final content = _FakeContentApi({
      1: _detail(
        id: 1,
        title: '剧一',
        episodes: const [EpisodeItem(id: 11, epNo: 1, isFree: true, canPlay: true)],
      ),
    });

    final player = await pumpFeed(
      tester,
      feed: feed,
      play: play,
      content: content,
      session: session,
    );

    player.playingAt(const Duration(seconds: 10));
    await tester.pump();
    await tester.pump();
    expect(play.reportCalls, hasLength(1));
    expect(play.reportCalls.first.dramaId, 1);
    expect(play.reportCalls.first.episodeId, 11);
    expect(play.reportCalls.first.durationMs, 60000);

    // 位置继续推进，但 5 秒节流窗口内不再发第二次
    player.playingAt(const Duration(seconds: 12));
    await tester.pump();
    await tester.pump();
    expect(play.reportCalls, hasLength(1));
  });

  testWidgets('续播：有 resumeEpisodeId / resumeProgressMs 时从那条那一集那一处continue', (tester) async {
    final feed = _FakeFeedApi(
      (_, _) async => _ok(
        _page([
          _item(
            id: 4485,
            title: '你好少年',
            resumeEpisodeId: 7279,
            resumeProgressMs: 20000,
          ),
        ]),
      ),
    );
    final play = _FakePlayApi(
      (id) async => _ok(_credential(episodeId: id, durationMs: 40000)),
    );
    final content = _FakeContentApi();

    final player = await pumpFeed(
      tester,
      feed: feed,
      play: play,
      content: content,
    );

    // 续播集直接用 c04 给的 resumeEpisodeId，**不需要**先查详情
    expect(play.credentialCalls, <int>[7279]);
    expect(player.startAt.first, const Duration(milliseconds: 20000));
    // 凭证回来后能算出百分比（resumeProgressMs / durationMs）
    expect(find.text('上次看到第 1 集，从 50% 继续'), findsOneWidget);
  });
}
