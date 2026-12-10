// 推荐流的**跨路由生命周期**回归用例（R1）。
//
// ## 守的是什么
// `FeedView` 是主壳的 Tab 子视图（`IndexedStack` 直接引用，**不是路由**），它的
// `FeedLogic` 由 view 自己 `Get.put` 装配。GetX 的 `Get.put` 会把实例**挂到
// `RouterReportManager` 当时的 current route 上**，路由 dispose 时按 key 删掉它。
// 于是「登录成功 / 注册成功 / 退出登录 / 搜索兜底」等 8 处 `Get.offAllNamed(shell)`
// 会踩到这条时序：
//
//   1. 新壳的 `FeedView` 先 build（旧路由还在栈上）→ `Get.isRegistered` 命中**旧实例**，直接复用；
//   2. 旧路由随后 dispose → `RouterReportManager._removeDependencyByRoute` 把它从 DI 删掉、
//      并调 `FeedLogic.onClose()` → `player.dispose()`。
//
// 结果是**新壳抱着一个已 closed 的实例**：播放器被销毁、凭证/位置/预取全丢，
// 且 DI 里已经没有它（后续 `Get.find<FeedLogic>()` 会抛）。
//
// ## 怎么守
// 断言「换壳前后是同一个实例，且播放器没被销毁、logic 没被 close」。
// 修法（`feed_view.dart` 的装配点加 `permanent: true`）之前这条**必然红**。
//
// 为什么不用真路由表：这里只关心 GetX 的 route↔DI 时序，用最小的 `GetPage` 复现即可，
// 不牵扯登录接口与启动页链路。
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/core/constants/error_code.dart';
import 'package:hg_app/core/network/api_envelope.dart';
import 'package:hg_app/core/network/models/play_models.dart';
import 'package:hg_app/core/network/play_api.dart';
import 'package:hg_app/core/router/app_route_observer.dart';
import 'package:hg_app/core/router/app_routes.dart';
import 'package:hg_app/modules/feed/feed_api.dart';
import 'package:hg_app/modules/feed/feed_logic.dart';
import 'package:hg_app/modules/feed/feed_models.dart';
import 'package:hg_app/modules/feed/feed_player.dart';
import 'package:hg_app/modules/feed/feed_view.dart';

ApiEnvelope<T> _ok<T>(T data) =>
    ApiEnvelope<T>(code: ErrorCode.success, message: 'ok', data: data);

/// 一条最小可播剧（`firstEpisodeId` 直接给，省掉 c03 兜底那一跳）。
FeedItem _item(int id, String title, int firstEpisodeId) => FeedItem(
  id: id,
  title: title,
  categoryName: '逆袭',
  totalEpisodes: 1,
  freeEpisodeCount: 1,
  firstEpisodeId: firstEpisodeId,
);

class _FakeFeedApi implements FeedApi {
  /// 缺省 1 条；`index > 0` 的对齐用例传 2 条。
  _FakeFeedApi([List<FeedItem>? items])
    : items = items ?? <FeedItem>[_item(1, '剧一', 101)];

  final List<FeedItem> items;

  @override
  Future<ApiEnvelope<FeedPageData>> feed({
    String? cursor,
    int? limit,
    int? seed,
  }) async => _ok(FeedPageData(list: items, hasMore: false));
}

class _FakePlayApi implements PlayApi {
  @override
  Future<ApiEnvelope<EpisodeCredential>> episodeCredential(int id) async => _ok(
    EpisodeCredential(
      episodeId: id,
      epNo: 1,
      durationMs: 60000,
      playUrl: 'https://cdn.example.com/$id/index.m3u8',
      canPlay: true,
    ),
  );

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _FakePlayer implements FeedPlayer {
  final _playback = ValueNotifier<FeedPlayback>(const FeedPlayback());

  int disposeCalls = 0;

  /// 起播过哪些地址 —— 用来区分「播放**续着**」与「播放**从头重来**」。
  final loads = <Uri>[];

  @override
  ValueListenable<FeedPlayback> get playback => _playback;

  @override
  Future<void> load(Uri url, {Duration startAt = Duration.zero}) async {
    loads.add(url);
    _playback.value = const FeedPlayback(
      position: Duration.zero,
      duration: Duration(seconds: 60),
      isInitialized: true,
      isPlaying: true,
    );
  }

  @override
  Future<void> play() async {}

  @override
  Future<void> pause() async {}

  @override
  Future<void> setLooping(bool value) async {}

  @override
  Future<void> seekTo(Duration position) async {}

  @override
  Future<void> dispose() async => disposeCalls++;

  @override
  Widget surface() => const SizedBox.expand(key: Key('fake-surface'));
}

class _FakePlayerFactory implements FeedPlayerFactory {
  _FakePlayerFactory(this.player);

  final _FakePlayer player;

  @override
  FeedPlayer create() => player;
}

/// 替代登录 / 注册 / 设置页：它们的成功出口都是 `Get.offAllNamed(shell)`。
class _OffAllToShell extends StatelessWidget {
  const _OffAllToShell({super.key});

