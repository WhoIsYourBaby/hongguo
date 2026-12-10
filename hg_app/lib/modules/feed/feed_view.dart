import 'dart:async';

import 'package:flutter/material.dart';
import 'package:get/get.dart';

import '../../core/network/content_api.dart';
import '../../core/network/dio_client.dart';
import '../../core/network/models/play_models.dart';
import '../../core/network/play_api.dart';
import '../../core/router/app_route_observer.dart';
import '../../core/router/app_routes.dart';
import '../../core/session/session_controller.dart';
import '../../core/theme/yemei_colors.dart';
import '../../core/theme/yemei_radius.dart';
import '../../core/theme/yemei_spacing.dart';
import '../../core/theme/yemei_typography.dart';
import '../../core/widgets/paywall/paywall_notice.dart';
import '../drama_detail/drama_detail_route.dart';
import '../interaction/comment_sheet_view.dart';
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
/// ## ⚠️ 八处与稿子/规格的取舍（已上报，未自行隐藏）
/// 1. **稿子的底部 Tab 栏不在本页**：稿子把 `.tabbar.is-overlay` 画进了页面，
///    但 App 里它是 shell 的 `bottomNavigationBar`（D2）。所以稿子里所有
///    `bottom: calc(var(--tabbar-h) + X)` 的偏移在本页都**减掉 64**
///    （body 底边已经是 Tab 栏上沿）。
/// 2. **没有任何无限循环动画**：稿子的 `.spinner`（`spin infinite`）做成静态版。
///    理由与 `TheaterView` 的骨架屏相同 —— shell 的 `IndexedStack` 会保留未选中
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
/// 5. **右侧互动栏只留「收藏 / 评论 / 点赞」（产品口径，2026-10）**：稿子 `.rail` 上还有
///    「选集」「更多」两颗按钮，产品要求移除 —— **选集**能力仍在播放页与剧详情的选集宫格；
///    **举报**入口移到剧详情的**右上角**（剧维度，`ReportTargetType.drama`，见
///    `drama_detail_view.dart` 的 `_FloatBar`）。所以本页**不再有**选集面板、也不再弹举报
///    （剩下的浮层只有评论面板）。已同步 `feed_home.yaml` 的 assumptions。
/// 6. **不显示「上滑换剧」提示（产品口径，2026-10）**：稿子首条有一条 `.hint-swipe`
///    （上箭头 + 「上滑换剧」，`bob infinite`），产品要求移除这块**中间底部**的提示 UI。
///    ⚠️ 只删提示，**手势照旧**：手动上滑换剧、到底「没有更多了」都不变；
///    `FeedState.showSwipeHint` 这个只服务该提示的状态也一并删掉了。已同步规格 assumptions。
/// 7. **一集播完即单集循环（产品口径，2026-10 二次变更）**：原「剧内连播不换剧」→
///    「一集播完自动上滑换下一部剧」→ 现改为**本集播完就地把本集从头再播**
///    （`feed_logic._loopCurrentEpisode` + 播放器侧 `setLooping(true)` 原生无缝循环）——
///    **既不自动连播下一集、也不自动换下一部剧**，用户不用管，画面自己接着放。
///    ⚠️ 本页因此**不再监听任何「换条」信号**（`FeedState.advanceTick` 已删除），
///    翻页只由用户手势触发；剧内连播只在播放页 / 剧详情那条链路保留
///    （两处口径不同是刻意的，别互相「对齐」）。已同步规格 `episode_loop`。
/// 8. **进度条改成 2px 细线 + 26px 触摸区、可拖动跳转，集数文案叠在带上（产品口径，2026-10）**：
///    稿子 `.watch .progress` 是 **3px、左右通栏、贴 body 底边**的只读条；现在是
///    **画出来的线 2px**（贴 body 底边）、**左右各留 `YemeiSpacing.pageGutter`(16) 边距**、
///    **触摸/命中区 26px**（⚠️ 视觉高度与触摸高度**解耦**：2px 的线用拇指点不准，
///    所以 `Key('feed-progress')` 那个盒子不跟着缩。26 的来由见 [touchHeight]），
///    并新增**拖动跳转**
///    （拖动中只预览，**松手才 seek 一次**，见 `FeedLogic.seekToFraction`；
///    理由：加密 HLS 每 seek 都要重取切片）。
///    ⚠️ **信息区那颗「第 N 集 / 共 M 集」按钮整体搬到带上叠放**（透明底、
///    与那条线之间留 `textGap`(6) 净空、左对齐到带的左边缘 = 剧名的同一左边界；
///    `onDetail` 也随之搬过来），于是带上手势
///    **按类型分工**：**点按整条 = 进剧详情**、**拖动 = 改进度** —— 没有「点哪跳哪」。
///    剧详情仍是本页唯一的路由出口。
///    ⚠️ 连带的两处布局后果：① 信息区底距由 `unit`(8) **上抬到 `xl`(32)**，否则会被
///    26px 的触摸带压掉一截（32 ＝ 带高 26 + 6 缝，也和右侧互动栏的底距同档）；② 带上的指针不再穿透到
///    「点画面暂停」，只剩左右那两条 16px 边距可点。规格 `page_structure.allowed`
///    里已含「进度条样式」，属设计自由项；已同步 `feed_home.yaml` 的 assumptions。
///    ⚠️ 触摸区 **26 不在 `YemeiSpacing` 刻度上**（刻度里最近的是 `lg` 24 / `xl` 32）——
///    这是产品给的定值，如实实现，别再"顺手"收敛。
///
/// ## 离开本页要暂停（本页不是路由，不会被 dispose）
/// `IndexedStack` 常驻 4 个 Tab，push 到别的页面 / 切到别的 Tab 时本页**都还活着** ——
/// 播放器默认会继续出声。所以这里挂了两个可见性来源（见 [FeedLogic.onPageHidden]）：
/// 1. **整页路由**：`AppRouteObserver` + `RouteAware`（`didPushNext` / `didPopNext`）。
///    ⚠️ 评论面板这类**浮层不算**离开本页（`opaque == false` 已被过滤），点开评论不停播。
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

  /// ⚠️ **起始页必须对齐 `logic.state.index`**（2026-10-11，R1 的配套修复）：
  /// 换壳（登录成功 / 退登 / 搜索兜底…）时本 State 会重建、而 `FeedLogic` 因
  /// `permanent: true` 被复用 —— 它记得用户刚才在**第 N 条**，但默认的 `PageController()`
  /// 从 page 0 开始。不对齐就会出现「显示第 1 条的海报、放的却是第 N 条的声」。
  late final PageController _pageController;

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
    _pageController = PageController(initialPage: _restoredPageIndex());
    _bindPageVisibility();
  }

  /// 新 State 的起始页：对齐 `logic.state.index`。
  ///
  /// 冷启动时它是 0；**换壳复用同一 `FeedLogic` 时是用户刚才所在的第 N 条**
  /// （见 `_pageController` 的告示与 `feed_lifecycle_test.dart` 的 index>0 用例）。
  int _restoredPageIndex() {
    final int count = _logic.state.items.length;
    if (count == 0) return 0;
    return _logic.state.index.value.clamp(0, count - 1);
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
    // ⚠️ **首帧必须无条件对齐一次**（`force: true`）：本 State 的 `_pageHidden` 初值是
    //    `false`，而**复用的 logic 可能停在「不可见」**（例如用户在第 N 条点了登录，
    //    旧 view 收到 `didPushNext` 已把 logic 置为不可见）。若不强制通知，
    //    `_syncPageVisibility` 会因 `hidden(false) == _pageHidden(false)` 提前 return，
    //    logic 就永远收不到 `onPageShown()` —— 回来后不自动续播、且 `_startPlayback`
    //    会在加载完直接 `pause()`。logic 侧自身幂等（`onPageShown` 首行 `if (_pageVisible) return`），
    //    所以多通知一次是安全的。
    _syncPageVisibility(force: true);
  }

  void _onShellTabChanged(int index) {
    final hidden = index != _feedTabIndex;
    if (hidden == _tabHidden) return;
    _tabHidden = hidden;
    _syncPageVisibility();
  }

  /// 两个来源合成后**只在结论变化时**通知 logic（logic 侧也幂等，双保险）。
  ///
  /// `force` 只给「首帧对齐」用：跳过「结论没变就不通知」的短路，见 `_bindPageVisibility`。
  void _syncPageVisibility({bool force = false}) {
    final hidden = _routeCovered || _tabHidden;
    if (!force && hidden == _pageHidden) return;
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
    // ⚠️ **必须 `permanent: true`**（R1，2026-10-11 修）：`Get.put` 会把实例挂到
    //    「当时的 current route」上，路由 dispose 时 `RouterReportManager._removeDependencyByRoute`
    //    会 `delete()` 它并调 `onClose()` → `player.dispose()`。而 `FeedView` 是主壳的
    //    **Tab 子视图（不是路由）**，登录成功 / 注册成功 / 退出登录 / 搜索兜底等 8 处都走
    //    `Get.offAllNamed(shell)`，于是踩到这条时序：
    //      ① 新壳的 FeedView 先 build（旧路由还在栈上）→ 复用**旧实例**；
    //      ② 旧路由随后 dispose → 把刚被复用的实例从 DI 删掉、并销毁它的播放器。
    //    结果是新壳抱着一个 `isClosed` 的 logic：播放器没了、`Get.find<FeedLogic>()` 会抛。
    //
    //    标 `permanent: true` 后 `GetInstance.delete` 会跳过它（`permanent && !force` → return false），
    //    实例与播放器活到进程结束；`Get.reset()` 走的是 `_singl.clear()`，**permanent 也会被清**，
    //    所以 widget 测试的 `tearDown(Get.reset)` 隔离性不受影响。
    //    回归用例：`test/modules/feed/feed_lifecycle_test.dart`。
    return Get.put(
      FeedLogic(api, play, content, session, playerFactory: factory),
      permanent: true,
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
        final paywall = state.paywall.value;
        final player = _logic.player;

        // ⚠️ **逐条状态必须先在这里快照成纯值**（同 `TheaterView` 的做法）。
        //
        // 理由：GetX 的 `Obx` 只订阅**闭包内直接读到**的 Rx。而 `PageView.builder` 的
        // `itemBuilder` 是 **layout 阶段惰性构建**的，那时 Rx 的收集代理已失效 ——
        // 在 itemBuilder 里读 `state.runtime[...]` / `state.synopsis[...]`
        // **不会建立订阅**。表现就是：状态变了但界面不刷新。
        // 快照之后，这些读都发生在 Obx 闭包内，订阅正常建立。
        final stages = <_FeedStageVm>[
          for (var i = 0; i < items.length; i++)
            _FeedStageVm(
              item: items[i],
              isCurrent: i == index,
              credential: state.runtime[items[i].id]?.credential,
              itemError: state.runtime[items[i].id]?.error,
              // 简介**优先用条目自带的字段**（服务端 §5.9.1，零额外请求）；
              // `state.synopsis` 只是 `firstEpisodeId` 缺失时那次 c03 兜底的顺带产物。
              synopsis: items[i].description ?? state.synopsis[items[i].id],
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
              // 规格 `refresh`：重新拉第一页（游标重置）+ 换会话种子 → **换一批，并回到第 1 条重新起播**。
              // ⚠️ 换一批后 `items[0]` 是另一部剧，所以不能再「不动播放」（会画面/声音错位）——
              //    口径见 `feed_logic.dart` 的 `refreshFirstPage`。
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
                    itemError: stage.itemError,
                    synopsis: stage.synopsis,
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
                    player: player,
                    onTogglePlay: () => unawaited(_logic.togglePlay()),
                    onSeek: (fraction) =>
                        unawaited(_logic.seekToFraction(fraction)),
                    onRetryItem: () => unawaited(_logic.retryItem()),
                    onDetail: () => _openDetail(dramaId),
                    onLike: () => _onLike(stage.item),
                    onFavorite: () => _onFavorite(stage.item),
                    onComment: () => _onComment(stage.item),
                    paywallBusy: state.unlocking.value,
                    onPaywallUnlock: () =>
                        unawaited(_logic.unlockCurrentEpisode()),
                    onPaywallVip: () =>
                        unawaited(_openTradePage(AppRoutes.vipPlans, '开通会员页')),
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
    required this.itemError,
    required this.synopsis,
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
  final String? itemError;
  final String? synopsis;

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
    required this.itemError,
    required this.synopsis,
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
    required this.player,
    required this.onTogglePlay,
    required this.onSeek,
    required this.onRetryItem,
    required this.onDetail,
    required this.onLike,
    required this.onFavorite,
    required this.onComment,
    required this.paywallBusy,
    required this.onPaywallUnlock,
    required this.onPaywallVip,
    required this.onPaywallRecharge,
  });

  final FeedItem item;
  final bool isCurrent;
  final EpisodeCredential? credential;
  final String? itemError;

  /// c04 不带简介，只能从 c03 详情补；补不到就是 null。
  final String? synopsis;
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
  /// ⚠️ 展示用的是**公共付费墙提醒卡**（`core/widgets/paywall/paywall_notice.dart`，
  /// 规格 `play_paywall_sheet`）：价格/余额全部来自服务端，不放假按钮、也不假装能解锁。
  /// 与播放页共用**同一个公共组件**（含「一次点击即解锁」的产品口径）。
  final EpisodeCredential? paywall;
  final FeedPlayer? player;
  final VoidCallback onTogglePlay;

  /// 进度条松手 / 点按后的跳转回调（0–1），由 `FeedLogic.seekToFraction` 承接。
  final ValueChanged<double> onSeek;
  final VoidCallback onRetryItem;
  final VoidCallback onDetail;
  final VoidCallback onLike;
  final VoidCallback onFavorite;
  final VoidCallback onComment;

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

        // ④ 居中徽标：该条错误 / 付费墙 / 缓冲 / 暂停
        if (isCurrent && itemError != null)
          Center(
            child: _ItemErrorCard(message: itemError!, onRetry: onRetryItem),
          )
        else if (isCurrent && paywall != null)
          Center(
            // 付费墙 = **公共提醒卡**（`core/widgets/paywall/paywall_notice.dart`）：
            // 与播放页共用同一份实现与文案口径；key 前缀 `feed-paywall` 保持不变，
            // 既有测试断点（`feed-paywall-notice` / `-unlock`，以及凭证没带 `paywall` 时
            // 兜底的那枚 `-recharge`）不漂。
            //
            // ⚠️ 卡片只占中间一块（**不铺吃掉点击的遮罩**）：上滑换剧与画面点击照旧透过 ——
            //    「不解锁也还有别的出路」是播放页与推荐流的同一口径。
            child: PaywallNotice(
              paywall: paywall!.paywall,
              keyPrefix: 'feed-paywall',
              showContext: false,
              busy: paywallBusy,
              onUnlock: onPaywallUnlock,
              onVip: onPaywallVip,
              onRecharge: onPaywallRecharge,
            ),
          )
        // ⚠️ 纯展示的徽标/提示必须 `IgnorePointer`：它们正压在画面中心，
        //    `RenderParagraph.hitTestSelf` 为 true（文字会吃掉点击），
        //    不忽略指针就会出现「点画面没反应」—— 徽标正压在「点画面暂停」的热区上。
        //    错误卡与付费卡**不包**：里面有「重试该条 / 金币解锁」按钮。
        else if (isCurrent && buffering)
          const IgnorePointer(
            child: Center(child: _StageBadge(label: '缓冲中…', spinner: true)),
          )
        else if (isCurrent && stageBadge.isNotEmpty)
          IgnorePointer(
            child: Center(child: _StageBadge(label: stageBadge)),
          ),

        // ⑤ 信息区
        // ⚠️ **底距必须让开进度条**（2026-10，底部进度条所在触摸带加高后调整）：
        //    触摸带占 body 内 `0–26`，信息区留在原本的 `unit`(8) 会被它压掉一截，
        //    故底距取刻度 `xl`(32) ＝ 触摸带 26 + 6 缝 —— 正好也是**右侧互动栏**的底距，
        //    底部两块的基线就此对齐；这一档也恰是规格里记的「稿子收敛值 32」。
        // ⚠️ 信息区**只剩剧名 + 一行简介**：原来那颗「第 N 集 / 共 M 集」（兼剧详情入口）
        //    已按 2026-10 口径**迁到进度条上叠放**（见 ⑦），这里不再有按钮。
        Positioned(
          left: 0,
          right: 0,
          bottom: YemeiSpacing.xl,
          child: _FeedInfo(item: item, synopsis: synopsis),
        ),

        // ⑥ 右侧互动栏（稿子 `bottom: tabbar(64)+42` → body 内 42，收敛到刻度 32）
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
          ),
        ),

        // ⑦ 进度条：左右边距在组件内部（`_FeedProgressBar` 自带 `pageGutter` 的 padding），
        //    所以这里仍是左右通栏的 `Positioned`；底边贴 body。
        //    ⚠️ 它是 Stack 的**最后一个** child ＝ 最上层：条上的指针不会穿透到 ② 点击层，
        //    只有左右那两条 16px 边距仍留给「点画面暂停」。
        //    ⚠️ **整条**都是剧详情入口（点按）、**拖动**才是改进度 —— 分工见 `_FeedProgressBar`。
        Positioned(
          left: 0,
          right: 0,
          bottom: 0,
          child: _FeedProgressBar(
            progress: isCurrent ? progress : 0,
            // 集号取**当前集凭证**的 `epNo`。⚠️ 它**恒等于第 1 集**：推荐流从
            // `firstEpisodeId` 起播，且一集播完就循环本集（不换集、也不换剧）——
            // 这里仍读凭证而不是写死 1，是为了「服务端换了集」时如实展示。
            label: _episodeLabelOf(credential?.epNo, item.totalEpisodes),
            onSeek: onSeek,
            onDetail: onDetail,
          ),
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

/// 信息区（`.feed-info`）：**只有剧名 + 一行简介 +「第 N 集 / 共 M 集」**。
///
/// ⚠️ **产品口径（2026-10）**：眉标「夜魅独播 · 第 N 集 / 共 M 集」、分类/标签胶囊、连载状态、
/// 「前 N 集免费」提示、以及「展开/收起简介」按钮**全部移除**；简介固定**一行**，
/// 超出末尾以「…」截断（`TextOverflow.ellipsis`），因此不再有可展开态。
/// 集号/免费集数这些字段仍在 `FeedItem` / 凭证契约里解析。
///
/// ⚠️ **产品口径（2026-10 二次收敛）**：底部那颗按钮的文案从「剧集详情」改为
/// **「第 {当前集号} 集 / 共 {总集数} 集」**；**2026-10 三次收敛**：这颗按钮连同
/// `onDetail` / `epNo` 一起**搬到了进度条上叠放**（见 `_FeedProgressBar`，
/// 左边界仍与这里的剧名对齐）—— 本块现在**只剩剧名 + 一行简介**，没有任何可点元素。
/// 已同步 `docs/specs/feed_home.yaml` 的 `info_panel`。
class _FeedInfo extends StatelessWidget {
  const _FeedInfo({required this.item, required this.synopsis});

  final FeedItem item;
  final String? synopsis;

  @override
  Widget build(BuildContext context) {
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
          //    （只有屏幕正中恰好没文字的地方才有效）。文字按钮保持可点，故只包文字部分。
          IgnorePointer(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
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
                // 简介来自 c03 详情（c04 不带）；**拿不到就整块不显示**，不编造文案。
                // 产品口径：只给一行，超出以「…」结尾。
                if (hasDesc) ...[
                  const SizedBox(height: YemeiSpacing.xs),
                  Text(
                    desc,
                    key: const Key('feed-synopsis'),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      color: YemeiColors.silver,
                      fontSize: YemeiTypography.captionSize,
                      height: 1.62,
                    ),
                  ),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// 「第 {当前集号} 集 / 共 {总集数} 集」——**叠在进度条上的那句文案**。
///
/// （它 2026-10 之前是信息区底部那颗 `_GhostButton`，现已搬到条上，见 `_FeedProgressBar`。）
///
/// - 集号优先用**当前集凭证**的 `epNo`（服务端首集下架时会把集换掉，以凭证为准）；
///   凭证还没到 → 按**第 1 集**兜底：推荐流恒从 `firstEpisodeId` 起播（`startEpisodeId`），
///   这是事实不是编造。
/// - `totalEpisodes` 缺失 / 为 0 时**不写「共 0 集」**（那是对用户撒谎），只留集号。
String _episodeLabelOf(int? epNo, int totalEpisodes) {
  final currentEpNo = epNo ?? 1;
  return totalEpisodes > 0
      ? '第 $currentEpNo 集 / 共 $totalEpisodes 集'
      : '第 $currentEpNo 集';
}

/// 右侧互动栏（`.rail`）：**收藏 / 评论 / 点赞**（产品口径 2026-10，见 `FeedView` 类注释第 5 条）。
///
/// 稿子 `.rail` 上原本还有「选集」「更多（含举报）」两颗按钮，产品要求移除：
/// 选集能力仍在播放页与剧详情宫格；举报入口移到剧详情右上角（**剧维度**，不再报单集）。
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

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      // 稿子 `min-width:54` → 收敛到 8 的倍数 56
      width: YemeiSpacing.xxl + YemeiSpacing.xs,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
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
          // 点赞（**集维度**，作用于首个集）：稿子 `.rail-btn` 上用**计数**当文案，
          // `aria-pressed=true` 时图标实心 + 强调色。
          _RailButton(
            icon: isLiked == true
                ? Icons.favorite
                : Icons.favorite_border_rounded,
            label: formatCount(likeCount),
            selected: isLiked == true,
            busy: likeBusy,
            onTap: onLike,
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

/// 底部播放进度条：**视觉上是一条 2px 的线，但触摸区是 26px**；线上方叠「第 N 集 / 共 M 集」。
///
/// ## ⚠️ 视觉高度与触摸高度是**两个**量（别把它们合并成一个）
/// | 量 | 值 | 常量 |
/// |---|---|---|
/// | 触摸 / 命中区（`GestureDetector` 与 `Key('feed-progress')` 那个盒子） | 26 | [touchHeight] |
/// | 画出来的线（槽 + 已播部分） | **2** | [lineHeight] |
///
/// 26px 的带子**底部**固定占两段：**净空 [textGap](6) → 线 [lineHeight](2)**；
/// 上面 18px 放集数文案的行盒（16px，**完全落在带内、不溢出**：
/// `26 − 2 − 6 = 18 ≥ 16`，还余 2px 余量）。
/// 线因此回到稿子「贴 body 底边」的位置，而手指要够的仍然是那 26px ——
/// 2px 的线用拇指根本点不准，**触摸区不能跟着缩**，这是这几个数值分开存在的唯一理由。
///
/// ## 一条上两件事，按**手势**分工（不是按区域）
/// - **拖动** → 改进度（松手才 seek 一次）；
/// - **点按（整条任意位置，含文字上）** → **进剧详情**（`onDetail`）。
///
/// ⚠️ 所以条上**没有**「点哪跳哪」（旧的 `onTapUp` → seek 已按 2026-10 口径去掉）：
///    点按是导航、拖动才是播放控制 —— 两者靠**手势类型**区分，用户不会误触。
///    剧详情是**本页通向它的唯一入口**（原来那颗 `_GhostButton` 已搬到条上叠放）。
///
/// ## ⚠️ 已偏离视觉稿（2026-10 产品口径，登记在 `FeedView` 类注释第 8 条）
/// 稿子 `.watch .progress` 是 **3px、左右通栏、贴 body 底边**的只读条；现在是
/// **2px 的线 + 左右各 [YemeiSpacing.pageGutter] 边距 + 26px 触摸区**，带上叠一句
/// 集数文案，并新增**拖动跳转**。规格 `feed_home.yaml` 的 `page_structure.allowed`
/// 里已含「进度条样式」，属设计自由项。
///
/// ## 拖动为什么**不**在过程中 seek
/// 拖动期间的预览是**本组件的局部状态**（[_dragFraction]），**只有松手才回调一次**
/// [onSeek] —— 加密 HLS 每 seek 都要重取切片，拖动中每帧都 seek 会连发几十次请求、
/// 画面反复花屏。与播放页 `play_player_view.dart` 的 `Slider.onChangeEnd` 同口径；
/// 守卫与落库见 `FeedLogic.seekToFraction`。
///
/// ## 指针语义（三层都不冲突）
/// - **只认横向拖动**：纵向留给 `PageView` 上滑换剧与 `RefreshIndicator` 下拉刷新；
/// - `HitTestBehavior.opaque`：条自身吃掉指针，不再穿透到画面那层「点击暂停」
///   （条压在 `_FeedStage` 的 ② 点击层之上）；左右那 16px 边距**不在**条内，
///   点那里照旧是暂停/播放；
/// - ⚠️ 叠在条上的文字**不包 `IgnorePointer`、也不挂自己的手势**：整个条只有这**一个**
///   `GestureDetector`，文字只是它下面的绘制层 —— 所以在文字上拖动同样是改进度、
///   点按同样进剧详情，不存在「文字吃掉手势」的缝（信息区那套 `IgnorePointer` 是因为
///   它的文字底下压着**另一个**点击层，这里没有第二个手势竞争方）。
class _FeedProgressBar extends StatefulWidget {
  const _FeedProgressBar({
    required this.progress,
    required this.label,
    required this.onSeek,
    required this.onDetail,
  });

  /// 播放器给的 0–1 进度（非当前条目恒为 0，见 `FeedView.build`）。
  final double progress;

  /// 叠在条上的**集数文案**（「第 N 集 / 共 M 集」，见 `_episodeLabelOf`）。
  /// **左对齐到带的左边缘** —— 而带的左边缘就是 `pageGutter`，与信息区剧名的左边界同一条线；
  /// 竖直方向**靠下对齐**，底边停在 `touchHeight − lineHeight − textGap`，
  /// 也就是文字与线之间恒有 [textGap](2) 的净空。
  final String label;

  /// 松手后的跳转回调，参数是 0–1 的目标比例。
  final ValueChanged<double> onSeek;

  /// 点按整条 → 进剧详情。
  final VoidCallback onDetail;

  /// **触摸 / 命中区高度**（⚠️ 不是视觉高度）。产品定值 **26**，**不随线宽变**：
  /// 线收到 2px 之后手指照样够得着，靠的就是这个盒子没缩。
  ///
  /// 26 的来由：带内自下而上是 `净空 [textGap](6) + 线 [lineHeight](2) = 8`，
  /// 上面那 18px 要放得下文案的行盒（`captionSize × 1.2` ≈ 15.6 → 取整 16px）——
  /// `16 + 8 = 24`，**26 再留 2px 余量**，于是文案不再向上溢出带子。
  ///
  /// ⚠️ 它**只影响命中区**，**不影响任何视觉**：文案与线的位置都锚在「距带底 8px」，
  /// 与带子多高无关。反过来说，带子越高、点按误触「进剧详情」的面积越大 ——
  /// 别在没有产品口径的情况下继续往上加。
  ///
  /// ⚠️ 26 **不在 `YemeiSpacing` 刻度上**（刻度里最近的是 `lg` 24 / `xl` 32）——
  /// 如实实现，偏差记在 `specs/feed_home.yaml` 的 assumptions。
  static const double touchHeight = 26;

  /// **画出来的线高**（槽 + 已播部分），贴触摸区底边 = 贴 body 底边。
  /// 产品口径 2026-10：视觉收细到 2px，**触摸区不变**（见 [touchHeight]）。
  static const double lineHeight = 2;

  /// **文案行盒与线之间的净间距**（产品口径 2026-10：先 2 → 后调到 **6**）。
  ///
  /// ⚠️ 它是**结构上预留**的：文案行盒（`captionSize × 1.2` ≈ 15.6px）的**底边**被钉在
  /// `touchHeight − lineHeight − 本值`（＝ 26 − 2 − 6 = 18px），底下 8px 就是净空 + 线。
  /// 行盒 16px < 18px，**完全落在带内**（余 2px）。
  /// ⚠️ 但只要本值继续调大，行盒迟早会顶到带顶、再往上溢出（溢出的只是行内上空隙，
  /// 见 [build] 里那段「只能锚 bottom」的说明）—— 真要调大时顺手把 [touchHeight] 一起加。
  static const double textGap = 6;

  @override
  State<_FeedProgressBar> createState() => _FeedProgressBarState();
}

class _FeedProgressBarState extends State<_FeedProgressBar> {
  /// 拖动中的预览比例（0–1）。`null` = 没在拖 → 显示 [widget.progress]。
  ///
  /// ⚠️ 它同时是「手指位置」与「松手前不回弹」的保证：拖动期间播放器仍在走，
  /// 若直接显示 `widget.progress`，条会被播放进度拽回去、和手指打架。
  double? _dragFraction;

  /// 指针横坐标 → 0–1。`localPosition` 是相对**条自己**那个盒子的，
  /// 分母取条宽（不含左右边距），所以边距多宽都不影响手感。
  double _fractionAt(double dx, double width) {
    if (width <= 0) return 0;
    return (dx / width).clamp(0.0, 1.0);
  }

  void _preview(double dx, double width) =>
      setState(() => _dragFraction = _fractionAt(dx, width));

  /// 松手：先把预览交给逻辑（它会乐观写回 `state.progress`，同一帧就刷新，不回弹）。
  void _commit() {
    final target = _dragFraction;
    if (target == null) return;
    setState(() => _dragFraction = null);
    widget.onSeek(target);
  }

  /// 手势被别的手势抢走（纵向翻页等）：**只丢弃预览，不跳转** —— 用户并没有说要跳。
  void _cancel() {
    if (_dragFraction == null) return;
    setState(() => _dragFraction = null);
  }

  @override
  Widget build(BuildContext context) {
    final fraction = (_dragFraction ?? widget.progress).clamp(0.0, 1.0);
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: YemeiSpacing.pageGutter),
      child: SizedBox(
        // ⚠️ 这个盒子是**触摸区**（[touchHeight] = 26），**不是**视觉高度：
        //    视觉上只是一条 2px 的线贴在它底边（见下面那个 `Positioned`）。
        key: const Key('feed-progress'),
        height: _FeedProgressBar.touchHeight,
        child: LayoutBuilder(
          builder: (context, constraints) => GestureDetector(
            behavior: HitTestBehavior.opaque,
            // 点按整条 → 剧详情（**不是** seek，见类注释的「按手势分工」）
            onTap: widget.onDetail,
            onHorizontalDragStart: (d) =>
                _preview(d.localPosition.dx, constraints.maxWidth),
            onHorizontalDragUpdate: (d) =>
                _preview(d.localPosition.dx, constraints.maxWidth),
            onHorizontalDragEnd: (_) => _commit(),
            onHorizontalDragCancel: _cancel,
            child: Stack(
              fit: StackFit.expand,
              children: [
                // ① 集数文案：**透明底**、左对齐到带的左边缘，且**与线之间留 [textGap]**。
                //    `Align` 在紧约束下铺满该区域，再把松约束交给 `Text` —— 所以文字的左边缘
                //    就是带的左边缘（＝ `pageGutter` ＝ 信息区剧名的左边界），
                //    ⚠️ **不要再给它套 `Padding`**：多一层内边距就把它往右推，
                //    与「与剧名同一左边界」的契约（规格 assumptions + 两处测试）就断了
                //    （旧 `_GhostButton` 的 `roomy` 就踩过这个坑）。
                //
                //    ⚠️ **间距是「预留」出来的，不是靠字号凑的**：文案的**行盒底边**被钉在
                //    `touchHeight - lineHeight - textGap`（＝ 26 − 2 − 6 = 18px）上，
                //    底下 8px 依次是 [textGap](6) 的净空与 [lineHeight](2) 的线。
                //    行盒 16px 落在带内 [2, 18]，**不溢出**。
                //
                //    ⚠️⚠️ **这里只能锚 `bottom`，绝不能再加 `top:` 或包 `Align`**：
                //    `Positioned` 一旦同时给了 `top` 与 `bottom`，行盒就会被**裁到区域高度**；
                //    而段落永远从盒子**顶端**开始画 —— 裁小盒子只是把「声明的尺寸」改小，
                //    字形一动不动。上一版正是这样：把 textGap 从 2 调到 6 时净空**纹丝不动**
                //    （仍是 ~2.5px），只有断言变成假绿。只给 `bottom` 时高度约束是松的，
                //    行盒才保得住自然高度（13 × 1.2 ≈ 15.6px，取整 16px）。
                //    测试用「行盒高度没被压缩」+「底边距线恰好 [textGap]」两条一起守 ——
                //    前者才是防假绿的那一条。
                Positioned(
                  left: 0,
                  right: 0,
                  bottom:
                      _FeedProgressBar.lineHeight + _FeedProgressBar.textGap,
                  child: Text(
                    widget.label,
                    key: const Key('feed-progress-label'),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    // 压视频文字的阴影是本仓库既有口径（`YemeiColors.shade`，
                    // 见 `yemei_colors.dart` 的用途边界）：带的底槽只有 24% 银，
                    // 视频画面亮起来时没有阴影会读不清。
                    style: const TextStyle(
                      color: YemeiColors.silver,
                      fontSize: YemeiTypography.captionSize,
                      // ⚠️ **行高必须钉住**（取排版刻度的基准 1.2）：不带 `height` 时会继承
                      //    环境 `DefaultTextStyle` 的 `1.43` → 行盒 13×1.43 ≈ 18.6px，
                      //    比整条带子还高，字形被压到底、直接贴到线上。
                      height: 1.2,
                      shadows: [
                        Shadow(
                          color: YemeiColors.shade,
                          blurRadius: 4,
                          offset: Offset(0, 1),
                        ),
                      ],
                    ),
                  ),
                ),
                // ② 真正画出来的进度：**2px、贴触摸区底边**（＝ 贴 body 底边，回到稿子位置）。
                //    高度与触摸区**解耦**，见 [lineHeight] / [touchHeight]。
                Positioned(
                  left: 0,
                  right: 0,
                  bottom: 0,
                  height: _FeedProgressBar.lineHeight,
                  child: ClipRRect(
                    key: const Key('feed-progress-track'),
                    // 圆角 2px（刻度 `YemeiRadius.progress`）—— 2px 高的线两端就是圆头
                    // ⚠️ 已播部分用 `Positioned(width:)` **显式给宽**，不用 `FractionallySizedBox`：
                    //    这里的外层是 `StackFit.expand`，子节点拿到的是**紧约束**，
                    //    而 `FractionallySizedBox` 在紧约束下会把宽度夹回原值（夹到 maxWidth）。
                    borderRadius: YemeiRadius.all(YemeiRadius.progress),
                    child: Stack(
                      fit: StackFit.expand,
                      children: [
                        // 槽（底色沿用稿子的 silver@24%）
                        ColoredBox(
                          color: YemeiColors.silver.withValues(alpha: 0.24),
                        ),
                        // 已播部分
                        Positioned(
                          left: 0,
                          top: 0,
                          bottom: 0,
                          width: constraints.maxWidth * fraction,
                          child: const ColoredBox(
                            key: Key('feed-progress-fill'),
                            color: YemeiColors.accentHover,
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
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
