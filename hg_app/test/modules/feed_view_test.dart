// 推荐流（沉浸式首页）widget 测试 —— 对应 `specs/feed_home.yaml`。
//
// 全部用**假 API + 假播放器**注入，**不发任何真实请求、不碰平台播放器**：
//   · `_FakeFeedApi`   —— c04 推荐流
//   · `_FakePlayApi`   —— c05 播放凭证 / 进度上报
//   · `_FakeContentApi` —— c03 详情（补首集 id / 简介 / 标签）
//   · `_FakePlayer`    —— 播放器（`video_player` 在 widget 测试里没有平台实现）
//
// 覆盖的关键态：加载 / 空库 / 首屏错误 / token 失效 / 起播 / 预取窗口 /
// 预取失败静默 / 单条失败（20802 文案）/ 付费墙不换剧 / 一集播完单集循环（不换剧、不连播）/ 切后台 /
// 离开本页（push 整页路由 / 切 Tab）暂停与回来续播 /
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
import 'package:hg_app/core/router/app_route_observer.dart';
import 'package:hg_app/core/session/session_controller.dart';
import 'package:hg_app/core/storage/local_store.dart';
import 'package:hg_app/modules/feed/feed_api.dart';
import 'package:hg_app/modules/feed/feed_logic.dart';
import 'package:hg_app/modules/feed/feed_models.dart';
import 'package:hg_app/modules/feed/feed_player.dart';
import 'package:hg_app/modules/feed/feed_view.dart';
import 'package:hg_app/modules/shell/shell_view.dart';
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
  String? description,
  int? resumeEpisodeId,
  int? resumeProgressMs,
  int? firstEpisodeId,
}) => FeedItem(
  id: id,
  title: title,
  cover: cover,
  categoryName: categoryName,
  totalEpisodes: totalEpisodes,
  freeEpisodeCount: freeEpisodeCount,
  finishStatus: finishStatus,
  description: description,
  resumeEpisodeId: resumeEpisodeId,
  resumeProgressMs: resumeProgressMs,
  firstEpisodeId: firstEpisodeId,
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
  bool expired = false,
}) => EpisodeCredential(
  episodeId: episodeId,
  epNo: epNo,
  durationMs: durationMs,
  playUrl: canPlay ? (playUrl ?? 'https://media.test/ep$episodeId/index.m3u8') : null,
  // `expired: true` 用来跑「凭证已过期 → 起播前必须重取」这条分支（TTL 在 c05 是 2h）
  expiresAt: DateTime.now().add(
    expired ? const Duration(hours: -1) : const Duration(hours: 2),
  ),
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

  /// 每次请求带的会话种子（c04 §5.10：同一会话内应恒为同一个值）。
  ///
  /// ⚠️ 回调签名**刻意不含 seed** —— 十几处既有用例的 lambda 都是 `(cursor, limit)`，
  ///    加一个参数会让它们全都要改；种子断言走这个列表就够了。
  final seedCalls = <int?>[];

  @override
  Future<ApiEnvelope<FeedPageData>> feed({
    String? cursor,
    int? limit,
    int? seed,
  }) {
    cursorCalls.add(cursor);
    seedCalls.add(seed);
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

  /// 当前循环开关 + 设置历史（单集循环靠它断言「起播就开了循环」）。
  bool looping = false;
  final loopingCalls = <bool>[];

  /// 跳到过哪些位置（循环重启 = `seekTo(Duration.zero)`）。
  final seeks = <Duration>[];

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
  Future<void> setLooping(bool value) async {
    looping = value;
    loopingCalls.add(value);
  }

  @override
  Future<void> seekTo(Duration position) async {
    seeks.add(position);
    final value = _playback.value;
    // 真播放器 `seekTo` 会把 `isCompleted` 归位（`video_player` 的 `_updatePosition`）——
    // 假实现照做，否则「循环重启后 completed 还挂着」会让 logic 反复重启。
    _playback.value = FeedPlayback(
      position: position,
      duration: value.duration,
      isInitialized: value.isInitialized,
      isPlaying: value.isPlaying,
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
  ///
  /// ⚠️ 这里把 App 的 `appRouteObserver` 一并挂到 `navigatorObservers` —— 生产路径在
  /// `main.dart` 里做同一件事，挂上它「push 整页路由 → 暂停」这条链路才真的被覆盖到。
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

    await tester.pumpWidget(
      GetMaterialApp(
        home: const FeedView(),
        navigatorObservers: <NavigatorObserver>[appRouteObserver],
      ),
    );
    // 拉首页 → 解首集 → 取凭证 → 起播 → 预取，需要几拍
    await tester.pump();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 20));
    return fakePlayer;
  }

  /// 单条剧的「起播即就绪」夹具：feed 一条 + 凭证 + 播放器。
  Future<_FakePlayer> pumpOnePlayingItem(WidgetTester tester) async {
    final feed = _FakeFeedApi(
      (_, _) async =>
          _ok(_page([_item(id: 1, title: '剧一', firstEpisodeId: 101)])),
    );
    final play = _FakePlayApi((id) async => _ok(_credential(episodeId: id)));
    final content = _FakeContentApi({
      1: _detail(
        id: 1,
        title: '剧一',
        episodes: const [
          EpisodeItem(id: 101, epNo: 1, isFree: true, canPlay: true),
        ],
      ),
    });
    return pumpFeed(tester, feed: feed, play: play, content: content);
  }

  /// push 一条**整页**路由（模拟「进入剧详情 / 搜索 / 登录 / 交易页」）。
  Future<NavigatorState> pushOpaqueRoute(WidgetTester tester) async {
    final navigator = tester.state<NavigatorState>(
      find.byType(Navigator).first,
    );
    unawaited(
      navigator.push<void>(
        MaterialPageRoute<void>(
          builder: (_) => const Scaffold(body: Text('剧集详情页')),
        ),
      ),
    );
    await tester.pumpAndSettle();
    return navigator;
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

  testWidgets('冷启动：起播第一条；到底后展示「没有更多了」', (tester) async {
    final feed = _FakeFeedApi(
      (_, _) async => _ok(_page([_item(id: 4485, title: '你好少年', firstEpisodeId: 7279)])),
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
    // 剧名（产品口径 2026-10：信息区只剩剧名 + 一行简介）
    expect(find.text('你好少年'), findsOneWidget);
    // ⚠️ 这几条是**正向锚点**：眉标 / 免费集提示 / 展开简介 都已从 lib 里删掉，
    //    再写 `findsNothing` 是恒真断言（测不出任何回归）——改为断言**当前口径确实渲染了**。
    //    信息区底部按钮 = 「第 N 集 / 共 M 集」（2026-10 前是「剧集详情」）。
    //    （本条的简介来自 c03 详情，而本用例恰好断言「不请求 c03」→ 简介块不在，只锚定按钮。）
    expect(find.text('第 1 集 / 共 2 集'), findsOneWidget);
    // ⚠️ 中间底部的「上滑换剧」提示已按产品口径（2026-10）移除 —— 手势仍在（见上滑用例）
    expect(find.text('上滑换剧'), findsNothing);
    // ⚠️ 起播用的是 c04 给的 firstEpisodeId → **一次 c03 详情都不打**
    //    （即使 ContentApi 就在手边，也不该被调用）
    expect(content.detailCalls, isEmpty);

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
          _item(id: 1, title: '剧一', firstEpisodeId: 101),
          _item(id: 2, title: '剧二', firstEpisodeId: 201),
          _item(id: 3, title: '剧三', firstEpisodeId: 301),
          _item(id: 4, title: '剧四', firstEpisodeId: 401),
          _item(id: 5, title: '剧五', firstEpisodeId: 501),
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
    // ⚠️ **这就是「省下每屏 3 次请求」的证据**：整个预取窗口
    //    （首屏 3 条）消耗 **0 次 c03 详情** —— 全走 c04 的 firstEpisodeId。
    expect(content.detailCalls, isEmpty);
  });

  testWidgets('⚠️ 有 firstEpisodeId → c03 详情调用次数为 0（首页 N+1 已消除）', (tester) async {
    final feed = _FakeFeedApi(
      (_, _) async => _ok(
        _page([
          _item(id: 1, title: '剧一', firstEpisodeId: 101),
          _item(id: 2, title: '剧二', firstEpisodeId: 201),
          _item(id: 3, title: '剧三', firstEpisodeId: 301),
        ]),
      ),
    );
    final play = _FakePlayApi((id) async => _ok(_credential(episodeId: id)));
    // 故意给一个**完整可用**的 ContentApi：它一次都不该被用到
    final content = _FakeContentApi({
      for (var i = 1; i <= 3; i++)
        i: _detail(
          id: i,
          title: '剧$i',
          episodes: [EpisodeItem(id: i * 100 + 1, epNo: 1, isFree: true, canPlay: true)],
          description: '这段简介不该被拉到 feed 页',
        ),
    });

    final player = await pumpFeed(
      tester,
      feed: feed,
      play: play,
      content: content,
    );

    expect(content.detailCalls, isEmpty);
    // 起播与预取都直接吃 firstEpisodeId
    expect(play.credentialCalls, containsAll(<int>[101, 201, 301]));
    expect(player.loads.single.path, contains('/ep101/'));
  });

  testWidgets('无 firstEpisodeId → 仍走 c03 详情兜底（降级路径必须留）', (tester) async {
    final feed = _FakeFeedApi(
      (_, _) async => _ok(
        _page([_item(id: 4485, title: '你好少年')]), // firstEpisodeId 缺省 = null
      ),
    );
    final play = _FakePlayApi((id) async => _ok(_credential(episodeId: id)));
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

    expect(content.detailCalls, <int>[4485]);
    expect(play.credentialCalls, <int>[7279]);
    expect(player.loads.single.path, contains('/ep7279/'));
    // 兜底那条路顺带把简介也补上了（条目没带 description 时靠它兜）
    expect(find.byKey(const Key('feed-synopsis')), findsOneWidget);
    expect(find.text('现代灵魂穿越大景朝。'), findsOneWidget);
  });

  testWidgets('兜底路径：条目自带 description 时以**条目**为准（c03 仍为取首集而被调用）', (tester) async {
    final feed = _FakeFeedApi(
      (_, _) async => _ok(
        _page([
          _item(
            id: 4485,
            title: '你好少年',
            description: '条目自带的简介', // 有简介，但**没有** firstEpisodeId
          ),
        ]),
      ),
    );
    final play = _FakePlayApi((id) async => _ok(_credential(episodeId: id)));
    final content = _FakeContentApi({
      4485: _detail(
        id: 4485,
        title: '你好少年',
        episodes: const [EpisodeItem(id: 7279, epNo: 1, isFree: true, canPlay: true)],
        description: 'c03 兜底那份简介',
      ),
    });

    await pumpFeed(tester, feed: feed, play: play, content: content);

    // 首集仍要靠 c03 兜底
    expect(content.detailCalls, <int>[4485]);
    expect(play.credentialCalls, <int>[7279]);
    // 简介以条目字段为准（view 的优先级：item.description ?? state.synopsis）
    expect(find.text('条目自带的简介'), findsOneWidget);
    expect(find.text('c03 兜底那份简介'), findsNothing);
  });

  testWidgets('⚠️ 有 firstEpisodeId → 简介来自**条目字段**、c03 调用 0 次，且简介块确实渲染', (tester) async {
    final feed = _FakeFeedApi(
      (_, _) async => _ok(
        _page([
          _item(
            id: 4485,
            title: '你好少年',
            firstEpisodeId: 7279,
            // 简介**就在条目里**（服务端 §5.9.1：与其它标量列同批读出）
            description: '阿斌学习不好，很早就辍学了',
          ),
        ]),
      ),
    );
    final play = _FakePlayApi((id) async => _ok(_credential(episodeId: id)));
    // 故意给一个**完整可用**的 ContentApi：它不该被用来取简介
    final content = _FakeContentApi({
      4485: _detail(
        id: 4485,
        title: '你好少年',
        episodes: const [EpisodeItem(id: 7279, epNo: 1, isFree: true, canPlay: true)],
        description: 'c03 详情里那份简介（不该被用到）',
      ),
    });

    await pumpFeed(tester, feed: feed, play: play, content: content);

    // ① 请求账：简介没让 c03 多挨一次调用
    expect(content.detailCalls, isEmpty);
    // ② 但界面**必须真的把简介渲染出来**（本次修复的重点，不能只断言请求数）
    expect(find.byKey(const Key('feed-synopsis')), findsOneWidget);
    expect(find.text('阿斌学习不好，很早就辍学了'), findsOneWidget);
    expect(find.text('c03 详情里那份简介（不该被用到）'), findsNothing);
    // ③ 规格 `info_panel.required_content`（产品口径 2026-10）：简介固定**一行**、
    //    超出末尾以「…」截断；「展开简介 / 收起简介」按钮已整块移除。
    //    （原先充当「itemBuilder 里读 Rx 不建立订阅」的订阅回归守卫，改由互动计数那组用例承担
    //      —— 信息区已无随状态变化的文字。）
    final synopsisText = tester.widget<Text>(
      find.byKey(const Key('feed-synopsis')),
    );
    expect(synopsisText.maxLines, 1);
    expect(synopsisText.overflow, TextOverflow.ellipsis);
    // 「展开简介 / 收起简介」已整块移除 —— 字符串都不在 lib 里，写 `findsNothing` 是恒真断言；
    // 这里改为断言简介**正文确实在位**（正向锚点）。
    expect(synopsisText.data, isNotEmpty);
  });

  testWidgets('条目没带 description 时简介块与展开按钮都不渲染（不摆空块）', (tester) async {
    final feed = _FakeFeedApi(
      (_, _) async => _ok(
        _page([_item(id: 4485, title: '你好少年', firstEpisodeId: 7279)]),
      ),
    );
    final play = _FakePlayApi((id) async => _ok(_credential(episodeId: id)));

    await pumpFeed(tester, feed: feed, play: play);

    expect(find.byKey(const Key('feed-synopsis')), findsNothing);
    // 主体信息照常在
    expect(find.text('你好少年'), findsOneWidget);
    // 信息区底部的按钮文案（产品口径 2026-10）：**当前集号 / 总集数**，不再是「剧集详情」。
    // 这里凭证已到位（epNo 1）、条目 totalEpisodes 2 → 「第 1 集 / 共 2 集」。
    expect(find.text('第 1 集 / 共 2 集'), findsOneWidget);
    expect(find.text('剧集详情'), findsNothing);
    // **左对齐**：集数文案与上面的剧名同一个左边界（按钮那对左右对称内边距已去掉，
    // 否则它会被往右推 `YemeiSpacing.roomy`）。
    expect(
      tester.getTopLeft(find.text('第 1 集 / 共 2 集')).dx,
      tester.getTopLeft(find.text('你好少年')).dx,
    );
  });

  testWidgets('firstEpisodeId 缺失、详情也没有 ONLINE 集 → 20802「视频处理中」', (tester) async {
    final feed = _FakeFeedApi(
      (_, _) async => _ok(_page([_item(id: 9, title: '还没有可播的集')])),
    );
    final play = _FakePlayApi((id) async => _ok(_credential(episodeId: id)));
    final content = _FakeContentApi({
      9: _detail(id: 9, title: '还没有可播的集', episodes: const []),
    });

    final player = await pumpFeed(
      tester,
      feed: feed,
      play: play,
      content: content,
    );

    // 不崩、不空转：如实给「视频处理中」（不是故障文案），也不去要凭证
    expect(find.text('视频处理中，请稍后再试'), findsOneWidget);
    expect(play.credentialCalls, isEmpty);
    expect(player.loads, isEmpty);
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
      return _ok(_page([_item(id: 7, title: '重试成功剧', firstEpisodeId: 71)]));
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
    final pageTwo = _item(id: 4, title: '剧四', firstEpisodeId: 401);
    final feed = _FakeFeedApi((cursor, _) async {
      if (cursor == null) {
        return _ok(
          _page(
            [
              _item(id: 1, title: '剧一', firstEpisodeId: 101),
              _item(id: 2, title: '剧二', firstEpisodeId: 201),
              _item(id: 3, title: '剧三', firstEpisodeId: 301),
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
          _item(id: 1, title: '好剧', firstEpisodeId: 11),
          _item(id: 2, title: '坏剧', firstEpisodeId: 21),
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
          _item(id: 1, title: '好剧', firstEpisodeId: 11),
          _item(id: 2, title: '坏剧', firstEpisodeId: 21),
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

    // ⚠️ 错误卡的按钮**必须真的可点**（防止 IgnorePointer 包过头把卡片也吞掉）：
    //    点一次「重试该条」= 再取一次该条凭证
    final retryCallsBefore = play.credentialCalls.where((id) => id == 21).length;
    await tester.tap(find.text('重试该条'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 20));
    expect(
      play.credentialCalls.where((id) => id == 21).length,
      greaterThan(retryCallsBefore),
    );
  });

  testWidgets('付费墙：canPlay:false → 不换剧、不起播，如实展示价格与余额', (tester) async {
    final feed = _FakeFeedApi(
      (_, _) async => _ok(_page([_item(id: 4485, title: '你好少年', firstEpisodeId: 7279)])),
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

  testWidgets('⚠️ 一集播完 → 单集循环（不换剧、不连播下一集）', (tester) async {
    final feed = _FakeFeedApi(
      (_, _) async => _ok(
        _page([
          _item(id: 4485, title: '你好少年', firstEpisodeId: 7279),
          _item(id: 4486, title: '下一部', firstEpisodeId: 7281),
        ]),
      ),
    );
    // ⚠️ 第 1 集的凭证**故意带着 `nextEpisodeId: 7280`**（更早的实现会连播它）——
    //    新口径必须**忽略**它，既不换集也不换剧。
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
      4486: _detail(
        id: 4486,
        title: '下一部',
        episodes: const [EpisodeItem(id: 7281, epNo: 1, isFree: true, canPlay: true)],
      ),
    });

    final player = await pumpFeed(
      tester,
      feed: feed,
      play: play,
      content: content,
    );
    final logic = Get.find<FeedLogic>();
    expect(player.loads, hasLength(1));
    expect(player.loads.first.path, contains('/ep7279/'));
    // 起播就打开循环（原生无缝循环是主路径，见 `FeedLogic._startPlayback`）
    expect(player.looping, isTrue, reason: '起播必须开单集循环');
    final loadsBefore = player.loads.length;
    final seeksBefore = player.seeks.length;
    final credentialCallsBefore = play.credentialCalls.length;

    // 第 1 集播完 → **就地循环本集**（等价于从头再播，画面上不换条）
    player.finishEpisode();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 20));

    // ① 没有换条：还是这一条，也没有任何新的 load
    expect(find.text('你好少年'), findsOneWidget);
    expect(find.text('下一部'), findsNothing);
    expect(player.loads, hasLength(loadsBefore));
    expect(logic.state.index.value, 0);
    // ② 循环落地：位置被拉回 0 并继续播，不闪暂停、不提示已看完
    expect(player.seeks.length, greaterThan(seeksBefore));
    expect(player.seeks.last, Duration.zero);
    expect(logic.state.playing.value, isTrue);
    expect(logic.state.paused.value, isFalse);
    expect(find.text('已看完'), findsNothing);
    // ③ 回归守卫：本剧的「下一集」7280 一次都不该被请求；播完也**没有再取任何凭证**
    //    （下一条剧的首集 7281 是**预取窗口**取的，与「播完」无关，所以只看增量）
    expect(play.credentialCalls, isNot(contains(7280)));
    expect(play.credentialCalls, hasLength(credentialCallsBefore));
  });

  testWidgets('最后一条播完：照旧循环本集（不跳「没有更多了」占位页、不提示已看完）', (tester) async {
    final feed = _FakeFeedApi(
      (_, _) async => _ok(
        _page([
          _item(id: 1, title: '剧一', firstEpisodeId: 101),
          _item(id: 2, title: '剧二', firstEpisodeId: 201),
        ]),
      ),
    );
    final play = _FakePlayApi((id) async => _ok(_credential(episodeId: id)));
    final content = _FakeContentApi({
      for (var i = 1; i <= 2; i++)
        i: _detail(
          id: i,
          title: '剧$i',
          episodes: [EpisodeItem(id: i * 100 + 1, epNo: 1, isFree: true, canPlay: true)],
        ),
    });

    final player = await pumpFeed(
      tester,
      feed: feed,
      play: play,
      content: content,
    );
    final logic = Get.find<FeedLogic>();

    // 第 1 条播完 → 循环本身（不换条）
    player.finishEpisode();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 20));
    expect(find.text('剧二'), findsNothing);
    expect(logic.state.index.value, 0);

    // 手动上滑到最后一条，再播完 —— 到底了也**不跳占位页、不提示已看完**
    final loadsBefore = player.loads.length;
    await tester.drag(find.byType(PageView), const Offset(0, -600));
    await tester.pumpAndSettle();
    await tester.pump(const Duration(milliseconds: 20));
    expect(find.text('剧二'), findsOneWidget);

    player.finishEpisode();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 20));

    expect(player.loads, hasLength(loadsBefore + 1)); // 只有上滑那一次换条，播完不再 load
    expect(find.text('剧二'), findsOneWidget);
    expect(find.text('已看完'), findsNothing);
    expect(find.byKey(const Key('feed-end-state')), findsNothing);
    expect(logic.state.playing.value, isTrue);
    expect(player.seeks.last, Duration.zero);
  });

  testWidgets('切后台暂停、回前台继续，且不自动跳下一条', (tester) async {
    final feed = _FakeFeedApi(
      (_, _) async => _ok(
        _page([
          _item(id: 1, title: '剧一', firstEpisodeId: 101),
          _item(id: 2, title: '剧二', firstEpisodeId: 201),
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

  // ══════════════ 离开本页暂停 / 回来续播（push 整页路由 + 切 Tab）══════════════
  //
  // 本页是 shell 的 Tab 子视图（`IndexedStack` 常驻），**不会被 dispose** ——
  // 不显式暂停的话，push 到剧详情页之后视频还在背后出声。

  testWidgets('push 整页路由：离开本页暂停；返回后原位续播（不重新加载）', (tester) async {
    final player = await pumpOnePlayingItem(tester);
    final logic = Get.find<FeedLogic>();
    final loadsBefore = player.loads.length;
    expect(logic.state.playing.value, isTrue);

    final navigator = await pushOpaqueRoute(tester);
    expect(find.text('剧集详情页'), findsOneWidget);

    // 已经离开本页 → 暂停；没有重新 load（进度不丢，也没换剧）
    expect(logic.state.playing.value, isFalse);
    expect(player.pauseCalls, greaterThanOrEqualTo(1));
    expect(player.loads, hasLength(loadsBefore));

    navigator.pop();
    await tester.pumpAndSettle();

    // 回到本页 → 原位续播（靠播放器自己的位置，不重新加载）
    expect(logic.state.playing.value, isTrue);
    expect(player.playCalls, greaterThanOrEqualTo(1));
    expect(player.loads, hasLength(loadsBefore), reason: '续播不得重新 load');
    expect(find.text('剧一'), findsOneWidget);
  });

  testWidgets('浮层（底部弹层 / 弹窗）不算离开本页：不停播', (tester) async {
    final player = await pumpOnePlayingItem(tester);
    final logic = Get.find<FeedLogic>();

    // 评论面板 = `Get.bottomSheet`（`GetModalBottomSheetRoute`，`PopupRoute` → `opaque == false`）。
    // ⚠️ 本页的举报弹窗已随互动栏改版移除（2026-10）；同类的 `Get.dialog` 一样不算离开本页。
    unawaited(
      Get.bottomSheet<void>(
        const SizedBox(height: 200, child: Text('评论面板')),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('评论面板'), findsOneWidget);
    expect(logic.state.playing.value, isTrue, reason: '浮层只盖住一部分画面，不该打断播放');
    expect(player.pauseCalls, 0);
  });

  testWidgets('离开前是用户手动暂停的：返回后保持暂停（不偷偷出声）', (tester) async {
    final player = await pumpOnePlayingItem(tester);
    final logic = Get.find<FeedLogic>();

    await logic.togglePlay(); // 用户点画面暂停
    await tester.pump();
    expect(logic.state.playing.value, isFalse);

    final navigator = await pushOpaqueRoute(tester);
    navigator.pop();
    await tester.pumpAndSettle();

    expect(logic.state.playing.value, isFalse);
    expect(player.playCalls, 0, reason: '用户自己暂停的，回来不得自动播放');
  });

  testWidgets('切到别的 Tab：暂停；切回推荐 Tab：续播', (tester) async {
    SharedPreferences.setMockInitialValues(<String, Object>{});
    await LocalStore.init();
    final shell = Get.put(ShellLogic());

    final player = await pumpOnePlayingItem(tester);
    final logic = Get.find<FeedLogic>();
    expect(logic.state.playing.value, isTrue);

    shell.switchTo(1); // 去剧场
    await tester.pump();
    await tester.pump();
    expect(logic.state.playing.value, isFalse, reason: '切走后不该在别的 Tab 背后出声');
    expect(player.pauseCalls, greaterThanOrEqualTo(1));

    shell.switchTo(0); // 回推荐
    await tester.pump();
    await tester.pump();
    expect(logic.state.playing.value, isTrue);
  });

  testWidgets('本页不可见（切到别的 Tab）时：凭证已就位但不出声，切回推荐才开始播', (tester) async {
    SharedPreferences.setMockInitialValues(<String, Object>{});
    await LocalStore.init();
    // 模拟用户先切到剧场 Tab（本页在 `IndexedStack` 里仍活着）
    Get.put(ShellLogic()).switchTo(1);

    final player = await pumpOnePlayingItem(tester);
    final logic = Get.find<FeedLogic>();

    // 凭证/画面已经就位（`load` 过一次），但没有自动播
    expect(player.loads, hasLength(1));
    expect(logic.state.playing.value, isFalse);
    expect(player.pauseCalls, greaterThanOrEqualTo(1));

    Get.find<ShellLogic>().switchTo(0);
    await tester.pump();
    await tester.pump();
    expect(logic.state.playing.value, isTrue);
    expect(player.playCalls, greaterThanOrEqualTo(1));
  });

  testWidgets('未登录不上报进度；登录后按 5 秒节流上报', (tester) async {
    final feed = _FakeFeedApi(
      (_, _) async => _ok(_page([_item(id: 1, title: '剧一', firstEpisodeId: 101)])),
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
      (_, _) async => _ok(_page([_item(id: 1, title: '剧一', firstEpisodeId: 101)])),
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
    expect(play.reportCalls.first.episodeId, 101); // 该条的 firstEpisodeId
    expect(play.reportCalls.first.durationMs, 60000);

    // 位置继续推进，但 5 秒节流窗口内不再发第二次
    player.playingAt(const Duration(seconds: 12));
    await tester.pump();
    await tester.pump();
    expect(play.reportCalls, hasLength(1));
  });

  testWidgets('⚠️ 推荐流**不消费观看记录**：有续播位也从第 1 集 0 秒起播', (tester) async {
    final feed = _FakeFeedApi(
      (_, _) async => _ok(
        _page([
          _item(
            id: 4485,
            title: '你好少年',
            // 服务端给了续播位（第 2 集 + 20s 进度），但产品口径要求推荐流忽略它
            resumeEpisodeId: 7280,
            resumeProgressMs: 20000,
            firstEpisodeId: 7279,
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

    // 起播集是**首集**（不是续播集 7280），位置是 **0**（不是 20s）；也没打 c03
    expect(play.credentialCalls, <int>[7279]);
    expect(content.detailCalls, isEmpty);
    expect(player.startAt.single, Duration.zero);
    // 文案也不再是「上次看到第 N 集…」（那是消费观看记录才会显示的东西），
    // 免费集数提示同样按产品口径（2026-10）移出信息区。
    expect(find.text('前 1 集免费'), findsNothing);
    expect(find.textContaining('上次看到'), findsNothing);
  });

  testWidgets('循环兜底：用户暂停在片尾后再点画面 = 从 0 重播本集（不卡在最后一帧）', (tester) async {
    final feed = _FakeFeedApi(
      (_, _) async => _ok(
        _page([_item(id: 1, title: '剧一', firstEpisodeId: 101)]),
      ),
    );
    final play = _FakePlayApi(
      (id) async => _ok(_credential(episodeId: id, nextEpisodeId: null)),
    );
    final content = _FakeContentApi({
      1: _detail(
        id: 1,
        title: '剧一',
        episodes: const [
          EpisodeItem(id: 101, epNo: 1, isFree: true, canPlay: true),
        ],
      ),
    });

    final player = await pumpFeed(
      tester,
      feed: feed,
      play: play,
      content: content,
    );
    final logic = Get.find<FeedLogic>();
    final loadsBefore = player.loads.length;

    // 播放位置停在片尾（`isCompleted` 没打上：某些平台既不报 completed、也不认循环）
    player.playingAt(const Duration(seconds: 60));
    await tester.pump();
    // 第 1 次点画面 = **暂停**（没有「播完」事件 → 不触发循环）
    await tester.tap(find.byKey(const Key('feed-stage-toggle')).first);
    await tester.pump();
    expect(logic.state.playing.value, isFalse);
    expect(find.text('已暂停 · 点击画面继续'), findsOneWidget);

    // 第 2 次点画面 = **从 0 重播本集**（而不是对停在结尾的播放器 play() 一下就算完）
    await tester.tap(find.byKey(const Key('feed-stage-toggle')).first);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 20));

    expect(player.loads, hasLength(loadsBefore + 1));
    // 重播的仍是**这一集**，且起播位置是 0
    expect(player.loads.last.path, contains('/ep101/'));
    expect(player.startAt.last, Duration.zero);
    expect(logic.state.playing.value, isTrue);
  });

  testWidgets('⚠️ 片尾点画面重播：钉住**服务端给的当前集**，不退回 firstEpisodeId', (tester) async {
    final feed = _FakeFeedApi(
      (_, _) async => _ok(
        _page([_item(id: 1, title: '剧一', firstEpisodeId: 101)]),
      ),
    );
    final play = _FakePlayApi(
      // 请求 101，服务端实际给的却是第 2 集（102，例：首集刚下架时换集）——
      // 这才是 runtime 里的「当前集」；两个凭证都已过期 → 重播必然重取凭证
      (id) async => _ok(
        _credential(
          episodeId: id == 101 ? 102 : id,
          epNo: 2,
          expired: true,
        ),
      ),
    );
    final content = _FakeContentApi({
      1: _detail(
        id: 1,
        title: '剧一',
        episodes: const [
          EpisodeItem(id: 101, epNo: 1, isFree: true, canPlay: true),
          EpisodeItem(id: 102, epNo: 2, isFree: true, canPlay: true),
        ],
      ),
    });

    final player = await pumpFeed(
      tester,
      feed: feed,
      play: play,
      content: content,
    );
    final logic = Get.find<FeedLogic>();
    expect(player.loads.single.path, contains('/ep102/'));

    // 用户手动暂停在片尾（循环兜底没生效那种情况）
    player.playingAt(const Duration(seconds: 60));
    await tester.pump();
    await tester.tap(find.byKey(const Key('feed-stage-toggle')).first);
    await tester.pump();
    expect(logic.state.playing.value, isFalse);

    // 再点画面 → 从 0 重播**当前集 102**
    await tester.tap(find.byKey(const Key('feed-stage-toggle')).first);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 20));

    // ⚠️ 回归守卫：重取的是 **102 的凭证**（若丢了 `episodeIdOverride` 就会退回 101）
    expect(play.credentialCalls.last, 102, reason: '重取的是当前集的凭证');
    expect(player.loads, hasLength(2));
    expect(player.loads.last.path, contains('/ep102/'));
    expect(logic.state.playing.value, isTrue);
  });

  testWidgets('⚠️ 信息区的文字不吃点击：点标题/简介那一带也能暂停、再点继续', (tester) async {
    final feed = _FakeFeedApi(
      (_, _) async => _ok(
        _page([
          _item(
            id: 1,
            title: '剧一',
            firstEpisodeId: 101,
            description: '简介文字也在信息区里',
          ),
        ]),
      ),
    );
    final play = _FakePlayApi((id) async => _ok(_credential(episodeId: id)));
    final content = _FakeContentApi({
      1: _detail(
        id: 1,
        title: '剧一',
        episodes: const [
          EpisodeItem(id: 101, epNo: 1, isFree: true, canPlay: true),
        ],
      ),
    });

    await pumpFeed(tester, feed: feed, play: play, content: content);
    final logic = Get.find<FeedLogic>();
    expect(logic.state.playing.value, isTrue);

    // ⚠️ 回归守卫：`RenderParagraph.hitTestSelf` 为 true，信息区文字不包 IgnorePointer
    //    就会把「点画面」的手势吃掉（屏幕下三分之一整片点了没反应）。
    await tester.tap(find.text('剧一'));
    await tester.pump();
    expect(logic.state.playing.value, isFalse, reason: '点标题那一带也应落到画面点击层');

    await tester.tap(find.byKey(const Key('feed-synopsis')));
    await tester.pump();
    expect(logic.state.playing.value, isTrue, reason: '点简介那一带同样应能继续播放');
  });

  test('FeedItem.fromJson 解析 firstEpisodeId；startEpisodeId 只认首集、不认续播位', () {
    final wire = FeedItem.fromJson(<String, dynamic>{
      'id': 4485,
      'title': '你好少年',
      'cover': 'https://cos.test/cover.jpg',
      'categoryName': '逆袭',
      'totalEpisodes': 2,
      'freeEpisodeCount': 1,
      'finishStatus': 'ONGOING',
      'resumeEpisodeId': null,
      'resumeProgressMs': null,
      'firstEpisodeId': 7279,
      'reason': '热门',
    });
    expect(wire.firstEpisodeId, 7279);
    expect(wire.startEpisodeId, 7279);

    // 字段缺失（老版本服务端）→ null，走兜底
    final missing = FeedItem.fromJson(<String, dynamic>{
      'id': 1,
      'title': '老服务端',
    });
    expect(missing.firstEpisodeId, isNull);
    expect(missing.startEpisodeId, isNull);

    // ⚠️ 续播位**不再参与**起播集选择（产品口径：推荐流不消费观看记录）
    final both = FeedItem.fromJson(<String, dynamic>{
      'id': 1,
      'title': '都给了',
      'resumeEpisodeId': 5,
      'resumeProgressMs': 20000,
      'firstEpisodeId': 9,
    });
    expect(both.resumeEpisodeId, 5, reason: '字段照样解析（契约不变）');
    expect(both.startEpisodeId, 9, reason: '但起播集只认 firstEpisodeId');
  });

  // ═════════════ 会话种子：每次启动不同（服务端 c04 §5.10） ═════════════

  group('会话种子（c04 §5.10「每次启动不同」）', () {
    /// 覆盖种子工厂 → 确定性断言；**用完必须还原**（静态状态会串到别的用例）
    void useSeedFactory(int Function() factory) {
      final original = FeedLogic.sessionSeedFactory;
      addTearDown(() => FeedLogic.sessionSeedFactory = original);
      FeedLogic.sessionSeedFactory = factory;
    }

    /// feed 一条 + 凭证 + 播放器（与 [pumpOnePlayingItem] 同形，但 feed fake 由调用方持有）
    Future<void> pumpWithFeed(WidgetTester tester, _FakeFeedApi feed) async {
      final play = _FakePlayApi((id) async => _ok(_credential(episodeId: id)));
      await pumpFeed(tester, feed: feed, play: play);
    }

    testWidgets('冷启动首屏请求带会话种子，且是合法 uint32', (tester) async {
      final feed = _FakeFeedApi(
        (_, _) async =>
            _ok(_page([_item(id: 1, title: '剧一', firstEpisodeId: 101)])),
      );

      await pumpWithFeed(tester, feed);

      expect(feed.seedCalls, hasLength(1));
      final seed = feed.seedCalls.single;
      expect(seed, isNotNull, reason: '不带种子 = 服务端不打散 = 每次启动都一样');
      expect(seed!, inInclusiveRange(0, 0xffffffff));
    });

    testWidgets('同一会话内翻页复用同一个种子（每次请求都换会让服务端翻页重复/漏项）', (tester) async {
      // ⚠️ 用**计数**工厂而不是常量工厂：常量工厂下即使 `loadMore` 每次重新生成种子，
      //    `seedCalls` 也仍是 `[4242, 4242]`，用例照样绿（恒真）。计数工厂让「重生成」
      //    立刻暴露成 `[100, 101]`。
      var next = 0;
      useSeedFactory(() => 100 + next++);
      final feed = _FakeFeedApi(
        (cursor, _) async => cursor == null
            ? _ok(
                _page(
                  [_item(id: 1, title: '剧一', firstEpisodeId: 101)],
                  nextCursor: 'cursor-1',
                  hasMore: true,
                ),
              )
            : _ok(_page([_item(id: 2, title: '剧二', firstEpisodeId: 102)])),
      );

      await pumpWithFeed(tester, feed);
      await Get.find<FeedLogic>().loadMore();

      expect(feed.cursorCalls, <String?>[null, 'cursor-1']);
      expect(feed.seedCalls, <int?>[100, 100]);
    });

    testWidgets('下拉刷新换一个会话种子（从「刷了个寂寞」变成「换一批」）', (tester) async {
      var next = 0;
      useSeedFactory(() => 100 + next++);
      final feed = _FakeFeedApi(
        (_, _) async =>
            _ok(_page([_item(id: 1, title: '剧一', firstEpisodeId: 101)])),
      );

      await pumpWithFeed(tester, feed);
      await Get.find<FeedLogic>().refreshFirstPage();

      expect(feed.seedCalls, <int?>[100, 101]);
      expect(feed.seedCalls.first, isNot(feed.seedCalls.last));
      // 刷新仍然是「首页请求」（游标重置，不接着翻）
      expect(feed.cursorCalls, <String?>[null, null]);
    });

    testWidgets('⚠️ 换一批后**回到新的第 1 条重新起播**（否则标题是 B、声音是 A）', (tester) async {
      var next = 0;
      useSeedFactory(() => 100 + next++);
      late _FakeFeedApi feed;
      final player = _FakePlayer();
      // 冷启动（seed=100）：A 在前；刷新换了种子：B 在前 —— 两批的**成员相同、顺序不同**
      feed = _FakeFeedApi((_, _) async {
        final a = _item(id: 1, title: '剧一', firstEpisodeId: 101);
        final b = _item(id: 2, title: '剧二', firstEpisodeId: 102);
        return _ok(_page(feed.seedCalls.last == 100 ? [a, b] : [b, a]));
      });
      final play = _FakePlayApi((id) async => _ok(_credential(episodeId: id)));

      await pumpFeed(tester, feed: feed, play: play, player: player);

      expect(feed.seedCalls, <int?>[100]);
      expect(player.loads.last.toString(), contains('ep101'), reason: '冷启动放 A');

      await Get.find<FeedLogic>().refreshFirstPage();
      await tester.pump();

      expect(feed.seedCalls, <int?>[100, 101]);
      // ⚠️ 这是本条用例的核心：列表换成 [B, A] 之后，**播放器也必须换成 B**
      //    （只换列表不动播放 = 屏幕/文案是 B、声音还是 A）
      expect(Get.find<FeedLogic>().state.index.value, 0);
      expect(Get.find<FeedLogic>().state.items.first.id, 2);
      expect(player.loads.last.toString(), contains('ep102'), reason: '刷新后应起播新的第 1 条');
    });
  });
}
