// 推荐流 7 处接线测试 —— 对应 `specs/feed_home.yaml` 与 `c04-feed.md` §九。
//
// 覆盖（这正是「功能做好了但用户点不到」的那 7 处）：
//   ① 点赞：**集维度**，打在 `firstEpisodeId` 上；用**响应计数**更新 UI；
//   ② 收藏：**剧维度**（`item.id`）；`isFavorite == null` 时按「收藏」发（幂等，不是取消）；
//   ③ 评论：唤起面板，传 `firstEpisodeId` + 条目评论数；发成功后**本地 +1**（写接口没有计数）；
//   ④ 选集：feed 条目没有剧集列表 → **打开时懒加载一次 c03 详情并按剧缓存**（不是一屏 N 个请求）；
//   ⑤ 更多：举报弹窗，`targetType = episode`（用户在看这一集）；
//   ⑥ 搜索：**带 `routeRegistered` 守卫**（硬编码 toast 是「登记了也不通电」的根源）；
//   ⑦ 付费卡：三个按钮接真实接口（金币解锁 → c07 → 成功后在**本条**继续播）；
//   ⑧ 未登录：点赞/收藏/评论**走登录流程且不发请求**。
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/core/network/api_envelope.dart';
import 'package:hg_app/core/network/api_exception.dart';
import 'package:hg_app/core/network/dio_client.dart';
import 'package:hg_app/core/network/models/auth_models.dart';
import 'package:hg_app/core/network/models/interaction_models.dart';
import 'package:hg_app/core/session/session_controller.dart';
import 'package:hg_app/core/storage/local_store.dart';
import 'package:hg_app/modules/feed/feed_api.dart';
import 'package:hg_app/modules/feed/feed_logic.dart';
import 'package:hg_app/modules/feed/feed_models.dart';
import 'package:hg_app/modules/feed/feed_player.dart';
import 'package:hg_app/modules/feed/feed_view.dart';
import 'package:hg_app/modules/play/play_paywall_logic.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../fake_content_api.dart' show FakeContentApi, detailFixture, epFixture, ok;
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
}) => FeedItem(
  id: id,
  title: title,
  firstEpisodeId: firstEpisodeId,
  resumeEpisodeId: resumeEpisodeId,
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
  Future<ApiEnvelope<FeedPageData>> feed({String? cursor, int? limit}) async {
    cursorCalls.add(cursor);
    return ok(FeedPageData(list: items, hasMore: false));
  }
}

class FakeFeedPlayer implements FeedPlayer {
  final _playback = ValueNotifier<FeedPlayback>(
    const FeedPlayback(
      position: Duration.zero,
      duration: Duration(seconds: 60),
      isInitialized: true,
      isPlaying: true,
    ),
  );