  @override
  Widget build(BuildContext context) => Scaffold(
    body: Center(
      child: TextButton(
        onPressed: () => Get.offAllNamed(AppRoutes.shell),
        child: const Text('back-to-shell'),
      ),
    ),
  );
}

void main() {
  tearDown(Get.reset);

  /// 装配最小 App：`/login`（它的按钮就是「登录成功 / 退登 / 搜索兜底」那些出口）→ 主壳。
  Future<void> pumpApp(
    WidgetTester tester, {
    required FeedApi feed,
    required _FakePlayer player,
  }) async {
    tester.view.physicalSize = const Size(1200, 2400);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);

    Get.put<FeedApi>(feed);
    Get.put<PlayApi>(_FakePlayApi());
    Get.put<FeedPlayerFactory>(_FakePlayerFactory(player));

    await tester.pumpWidget(
      GetMaterialApp(
        initialRoute: '/login',
        getPages: [
          GetPage(name: '/login', page: _OffAllToShell.new),
          GetPage(name: AppRoutes.shell, page: FeedView.new),
        ],
        navigatorObservers: <NavigatorObserver>[appRouteObserver],
      ),
    );
  }

  /// 点「back-to-shell」进壳：装配 FeedLogic → 拉首页 → 取凭证 → 起播。
  Future<void> enterShell(WidgetTester tester) async {
    await tester.tap(find.text('back-to-shell'));
    await tester.pump();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    await tester.pumpAndSettle();
  }

  testWidgets('offAllNamed(shell) 不回杀推荐流：实例复用 + 播放器存活', (tester) async {
    final player = _FakePlayer();
    await pumpApp(tester, feed: _FakeFeedApi(), player: player);

    await enterShell(tester);

    expect(Get.isRegistered<FeedLogic>(), isTrue, reason: '进壳后 logic 已装配');
    final first = Get.find<FeedLogic>();

    // 再走一次同款出口（登录成功 / 退登 / 搜索兜底）
    Get.offAllNamed(AppRoutes.shell);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    await tester.pumpAndSettle();

    expect(
      Get.isRegistered<FeedLogic>(),
      isTrue,
      reason: '换壳后 logic 仍在 DI 里（被旧路由连带删除就会出现 false）',
    );
    expect(
      identical(Get.find<FeedLogic>(), first),
      isTrue,
      reason: '新壳应复用同一实例，而不是「复用旧实例 + 旧路由随后把它删掉」',
    );
    expect(
      Get.find<FeedLogic>().isClosed,
      isFalse,
      reason: '复用到的实例不能被 onClose 关掉',
    );
    expect(
      player.disposeCalls,
      0,
      reason: '播放器不能被旧路由的 dispose 顺手销毁',
    );

    // ⸻ 业务层：上面几条是「技术上活着」，这几条是「用户在界面上看到什么」⸻
    expect(find.text('剧一'), findsOneWidget, reason: '换壳回来后推荐流仍渲染同一条');
    expect(
      Get.find<FeedLogic>().state.items.map((e) => e.id).toList(),
      <int>[1],
      reason: '列表没有被清空或重拉（会话内的内容与游标都保留）',
    );
    expect(
      player.loads,
      hasLength(1),
      reason: '没有重新 load：播放**没有从头重来**',
    );
    // 光「没重载」还不够 —— 见 index>0 那条用例：可见性没对齐时 `state.playing` 会是 false
    expect(
      Get.find<FeedLogic>().state.playing.value,
      isTrue,
      reason: '回到本页应继续在播（不是「活着但卡在暂停/封面」）',
    );
  });

  testWidgets('换壳后回到**原来的第 N 条**并继续播（index>0 的双源对齐）', (tester) async {
    final player = _FakePlayer();
    await pumpApp(
      tester,
      feed: _FakeFeedApi(<FeedItem>[_item(1, '剧一', 101), _item(2, '剧二', 102)]),
      player: player,
    );

    await enterShell(tester);
    final logic = Get.find<FeedLogic>();
    expect(find.text('剧一'), findsOneWidget);

    // 用户在第 2 条（真实路径是上滑；这里直接驱动位置 —— 本用例验的是「重建后的对齐」，
    // 上滑手势本身由 feed_view_test 覆盖）
    await logic.onPageChanged(1);
    await tester.pump();
    expect(logic.state.index.value, 1);
    expect(player.loads, hasLength(2), reason: '换条会 load 新地址');

    // 在第 2 条点登录（登录门禁的 toast 就写着「登录后回到本条」）→ 整页路由盖住本页
    Get.toNamed('/login');
    await tester.pumpAndSettle();
    expect(logic.state.playing.value, isFalse, reason: '被整页路由盖住要暂停');

    // 登录成功的出口：`offAllNamed(shell)` → 主壳（含 FeedView）整棵重建
    await enterShell(tester);

    // ① 新 PageView 必须回到第 2 条 —— 默认 `PageController()` 会停在 page 0
    expect(find.text('剧二'), findsOneWidget, reason: '重建后不能跳回第 1 条看海报');
    // ② 可见性必须重新对齐 —— 否则 logic 卡在 hidden：加载完就 pause，用户得再点一次
    expect(logic.state.playing.value, isTrue, reason: '回到本页应接着播');
    // ③ 位置与凭证都没丢
    expect(logic.state.index.value, 1);
    expect(player.loads, hasLength(2), reason: '复用实例 → 不重新 load');
  });
}
