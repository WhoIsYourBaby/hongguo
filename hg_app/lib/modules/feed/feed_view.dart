import 'dart:async';

import 'package:flutter/material.dart';
import 'package:get/get.dart';

import '../../core/network/content_api.dart';
import '../../core/network/dio_client.dart';
import '../../core/network/models/play_models.dart';
import '../../core/network/play_api.dart';
import '../../core/network/models/interaction_models.dart';
import '../../core/router/app_route_observer.dart';
import '../../core/router/app_routes.dart';
import '../../core/session/session_controller.dart';
import '../../core/theme/yemei_colors.dart';
import '../../core/theme/yemei_radius.dart';
import '../../core/theme/yemei_spacing.dart';
import '../../core/theme/yemei_typography.dart';
import '../drama_detail/drama_detail_route.dart';
import '../interaction/comment_sheet_view.dart';
import '../interaction/report_dialog_view.dart';
import '../play/play_episode_picker_sheet.dart';
import '../play/play_format.dart';
import '../shell/shell_view.dart';
import 'feed_api.dart';
import 'feed_logic.dart';
import 'feed_models.dart';
import 'feed_player.dart';

/// 推荐流（沉浸式首页）—— 对应 `specs/feed_home.yaml`，视觉按
/// `design/od/feed_home.html`，数据接真实 c04（推荐流）+ c05（播放凭证）。
///
/// ## ⚠️ 它是 Tab 子视图，不是路由
/// `shell_view.dart` 用 `IndexedStack` 直接引用本类，**类名不能改**；
/// 也**不要**给推荐流登记路由（D2 已定：推荐/剧场/榜单/我的 是 4 个 Tab）。
///
/// ## 页面结构（从上到下）
/// 顶部搜索入口 → 纵向分页容器（一屏一剧：画面层 / 点击层 / 信息区 / 右侧互动栏 / 进度条）
/// → 末页「正在加载下一条…」或「没有更多了」→ 空态 / 错误态 / 网络横幅。
///
/// ## ⚠️ 四处与稿子/规格的取舍（已上报，未自行隐藏）
/// 1. **稿子的底部 Tab 栏不在本页**：稿子把 `.tabbar.is-overlay` 画进了页面，
///    但 App 里它是 shell 的 `bottomNavigationBar`（D2）。所以稿子里所有
///    `bottom: calc(var(--tabbar-h) + X)` 的偏移在本页都**减掉 64**
///    （body 底边已经是 Tab 栏上沿）。
/// 2. **没有任何无限循环动画**：稿子的 `.spinner`（`spin infinite`）与 `.hint-swipe`（`bob infinite`）
///    都做成静态版。理由与 `TheaterView` 的骨架屏相同 —— shell 的 `IndexedStack` 会保留未选中
///    Tab 的子树，无限动画会让既有的 `test/modules/splash_boot_test.dart` 在
///    `pumpAndSettle()` 上永不收敛。
/// 3. **点击画面的语义取「播放/暂停」**（稿子 `act="toggle"` + 规格 `video_stage.required_actions`
///    的「点击暂停/播放」）；规格 `interactions` 里那条「点击画面显示/隐藏控制层，不改变播放状态」
///    与稿子冲突 —— **已在交付报告里列明，未自行取舍**。
///    信息区与互动栏按稿子**常驻**（`info_panel.visibility` 允许「常驻」）。
/// 4. **视频按 `contain` 完整显示**（不裁切、不拉伸，比例不符时上下留黑边）：
///    稿子 `.media` 写的是 `object-fit:cover`（铺满 + 裁剪），但 9:16 片源在长屏手机上
///    cover 会左右各裁约 6%，贴边字幕/关键信息会被切掉。产品口径改为「完整显示优先」，
///    实现见 `feed_player.dart` 的 `surface()`（`BoxFit.contain`）。
///
/// ## 离开本页要暂停（本页不是路由，不会被 dispose）
/// `IndexedStack` 常驻 4 个 Tab，push 到别的页面 / 切到别的 Tab 时本页**都还活着** ——
/// 播放器默认会继续出声。所以这里挂了两个可见性来源（见 [FeedLogic.onPageHidden]）：
/// 1. **整页路由**：`AppRouteObserver` + `RouteAware`（`didPushNext` / `didPopNext`）。
///    ⚠️ 评论面板 / 举报弹窗这类**浮层不算**离开本页（`opaque == false` 已被过滤），点开评论不停播。
/// 2. **主壳 Tab**：只读 `ShellLogic.index`（同 `ProfileView` 的做法，不改 shell）。
///
/// 回来时**原位续播**；离开前就是用户手动暂停的，回来保持暂停（不偷偷出声）。
class FeedView extends StatefulWidget {
  const FeedView({super.key});

  @override
  State<FeedView> createState() => _FeedViewState();
}

