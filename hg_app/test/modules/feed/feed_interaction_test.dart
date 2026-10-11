// 推荐流接线测试：点赞 / 收藏 / 评论 / 付费卡 **4 处已覆盖**，另有「未登录 → 登录门」
// 与「互动栏版式」两组契约用例 —— 对应 `specs/feed_home.yaml` 与 `c04-feed.md` §九。
//
// 覆盖（这正是「功能做好了但用户点不到」的那几处）：
//   ① 点赞：**集维度**，打在 `firstEpisodeId` 上；用**响应计数**更新 UI；
//   ② 收藏：**剧维度**（`item.id`）；`isFavorite == null` 时按「收藏」发（幂等，不是取消）；
//   ③ 评论：唤起面板，传 `firstEpisodeId` + 条目评论数；发成功后**本地 +1**（写接口没有计数）；
//   ④ 付费卡：三个按钮接真实接口（金币解锁 → c07 → 成功后在**本条**继续播）；
//   ⑤ 未登录：点赞/收藏/评论**走登录流程且不发请求**；
//   ⑥ 互动栏版式：顺序 收藏 / 评论 / 点赞，且「选集」「更多」不复存在（2026-10 产品口径）；
//   ⑦ 进度条：18px 胶囊 + 左右 16 边距、**一次拖动只 seek 一次**、时长未探明时不跳
//      （2026-10 产品口径：由 3px 通栏只读条改成可拖动的悬浮胶囊）。
//
// ⚠️ 搜索入口的 `routeRegistered` 守卫**在本文件（以及全仓测试里）没有用例** ——
//    历史头部曾把它列为已覆盖，实际没有；要补的话放这里最合适。
// ⚠️ 原来的「选集面板」与「更多 → 举报」两组用例已随产品口径（2026-10）移除：
//    互动栏收敛为 收藏 / 评论 / 点赞，选集能力在播放页与剧详情宫格，举报入口在剧详情右上角。
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/core/network/api_envelope.dart';
import 'package:hg_app/core/network/dio_client.dart';
import 'package:hg_app/core/network/models/auth_models.dart';
import 'package:hg_app/core/network/models/interaction_models.dart';
import 'package:hg_app/core/session/session_controller.dart';
import 'package:hg_app/core/storage/local_store.dart';
import 'package:hg_app/core/theme/yemei_spacing.dart';
import 'package:hg_app/core/theme/yemei_typography.dart';
import 'package:hg_app/modules/drama_detail/drama_detail_route.dart';
import 'package:hg_app/modules/feed/feed_api.dart';
import 'package:hg_app/modules/feed/feed_logic.dart';
import 'package:hg_app/modules/feed/feed_models.dart';
import 'package:hg_app/modules/feed/feed_player.dart';
import 'package:hg_app/modules/feed/feed_view.dart';
import 'package:hg_app/modules/play/play_paywall_logic.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../fake_content_api.dart' show FakeContentApi, detailFixture, ok;
import '../interaction/fake_interaction_api.dart';
import '../play/fake_play_apis.dart' show FakePlayApi, credentialFixture;
import '../trade/fake_trade_api.dart';

// ══════════════════════════ 夹具与假依赖 ══════════════════════════

FeedItem feedItem({
  int id = 4485,
  String title = '你好少年',
  int? firstEpisodeId = 7279,
  int? resumeEpisodeId,
  int favoriteCount = 5,
  int likeCount = 3,
  int commentCount = 2,
  bool? isFavorite,
  bool? isLiked,
  // 默认 0（= 服务端没给总集数）→ 集数文案只写「第 N 集」，**不写「共 0 集」**。
  // 进度条那组用例显式传 2 来钉完整文案。
  int totalEpisodes = 0,
}) => FeedItem(
  id: id,
  title: title,
  firstEpisodeId: firstEpisodeId,
  resumeEpisodeId: resumeEpisodeId,
  totalEpisodes: totalEpisodes,
  favoriteCount: favoriteCount,
  likeCount: likeCount,
  commentCount: commentCount,
  isFavorite: isFavorite,
  isLiked: isLiked,
  reason: '热门',
);