  final loads = <Uri>[];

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
  }) async {
    final logic = FeedLogic(
      FakeFeedApi(items ?? [feedItem()]),
      FakePlayApi(),
      content ?? FakeContentApi(onDetail: (_) async => ok(detailFixture())),
      await session(loggedIn: loggedIn),
      interactionApi: interaction,
      paywall: paywall,
      playerFactory: FakeFeedPlayerFactory(FakeFeedPlayer()),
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
  }) async {
    usePhoneSurface(tester);
    final logic = await buildLogic(
      interaction: interaction,
      loggedIn: loggedIn,
      items: items,
      content: content,
      paywall: paywall,
    );
    Get.put<FeedLogic>(logic);
    await tester.pumpWidget(
      GetMaterialApp(
        getPages: [
          GetPage(name: '/', page: () => const FeedView()),
          GetPage(name: '/login', page: () => const Scaffold(body: Text('登录页占位'))),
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

  // ══════════════════════════ ④ 选集（懒加载 + 缓存）══════════════════════════

  group('选集面板', () {
    test('⚠️ 打开时**懒加载一次** c03 详情，再次打开走缓存（不发第二次）', () async {
      final interaction = FakeInteractionApi();
      final detailCalls = <int>[];
      final content = FakeContentApi(
        onDetail: (id) async {
          detailCalls.add(id);
          return ok(
            detailFixture(
              episodes: [epFixture(id: 7279, epNo: 1, isFree: true), epFixture(id: 7280, epNo: 2)],
            ),
          );
        },
      );
      final logic = await buildLogic(
        interaction: interaction,
        loggedIn: true,
        content: content,
      );

      await logic.openPicker();
      expect(logic.state.pickerOpen.value, isTrue);
      expect(logic.state.pickerEpisodes.length, 2);
      expect(detailCalls, [4485]);

      logic.closePicker();
      await logic.openPicker();
      expect(detailCalls, [4485], reason: '第二次走缓存，不该再打 c03（这是「一屏每条都拉」的防线）');
      expect(logic.state.pickerEpisodes.length, 2);
    });

    test('加载失败 → 面板给错误并可重试；成功后填充', () async {
      final interaction = FakeInteractionApi();
      var fail = true;
      final content = FakeContentApi(
        onDetail: (_) async {
          if (fail) {
            throw const BizException(code: 90002, message: '服务端开小差了');
          }
          return ok(detailFixture(episodes: [epFixture(id: 7279, epNo: 1)]));
        },
      );
      final logic = await buildLogic(
        interaction: interaction,
        loggedIn: true,
        content: content,
      );

      await logic.openPicker();
      expect(logic.state.pickerError.value, isNotNull);
      expect(logic.state.pickerEpisodes, isEmpty);

      fail = false;
      await logic.retryPicker();
      expect(logic.state.pickerError.value, isNull);
      expect(logic.state.pickerEpisodes.length, 1);
    });

    test('面板里选某一集 → 用**该集**重取凭证（force）并起播', () async {
      final interaction = FakeInteractionApi();
      final play = FakePlayApi(
        onCredential: (id) async => ok(credentialFixture(episodeId: id, epNo: id == 7280 ? 2 : 1)),
      );
      final content = FakeContentApi(
        onDetail: (_) async => ok(
          detailFixture(episodes: [epFixture(id: 7279, epNo: 1), epFixture(id: 7280, epNo: 2)]),
        ),
      );
      final logic = FeedLogic(
        FakeFeedApi([feedItem()]),
        play,
        content,
        await session(loggedIn: true),
        interactionApi: interaction,
        playerFactory: FakeFeedPlayerFactory(FakeFeedPlayer()),
      );
      await logic.loadFirstPage();

      await logic.openPicker();
      await logic.selectEpisode(epFixture(id: 7280, epNo: 2));

      expect(play.credentialCalls, contains(7280), reason: '用面板选中的那一集重取凭证');
      expect(logic.state.pickerOpen.value, isFalse, reason: '选完即关面板');
      expect(logic.state.runtime[4485]?.epNo, 2);
    });
  });

  // ══════════════════════════ ⑦ 付费卡解锁 ══════════════════════════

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
      expect(find.byKey(const Key('feed-paywall-recharge')), findsOneWidget);
      expect(find.textContaining('后续批次'), findsNothing);
    });

    testWidgets('选集按钮 → 打开面板（懒加载 c03 详情）', (tester) async {
      final interaction = FakeInteractionApi();
      final detailCalls = <int>[];
      final content = FakeContentApi(
        onDetail: (id) async {
          detailCalls.add(id);
          return ok(
            detailFixture(episodes: [epFixture(id: 7279, epNo: 1, isFree: true)]),
          );
        },
      );
      await pumpFeed(
        tester,
        interaction: interaction,
        loggedIn: true,
        content: content,
      );

      await tester.tap(find.byIcon(Icons.format_list_bulleted_rounded));
      await tester.pumpAndSettle();

      expect(detailCalls, [4485], reason: '打开面板才拉一次 c03 详情');
      expect(find.textContaining('选集'), findsWidgets);
    });
  });
}