class _FeedViewState extends State<FeedView>
    with WidgetsBindingObserver, RouteAware {
  late final FeedLogic _logic;
  final PageController _pageController = PageController();

  /// 推荐流是 shell 的**第 0 个 Tab**（`shell_view.dart` 的 `_tabs` 顺序即索引）。
  static const int _feedTabIndex = 0;

  /// 监听主壳 Tab 切换（`ShellLogic` 不在本页写域，只读）。
  Worker? _tabWorker;

  /// 本页所在路由是否被**整页**路由盖住（浮层不算，见 `AppRouteObserver`）。
  bool _routeCovered = false;

  /// 主壳是否切到了别的 Tab（本页在 `IndexedStack` 里仍然活着）。
  bool _tabHidden = false;

  /// 上面两者的合成结果：**变一次才通知一次** logic（避免两个来源各通知一遍）。
  bool _pageHidden = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _logic = _assembleLogic();
    _bindPageVisibility();
  }

  /// 把「本页是否可见」告诉 logic —— 两个来源：主壳 Tab 选中态 + 是否被整页路由盖住。
  ///
  /// 独立 pump（widget 测试 / 单独预览）时没有 shell → 视为可见（同 `ProfileView`）。
  void _bindPageVisibility() {
    final ShellLogic? shell = Get.isRegistered<ShellLogic>()
        ? Get.find<ShellLogic>()
        : null;
    if (shell != null) {
      _tabHidden = shell.index.value != _feedTabIndex;
      _tabWorker = ever<int>(shell.index, (index) => _onShellTabChanged(index));
    }
    _syncPageVisibility();
  }

  void _onShellTabChanged(int index) {
    final hidden = index != _feedTabIndex;
    if (hidden == _tabHidden) return;
    _tabHidden = hidden;
    _syncPageVisibility();
  }

  /// 两个来源合成后**只在结论变化时**通知 logic（logic 侧也幂等，双保险）。
  void _syncPageVisibility() {
    final hidden = _routeCovered || _tabHidden;
    if (hidden == _pageHidden) return;
    _pageHidden = hidden;
    unawaited(hidden ? _logic.onPageHidden() : _logic.onPageShown());
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    // 本页不是路由，但 `ModalRoute.of` 能拿到**承载它的那条路由**（shell）——
    // 订阅它就能收到「有整页路由盖上来 / 又弹回去」。多次调用幂等（Set 去重）。
    final ModalRoute<dynamic>? route = ModalRoute.of<dynamic>(context);
    if (route != null) appRouteObserver.subscribe(this, route);
  }

  // ── RouteAware：被整页路由盖住 / 又露出来（浮层不会走到这里）──────────────

  @override
  void didPush() {
    // 只在 `subscribe` 时回调一次：本页所在路由就在最上层，状态已在 initState 算好
    _routeCovered = false;
    _syncPageVisibility();
  }

  @override
  void didPushNext() {
    _routeCovered = true;
    _syncPageVisibility();
  }

  @override
  void didPopNext() {
    _routeCovered = false;
    _syncPageVisibility();
  }

  /// Tab 子视图没有路由 Binding 可挂（`shell_view` 不在本页写域）→ 在 view 内装配。
  ///
  /// ⚠️ 依赖可以缺失：既有的 `splash_boot_test.dart` 会构建 shell 的全部 4 个 Tab，
  /// 却只注入 `DioClient` / `SessionController` / `AccountApi` —— 那时 `PlayApi` 为 null，
  /// logic 直接进「内容服务未就绪」错误态、**不发任何真实请求**
  /// （否则会连带打挂那条既有测试，也会在 widget 测试里真连网）。
  FeedLogic _assembleLogic() {
    if (Get.isRegistered<FeedLogic>()) return Get.find<FeedLogic>();
    final FeedApi? api = Get.isRegistered<FeedApi>()
        ? Get.find<FeedApi>()
        : _feedApiFromDio();
    final PlayApi? play = Get.isRegistered<PlayApi>()
        ? Get.find<PlayApi>()
        : null;
    final ContentApi? content = Get.isRegistered<ContentApi>()
        ? Get.find<ContentApi>()
        : null;
    final SessionController? session = Get.isRegistered<SessionController>()
        ? Get.find<SessionController>()
        : null;
    final FeedPlayerFactory? factory = Get.isRegistered<FeedPlayerFactory>()
        ? Get.find<FeedPlayerFactory>()
        : null;
    return Get.put(
      FeedLogic(api, play, content, session, playerFactory: factory),
    );
  }

  /// 生产路径：本模块自带的薄客户端（`lib/core/**` 不是本页写域，见 `feed_api.dart`）。
  FeedApi? _feedApiFromDio() {
    if (!Get.isRegistered<DioClient>()) return null;
    return HttpFeedApi(Get.find<DioClient>().dio);
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    // 规格 `app_backgrounded`：切后台暂停播放与进度上报；回前台从原位置继续，**不自动跳下一条**。
    if (state == AppLifecycleState.resumed) {
      unawaited(_logic.onAppResumed());
      return;
    }
    if (state == AppLifecycleState.inactive ||
        state == AppLifecycleState.paused) {
      unawaited(_logic.onAppPaused());
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    appRouteObserver.unsubscribe(this);
    _tabWorker?.dispose();
    _pageController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: YemeiColors.ink,
      body: Obx(() {
        final state = _logic.state;

        // 首屏加载：封面/占位，**不白屏**（规格 `initial_loading`）
        if (state.loading.value && state.items.isEmpty) {
          return const _FeedLoading();
        }
        // 首屏错误：整页错误态（token 失效 → 给「重新登录」入口）
        if (state.error.value.isNotEmpty && state.items.isEmpty) {
          return _FeedError(
            message: state.error.value,
            needLogin: state.needLogin.value,
            onRetry: () => unawaited(_logic.loadFirstPage()),
            onLogin: _openLogin,
          );
        }
        // 空库：如实空态，**不造任何占位剧**（规格 `empty_feed`）
        if (state.isEmptyFeed) {
          return _FeedEmpty(onRetry: () => unawaited(_logic.loadFirstPage()));
        }

        final items = state.items.toList();
        final index = state.index.value.clamp(0, items.length - 1);
        final hasMore = state.hasMore.value;
        final banner = state.banner.value;
        final playing = state.playing.value;
        final buffering = state.buffering.value;
        final progress = state.progress.value;
        final badge = state.stageBadge.value;
        final showHint = state.showSwipeHint.value;
        final paywall = state.paywall.value;
        final player = _logic.player;

        // ⚠️ **逐条状态必须先在这里快照成纯值**（同 `TheaterView` 的做法）。
        //
        // 理由：GetX 的 `Obx` 只订阅**闭包内直接读到**的 Rx。而 `PageView.builder` 的
        // `itemBuilder` 是 **layout 阶段惰性构建**的，那时 Rx 的收集代理已失效 ——
        // 在 itemBuilder 里读 `state.runtime[...]` / `state.expanded` / `state.synopsis`
        // **不会建立订阅**。表现就是：状态变了但界面不刷新
        // （实测：点「展开简介」后 `state.expanded` 已变，按钮文案却纹丝不动）。
        // 快照之后，这些读都发生在 Obx 闭包内，订阅正常建立。
        final stages = <_FeedStageVm>[
          for (var i = 0; i < items.length; i++)
            _FeedStageVm(
              item: items[i],
              isCurrent: i == index,
              credential: state.runtime[items[i].id]?.credential,
              epNo: state.runtime[items[i].id]?.epNo,
              itemError: state.runtime[items[i].id]?.error,
              // 简介**优先用条目自带的字段**（服务端 §5.9.1，零额外请求）；
              // `state.synopsis` 只是 `firstEpisodeId` 缺失时那次 c03 兜底的顺带产物。
              synopsis: items[i].description ?? state.synopsis[items[i].id],
              tags: state.tags[items[i].id] ?? const <String>[],
              expanded: state.expanded.contains(items[i].id),
              // 计数/互动态：**写接口的响应值优先**，否则用条目初值（规格 :178-180）
              likeCount: state.likeCountOf(items[i]),
              isLiked: state.isLikedOf(items[i]),
              commentCount: state.commentCountOf(items[i]),
              favoriteCount: state.favoriteCountOf(items[i]),
              isFavorite: state.isFavoriteOf(items[i]),
              likeBusy: state.likeSubmitting.contains(items[i].id),
              favoriteBusy: state.favoriteSubmitting.contains(items[i].id),
            ),
        ];

        return Stack(
          children: [
            RefreshIndicator(
              // 规格 `refresh`：重新拉第一页（游标重置），**当前播放不中断**。
              // PageView 自己会叠 `PageScrollPhysics`，所以这里给 clamping + always-scrollable：
              // 既保住分页吸附，又让首条下拉产生 overscroll 从而触发刷新。
              onRefresh: _logic.refreshFirstPage,
              color: YemeiColors.accentHover,
              backgroundColor: YemeiColors.raised,
              child: PageView.builder(
                controller: _pageController,
                scrollDirection: Axis.vertical,
                physics: const AlwaysScrollableScrollPhysics(
                  parent: ClampingScrollPhysics(),
                ),
                onPageChanged: (next) => unawaited(_logic.onPageChanged(next)),
                // 末页固定占一位：还有更多 → 「正在加载下一条…」；到底 → 「没有更多了」
                itemCount: stages.length + 1,
                itemBuilder: (context, i) {
                  if (i >= stages.length) {
                    return hasMore
                        ? const _FeedLoadingMore()
                        : _FeedEnd(
                            onTheater: _openTheater,
                            onSearch: _openSearch,
                          );
                  }
                  final stage = stages[i];
                  final dramaId = stage.item.id;
                  return _FeedStage(
                    item: stage.item,
                    isCurrent: stage.isCurrent,
                    credential: stage.credential,
                    epNo: stage.epNo,
                    itemError: stage.itemError,
                    synopsis: stage.synopsis,
                    tags: stage.tags,
                    expanded: stage.expanded,
                    likeCount: stage.likeCount,
                    isLiked: stage.isLiked,
                    commentCount: stage.commentCount,
                    favoriteCount: stage.favoriteCount,
                    isFavorite: stage.isFavorite,
                    likeBusy: stage.likeBusy,
                    favoriteBusy: stage.favoriteBusy,
                    playing: playing && stage.isCurrent,
                    buffering: buffering && stage.isCurrent,
                    progress: stage.isCurrent ? progress : 0,
                    stageBadge: stage.isCurrent ? badge : '',
                    paywall: stage.isCurrent ? paywall : null,
                    showSwipeHint: i == 0 && showHint,
                    player: player,
                    onTogglePlay: () => unawaited(_logic.togglePlay()),
                    onRetryItem: () => unawaited(_logic.retryItem()),
                    onToggleDesc: () => _logic.toggleDesc(dramaId),
                    onDetail: () => _openDetail(dramaId),
                    onLike: () => _onLike(stage.item),
                    onFavorite: () => _onFavorite(stage.item),
                    onComment: () => _onComment(stage.item),
                    onPicker: () => unawaited(_logic.openPicker()),
                    onMore: () => _onMore(stage.item),
                    paywallBusy: state.unlocking.value,
                    onPaywallUnlock: () => unawaited(_logic.unlockCurrentEpisode()),
                    onPaywallVip: () => unawaited(
                      _openTradePage(AppRoutes.vipPlans, '开通会员页'),
                    ),
                    onPaywallRecharge: () => unawaited(
                      _openTradePage(AppRoutes.coinRecharge, '金币充值页'),
                    ),
                  );
                },
              ),
            ),
            SafeArea(
              bottom: false,
              child: Stack(
                children: [
                  Positioned(
                    right: YemeiSpacing.md,
                    top: YemeiSpacing.xs,
                    child: _SearchEntry(onTap: _openSearch),
                  ),
                  if (banner.isNotEmpty)
                    Positioned(
                      left: YemeiSpacing.compact,
                      right: YemeiSpacing.compact,
                      top: YemeiSpacing.xs,
                      child: _NetworkBanner(
                        message: banner,
                        onRetry: () => unawaited(_logic.retryBanner()),
                      ),
                    ),
                ],
              ),
            ),

            // ⑨ 选集面板（覆盖整页）
            //
            // ⚠️ feed 条目**只有 `firstEpisodeId`**，没有剧集列表 —— 所以面板打开时
            //    **按需拉一次 c03 详情并按剧缓存**（`FeedLogic._episodes`），
            //    平时（条目自带 firstEpisodeId）一次都不打；不是「一屏每条都拉」。
            //    面板自身有 `loading` 态，先弹出骨架再原地填充，不卡界面。
            if (state.pickerOpen.value)
              PlayEpisodePickerSheet(
                episodes: state.pickerEpisodes,
                currentEpisodeId:
                    state.runtime[state.pickerDramaId.value]?.episodeId,
                dramaTitle: state.current?.title ?? '',
                loading: state.pickerLoading.value,
                error: state.pickerError.value,
                freeEpisodeCount: state.pickerFreeEpisodeCount.value,
                episodePriceCoin: state.pickerEpisodePriceCoin.value,
                onSelect: (episode) => unawaited(_logic.selectEpisode(episode)),
                onClose: _logic.closePicker,
                onRetry: () => unawaited(_logic.retryPicker()),
              ),
          ],
        );
      }),
    );
  }

  // ══════════════════════════ 导航与提示 ══════════════════════════

  /// 未登录的互动 → **走登录流程**（规格 `:141`「点赞/收藏/评论/进度上报触发登录，
  /// 登录后回到原位并续做动作」）。
  ///
  /// 返回 `true` = 已登录，可以继续做动作。
  bool _requireLoginFor(String action) {
    final loggedIn = _logic.sessionOrNull?.isLoggedIn ?? false;
    if (loggedIn) return true;
    _toast('未登录：先登录再$action，登录后回到本条');
    _openLogin();
    return false;
  }

  /// 点赞（**集维度**，作用于本条的首个集）—— c06 已接线，用响应计数更新 UI。
  void _onLike(FeedItem item) {
    if (!_requireLoginFor('点赞')) return;
    if (_logic.firstEpisodeIdOf(item) == null) {
      _toast('本条暂无可点赞的剧集');
      return;
    }
    unawaited(_logic.toggleLike());
  }

  /// 收藏（**剧维度**）。
  void _onFavorite(FeedItem item) {
    if (!_requireLoginFor('收藏')) return;
    unawaited(_logic.toggleFavorite());
  }

  /// 评论面板（**集维度**，挂在首个集上；面板里显示的是该集的评论）。
  ///
  /// ⚠️ 评论写接口**只回 `{id,content,createdAt}`，没有计数** —— 所以发成功后
  /// 用 `onCommentPosted` 把「已知的计数」本地 +1（`CommentSheetLogic` 自己也这么做）。
  void _onComment(FeedItem item) {
    if (!_requireLoginFor('评论')) return;
    final episodeId = _logic.firstEpisodeIdOf(item);
    if (episodeId == null) {
      _toast('本条暂无可评论的剧集');
      return;
    }
    unawaited(
      showCommentSheet(
        episodeId: episodeId,
        commentCount: _logic.state.commentCountOf(item),
        onCommentPosted: () => _logic.onCommentPosted(item.id),
      ),
    );
  }

  /// 更多 → 举报本集（弹窗，不是路由）。
  void _onMore(FeedItem item) {
    if (!_requireLoginFor('举报')) return;
    final episodeId = _logic.firstEpisodeIdOf(item);
    if (episodeId == null) {
      _toast('本条暂无可举报的剧集');
      return;
    }
    unawaited(
      showReportDialog(
        targetType: ReportTargetType.episode,
        targetId: episodeId,
        redirectPath: AppRoutes.shell,
      ),
    );
  }

  void _openLogin() {
    if (Get.currentRoute == AppRoutes.login) return;
    unawaited(Get.toNamed<dynamic>(AppRoutes.login));
  }

  void _openDetail(int dramaId) {
    if (!routeRegistered(dramaDetailRoute)) {
      _toast('剧详情页尚未注册');
      return;
    }
    unawaited(Get.toNamed<dynamic>(dramaDetailPath(dramaId)));
  }

  /// 「去搜索」—— 与 `profile._openFavorites()` 同款：**带路由守卫**，
  /// 登记后自动生效（硬编码 toast 是「登记了也不通电」的根源）。
  void _openSearch() {
    if (!routeRegistered(AppRoutes.search)) {
      _toast('搜索页未登记');
      return;
    }
    unawaited(Get.toNamed<dynamic>(AppRoutes.search));
  }

  /// 跳交易页（开通会员 / 金币充值）：**带路由守卫**，返回后重取凭证 ——
  /// 若在那边成了会员，c05 闸门会直接放行并在本条继续播（与播放页同口径）。
  Future<void> _openTradePage(String route, String label) async {
    if (!routeRegistered(route)) {
      _toast('$label未登记');
      return;
    }
    await Get.toNamed<dynamic>(route, arguments: {'from': 'feed'});
    await _logic.continueCurrentEpisode();
  }

  /// 「去剧场」= 切到 shell 的剧场 Tab（推荐流不是路由，不能 `toNamed`）。
  void _openTheater() {
    if (Get.isRegistered<ShellLogic>()) {
      Get.find<ShellLogic>().switchTo(1);
      return;
    }
    _toast('剧场页尚未就绪');
  }

  void _toast(String message) {
    if (Get.context == null) return;
    Get.snackbar('提示', message);
  }
}