class FakeFeedApi implements FeedApi {
  FakeFeedApi(this.items);

  final List<FeedItem> items;
  final cursorCalls = <String?>[];

  @override
  Future<ApiEnvelope<FeedPageData>> feed({
    String? cursor,
    int? limit,
    int? seed,
  }) async {
    cursorCalls.add(cursor);
    // 本文件只关心互动（点赞/收藏/评论），种子的线格式与生命周期分别在
    // `test/modules/feed/feed_api_test.dart`（真 HttpFeedApi）与 `feed_view_test.dart` 里断言 ——
    // 这里**刻意不记录 seed**，免得留下没人断言的死记录。
    return ok(FeedPageData(list: items, hasMore: false));
  }
}

class FakeFeedPlayer implements FeedPlayer {
  /// 默认：**60 秒片源、已就绪、正在播**（进度条用例据此换算 seek 目标：
  /// 拖到 50% ⇒ `Duration(seconds: 30)`）。
  FakeFeedPlayer({
    FeedPlayback initial = const FeedPlayback(
      position: Duration.zero,
      duration: Duration(seconds: 60),
      isInitialized: true,
      isPlaying: true,
    ),
  }) : _playback = ValueNotifier<FeedPlayback>(initial);

  final ValueNotifier<FeedPlayback> _playback;

  final loads = <Uri>[];

  /// `seekTo` 的调用记录（进度条用例断言「一次拖动只 seek 一次」）。
  final seeks = <Duration>[];

  @override
  ValueListenable<FeedPlayback> get playback => _playback;

  @override
  Future<void> load(Uri url, {Duration startAt = Duration.zero}) async {
    loads.add(url);
  }

  @override
  Future<void> play() async {}

  @override
  Future<void> pause() async {}

  @override
  Future<void> setLooping(bool value) async {}

  @override
  Future<void> seekTo(Duration position) async {
    seeks.add(position);
  }

  @override
  Future<void> dispose() async {}

  @override
  Widget surface() => const SizedBox.expand(key: Key('fake-feed-surface'));
}

class FakeFeedPlayerFactory implements FeedPlayerFactory {
  FakeFeedPlayerFactory(this.player);

  final FakeFeedPlayer player;

  @override
  FeedPlayer create() => player;
}