// ══════════════════════════ 单条：一屏一剧 ══════════════════════════

/// 一条剧在**本次 build 时的纯值快照**。
///
/// ⚠️ 存在理由见 `FeedView.build` 里的注释：`PageView.builder` 的 `itemBuilder`
/// 在 layout 阶段惰性执行，那里读 Rx **不会建立订阅**（点了按钮状态变、界面不动）。
/// 因此所有逐条状态都在 `Obx` 闭包内先读成纯值。
class _FeedStageVm {
  const _FeedStageVm({
    required this.item,
    required this.isCurrent,
    required this.credential,
    required this.epNo,
    required this.itemError,
    required this.synopsis,
    required this.tags,
    required this.expanded,
    required this.likeCount,
    required this.isLiked,
    required this.commentCount,
    required this.favoriteCount,
    required this.isFavorite,
    required this.likeBusy,
    required this.favoriteBusy,
  });

  final FeedItem item;
  final bool isCurrent;
  final EpisodeCredential? credential;
  final int? epNo;
  final String? itemError;
  final String? synopsis;
  final List<String> tags;
  final bool expanded;

  /// 互动栏的生效值（**服务端写接口的变更后值优先**，否则用条目初值）。
  final int likeCount;

  /// ⚠️ 三态：`null` = 未登录/未知 → 图标按未选中渲染，但**不当作 false**。
  final bool? isLiked;
  final int commentCount;
  final int favoriteCount;
  final bool? isFavorite;

  /// 请求在途（防连点：按钮置灰）。
  final bool likeBusy;
  final bool favoriteBusy;
}

/// 一屏一剧的舞台：画面层 + 点击层 + 徽标 + 信息区 + 互动栏 + 进度条。
class _FeedStage extends StatelessWidget {
  const _FeedStage({
    required this.item,
    required this.isCurrent,
    required this.credential,
    required this.epNo,
    required this.itemError,
    required this.synopsis,
    required this.tags,
    required this.expanded,
    required this.likeCount,
    required this.isLiked,
    required this.commentCount,
    required this.favoriteCount,
    required this.isFavorite,
    required this.likeBusy,
    required this.favoriteBusy,
    required this.playing,
    required this.buffering,
    required this.progress,
    required this.stageBadge,
    required this.paywall,
    required this.showSwipeHint,
    required this.player,
    required this.onTogglePlay,
    required this.onRetryItem,
    required this.onToggleDesc,
    required this.onDetail,
    required this.onLike,
    required this.onFavorite,
    required this.onComment,
    required this.onPicker,
    required this.onMore,
    required this.paywallBusy,
    required this.onPaywallUnlock,
    required this.onPaywallVip,
    required this.onPaywallRecharge,
  });

  final FeedItem item;
  final bool isCurrent;
  final EpisodeCredential? credential;
  final int? epNo;
  final String? itemError;

  /// c04 不带简介/标签，只能从 c03 详情补；补不到就是 null / 空。
  final String? synopsis;
  final List<String> tags;
  final bool expanded;
  final int likeCount;

  /// ⚠️ 三态：`null` = 未知（未登录）→ 按未选中渲染，**不得当 false**。
  final bool? isLiked;
  final int commentCount;
  final int favoriteCount;
  final bool? isFavorite;
  final bool likeBusy;
  final bool favoriteBusy;
  final bool playing;
  final bool buffering;
  final double progress;
  final String stageBadge;

  /// 当前集不可播时的付费墙凭证（`canPlay:false` + `paywall{}`）。
  /// ⚠️ 完整付费面板是 **B3**（`play_paywall_sheet` 规格）的交付物，本页只给一张
  /// **如实说明卡**（价格/余额都来自服务端），不放假按钮、也不假装能解锁。
  final EpisodeCredential? paywall;
  final bool showSwipeHint;
  final FeedPlayer? player;
  final VoidCallback onTogglePlay;
  final VoidCallback onRetryItem;
  final VoidCallback onToggleDesc;
  final VoidCallback onDetail;
  final VoidCallback onLike;
  final VoidCallback onFavorite;
  final VoidCallback onComment;
  final VoidCallback onPicker;
  final VoidCallback onMore;

  /// 解锁请求在途（付费卡上的按钮置灰）。
  final bool paywallBusy;
  final VoidCallback onPaywallUnlock;
  final VoidCallback onPaywallVip;
  final VoidCallback onPaywallRecharge;

  bool get _hasVideoTicket =>
      credential != null &&
      credential!.canPlay &&
      (credential!.playUrl?.isNotEmpty ?? false);

  @override
  Widget build(BuildContext context) {
    final player = this.player;
    final showVideo = isCurrent && _hasVideoTicket && player != null;

    return Stack(
      fit: StackFit.expand,
      children: [
        // ① 画面层：可播时是视频（未就绪前用封面占位），否则只出海报
        if (showVideo)
          ValueListenableBuilder<FeedPlayback>(
            valueListenable: player.playback,
            builder: (context, value, _) => value.isInitialized
                ? SizedBox.expand(child: player.surface())
                : _PosterStage(item: item, showPlayButton: !playing),
          )
        else
          _PosterStage(item: item, showPlayButton: !playing),

        // ② 点击层：播放 / 暂停
        Positioned.fill(
          child: GestureDetector(
            key: const Key('feed-stage-toggle'),
            behavior: HitTestBehavior.opaque,
            onTap: onTogglePlay,
          ),
        ),

        // ③ 上下渐隐（压住画面，保证文字可读）
        const Positioned.fill(child: _StageScrim()),

        // ④ 居中徽标：该条错误 / 付费墙 / 缓冲 / 暂停 / 已看完
        if (isCurrent && itemError != null)
          Center(
            child: _ItemErrorCard(message: itemError!, onRetry: onRetryItem),
          )
        else if (isCurrent && paywall != null)
          Center(
            child: _PaywallNotice(
              credential: paywall!,
              busy: paywallBusy,
              onUnlock: onPaywallUnlock,
              onVip: onPaywallVip,
              onRecharge: onPaywallRecharge,
            ),
          )
        // ⚠️ 纯展示的徽标/提示必须 `IgnorePointer`：它们正压在画面中心，
        //    `RenderParagraph.hitTestSelf` 为 true（文字会吃掉点击），
        //    不忽略指针就会出现「点画面没反应」——尤其是播完后那句
        //    「已看完，上滑可换下一部」，正好挡住"点画面重播"。
        //    错误卡与付费卡**不包**：里面有「重试该条 / 金币解锁」按钮。
        else if (isCurrent && buffering)
          const IgnorePointer(
            child: Center(child: _StageBadge(label: '缓冲中…', spinner: true)),
          )
        else if (isCurrent && stageBadge.isNotEmpty)
          IgnorePointer(child: Center(child: _StageBadge(label: stageBadge))),

        // ⑤ 上滑提示（仅首条、未被消耗）—— 同样是纯提示，不吃点击
        if (showSwipeHint)
          const Positioned(
            left: 0,
            right: 0,
            bottom: YemeiSpacing.cozy,
            child: IgnorePointer(child: _SwipeHint()),
          ),

        // ⑥ 信息区（稿子 `bottom: tabbar(64)+36` → body 内 36，收敛到刻度 32）
        Positioned(
          left: 0,
          right: 0,
          bottom: YemeiSpacing.xl,
          child: _FeedInfo(
            item: item,
            credential: credential,
            epNo: epNo,
            synopsis: synopsis,
            tags: tags,
            expanded: expanded,
            onToggleDesc: onToggleDesc,
            onDetail: onDetail,
          ),
        ),

        // ⑦ 右侧互动栏（稿子 `bottom: tabbar(64)+42` → body 内 42，收敛到刻度 32）
        Positioned(
          right: YemeiSpacing.xs,
          bottom: YemeiSpacing.xl,
          child: _FeedRail(
            likeCount: likeCount,
            isLiked: isLiked,
            commentCount: commentCount,
            isFavorite: isFavorite,
            likeBusy: likeBusy,
            favoriteBusy: favoriteBusy,
            onLike: onLike,
            onFavorite: onFavorite,
            onComment: onComment,
            onPicker: onPicker,
            onMore: onMore,
          ),
        ),

        // ⑧ 进度条：贴着 body 底边（稿子 `bottom: var(--tabbar-h)` → body 内 0）
        Positioned(
          left: 0,
          right: 0,
          bottom: 0,
          child: _FeedProgressBar(progress: isCurrent ? progress : 0),
        ),
      ],
    );
  }
}