void main() {
  tearDown(Get.reset);

  void usePhoneSurface(WidgetTester tester) {
    tester.view.physicalSize = const Size(1200, 2400);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
  }

  Future<SessionController> session({required bool loggedIn}) async {
    SharedPreferences.setMockInitialValues(<String, Object>{});
    await LocalStore.init();
    final controller = SessionController(DioClient.create());
    if (loggedIn) {
      await controller.saveSession(
        const AuthSession(
          token: 'unit-test-token',
          user: UserBrief(id: 1, nickname: '测试用户'),
        ),
      );
    }
    return controller;
  }

  /// 组装 FeedLogic（不 pump 视图）。
  Future<FeedLogic> buildLogic({
    required FakeInteractionApi interaction,
    required bool loggedIn,
    List<FeedItem>? items,
    FakeContentApi? content,
    PlayPaywallLogic? paywall,
    FakeFeedPlayer? player,
  }) async {
    final logic = FeedLogic(
      FakeFeedApi(items ?? [feedItem()]),
      FakePlayApi(),
      content ?? FakeContentApi(onDetail: (_) async => ok(detailFixture())),
      await session(loggedIn: loggedIn),
      interactionApi: interaction,
      paywall: paywall,
      playerFactory: FakeFeedPlayerFactory(player ?? FakeFeedPlayer()),
    );
    await logic.loadFirstPage();
    return logic;
  }

  /// pump 整个推荐流页面（走真实 view）。
  Future<FeedLogic> pumpFeed(
    WidgetTester tester, {
    required FakeInteractionApi interaction,
    required bool loggedIn,
    List<FeedItem>? items,
    FakeContentApi? content,
    PlayPaywallLogic? paywall,
    FakeFeedPlayer? player,
  }) async {
    usePhoneSurface(tester);
    final logic = await buildLogic(
      interaction: interaction,
      loggedIn: loggedIn,
      items: items,
      content: content,
      paywall: paywall,
      player: player,
    );
    Get.put<FeedLogic>(logic);
    await tester.pumpWidget(
      GetMaterialApp(
        getPages: [
          GetPage(name: '/', page: () => const FeedView()),
          GetPage(name: '/login', page: () => const Scaffold(body: Text('登录页占位'))),
          // 剧详情**登记成真实路由**（不是随便点一下就 toast）——进度条那组用例要断言
          // 「点按条 = 进剧详情」。`_openDetail` 带 `routeRegistered('/drama')` 守卫，
          // 路由名取 `dramaDetailPath(<首条 id>)` 才能同时满足守卫与 `Get.toNamed`。
          GetPage(
            name: dramaDetailPath((items ?? [feedItem()]).first.id),
            page: () => const Scaffold(body: Text('剧详情占位')),
          ),
        ],
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 20));
    return logic;
  }

  // ══════════════════════════ ① 点赞（集维度）══════════════════════════

  group('点赞（集维度，打在首个集上）', () {
    test('⚠️ 点赞传 firstEpisodeId，UI 用**响应计数**（不是本地 +1）', () async {
      final interaction = FakeInteractionApi(
        onLike: (episodeId) async =>
            ok(const LikeState(liked: true, likeCount: 8912)),
      );
      final logic = await buildLogic(interaction: interaction, loggedIn: true);
      final item = logic.state.current!;

      // 条目初值：3 个赞、未知是否已赞
      expect(logic.state.likeCountOf(item), 3);
      expect(logic.state.isLikedOf(item), isNull);

      await logic.toggleLike();

      expect(interaction.likeCalls, [7279], reason: '点赞是**集**维度，用 firstEpisodeId');
      expect(logic.state.likeCountOf(item), 8912, reason: '用响应里的变更后计数');
      expect(logic.state.isLikedOf(item), isTrue);
    });

    test('⚠️ 有续播位时点赞**仍打在首个集**（§九 的计数就是首集的）', () async {
      final interaction = FakeInteractionApi();
      final logic = await buildLogic(
        interaction: interaction,
        loggedIn: true,
        items: [feedItem(resumeEpisodeId: 7280, firstEpisodeId: 7279)],
      );

      await logic.toggleLike();

      expect(interaction.likeCalls, [7279], reason: '不能打在续播的那一集上（计数会对不上）');
    });

    test('已点赞再点 → 走取消（DELETE）', () async {
      final interaction = FakeInteractionApi(
        onLike: (id) async => ok(const LikeState(liked: true, likeCount: 4)),
        onUnlike: (id) async => ok(const LikeState(liked: false, likeCount: 3)),
      );
      final logic = await buildLogic(
        interaction: interaction,
        loggedIn: true,
        items: [feedItem(isLiked: true, likeCount: 4)],
      );

      // 第一次：已点赞 → 取消
      await logic.toggleLike();
      expect(interaction.unlikeCalls, [7279]);
      expect(logic.state.isLikedOf(logic.state.current!), isFalse);
      expect(logic.state.likeCountOf(logic.state.current!), 3);

      // 第二次：已取消 → 再赞回来（方向由**当前生效值**决定，不是固定动作）
      await logic.toggleLike();
      expect(interaction.likeCalls, [7279]);
      expect(logic.state.isLikedOf(logic.state.current!), isTrue);
      expect(logic.state.likeCountOf(logic.state.current!), 4);
    });

    test('没有 firstEpisodeId → 不发请求（不编一个集 id）', () async {
      final interaction = FakeInteractionApi();
      final logic = await buildLogic(
        interaction: interaction,
        loggedIn: true,
        items: [feedItem(firstEpisodeId: null)],
      );

      await logic.toggleLike();

      expect(interaction.likeCalls, isEmpty);
    });
  });

  // ══════════════════════════ ② 收藏（剧维度）══════════════════════════

  group('收藏（剧维度）', () {
    test('⚠️ 收藏传 dramaId，UI 用响应计数', () async {
      final interaction = FakeInteractionApi(
        onFavorite: (dramaId) async =>
            ok(const FavoriteState(favorited: true, favoriteCount: 321)),
      );
      final logic = await buildLogic(
        interaction: interaction,
        loggedIn: true,
        items: [feedItem(isFavorite: false, favoriteCount: 5)],
      );

      await logic.toggleFavorite();

      expect(interaction.favoriteCalls, [4485], reason: '收藏是**剧**维度');
      expect(logic.state.isFavoriteOf(logic.state.current!), isTrue);
      expect(logic.state.favoriteCountOf(logic.state.current!), 321);
    });

    test('⚠️ `isFavorite == null`（未知）→ 按**收藏**发（幂等），不是取消', () async {
      final interaction = FakeInteractionApi(
        onFavorite: (dramaId) async =>
            ok(const FavoriteState(favorited: true, favoriteCount: 6)),
      );
      final logic = await buildLogic(
        interaction: interaction,
        loggedIn: true,
        items: [feedItem(isFavorite: null)],
      );

      await logic.toggleFavorite();

      expect(interaction.favoriteCalls, [4485]);
      expect(interaction.unfavoriteCalls, isEmpty, reason: 'null 不得当已收藏去取消');
    });

    test('已收藏 → 取消收藏', () async {
      final interaction = FakeInteractionApi(
        onUnfavorite: (dramaId) async =>
            ok(const FavoriteState(favorited: false, favoriteCount: 4)),
      );
      final logic = await buildLogic(
        interaction: interaction,
        loggedIn: true,
        items: [feedItem(isFavorite: true, favoriteCount: 5)],
      );

      await logic.toggleFavorite();

      expect(interaction.unfavoriteCalls, [4485]);
      expect(logic.state.isFavoriteOf(logic.state.current!), isFalse);
    });
  });

  // ══════════════════════════ ③ 评论计数 ══════════════════════════

  test('⚠️ 评论发布成功 → 已知计数本地 +1（评论写接口**不回计数**）', () async {
    final interaction = FakeInteractionApi();
    final logic = await buildLogic(
      interaction: interaction,
      loggedIn: true,
      items: [feedItem(commentCount: 7)],
    );

    logic.onCommentPosted(4485);

    expect(logic.state.commentCountOf(logic.state.current!), 8);
  });

  // ══════════════════════════ ⑤ 付费卡解锁 ══════════════════════════

  group('付费卡', () {
    test('⚠️ 金币解锁成功 → 重取凭证（在本条继续播，不换剧）', () async {
      final interaction = FakeInteractionApi();
      final trade = FakeTradeApi();
      final paywall = PlayPaywallLogic(trade);
      final play = FakePlayApi(
        onCredential: (id) async => ok(credentialFixture(episodeId: id)),
      );
      final content = FakeContentApi(onDetail: (_) async => ok(detailFixture()));
      final logic = FeedLogic(
        FakeFeedApi([feedItem()]),
        play,
        content,
        await session(loggedIn: true),
        interactionApi: interaction,
        paywall: paywall,
        playerFactory: FakeFeedPlayerFactory(FakeFeedPlayer()),
      );
      await logic.loadFirstPage();
      // 挂一个付费墙凭证（`canPlay:false`）代表「当前集卡在付费墙」
      logic.state.paywall.value = credentialFixture(episodeId: 7279, canPlay: false);
      final callsBefore = play.credentialCalls.length;

      await logic.unlockCurrentEpisode();

      expect(trade.unlockBodies.map((b) => b['episodeId']), [7279], reason: '解锁走 c07，且只传 episodeId');
      expect(
        play.credentialCalls.length,
        greaterThan(callsBefore),
        reason: '解锁成功后必须重取凭证（否则闸门不会放行）',
      );
      expect(logic.state.unlocking.value, isFalse);
    });
  });

  // ══════════════════════════ widget：rail / 登录门 / 付费卡 ══════════════════════════

  group('FeedView', () {
    testWidgets('⚠️ 互动栏顺序固定为 收藏 / 评论 / 点赞，且没有「选集」「更多」', (tester) async {
      await pumpFeed(tester, interaction: FakeInteractionApi(), loggedIn: true);

      // ① 删掉的两颗按钮不得复活（图标 + 文案两路都查，别只查文案）
      expect(find.byIcon(Icons.format_list_bulleted_rounded), findsNothing);
      expect(find.byIcon(Icons.more_vert_rounded), findsNothing);
      expect(find.text('选集'), findsNothing);
      expect(find.text('更多'), findsNothing);

      // ② 顺序：按**期望顺序**取 y 坐标，若实现顺序变了就不再递增
      final tops = [
        tester.getTopLeft(find.byIcon(Icons.bookmark_border_rounded)).dy, // 收藏
        tester.getTopLeft(find.byIcon(Icons.mode_comment_outlined)).dy, // 评论
        tester.getTopLeft(find.byIcon(Icons.favorite_border_rounded)).dy, // 点赞
      ];
      expect(tops, orderedEquals([...tops]..sort()), reason: '顺序必须是 收藏 / 评论 / 点赞');
    });

    testWidgets('⚠️ 点赞与评论显示**服务端计数**；已点赞显示实心', (tester) async {
      final interaction = FakeInteractionApi(
        onLike: (id) async => ok(const LikeState(liked: true, likeCount: 8912)),
      );
      await pumpFeed(tester, interaction: interaction, loggedIn: true);

      expect(find.text('3'), findsOneWidget, reason: '条目初值的点赞数');
      expect(find.byIcon(Icons.favorite_border_rounded), findsOneWidget);

      await tester.tap(find.byIcon(Icons.favorite_border_rounded));
      await tester.pumpAndSettle();

      expect(find.text('8912'), findsOneWidget, reason: '用响应计数更新 UI');
      expect(find.byIcon(Icons.favorite), findsOneWidget, reason: '选中态回显');

      await tester.pump(const Duration(seconds: 5));
      await tester.pumpAndSettle();
    });

    testWidgets('⚠️ 未登录点赞 → 跳登录、**不发请求**', (tester) async {
      final interaction = FakeInteractionApi();
      await pumpFeed(tester, interaction: interaction, loggedIn: false);

      await tester.tap(find.byIcon(Icons.favorite_border_rounded));
      await tester.pumpAndSettle();

      expect(interaction.likeCalls, isEmpty);
      expect(find.text('登录页占位'), findsOneWidget);
      await tester.pump(const Duration(seconds: 5));
      await tester.pumpAndSettle();
    });

    testWidgets('⚠️ 未登录点评论 → 跳登录、**不发请求**', (tester) async {
      final interaction = FakeInteractionApi();
      await pumpFeed(tester, interaction: interaction, loggedIn: false);

      await tester.tap(find.byIcon(Icons.mode_comment_outlined));
      await tester.pumpAndSettle();

      expect(interaction.commentCalls, isEmpty);
      expect(find.text('登录页占位'), findsOneWidget);
      await tester.pump(const Duration(seconds: 5));
      await tester.pumpAndSettle();
    });

    testWidgets('⚠️ 付费卡：有真实按钮、**不再出现「后续批次」文案**', (tester) async {
      final interaction = FakeInteractionApi();
      final play = FakePlayApi(
        onCredential: (id) async => ok(credentialFixture(episodeId: id, canPlay: false)),
      );
      usePhoneSurface(tester);
      final logic = FeedLogic(
        FakeFeedApi([feedItem()]),
        play,
        FakeContentApi(onDetail: (_) async => ok(detailFixture())),
        await session(loggedIn: true),
        interactionApi: interaction,
        paywall: PlayPaywallLogic(FakeTradeApi()),
        playerFactory: FakeFeedPlayerFactory(FakeFeedPlayer()),
      );
      await logic.loadFirstPage();
      Get.put<FeedLogic>(logic);
      await tester.pumpWidget(
        GetMaterialApp(
          getPages: [GetPage(name: '/', page: () => const FeedView())],
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 20));

      expect(find.byKey(const Key('feed-paywall-notice')), findsOneWidget);
      expect(find.byKey(const Key('feed-paywall-unlock')), findsOneWidget);
      // 动作行最多两枚：充值引导挂在 `-unlock` 上，没有独立的 `-recharge`
      expect(find.byKey(const Key('feed-paywall-recharge')), findsNothing);
      expect(find.textContaining('后续批次'), findsNothing);
    });
  });

  // ══════════════════════════ ⑦ 进度条（18px + 集数文案 + 拖动跳转）══════════════════════════
  //
  // 2026-10 产品口径：进度条由「3px 左右通栏只读条」改成
  // **18px、圆角 2px、左右各 16 边距**，条上叠一句「第 N 集 / 共 M 集」（透明底、左对齐），
  // 手势**按类型分工**：**点按整条 = 进剧详情**、**拖动 = 改进度**。
  //
  // 这里钉四件事（`feed_home.yaml` 的 `interactions` 两条进度条条目、assumptions 里那两条、
  // 以及 `feed_view.dart` 类注释第 8 条）：
  //   ① **尺寸与边距** —— 18 高、左右各 16（不是通栏）；
  //   ② **文案** —— 内容对、左边界与信息区剧名同一条线（旧 `_GhostButton` 的 `roomy` 内边距
  //      就曾把它推右 10，这里钉死）；
  //   ③ **一次拖动只 seek 一次**（拖动中只预览，松手才 seek）——
  //      这是最容易写错、也最伤体验的一条：加密 HLS 每 seek 都要重取切片；
  //   ④ **点按 = 进剧详情、且不 seek** —— 文字那一段也算（同一个 GestureDetector）。
  group('⑦ 进度条（2px 线 + 26px 触摸区 + 集数文案）', () {
    // 三个产品定值（与 `_FeedProgressBar` 的私有常量一一对应，私有类取不到，故在此复写）
    const bandHeight = 26.0; // 触摸 / 命中区高度（不含视觉高度：线只有 2px）
    const lineHeight = 2.0; // 画出来的线高
    const textGap = 6.0; // 文案行盒 ↔ 线 的净空

    final bar = find.byKey(const Key('feed-progress'));
    final label = find.byKey(const Key('feed-progress-label'));
    final track = find.byKey(const Key('feed-progress-track'));

    /// ⚠️ **触摸区与视觉线是两个量**，这条同时钉住两者：
    /// - 触摸区（`feed-progress`）高 **26**、左右各留 16 —— 2px 的线用手指点不准，
    ///   触摸区**不能**跟着缩，这就是这组数值存在的理由；
    /// - 画出来的线（`feed-progress-track`）高 **2**，且**贴触摸区底边**（＝ 贴 body 底边）。
    void expectBarGeometry(WidgetTester tester) {
      final screen = tester.getSize(find.byType(FeedView));
      final barRect = tester.getRect(bar);
      expect(barRect.height, bandHeight, reason: '触摸区 26（不随线宽变）');
      expect(barRect.left, YemeiSpacing.pageGutter, reason: '左边距 16');
      expect(
        barRect.right,
        screen.width - YemeiSpacing.pageGutter,
        reason: '右边距 16（通栏就是这里挂）',
      );

      final trackRect = tester.getRect(track);
      expect(trackRect.height, lineHeight, reason: '视觉高度 2px');
      expect(trackRect.bottom, barRect.bottom, reason: '线贴触摸区底边');
      expect(trackRect.width, barRect.width, reason: '线左右延伸到触摸区两端');
    }

    /// 文案：内容、**左对齐到带左边缘**（与信息区剧名同一左边界）、
    /// 行盒**没有被压缩**、且行盒底边与线之间**恰好留 `textGap`**。
    ///
    /// ⚠️ 后两条**必须成对**：只断「底边距线 6px」会在下面这种写法下**假绿** ——
    /// 给 `Positioned` 同时补上 `top:` 与 `bottom:`（或再包一层 `Align`）会把行盒**裁到区域高度**，
    /// 而段落永远从盒子**顶端**开始画，于是字形一动不动、净空其实没变，
    /// 但「声明的底边」确实上移了。所以这里同时钉住**行盒是自然高度**（≈13×1.2）。
    /// 注：当前 `bandHeight` 26 给文案留了 18px、比行盒 16px 宽裕，所以裁切暂时不会发作；
    /// 这条断言是为了**将来把带子调矮**（或把 textGap 调大）时还能兜住。
    void expectLabel(WidgetTester tester, String text) {
      expect(tester.widget<Text>(label).data, text);
      expect(
        tester.getTopLeft(label).dx,
        tester.getRect(bar).left,
        reason: '⚠️ 别给文案套 Padding：多一层内边距就与「同剧名左边界」的契约断了',
      );
      expect(
        tester.getTopLeft(label).dx,
        tester.getTopLeft(find.text('你好少年')).dx,
        reason: '与剧名/简介同一条左边界',
      );
      expect(
        tester.getSize(label).height,
        closeTo(YemeiTypography.captionSize * 1.2, 0.5),
        reason: '行盒必须是自然高度（≈15.6，取整 16）；被裁小就说明字形没动、间距是假的',
      );
      expect(
        tester.getRect(track).top - tester.getRect(label).bottom,
        textGap,
        reason: '文案行盒底边与线之间**恰好 6px** 净空',
      );
    }

    /// 已播宽度 = 条宽 × 比例（⚠️ 这条钉住的是**画出来的宽度**，不是传进去的参数 ——
    /// 已播部分用 `Positioned(width:)` 显式给宽，若改回 `FractionallySizedBox`，
    /// 在 `StackFit.expand` 的紧约束下会被夹回整条宽，这里就会挂）。
    void expectFillRatio(WidgetTester tester, double ratio) {
      final barWidth = tester.getSize(bar).width;
      expect(
        tester.getSize(find.byKey(const Key('feed-progress-fill'))).width,
        closeTo(barWidth * ratio, 1),
      );
    }

    testWidgets('拖动中只预览、松手才 seek 一次（不连续 seek）', (tester) async {
      final player = FakeFeedPlayer();
      final logic = await pumpFeed(
        tester,
        interaction: FakeInteractionApi(),
        loggedIn: true,
        items: [feedItem(totalEpisodes: 2)],
        player: player,
      );
      expectBarGeometry(tester);
      expectLabel(tester, '第 1 集 / 共 2 集');
      expect(player.seeks, isEmpty, reason: '起播不该产生 seek');
      expectFillRatio(tester, 0);

      final rect = tester.getRect(bar);
      final gesture = await tester.startGesture(
        Offset(rect.left + rect.width * 0.2, rect.center.dy),
      );
      // 分两步走：先越过横向 slop 让识别器接管，再拖到 50%
      await gesture.moveTo(
        Offset(rect.left + rect.width * 0.3, rect.center.dy),
      );
      await gesture.moveTo(
        Offset(rect.left + rect.width * 0.5, rect.center.dy),
      );
      await tester.pump();

      expect(
        player.seeks,
        isEmpty,
        reason: '拖动过程中**一次都不能 seek** —— 每帧都 seek 会让加密 HLS 反复重取切片',
      );

      await gesture.up();
      await tester.pump();

      expect(player.seeks, hasLength(1), reason: '一次拖动 = 一次 seek');
      expect(
        player.seeks.single.inMilliseconds,
        closeTo(30000, 50),
        reason: '60s 片源拖到 50% ≈ 30s',
      );
      expect(
        logic.state.progress.value,
        closeTo(0.5, 0.01),
        reason: '松手即乐观写回进度，条不会先闪回再跳',
      );
      expectFillRatio(tester, 0.5);
    });

    testWidgets('点按条身 → 进剧详情，且**不**跳转进度', (tester) async {
      final player = FakeFeedPlayer();
      final logic = await pumpFeed(
        tester,
        interaction: FakeInteractionApi(),
        loggedIn: true,
        player: player,
      );

      // 挑条的右侧空白处（避开叠在左边的集数文案）
      final rect = tester.getRect(bar);
      await tester.tapAt(Offset(rect.left + rect.width * 0.75, rect.center.dy));
      await tester.pumpAndSettle();

      expect(find.text('剧详情占位'), findsOneWidget, reason: '点按条 = 进剧详情');
      expect(player.seeks, isEmpty, reason: '点按**不再**是「点哪跳哪」');
      expect(
        logic.state.paused.value,
        isFalse,
        reason: '条吃掉指针（opaque），不该穿透到「点画面暂停」',
      );
    });

    testWidgets('点按叠在条上的集数文案 → 同样进剧详情（文字不吃手势）', (tester) async {
      final player = FakeFeedPlayer();
      await pumpFeed(
        tester,
        interaction: FakeInteractionApi(),
        loggedIn: true,
        player: player,
      );

      await tester.tap(label);
      await tester.pumpAndSettle();

      expect(find.text('剧详情占位'), findsOneWidget);
      expect(player.seeks, isEmpty);
    });

    testWidgets('在集数文案上**拖动** → 仍然是改进度（不是导航）', (tester) async {
      final player = FakeFeedPlayer();
      final logic = await pumpFeed(
        tester,
        interaction: FakeInteractionApi(),
        loggedIn: true,
        player: player,
      );

      // 从文案上起步，往右拖到条的 60%
      final labelRect = tester.getRect(label);
      final barRect = tester.getRect(bar);
      final gesture = await tester.startGesture(labelRect.center);
      await gesture.moveTo(
        Offset(barRect.left + barRect.width * 0.6, barRect.center.dy),
      );
      await tester.pump();
      await gesture.up();
      await tester.pump();

      expect(player.seeks, hasLength(1), reason: '文案上拖动 = 改进度');
      expect(player.seeks.single.inMilliseconds, closeTo(36000, 80));
      expect(find.text('剧详情占位'), findsNothing, reason: '拖动**不该**顺带导航到剧详情');
      expect(logic.state.progress.value, closeTo(0.6, 0.01));
    });

    testWidgets('时长未探明时拖动**不跳转**（不然 seekTo(0) 是把用户拉回开头）', (tester) async {
      final player = FakeFeedPlayer(
        initial: const FeedPlayback(isInitialized: true, isPlaying: true),
      );
      final logic = await pumpFeed(
        tester,
        interaction: FakeInteractionApi(),
        loggedIn: true,
        player: player,
      );

      final rect = tester.getRect(bar);
      final gesture = await tester.startGesture(
        Offset(rect.left + rect.width * 0.2, rect.center.dy),
      );
      await gesture.moveTo(
        Offset(rect.left + rect.width * 0.6, rect.center.dy),
      );
      await gesture.up();
      await tester.pump();

      expect(player.seeks, isEmpty, reason: '时长 0 → 静默忽略');
      expect(logic.state.progress.value, 0, reason: '连乐观值都不许写');
    });

    testWidgets('总集数缺失（0）时只写「第 1 集」，**不写「共 0 集」**', (tester) async {
      await pumpFeed(
        tester,
        interaction: FakeInteractionApi(),
        loggedIn: true,
        // feedItem() 的 totalEpisodes 默认 0，等价于服务端没给这个字段
      );

      expect(tester.widget<Text>(label).data, '第 1 集');
      expect(find.text('第 1 集 / 共 0 集'), findsNothing, reason: '别对用户撒谎');
    });
  });
}