/// 海报占位（未起播 / 不可播 / 视频未就绪时的画面层）。
class _PosterStage extends StatelessWidget {
  const _PosterStage({required this.item, required this.showPlayButton});

  final FeedItem item;
  final bool showPlayButton;

  @override
  Widget build(BuildContext context) {
    final cover = item.cover;
    return Container(
      color: YemeiColors.ink,
      child: Stack(
        fit: StackFit.expand,
        children: [
          // 稿子 `.poster-stage::before` 的径向主色光晕
          DecoratedBox(
            decoration: BoxDecoration(
              gradient: RadialGradient(
                center: const Alignment(0, -0.24),
                radius: 0.66,
                colors: [
                  YemeiColors.accent.withValues(alpha: 0.34),
                  Colors.transparent,
                ],
              ),
            ),
          ),
          Center(
            child: cover == null || cover.isEmpty
                ? const SizedBox.shrink()
                : ConstrainedBox(
                    constraints: const BoxConstraints(
                      maxWidth: 280,
                      maxHeight: 460,
                    ),
                    child: ClipRRect(
                      borderRadius: YemeiRadius.all(YemeiRadius.medium),
                      child: Image.network(
                        cover,
                        fit: BoxFit.contain,
                        // 封面加载失败不阻塞页面：留一块暗面，**不弹错**
                        // （规格 `item_error` 只针对播放失败）
                        errorBuilder: (_, _, _) =>
                            const SizedBox(width: 200, height: 300),
                      ),
                    ),
                  ),
          ),
          if (showPlayButton)
            Center(
              child: Padding(
                padding: const EdgeInsets.only(bottom: YemeiSpacing.xxl),
                // 纯视觉提示：整块舞台（② 的点击层）就是「播放/暂停」热区，
                // 这里再挂一个 GestureDetector 也收不到点击（被点击层盖住）。
                child: const _PosterPlayButton(),
              ),
            ),
        ],
      ),
    );
  }
}

/// 海报上的圆形播放按钮（稿子 `.poster-play`，62px / 银边）。
class _PosterPlayButton extends StatelessWidget {
  const _PosterPlayButton();

  @override
  Widget build(BuildContext context) {
    return Container(
      width: YemeiSpacing.huge,
      height: YemeiSpacing.huge,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        border: Border.all(color: YemeiColors.silver),
        color: YemeiColors.ink.withValues(alpha: 0.58),
      ),
      child: const Icon(
        Icons.play_arrow_rounded,
        color: YemeiColors.text,
        size: YemeiSpacing.xl,
      ),
    );
  }
}

/// 上下渐隐（`.media-scrim-top` / `.media-scrim-bottom`）。
class _StageScrim extends StatelessWidget {
  const _StageScrim();

  @override
  Widget build(BuildContext context) {
    return IgnorePointer(
      child: Column(
        children: [
          Expanded(
            flex: 32,
            child: DecoratedBox(
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  begin: Alignment.topCenter,
                  end: Alignment.bottomCenter,
                  colors: [
                    YemeiColors.ink.withValues(alpha: 0.78),
                    Colors.transparent,
                  ],
                ),
              ),
            ),
          ),
          const Spacer(flex: 10),
          Expanded(
            flex: 58,
            child: DecoratedBox(
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  begin: Alignment.bottomCenter,
                  end: Alignment.topCenter,
                  colors: [
                    YemeiColors.ink,
                    YemeiColors.ink.withValues(alpha: 0.72),
                    Colors.transparent,
                  ],
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// 付费墙卡（feed 的 `paywall_overlay`）。
///
/// 价格/余额一律来自服务端（`paywall.priceCoin` / `paywall.coinBalance`），
/// 三个动作用**真实接口**：
/// - **金币解锁** → `FeedLogic.unlockCurrentEpisode()`（走与播放页同一套
///   `PlayPaywallLogic` → c07），成功后**在本条继续播放**（`continueCurrentEpisode`）；
/// - **开通会员** → `/vip`；**去充值** → `/coins/recharge`（都带路由守卫，
///   返回后重取凭证 —— 成了会员 c05 闸门会直接放行）。
class _PaywallNotice extends StatelessWidget {
  const _PaywallNotice({
    required this.credential,
    required this.busy,
    required this.onUnlock,
    required this.onVip,
    required this.onRecharge,
  });

  final EpisodeCredential credential;
  final bool busy;
  final VoidCallback onUnlock;
  final VoidCallback onVip;
  final VoidCallback onRecharge;

  @override
  Widget build(BuildContext context) {
    final paywall = credential.paywall;
    return Container(
      key: const Key('feed-paywall-notice'),
      margin: const EdgeInsets.symmetric(horizontal: YemeiSpacing.xxl),
      padding: const EdgeInsets.all(YemeiSpacing.lg),
      decoration: BoxDecoration(
        color: YemeiColors.scrim,
        borderRadius: YemeiRadius.all(YemeiRadius.large),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          const Text(
            '本集需解锁',
            style: TextStyle(
              color: YemeiColors.text,
              fontSize: 17,
              fontWeight: FontWeight.w600,
            ),
          ),
          if (paywall != null) ...[
            const SizedBox(height: YemeiSpacing.xs),
            Text(
              paywall.vipPlan == null
                  ? '单集 ${paywall.priceCoin} 金币 · 当前余额 ${paywall.coinBalance} 金币'
                  : '单集 ${paywall.priceCoin} 金币 · 当前余额 ${paywall.coinBalance} 金币 · '
                        '会员 ${(paywall.vipPlan!.priceCents / 100).toStringAsFixed(2)} 元/${paywall.vipPlan!.days} 天',
              textAlign: TextAlign.center,
              style: const TextStyle(
                color: YemeiColors.silver,
                fontSize: YemeiTypography.captionSize,
                height: 1.5,
              ),
            ),
          ],
          const SizedBox(height: YemeiSpacing.compact),
          const Text(
            '解锁后会在本条继续播放，不会跳走。',
            textAlign: TextAlign.center,
            style: TextStyle(
              color: YemeiColors.muted,
              fontSize: YemeiTypography.labelSize,
              height: 1.5,
            ),
          ),
          const SizedBox(height: YemeiSpacing.md),
          Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              if (paywall?.vipPlan != null)
                _PaywallAction(
                  buttonKey: const Key('feed-paywall-vip'),
                  label: '开通会员',
                  onTap: busy ? null : onVip,
                ),
              if (paywall != null) ...[
                const SizedBox(width: YemeiSpacing.xs),
                _PaywallAction(
                  buttonKey: const Key('feed-paywall-unlock'),
                  label: busy ? '解锁中…' : '${paywall.priceCoin} 金币解锁',
                  primary: true,
                  onTap: busy ? null : onUnlock,
                ),
              ],
              const SizedBox(width: YemeiSpacing.xs),
              _PaywallAction(
                buttonKey: const Key('feed-paywall-recharge'),
                label: '去充值',
                onTap: busy ? null : onRecharge,
              ),
            ],
          ),
        ],
      ),
    );
  }
}

/// 付费卡上的小按钮。
class _PaywallAction extends StatelessWidget {
  const _PaywallAction({
    required this.buttonKey,
    required this.label,
    required this.onTap,
    this.primary = false,
  });

  final Key buttonKey;
  final String label;
  final VoidCallback? onTap;
  final bool primary;

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      key: buttonKey,
      onTap: onTap,
      behavior: HitTestBehavior.opaque,
      child: Container(
        padding: const EdgeInsets.symmetric(
          horizontal: YemeiSpacing.compact,
          vertical: YemeiSpacing.xs,
        ),
        decoration: BoxDecoration(
          color: primary ? YemeiColors.accent : YemeiColors.quiet,
          borderRadius: BorderRadius.circular(YemeiRadius.control),
          border: Border.all(
            color: onTap == null ? YemeiColors.line : Colors.transparent,
          ),
        ),
        child: Text(
          label,
          style: TextStyle(
            color: onTap == null ? YemeiColors.muted : YemeiColors.text,
            fontSize: YemeiTypography.labelSize,
          ),
        ),
      ),
    );
  }
}

/// 居中胶囊徽标（`.stage-badge`）。
class _StageBadge extends StatelessWidget {
  const _StageBadge({required this.label, this.spinner = false});

  final String label;
  final bool spinner;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(
        horizontal: YemeiSpacing.md,
        vertical: YemeiSpacing.roomy,
      ),
      decoration: BoxDecoration(
        color: YemeiColors.scrim,
        borderRadius: YemeiRadius.circle,
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (spinner) ...[
            const _StaticSpinner(size: YemeiSpacing.lg),
            const SizedBox(width: YemeiSpacing.roomy),
          ],
          Text(
            label,
            style: const TextStyle(
              color: YemeiColors.text,
              fontSize: YemeiTypography.captionSize,
              height: 1,
            ),
          ),
        ],
      ),
    );
  }
}

/// 单条加载失败卡片（规格 `item_error`：可重试、可上滑跳过；`20802` 用「视频处理中」文案）。
class _ItemErrorCard extends StatelessWidget {
  const _ItemErrorCard({required this.message, required this.onRetry});

  final String message;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return Container(
      key: const Key('feed-item-error'),
      margin: const EdgeInsets.symmetric(horizontal: YemeiSpacing.xxl),
      padding: const EdgeInsets.all(YemeiSpacing.lg),
      decoration: BoxDecoration(
        color: YemeiColors.scrim,
        borderRadius: YemeiRadius.all(YemeiRadius.large),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(
            message,
            textAlign: TextAlign.center,
            style: const TextStyle(
              color: YemeiColors.silver,
              fontSize: YemeiTypography.captionSize,
              height: 1.5,
            ),
          ),
          const SizedBox(height: YemeiSpacing.compact),
          OutlinedButton(
            onPressed: onRetry,
            style: OutlinedButton.styleFrom(
              foregroundColor: YemeiColors.text,
              side: const BorderSide(color: YemeiColors.line),
              minimumSize: const Size(0, 36),
              padding: const EdgeInsets.symmetric(horizontal: YemeiSpacing.md),
              shape: RoundedRectangleBorder(borderRadius: YemeiRadius.card),
            ),
            child: const Text('重试该条'),
          ),
          const SizedBox(height: YemeiSpacing.snug),
          const Text(
            '也可以上滑跳过',
            style: TextStyle(
              color: YemeiColors.muted,
              fontSize: YemeiTypography.labelSize,
            ),
          ),
        ],
      ),
    );
  }
}

/// 信息区（`.feed-info`）：眉标 / 标题 / 简介 / 标签 / 免费集数提示 / 两个动作。
class _FeedInfo extends StatelessWidget {
  const _FeedInfo({
    required this.item,
    required this.credential,
    required this.epNo,
    required this.synopsis,
    required this.tags,
    required this.expanded,
    required this.onToggleDesc,
    required this.onDetail,
  });

  final FeedItem item;
  final EpisodeCredential? credential;
  final int? epNo;
  final String? synopsis;
  final List<String> tags;
  final bool expanded;
  final VoidCallback onToggleDesc;
  final VoidCallback onDetail;

  /// 「第 N 集 / 共 M 集」：集号优先取当前凭证（剧内连播后它会变），否则按第 1 集。
  String get _episodeLabel {
    final ep = epNo ?? credential?.epNo ?? 1;
    final total = item.totalEpisodes;
    return total > 0 ? '第 $ep 集 / 共 $total 集' : '第 $ep 集';
  }

  /// 信息区那行小字。⚠️ **推荐流不消费观看记录**（产品口径，2026-10）：续播只能由
  /// 剧详情「继续观看」/ 观看历史显式触发，所以这里**不再显示「上次看到第 N 集，从 X% 继续」**
  /// —— 推荐流一律从第 1 集 0 秒起播，提示改为按契约给的免费集数（真数据，不编造）。
  String get _freeEpisodesLabel => '前 ${item.freeEpisodeCount} 集免费';

  @override
  Widget build(BuildContext context) {
    final summary = item.categoryName;
    final desc = synopsis;
    final hasDesc = desc != null && desc.isNotEmpty;
    return Padding(
      // 稿子 `padding: 0 84px 0 18px`（右侧给互动栏让位）→ 收敛到 64 / 16
      padding: const EdgeInsets.only(
        left: YemeiSpacing.md,
        right: YemeiSpacing.huge,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          // ⚠️ 信息区**纯展示的文字全部 IgnorePointer**：`RenderParagraph.hitTestSelf`
          //    为 true，文字会吃掉点击 —— 而画面点击层（② 的 `feed-stage-toggle`）在 Stack 里
          //    位于信息区**下面**，不忽略指针就会出现「点标题/简介那一带想暂停，点了没反应」
          //    （只有屏幕正中恰好没文字的地方才有效）。两个文字按钮保持可点，故只包文字部分。
          IgnorePointer(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  '夜魅独播 · $_episodeLabel',
                  style: YemeiTypography.monoOf(
                    fontSize: YemeiTypography.labelSize,
                    color: YemeiColors.silver,
                    letterSpacing: 1,
                  ),
                ),
                const SizedBox(height: YemeiSpacing.xs),
                Text(
                  item.title,
                  maxLines: 3,
                  overflow: TextOverflow.ellipsis,
                  // 稿子 24px → 收敛到排版刻度的 22（sectionTitleSize）
                  style: const TextStyle(
                    color: YemeiColors.text,
                    fontSize: YemeiTypography.sectionTitleSize,
                    height: 1.22,
                    fontWeight: FontWeight.w600,
                  ),
                ),
                // 简介来自 c03 详情（c04 不带）；**拿不到就整块不显示**，不编造文案
                if (hasDesc) ...[
                  const SizedBox(height: YemeiSpacing.xs),
                  Text(
                    desc,
                    key: const Key('feed-synopsis'),
                    maxLines: expanded ? null : 2,
                    overflow: expanded ? null : TextOverflow.ellipsis,
                    style: const TextStyle(
                      color: YemeiColors.silver,
                      fontSize: YemeiTypography.captionSize,
                      height: 1.62,
                    ),
                  ),
                ],
                const SizedBox(height: YemeiSpacing.xs),
                Wrap(
                  spacing: YemeiSpacing.xs,
                  runSpacing: YemeiSpacing.xs,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    if (summary != null && summary.isNotEmpty)
                      _Tag(label: summary),
                    for (final tag in tags) _Tag(label: tag),
                    _StatusPill(
                      label: item.isFinished ? '已完结' : '连载中',
                      muted: item.isFinished,
                    ),
                  ],
                ),
                const SizedBox(height: YemeiSpacing.xs),
                Text(
                  _freeEpisodesLabel,
                  style: const TextStyle(
                    color: YemeiColors.muted,
                    fontSize: YemeiTypography.captionSize,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: YemeiSpacing.snug),
          Row(
            children: [
              // 没有简介就不放「展开简介」—— 点了没反应的按钮比缺一个按钮更糟
              if (hasDesc) ...[
                _GhostButton(
                  label: expanded ? '收起简介' : '展开简介',
                  onTap: onToggleDesc,
                ),
                const SizedBox(width: YemeiSpacing.snug),
              ],
              _GhostButton(label: '剧集详情', onTap: onDetail),
            ],
          ),
        ],
      ),
    );
  }
}

/// 标签胶囊（`.tag`）。
class _Tag extends StatelessWidget {
  const _Tag({required this.label});

  final String label;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(
        horizontal: YemeiSpacing.roomy,
        vertical: 3,
      ),
      decoration: BoxDecoration(
        border: Border.all(color: YemeiColors.line),
        borderRadius: YemeiRadius.all(YemeiRadius.pill),
      ),
      child: Text(
        label,
        style: const TextStyle(
          color: YemeiColors.silver,
          fontSize: YemeiTypography.labelSize,
        ),
      ),
    );
  }
}

/// 连载状态小徽标（`.pill`）。
class _StatusPill extends StatelessWidget {
  const _StatusPill({required this.label, this.muted = false});

  final String label;
  final bool muted;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(
        horizontal: YemeiSpacing.xs,
        vertical: YemeiSpacing.hair,
      ),
      decoration: BoxDecoration(
        color: YemeiColors.quiet,
        borderRadius: YemeiRadius.all(YemeiRadius.badge),
      ),
      child: Text(
        label,
        style: TextStyle(
          color: muted ? YemeiColors.muted : YemeiColors.silver,
          fontSize: YemeiTypography.labelSize,
          height: 1.5,
        ),
      ),
    );
  }
}

/// 文字按钮（`.btn-ghost`）。
class _GhostButton extends StatelessWidget {
  const _GhostButton({required this.label, required this.onTap});

  final String label;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      child: Container(
        alignment: Alignment.center,
        constraints: const BoxConstraints(minHeight: 36),
        padding: const EdgeInsets.symmetric(horizontal: YemeiSpacing.roomy),
        child: Text(
          label,
          style: const TextStyle(
            color: YemeiColors.silver,
            fontSize: YemeiTypography.captionSize,
          ),
        ),
      ),
    );
  }
}

/// 右侧互动栏（`.rail`）：点赞 / 收藏 / 评论 / 选集 / 更多。
///
/// 计数来自 c04 条目（§九 的 `likeCount` / `commentCount`），写接口返回后再用服务端值覆盖；
/// **收藏按稿子只给文字、不显示计数**（剧维度）；拿不到计数的场景**不写死 0、也不造假**
/// （与后端「池空就返回空列表」同一条原则）。
class _FeedRail extends StatelessWidget {
  const _FeedRail({
    required this.likeCount,
    required this.isLiked,
    required this.commentCount,
    required this.isFavorite,
    required this.likeBusy,
    required this.favoriteBusy,
    required this.onLike,
    required this.onFavorite,
    required this.onComment,
    required this.onPicker,
    required this.onMore,
  });

  /// 点赞数（**首个集**的）—— 已显示的 0 是「已知的 0」。
  final int likeCount;

  /// ⚠️ 三态：`null` = 未知（未登录）→ 未选中态，**不得渲染成「未点赞」的确定态**。
  final bool? isLiked;
  final int commentCount;
  final bool? isFavorite;
  final bool likeBusy;
  final bool favoriteBusy;
  final VoidCallback onLike;
  final VoidCallback onFavorite;
  final VoidCallback onComment;
  final VoidCallback onPicker;
  final VoidCallback onMore;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      // 稿子 `min-width:54` → 收敛到 8 的倍数 56
      width: YemeiSpacing.xxl + YemeiSpacing.xs,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          // 点赞（**集维度**，作用于首个集）：稿子 `.rail-btn` 上用**计数**当文案，
          // `aria-pressed=true` 时图标实心 + 强调色。
          _RailButton(
            icon: isLiked == true ? Icons.favorite : Icons.favorite_border_rounded,
            label: formatCount(likeCount),
            selected: isLiked == true,
            busy: likeBusy,
            onTap: onLike,
          ),
          const SizedBox(height: YemeiSpacing.compact),
          // 收藏（**剧维度**）：稿子是文字「收藏」+ 选中态（不显示计数）。
          _RailButton(
            icon: isFavorite == true
                ? Icons.bookmark
                : Icons.bookmark_border_rounded,
            label: '收藏',
            selected: isFavorite == true,
            busy: favoriteBusy,
            onTap: onFavorite,
          ),
          const SizedBox(height: YemeiSpacing.compact),
          // 评论（**首个集**的计数）
          _RailButton(
            icon: Icons.mode_comment_outlined,
            label: formatCount(commentCount),
            onTap: onComment,
          ),
          const SizedBox(height: YemeiSpacing.compact),
          _RailButton(
            icon: Icons.format_list_bulleted_rounded,
            label: '选集',
            onTap: onPicker,
          ),
          const SizedBox(height: YemeiSpacing.compact),
          _RailButton(
            icon: Icons.more_vert_rounded,
            label: '更多',
            onTap: onMore,
          ),
        ],
      ),
    );
  }
}

class _RailButton extends StatelessWidget {
  const _RailButton({
    required this.icon,
    required this.label,
    required this.onTap,
    this.selected = false,
    this.busy = false,
  });

  final IconData icon;
  final String label;
  final VoidCallback onTap;

  /// 选中态（已点赞 / 已收藏）→ 图标实心 + 强调色（稿子 `aria-pressed="true"`）。
  final bool selected;

  /// 请求在途：压暗并忽略点击（防连点）。
  final bool busy;

  @override
  Widget build(BuildContext context) {
    final color = selected ? YemeiColors.accentHover : YemeiColors.text;
    return GestureDetector(
      onTap: busy ? null : onTap,
      behavior: HitTestBehavior.opaque,
      child: SizedBox(
        width: YemeiSpacing.xxl + YemeiSpacing.xs,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(
              icon,
              size: YemeiSpacing.lg,
              color: busy ? YemeiColors.muted : color,
            ),
            const SizedBox(height: YemeiSpacing.tight),
            Text(
              label,
              style: TextStyle(
                color: busy ? YemeiColors.muted : color,
                fontSize: YemeiTypography.labelSize,
                fontFeatures: YemeiTypography.monoFeatures,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// 底部播放进度条（`.watch .progress`，3px）。
class _FeedProgressBar extends StatelessWidget {
  const _FeedProgressBar({required this.progress});

  final double progress;

  @override
  Widget build(BuildContext context) {
    return Container(
      key: const Key('feed-progress'),
      height: 3,
      color: YemeiColors.silver.withValues(alpha: 0.24),
      alignment: Alignment.centerLeft,
      child: FractionallySizedBox(
        widthFactor: progress.clamp(0.0, 1.0),
        child: Container(color: YemeiColors.accentHover),
      ),
    );
  }
}

/// 上滑提示（稿子 `.hint-swipe`；**去掉 `bob` 无限动画**，理由见 `FeedView` 类注释）。
class _SwipeHint extends StatelessWidget {
  const _SwipeHint();

  @override
  Widget build(BuildContext context) {
    return const Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Icon(
          Icons.keyboard_arrow_up_rounded,
          color: YemeiColors.silver,
          size: YemeiSpacing.lg,
        ),
        SizedBox(height: YemeiSpacing.tight),
        Text(
          '上滑换剧',
          style: TextStyle(
            color: YemeiColors.silver,
            fontSize: YemeiTypography.labelSize,
            letterSpacing: 0.9,
          ),
        ),
      ],
    );
  }
}

// ══════════════════════════ 页级状态 ══════════════════════════

/// 首屏占位：**不白屏**，也不做无限旋转动画（见 `FeedView` 类注释第 2 条）。
class _FeedLoading extends StatelessWidget {
  const _FeedLoading();

  @override
  Widget build(BuildContext context) {
    return const ColoredBox(
      color: YemeiColors.ink,
      child: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            _StaticSpinner(size: YemeiSpacing.lg),
            SizedBox(height: YemeiSpacing.compact),
            Text(
              '正在加载推荐…',
              style: TextStyle(
                color: YemeiColors.muted,
                fontSize: YemeiTypography.captionSize,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// 末页占位：服务端说还有更多（`hasMore:true`）时的「正在加载下一条…」。
class _FeedLoadingMore extends StatelessWidget {
  const _FeedLoadingMore();

  @override
  Widget build(BuildContext context) {
    return const ColoredBox(
      color: YemeiColors.ink,
      child: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            _StaticSpinner(),
            SizedBox(height: YemeiSpacing.compact),
            Text(
              '正在加载下一条…',
              style: TextStyle(
                color: YemeiColors.muted,
                fontSize: YemeiTypography.captionSize,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// 内容到底（规格 `no_more`：如实展示，**不循环推荐、不再请求下一页**）。
class _FeedEnd extends StatelessWidget {
  const _FeedEnd({required this.onTheater, required this.onSearch});

  final VoidCallback onTheater;
  final VoidCallback onSearch;

  @override
  Widget build(BuildContext context) {
    return ColoredBox(
      key: const Key('feed-end-state'),
      color: YemeiColors.ink,
      child: Center(
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: YemeiSpacing.xl),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Icon(
                Icons.bar_chart_rounded,
                color: YemeiColors.muted,
                size: YemeiSpacing.xl,
              ),
              const SizedBox(height: YemeiSpacing.compact),
              const Text(
                '没有更多了',
                style: TextStyle(
                  color: YemeiColors.text,
                  fontSize: 17,
                  fontWeight: FontWeight.w600,
                ),
              ),
              const SizedBox(height: YemeiSpacing.compact),
              const Text(
                '今天先看到这里，去剧场或搜索发现更多短剧。',
                textAlign: TextAlign.center,
                style: TextStyle(
                  color: YemeiColors.muted,
                  fontSize: YemeiTypography.captionSize,
                  height: 1.65,
                ),
              ),
              const SizedBox(height: YemeiSpacing.md),
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  _OutlineButton(label: '去剧场', onTap: onTheater),
                  const SizedBox(width: YemeiSpacing.roomy),
                  _OutlineButton(label: '去搜索', onTap: onSearch, ghost: true),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// 内容库为空（规格 `empty_feed`：说明 + 重试；**不展示任何占位剧或假数据**）。
class _FeedEmpty extends StatelessWidget {
  const _FeedEmpty({required this.onRetry});

  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return ColoredBox(
      key: const Key('feed-empty-state'),
      color: YemeiColors.ink,
      child: Center(
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: YemeiSpacing.xl),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Icon(
                Icons.bar_chart_rounded,
                color: YemeiColors.muted,
                size: YemeiSpacing.xl,
              ),
              const SizedBox(height: YemeiSpacing.compact),
              const Text(
                '暂时没有内容',
                style: TextStyle(
                  color: YemeiColors.text,
                  fontSize: 17,
                  fontWeight: FontWeight.w600,
                ),
              ),
              const SizedBox(height: YemeiSpacing.compact),
              const Text(
                '内容库还没有可推荐的短剧，稍后再来试试。',
                textAlign: TextAlign.center,
                style: TextStyle(
                  color: YemeiColors.muted,
                  fontSize: YemeiTypography.captionSize,
                  height: 1.65,
                ),
              ),
              const SizedBox(height: YemeiSpacing.md),
              _OutlineButton(label: '重试', onTap: onRetry),
            ],
          ),
        ),
      ),
    );
  }
}

/// 首屏错误（整页）。`needLogin` 时给「重新登录」而不是「重试」。
class _FeedError extends StatelessWidget {
  const _FeedError({
    required this.message,
    required this.needLogin,
    required this.onRetry,
    required this.onLogin,
  });

  final String message;
  final bool needLogin;
  final VoidCallback onRetry;
  final VoidCallback onLogin;

  @override
  Widget build(BuildContext context) {
    return ColoredBox(
      key: const Key('feed-error-state'),
      color: YemeiColors.ink,
      child: Center(
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: YemeiSpacing.xl),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Icon(
                Icons.error_outline_rounded,
                color: YemeiColors.muted,
                size: YemeiSpacing.xl,
              ),
              const SizedBox(height: YemeiSpacing.compact),
              Text(
                message,
                textAlign: TextAlign.center,
                style: const TextStyle(
                  color: YemeiColors.text,
                  fontSize: YemeiTypography.bodySize,
                ),
              ),
              const SizedBox(height: YemeiSpacing.md),
              needLogin
                  ? _OutlineButton(label: '重新登录', onTap: onLogin)
                  : _OutlineButton(label: '重试', onTap: onRetry),
            ],
          ),
        ),
      ),
    );
  }
}

/// 顶部网络横幅（规格 `error_network`：保留已加载内容与播放进度，提供重试）。
class _NetworkBanner extends StatelessWidget {
  const _NetworkBanner({required this.message, required this.onRetry});

  final String message;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return Container(
      key: const Key('feed-network-banner'),
      padding: const EdgeInsets.symmetric(
        horizontal: YemeiSpacing.cozy,
        vertical: YemeiSpacing.roomy,
      ),
      decoration: BoxDecoration(
        color: YemeiColors.raised,
        border: Border.all(color: YemeiColors.line),
        borderRadius: YemeiRadius.all(YemeiRadius.container),
      ),
      child: Row(
        children: [
          Expanded(
            child: Text(
              message,
              style: const TextStyle(
                color: YemeiColors.text,
                fontSize: 12,
                height: 1.4,
              ),
            ),
          ),
          const SizedBox(width: YemeiSpacing.roomy),
          _OutlineButton(label: '重试', onTap: onRetry, compact: true),
        ],
      ),
    );
  }
}

/// 顶栏搜索入口（`.search-entry`）。
class _SearchEntry extends StatelessWidget {
  const _SearchEntry({required this.onTap});

  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      key: const Key('feed-search-entry'),
      onTap: onTap,
      behavior: HitTestBehavior.opaque,
      child: Container(
        width: 44,
        height: 44,
        decoration: BoxDecoration(
          borderRadius: YemeiRadius.all(YemeiRadius.control),
        ),
        child: const Icon(
          Icons.search_rounded,
          color: YemeiColors.silver,
          size: 22,
        ),
      ),
    );
  }
}

/// 描边按钮（`.btn` / `.btn-ghost`）。
class _OutlineButton extends StatelessWidget {
  const _OutlineButton({
    required this.label,
    required this.onTap,
    this.ghost = false,
    this.compact = false,
  });

  final String label;
  final VoidCallback onTap;
  final bool ghost;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    return OutlinedButton(
      onPressed: onTap,
      style: OutlinedButton.styleFrom(
        foregroundColor: ghost ? YemeiColors.silver : YemeiColors.text,
        side: BorderSide(color: ghost ? Colors.transparent : YemeiColors.line),
        minimumSize: Size(0, compact ? 36 : 44),
        padding: EdgeInsets.symmetric(
          horizontal: compact ? YemeiSpacing.compact : YemeiSpacing.lg,
        ),
        shape: RoundedRectangleBorder(borderRadius: YemeiRadius.card),
        textStyle: const TextStyle(fontSize: YemeiTypography.captionSize),
      ),
      child: Text(label),
    );
  }
}

/// **静态**转圈（替代稿子的 `animation:spin infinite`，见 `FeedView` 类注释第 2 条）。
class _StaticSpinner extends StatelessWidget {
  const _StaticSpinner({this.size = YemeiSpacing.xl});

  final double size;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        border: Border.all(color: YemeiColors.quiet, width: 2),
      ),
      alignment: Alignment.topCenter,
      child: Container(
        width: size - 4,
        height: (size - 4) / 2,
        decoration: const BoxDecoration(
          border: Border(
            top: BorderSide(color: YemeiColors.accentHover, width: 2),
          ),
          borderRadius: BorderRadius.vertical(
            top: Radius.circular(YemeiRadius.pill),
          ),
        ),
      ),
    );
  }
}
