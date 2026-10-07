import 'dart:async';

import 'package:get/get.dart';

import '../../core/constants/error_code.dart';
import '../../core/network/api_exception.dart';
import '../../core/network/content_api.dart';
import '../../core/network/dio_client.dart';
import '../../core/network/interaction_api.dart';
import '../../core/network/models/content_models.dart';
import '../../core/network/models/play_models.dart';
import '../../core/network/play_api.dart';
import '../../core/network/trade_api.dart';
import '../../core/session/session_controller.dart';
import '../play/play_paywall_logic.dart';
import '../play/play_paywall_state.dart';
import 'feed_api.dart';
import 'feed_models.dart';
import 'feed_player.dart';
import 'feed_state.dart';

/// 推荐流（沉浸式首页）逻辑 —— 对应 `specs/feed_home.yaml`，数据接真实 c04 + c05。
///
/// ## 硬规则（照规格实现，别"顺手简化"）
/// 1. **一屏一剧 / 进入即起播 / 上滑换剧**；**剧内连播不换剧**，换剧只由上滑触发。
/// 2. **预取窗口 = 当前 + 后 2 条**（`_prefetchWindowSize`）；**预取失败静默**，不影响当前播放、不弹错。
/// 3. **`hasMore:false` 就是到底了** —— 展示「没有更多了」，**不再发任何 feed 请求**（不循环推荐）。
/// 4. **空库返回空列表就展示空态**，不造任何占位剧（后端也是这么答的：池空返回 `[]`）。
/// 5. **游标是不透明串，只能原样回传**；客户端永不构造、不解析。
/// 6. `reason` **只透传不使用**（`feed_home.yaml` D15：首版不做任何埋点/曝光上报）。
///
/// ## 依赖为什么都可空
/// 本页是 shell 的 **Tab 子视图**（`IndexedStack` 直接引用，**不是路由**，没有 Binding），
/// 由 view 自己装配 logic；而既有的 `test/modules/splash_boot_test.dart` 会构建 shell 的
/// **全部 4 个 Tab 却只注入了 `DioClient` / `SessionController` / `AccountApi`** ——
/// 拿不到 feed/播放依赖时必须**降级为错误态**，不能抛异常、更不能真发请求
/// （否则会连带打挂那条既有测试）。生产环境 `AppInjector` 一定注入了 `PlayApi` / `ContentApi`。
class FeedLogic extends GetxController {
  FeedLogic(
    this._api,
    this._play,
    this._content,
    this._session, {
    InteractionApi? interactionApi,
    PlayPaywallLogic? paywall,
    FeedPlayerFactory? playerFactory,
  }) : _interactionApi = interactionApi ?? _defaultInteractionApi(),
       _paywall = paywall ?? _defaultPaywallLogic(),
       _playerFactory = playerFactory ?? const VideoPlayerFeedPlayerFactory();

  final FeedApi? _api;
  final PlayApi? _play;
  final ContentApi? _content;
  final SessionController? _session;

  /// 轻互动（c06：点赞/收藏）。已在 `app_injector.dart` 全局注册 → 默认从 DI 取。
  final InteractionApi? _interactionApi;

  /// 付费墙（c07 解锁）。feed 的付费浮层点「金币解锁」时用它 ——
  /// 与播放页**同一套逻辑**（`play_paywall_logic.dart`，规格说付费浮层由
  /// `play_paywall_sheet` 定义），所以本页不另写一份解锁流程。
  final PlayPaywallLogic? _paywall;

  final FeedPlayerFactory _playerFactory;

  final state = FeedState();

  /// 单页条数。取 10 与 `feed_home.yaml:54` 的「默认按文档示例取 10」一致
  /// （服务端上限 100，超出夹取）。
  static const int pageSize = 10;

  /// 预取窗口：当前 + 后 2 条（规格 `prefetching` 的硬要求）。
  static const int prefetchWindowSize = 3;

  /// 滑到「倒数第 3 条」就提前请求下一批（规格 `pager_near_end`）。
  static const int loadMoreThreshold = 3;

  /// 进度上报节流窗口（规格 `swiping` 与 `states.backgrounded`；服务端另有 3s 节流兜底）。
  static const Duration reportInterval = Duration(seconds: 5);

  FeedPlayer? _player;

  /// 首屏/刷新序号：只允许最新一次写回（防迟到响应）。
  int _seq = 0;

  /// 每部剧的凭证请求序号（同一条剧的迟到响应丢弃）。
  final Map<int, int> _credentialSeq = <int, int>{};

  /// dramaId → 首集 id（**c03 兜底**）。
  ///
  /// ⚠️ 起播集的**首选来源是条目自带的 `firstEpisodeId`**（c04 §5.9，命中就零额外请求）；
  /// 只有它缺失时（老服务端 / 该剧当前没有 `ONLINE` 的集）才用 c03 详情取 —— 这里缓存的就是
  /// 那次兜底的结果，**失败不缓存**，下次重试还能再问一次。
  ///
  /// ⚠️ 与观看记录无关：续播位（`resumeEpisodeId`）**不参与**起播集选择（见 `_resolveEpisodeId`）。
  final Map<int, int?> _firstEpisode = <int, int?>{};

  /// 已经成功取过 c03 详情的剧（失败不进这里，允许重试）。
  final Set<int> _metaLoaded = <int>{};

  /// dramaId → 剧集列表（**只为选集面板服务**，来自上面同一次 c03 详情）。
  ///
  /// ⚠️ 这是**按需**的：只有用户真的点开「选集」才可能触发那一次 c03 详情
  /// （条目自带 `firstEpisodeId` 时平时一次都不打）—— 所以不会变成一屏 N 个请求。
  final Map<int, List<EpisodeItem>> _episodes = <int, List<EpisodeItem>>{};

  /// dramaId → 选集面板头部要的两个字段（与剧集同一次请求拿到）。
  final Map<int, ({int freeEpisodeCount, int episodePriceCoin})> _episodeMeta =
      <int, ({int freeEpisodeCount, int episodePriceCoin})>{};

  /// 每条剧上次上报进度的时刻（5 秒节流，按剧分别记）。
  final Map<int, DateTime> _lastReportAt = <int, DateTime>{};

  /// 当前播放器实际承载的是哪部剧（换剧时必须重新 `load`，否则会继续放上一条）。
  int? _playingDramaId;

  bool _wasPlayingBeforeBackground = false;

  /// 本页是否可见（没被整页路由盖住、也没切到别的 Tab）。
  ///
  /// shell 用 `IndexedStack` 常驻 4 个 Tab，本页被 push 覆盖 / 切走时**都不会被 dispose** ——
  /// 不显式暂停的话，播放器会在用户已经离开的页面背后继续出声（见 [onPageHidden]）。
  bool _pageVisible = true;

  /// 「回到本页后该不该接着播」。
  ///
  /// ⚠️ 只在「暂停是因为**被盖住 / 切后台**」时置位：用户自己点的暂停**不置位**，
  /// 免得回来时偷偷出声。刻意与 [onAppPaused] 的标志分开记 —— 两者会叠加发生
  /// （先 push 到详情页、再把 App 切后台），共用一个标志会丢状态。
  bool _resumeWhenVisible = false;

  /// 游标失效自愈只做一次，避免服务端持续异常时无限重取。
  bool _cursorResetDone = false;

  /// feed 与播放凭证两个依赖就绪才谈得上刷流（ContentApi 只用于补首集 id 与简介，可选）。
  bool get ready => _api != null && _play != null;

  FeedPlayer? get player => _player;

  /// view 需要它判断「未登录的互动要走登录」，没有则按未登录处理。
  SessionController? get sessionOrNull => _session;

  @override
  void onInit() {
    super.onInit();
    unawaited(loadFirstPage());
  }

  @override
  void onClose() {
    final player = _player;
    _player = null;
    if (player != null) {
      player.playback.removeListener(_onPlayback);
      unawaited(player.dispose());
    }
    super.onClose();
  }

  // ══════════════════════════ ① 拉流 ══════════════════════════

  /// 首屏（冷启动 / 整页重试）。
  Future<void> loadFirstPage() => _loadFirstPage(restart: true);

  /// 下拉刷新：**重新拉第一页（游标重置），当前播放不中断**（规格 `refresh`）。
  Future<void> refreshFirstPage() => _loadFirstPage(restart: false);

  Future<void> _loadFirstPage({required bool restart}) async {
    if (!ready) {
      state.loading.value = false;
      state.error.value = '内容服务未就绪';
      return;
    }
    final seq = ++_seq;
    state.loading.value = state.items.isEmpty;
    state.error.value = '';
    state.needLogin.value = false;

    try {
      final page = (await _api!.feed(limit: pageSize)).unwrap();
      if (seq != _seq) return; // 迟到响应：丢弃
      state.items.assignAll(page.list);
      state.hasMore.value = page.hasMore;
      state.nextCursor.value = page.nextCursor;
      state.loading.value = false;
      state.banner.value = '';
      if (restart) {
        state.index.value = 0;
        state.showSwipeHint.value = true;
        if (page.list.isNotEmpty) {
          await _enterItem(0);
        }
      } else {
        // 刷新只换列表，**不动当前播放**；列表变短时把下标夹回有效范围
        if (state.items.isNotEmpty && state.index.value >= state.items.length) {
          state.index.value = state.items.length - 1;
        }
        _prefetchWindow();
      }
    } catch (e) {
      if (seq != _seq) return;
      state.loading.value = false;
      _handleFirstPageError(e);
    }
  }

  void _handleFirstPageError(Object e) {
    // 游标非法（20701）：**不暴露给用户**，静默回到首页重取一次（规格 `error_cursor`）。
    if (e is BizException && e.code == ErrorCode.cursorInvalid) {
      if (!_cursorResetDone) {
        _cursorResetDone = true;
        state.nextCursor.value = null;
        unawaited(_loadFirstPage(restart: false));
        return;
      }
    }
    // 已经有内容时（如下拉刷新失败）**不整页报错**，只挂横幅、保留内容与播放（规格 `error_network`）。
    if (state.items.isNotEmpty) {
      state.banner.value = describeError(e);
      return;
    }
    // token 失效 / 账号禁用：`DioClient` 已经触发统一登出（清本地 + 提示）。
    // 这里**只给「重新登录」入口，绝不静默转匿名继续刷**（规格 `error_unauthorized`）。
    state.needLogin.value = e is BizException && e.isUnauthorized;
    state.error.value = describeError(e);
  }

  /// 翻页。**同一时刻只允许一个**；失败**保留已加载内容**，只挂顶部横幅。
  Future<void> loadMore() async {
    if (!ready || state.loading.value || state.loadingMore.value) return;
    if (!state.hasMore.value) return; // 到底了 → 不再发请求（验收 6）

    final cursor = state.nextCursor.value;
    if (cursor == null || cursor.isEmpty) {
      state.hasMore.value = false;
      return;
    }

    state.loadingMore.value = true;
    final seq = _seq;
    try {
      final page = (await _api!.feed(cursor: cursor, limit: pageSize)).unwrap();
      if (seq != _seq) return;
      // 只追加、不替换；按 id 去重（候选池刷新后服务端可能重复下发同一条）
      final known = state.items.map((e) => e.id).toSet();
      state.items.addAll(page.list.where((e) => !known.contains(e.id)));
      state.hasMore.value = page.hasMore;
      state.nextCursor.value = page.nextCursor;
      state.banner.value = '';
    } catch (e) {
      if (seq != _seq) return;
      if (e is BizException && e.code == ErrorCode.cursorInvalid && !_cursorResetDone) {
        _cursorResetDone = true;
        state.nextCursor.value = null;
        state.hasMore.value = true;
        // ⚠️ `restart: false`：游标失效发生在翻页途中，**不能打断当前播放、
        //    也不能把 `state.index` 归零**（PageView 还在第 N 页，归零会造成
        //    「状态 index ≠ 视图 page」的双源不一致）。重取第一页后按下标夹一下即可。
        unawaited(_loadFirstPage(restart: false));
        return;
      }
      state.banner.value = describeError(e);
    } finally {
      state.loadingMore.value = false;
    }
  }

  /// 滑到倒数第 3 条（或更近）时提前请求下一批。已到底则**什么都不做**。
  Future<void> maybeLoadMore() async {
    if (!state.hasMore.value) return;
    if (state.index.value < state.items.length - loadMoreThreshold) return;
    await loadMore();
  }

  /// 顶部横幅的「重试」。
  Future<void> retryBanner() async {
    state.banner.value = '';
    await loadMore();
  }

  /// 单条重试。
  ///
  /// ⚠️ 与重播同根：**钉住当前集**，别让重取凭证退回 `firstEpisodeId`
  /// （否则「剧内连播到第 N 集时下一次取凭证失败 → 点重试」会跳回第 1 集）。
  /// 已知残留：连播失败时 runtime 里记的是**上一集**（失败的那一集 id 没被留下），
  /// 所以这种情形下重试等于重播上一集，而不是重试失败的那一集 —— 要彻底修需要
  /// 在 runtime 里额外记「本次尝试的集」，属另一件事。
  Future<void> retryItem() async {
    final dramaId = _currentDramaId;
    if (dramaId == null) return;
    await _ensureCredential(
      dramaId,
      playNow: true,
      force: true,
      episodeIdOverride: state.runtime[dramaId]?.episodeId,
    );
  }

  // ══════════════════════════ ② 条目与凭证 ══════════════════════════

  /// 切到第 [next] 条（view 的 `onPageChanged` 回调）。
  Future<void> onPageChanged(int next) async {
    state.showSwipeHint.value = false;
    if (next >= state.items.length) {
      // 落到「加载更多 / 到底了」占位页
      await maybeLoadMore();
      return;
    }
    if (next == state.index.value) return;
    await _reportProgress(); // 离开上一条时上报一次（规格 `swiping`）
    await _enterItem(next);
  }

  Future<void> _enterItem(int index) async {
    if (index < 0 || index >= state.items.length) return;
    state.index.value = index;
    state.paywall.value = null;
    state.stageBadge.value = '';
    final dramaId = state.items[index].id;
    await _ensureCredential(dramaId, playNow: true);
    _prefetchWindow();
    await maybeLoadMore();
  }

  /// 预取「当前 + 后 2 条」的播放凭证。**失败静默** —— 不影响当前播放、不弹错。
  void _prefetchWindow() {
    for (var i = 1; i < prefetchWindowSize; i++) {
      final index = state.index.value + i;
      if (index >= state.items.length) break;
      unawaited(_ensureCredential(state.items[index].id));
    }
  }

  /// 保证某条剧有可用凭证；[playNow] 为真时顺带起播（当前条目）。
  Future<void> _ensureCredential(
    int dramaId, {
    bool playNow = false,
    bool force = false,
    int? episodeIdOverride,
  }) async {
    final item = _itemOf(dramaId);
    if (item == null) return;
    final existing = state.runtime[dramaId];

    // 已有未过期凭证 → 直接用（预取的意义就在这里）
    final cached = existing?.credential;
    if (!force && cached != null && !cached.isTicketExpired) {
      if (playNow) await _startPlayback(dramaId);
      return;
    }

    final seq = (_credentialSeq[dramaId] ?? 0) + 1;
    _credentialSeq[dramaId] = seq;
    state.runtime[dramaId] = (existing ?? const FeedItemRuntime()).copyWith(
      loading: true,
      clearError: true,
    );

    try {
      final episodeId = episodeIdOverride ?? await _resolveEpisodeId(item);
      if (episodeId == null) {
        // 两条路都拿不到集 id：该剧**当前没有 ONLINE 的集**（增量集未上架）。
        // 按 20802 处理 —— 不是故障态，文案是「视频处理中，请稍后再试」（规格 `item_error`）。
        throw const BizException(
          code: ErrorCode.videoNotReady,
          message: '视频处理中，请稍后再试',
        );
      }
      final credential = (await _play!.episodeCredential(episodeId)).unwrap();
      if (_credentialSeq[dramaId] != seq) return; // 迟到响应
      state.runtime[dramaId] = FeedItemRuntime(
        episodeId: credential.episodeId,
        epNo: credential.epNo,
        credential: credential,
      );
      if (playNow) await _startPlayback(dramaId);
    } catch (e) {
      if (_credentialSeq[dramaId] != seq) return;
      state.runtime[dramaId] = FeedItemRuntime(
        episodeId: existing?.episodeId,
        epNo: existing?.epNo,
        error: _itemErrorMessage(e),
      );
      if (playNow) {
        state.playing.value = false;
        state.paused.value = true;
        state.stageBadge.value = '';
      }
    }
  }

  /// 解析「该从哪一集起播」。**两级，顺序不能变**：
  ///
  /// 1. `firstEpisodeId` —— 服务端在 c04 条目里直接给的首集（`c04-feed.md` §5.9）；
  ///    **命中就不再打 c03 详情**，这是消除首页 N+1 的关键一步
  /// 2. 兜底：`firstEpisodeId` 为 `null`（该剧当前没有 `ONLINE` 的集，或老版本服务端）
  ///    → 才去问一次 c03 详情。**这条降级路径必须留着**（字段可空）
  ///
  /// ⚠️ **不再读 `resumeEpisodeId`**（产品口径，2026-10）：推荐流不消费观看记录 ——
  /// 续播必须由用户显式确认（剧详情「继续观看」/ 观看历史列表）。
  /// 旧实现是 `resumeEpisodeId ?? firstEpisodeId`，配合那份**永不刷新**的条目快照，
  /// 就会「重选某一集时直接落到片尾」。
  Future<int?> _resolveEpisodeId(FeedItem item) async {
    final first = item.startEpisodeId;
    if (first != null) return first;
    return _loadDramaMeta(item.id);
  }

  /// c03 详情的**兜底**：只有 `firstEpisodeId` 缺失时才会被调用。
  ///
  /// 一次调用拿到三样东西：首集 id（兜底）、简介、标签。成功才缓存
  /// （`_metaLoaded`），失败返回 `null` 且**不缓存** —— 下次重试还能再问一次。
  ///
  /// ⚠️ 语义边界（改过两次，别再改回去）：
  /// - **简介的主来源是条目自带的 `item.description`**（服务端 §5.9.1，零额外查询）。
  ///   这里顺带填的 `state.synopsis` 只是**兜底产物**，供条目没带简介时兜一下。
  /// - 上一版曾在「有续播位」时也无条件 best-effort 打一次详情，于是每条剧仍有
  ///   1 次 c03 调用 —— 那等于没省。现在只要 `firstEpisodeId` 命中就**零 c03 调用**。
  /// - **标签只在这里能拿到**（c04 刻意不带 `tags`，规格没要求），所以有
  ///   `firstEpisodeId` 的条目上只见分类标签，没有额外标签行。
  Future<int?> _loadDramaMeta(int dramaId) async {
    if (_metaLoaded.contains(dramaId)) return _firstEpisode[dramaId];
    final content = _content;
    if (content == null) return null;
    try {
      final detail = (await content.dramaDetail(dramaId)).unwrap();
      final episodes = [...detail.episodes]
        ..sort((a, b) => a.epNo.compareTo(b.epNo));
      final first = episodes.isEmpty ? null : episodes.first.id;
      _firstEpisode[dramaId] = first;
      _metaLoaded.add(dramaId);
      // 顺带缓存剧集列表：**选集面板复用同一次 c03 详情**（面板打开时零额外请求）
      _episodes[dramaId] = episodes;
      _episodeMeta[dramaId] = (
        freeEpisodeCount: detail.freeEpisodeCount,
        episodePriceCoin: detail.episodePriceCoin,
      );

      final description = detail.description;
      // 兜底产物：条目自带 `description` 时，view 会优先用条目那份（见 feed_view）。
      if (description != null && description.isNotEmpty) {
        state.synopsis[dramaId] = description;
      }
      if (detail.tags.isNotEmpty) {
        state.tags[dramaId] = detail.tags.map((tag) => tag.name).toList();
      }
      return first;
    } catch (_) {
      // 详情只是补充信息（首集 id / 简介 / 标签）：失败**不弹错**，由凭证那条链路决定该条成败
      return null;
    }
  }

  /// 起播某条剧的当前集。付费墙（`canPlay:false`）是**业务状态**：挂面板、**不换剧**。
  Future<void> _startPlayback(int dramaId) async {
    final credential = state.runtime[dramaId]?.credential;
    if (credential == null) return;

    final playUrl = credential.playUrl;
    if (!credential.canPlay || playUrl == null || playUrl.isEmpty) {
      await _player?.pause();
      _playingDramaId = null;
      state.playing.value = false;
      state.paused.value = true;
      state.paywall.value = credential;
      state.stageBadge.value = '';
      return;
    }

    state.paywall.value = null;
    _playingDramaId = dramaId;
    final player = _player ??= _createPlayer();
    // ⚠️ **一律从 0 起播**：推荐流不消费观看记录（产品口径，2026-10）。
    //    续播只能由剧详情「继续观看」/ 观看历史列表触发（它们把起播位传给播放页）。
    //    旧实现在这里传 `_startOffsetFor(...)`，于是「条目里那份永不刷新的续播位」
    //    会被套用到每一次起播上 —— 位置已停在片尾时，重播就变成"一打开就到结尾"。
    await player.load(Uri.parse(playUrl));
    // ⚠️ 冷启动就落在别的 Tab 时（`ShellLogic` 会恢复「上次所在 Tab」），本页从一开始就不可见：
    //    只把凭证交给播放器**加载**（位置/画面就位），**不自动出声** ——
    //    否则用户还没打开推荐流，声音先响了。切回本 Tab 时由 `onPageShown()` 接着播。
    if (!_pageVisible) {
      _resumeWhenVisible = true;
      await player.pause();
      state.playing.value = false;
      state.paused.value = true;
      state.stageBadge.value = '';
      return;
    }
    state.playing.value = true;
    state.paused.value = false;
    state.stageBadge.value = '';
  }

  FeedPlayer _createPlayer() {
    final player = _playerFactory.create();
    player.playback.addListener(_onPlayback);
    return player;
  }

  // ══════════════════════════ ③ 播放控制 ══════════════════════════

  /// 点击画面 → 播放 / 暂停（规格 `video_stage.required_actions` 的第一条）。
  Future<void> togglePlay() async {
    if (state.paywall.value != null) return; // 付费墙态：先解锁（解锁面板属 B3）
    final dramaId = _currentDramaId;
    if (dramaId == null) return;

    if (state.playing.value && _playingDramaId == dramaId) {
      await _player?.pause();
      state.playing.value = false;
      state.paused.value = true;
      state.stageBadge.value = '已暂停 · 点击画面继续';
      return;
    }
    if (_player == null || _playingDramaId != dramaId) {
      await _ensureCredential(dramaId, playNow: true);
      return;
    }
    // ⚠️ 已经播完（或位置停在片尾）时点画面 = **重播当前集**，不是"继续播"：
    //    播放器停在结尾时 `play()` 只会原地不动（当前位置没有任何可播的帧），
    //    表现为"点了没反应/还是结尾"。与播放页 `replayCurrent()`（`_restartCurrent` →
    //    用 `state.credential.value` = **当前集**）同口径。
    //
    // ⚠️ **必须把当前集 id 钉住传下去**：`_ensureCredential` 的重取分支会走
    //    `_resolveEpisodeId`（= `firstEpisodeId`），不传 override 就会出现
    //    「第 2 集播完点一下，重新从第 1 集开始」——凭证过期（TTL 2h）或上一次取凭证
    //    失败后（runtime 的 credential 被清掉）都会走到那条分支。
    final value = _player!.playback.value;
    if (value.error != null) return; // 播放器出错：由错误卡的「重试该条」承接，别谎报在播
    final atEnd =
        value.isCompleted ||
        (value.duration > Duration.zero && value.position >= value.duration);
    if (atEnd) {
      await _ensureCredential(
        dramaId,
        playNow: true,
        episodeIdOverride: state.runtime[dramaId]?.episodeId,
      );
      return;
    }
    await _player!.play();
    state.playing.value = true;
    state.paused.value = false;
    state.stageBadge.value = '';
  }

  /// 剧集播完 → **剧内连播**（不换剧）。
  ///
  /// - `nextEpisodeId` 非空：取下一集凭证继续放（下一集要付费 → 付费墙态）
  /// - `nextEpisodeId` 为 `null`：该剧看完，**提示后可上滑换剧，不自动换**
  Future<void> _onEpisodeEnd() async {
    final dramaId = _playingDramaId;
    if (dramaId == null) return;
    final runtime = state.runtime[dramaId];
    final credential = runtime?.credential;
    if (credential == null) return;

    final nextEpisodeId = credential.nextEpisodeId;
    if (nextEpisodeId == null) {
      state.playing.value = false;
      state.paused.value = true;
      state.stageBadge.value = '已看完，上滑可换下一部';
      return;
    }

    try {
      final next = (await _play!.episodeCredential(nextEpisodeId)).unwrap();
      state.runtime[dramaId] = FeedItemRuntime(
        episodeId: next.episodeId,
        epNo: next.epNo,
        credential: next,
      );
      await _startPlayback(dramaId); // 同一部剧内换集，不换剧
    } catch (e) {
      state.runtime[dramaId] = FeedItemRuntime(
        episodeId: runtime?.episodeId,
        epNo: runtime?.epNo,
        error: _itemErrorMessage(e),
      );
      state.playing.value = false;
      state.paused.value = true;
    }
  }

  /// 解锁成功后 / 从交易页返回后**在本条继续播放**（不换剧、**不换集**）。
  ///
  /// ⚠️ 必须钉住**当前集**：`force: true` 一定会走重取分支，不传 `episodeIdOverride`
  /// 就会退回 `_resolveEpisodeId` = `firstEpisodeId`，第 N 集撞墙的用户解锁后会落到第 1 集，
  /// 与规格「解锁后在**当前条目**继续播放」不符。
  Future<void> continueCurrentEpisode() async {
    final dramaId = _currentDramaId;
    if (dramaId == null) return;
    await _ensureCredential(
      dramaId,
      playNow: true,
      force: true,
      episodeIdOverride: state.runtime[dramaId]?.episodeId,
    );
  }

  /// 关掉付费面板：**停在这一条**（不换剧、不自动播）。
  ///
  /// ⚠️ 目前**没有调用方**：完整付费面板（含关闭入口）是 B3 的
  /// `play_paywall_sheet` 交付物，feed 这张只是如实说明卡（三个动作按钮）。
  /// 留在 API 上供 B3 接线，别当死代码删掉。
  void dismissPaywall() {
    state.paywall.value = null;
    state.paused.value = true;
  }

  void toggleDesc(int dramaId) {
    if (state.expanded.contains(dramaId)) {
      state.expanded.remove(dramaId);
    } else {
      state.expanded.add(dramaId);
    }
  }

  // ══════════════════════════ ③b 轻互动（c06）══════════════════════════
  //
  // ⚠️ **维度别记混**（`c04-feed.md` §九）：
  // - **点赞是「集」维度**，而且服务端给的 `likeCount` / `isLiked` 是
  //   **首个集**（`firstEpisodeId`）的 → 所以点赞也打在 `firstEpisodeId` 上，
  //   否则计数与状态会指向两个不同的集。
  // - **收藏是「剧」维度**（`item.id`）。
  // - **用响应返回的计数更新 UI**（规格 `:178-180`），不做本地 ±1。

  /// 首集 id —— 点赞/评论/举报都打在这一集上（与 §九 的 `likeCount`/`commentCount` 同源）。
  int? firstEpisodeIdOf(FeedItem item) => item.firstEpisodeId;

  /// 点赞 / 取消点赞（集维度，作用于**首个集**）。
  Future<void> toggleLike() async {
    final item = state.current;
    if (item == null) return;
    final api = _interactionApi;
    final episodeId = firstEpisodeIdOf(item);
    if (api == null) {
      _toast('互动服务未就绪');
      return;
    }
    if (episodeId == null) {
      // 该剧当前没有 ONLINE 的集（`firstEpisodeId == null`）→ 没有可点赞的集，
      // 不编一个 id、也不打在别的集上（§九的计数只对首个集有意义）。
      _toast('本条暂无可点赞的剧集');
      return;
    }
    if (state.likeSubmitting.contains(item.id)) return;

    final unliking = state.isLikedOf(item) == true;
    state.likeSubmitting.add(item.id);
    try {
      final result = unliking
          ? (await api.unlike(episodeId)).unwrap()
          : (await api.like({'episodeId': episodeId})).unwrap();
      final existing = state.interaction[item.id] ?? const FeedInteraction();
      state.interaction[item.id] = existing.copyWith(
        likeCount: result.likeCount, // ⚠️ 服务端的变更后计数
        isLiked: result.liked,
      );
    } on BizException catch (e) {
      _toast(e.message);
    } catch (e) {
      _toast(describeError(e));
    } finally {
      state.likeSubmitting.remove(item.id);
    }
  }

  /// 收藏 / 取消收藏（**剧维度**）。
  Future<void> toggleFavorite() async {
    final item = state.current;
    if (item == null) return;
    final api = _interactionApi;
    if (api == null) {
      _toast('互动服务未就绪');
      return;
    }
    if (state.favoriteSubmitting.contains(item.id)) return;

    // ⚠️ `null`（未登录/未知）时按「收藏」发 —— 服务端幂等，不会重复计数；
    //    绝不因为 null 就去发取消（那会把已收藏的剧取消掉）。
    final unfavoriting = state.isFavoriteOf(item) == true;
    state.favoriteSubmitting.add(item.id);
    try {
      final result = unfavoriting
          ? (await api.unfavorite(item.id)).unwrap()
          : (await api.favorite({'dramaId': item.id})).unwrap();
      final existing = state.interaction[item.id] ?? const FeedInteraction();
      state.interaction[item.id] = existing.copyWith(
        favoriteCount: result.favoriteCount,
        isFavorite: result.favorited,
      );
    } on BizException catch (e) {
      _toast(e.message);
    } catch (e) {
      _toast(describeError(e));
    } finally {
      state.favoriteSubmitting.remove(item.id);
    }
  }

  /// 评论发布成功回调 —— **评论写接口只回 `{id,content,createdAt}`，没有计数**
  /// （契约明文），所以这里只能把「已知的计数」本地 +1；计数未知时保持不变。
  ///
  /// 这与点赞/收藏「用响应计数」**不一样**，别照抄。
  void onCommentPosted(int dramaId) {
    final item = _itemOf(dramaId);
    if (item == null) return;
    final existing = state.interaction[dramaId] ?? const FeedInteraction();
    state.interaction[dramaId] = existing.copyWith(
      commentCount: state.commentCountOf(item) + 1,
    );
  }

  // ══════════════════════════ ③c 选集面板（懒加载 + 缓存）══════════════════════════

  /// 打开选集面板。
  ///
  /// feed 条目**只有 `firstEpisodeId`**，没有剧集列表 —— 所以这里按需拉一次
  /// `c03` 详情并**按剧缓存**（`_episodes`）；平时（条目自带 `firstEpisodeId`）
  /// 一次都不打。面板先以 `loading` 态弹出，拿到数据后原地填充（不卡界面）。
  Future<void> openPicker() async {
    final item = state.current;
    if (item == null) return;
    state.pickerDramaId.value = item.id;
    state.pickerOpen.value = true;
    state.pickerError.value = null;

    final cached = _episodes[item.id];
    if (cached != null) {
      _applyEpisodes(item.id, cached);
      return;
    }
    state.pickerEpisodes.clear();
    await _loadEpisodesForPicker(item.id);
  }

  void closePicker() {
    state.pickerOpen.value = false;
    state.pickerDramaId.value = null;
    state.pickerError.value = null;
  }

  /// 面板里重试（上次加载失败）。
  Future<void> retryPicker() async {
    final dramaId = state.pickerDramaId.value;
    if (dramaId == null) return;
    await _loadEpisodesForPicker(dramaId, force: true);
  }

  /// 面板里点某一集：**换到那一集继续播**（加锁集也先切过去，由付费墙承接 —— 与播放页同口径）。
  Future<void> selectEpisode(EpisodeItem episode) async {
    final dramaId = state.pickerDramaId.value;
    closePicker();
    if (dramaId == null) return;
    await _ensureCredential(
      dramaId,
      playNow: true,
      force: true,
      episodeIdOverride: episode.id,
    );
  }

  Future<void> _loadEpisodesForPicker(int dramaId, {bool force = false}) async {
    final content = _content;
    if (content == null) {
      state.pickerError.value = '内容服务未就绪';
      return;
    }
    state.pickerLoading.value = true;
    state.pickerError.value = null;
    try {
      final detail = (await content.dramaDetail(dramaId)).unwrap();
      final episodes = [...detail.episodes]
        ..sort((a, b) => a.epNo.compareTo(b.epNo));
      _episodes[dramaId] = episodes;
      _episodeMeta[dramaId] = (
        freeEpisodeCount: detail.freeEpisodeCount,
        episodePriceCoin: detail.episodePriceCoin,
      );
      // 顺手把 `firstEpisodeId` 的兜底也补上（与 `_loadDramaMeta` 同源）
      _firstEpisode[dramaId] = episodes.isEmpty ? null : episodes.first.id;
      _metaLoaded.add(dramaId);
      if (state.pickerDramaId.value == dramaId) {
        _applyEpisodes(dramaId, episodes);
      }
    } catch (e) {
      if (state.pickerDramaId.value == dramaId) {
        state.pickerError.value = describeError(e);
      }
    } finally {
      if (state.pickerDramaId.value == dramaId) {
        state.pickerLoading.value = false;
      }
    }
  }

  void _applyEpisodes(int dramaId, List<EpisodeItem> episodes) {
    state.pickerEpisodes.assignAll(episodes);
    final meta = _episodeMeta[dramaId];
    state.pickerFreeEpisodeCount.value = meta?.freeEpisodeCount ?? 0;
    state.pickerEpisodePriceCoin.value = meta?.episodePriceCoin ?? 0;
    state.pickerLoading.value = false;
  }

  // ══════════════════════════ ③d 付费墙（c07 解锁）══════════════════════════

  /// 当前条目是否卡在付费墙（有 `canPlay:false` 的凭证）。
  ///
  /// ⚠️ 目前**没有调用方**（view 直接读 `state.paywall`）：留给 B3 的
  /// `play_paywall_sheet` 接线用，别当死代码删掉。
  bool get paywallBlocking => state.paywall.value != null;

  /// 金币解锁**当前集**：走与播放页同一套 `PlayPaywallLogic`，
  /// 成功后 `continueCurrentEpisode()`（重取凭证 → 在本条继续播，不换剧）。
  Future<void> unlockCurrentEpisode() async {
    final credential = state.paywall.value;
    final episodeId = credential?.episodeId;
    final paywall = _paywall;
    if (episodeId == null) {
      _toast('暂无可解锁的剧集');
      return;
    }
    if (paywall == null) {
      _toast('交易服务未就绪');
      return;
    }
    if (state.unlocking.value) return;

    state.unlocking.value = true;
    try {
      final outcome = await paywall.unlock(episodeId);
      switch (outcome) {
        case PaywallUnlockOutcome.unlocked:
        case PaywallUnlockOutcome.conflict: // 并发重复：服务端已解锁
        case PaywallUnlockOutcome.alreadyPlayable:
          await continueCurrentEpisode();
        case PaywallUnlockOutcome.insufficient:
          _toast(paywall.state.error.value ?? '金币余额不足');
        case PaywallUnlockOutcome.notPlayable:
          _toast(paywall.state.error.value ?? '本集暂不可播放');
        case PaywallUnlockOutcome.needLogin:
          _toast('请先登录');
        case PaywallUnlockOutcome.failed:
          _toast(paywall.state.error.value ?? '解锁失败，请稍后重试');
      }
    } finally {
      state.unlocking.value = false;
    }
  }

  void _toast(String message) {
    if (Get.context == null) return;
    Get.snackbar('提示', message);
  }

  static InteractionApi? _defaultInteractionApi() {
    if (Get.isRegistered<InteractionApi>()) return Get.find<InteractionApi>();
    return null;
  }

  static PlayPaywallLogic? _defaultPaywallLogic() {
    // 播放页用 `Get.put` 复用同一个实例；feed 是 Tab 子视图，没有 binding，
    // 所以这里**自建一份**（它只依赖 TradeApi，无状态耦合）。
    if (Get.isRegistered<TradeApi>()) return PlayPaywallLogic(Get.find<TradeApi>());
    return null;
  }

  // ══════════════════════════ ④ 进度上报与生命周期 ══════════════════════════

  /// 上报观看进度。**未登录不上报**（接口需登录）—— 规格 `guest` 的「进度上报触发登录」
  /// 落在显式互动（点赞/收藏/评论）上，静默的后台上报不该把正在看免费集的用户弹去登录页。
  ///
  /// ⚠️ 位置为 0 的**非强制**上报直接丢弃（与播放页 `_reportProgress` 同口径）：
  /// 起播/重播那一刻位置就是 0，服务端是 `upsert` **无条件覆盖**，放过去会把上一集
  /// 看到 90%+ 的进度抹成 0（连带让服务端「已看完强降权」失效）。
  Future<void> _reportProgress({bool force = false}) async {
    final session = _session;
    final play = _play;
    if (session == null || play == null || !session.isLoggedIn) return;

    final dramaId = _playingDramaId ?? _currentDramaId;
    if (dramaId == null) return;
    final episodeId = state.runtime[dramaId]?.episodeId;
    final value = _player?.playback.value;
    if (episodeId == null || value == null) return;
    final durationMs = value.duration.inMilliseconds;
    if (durationMs <= 0) return; // 服务端要求 durationMs > 0
    final progressMs = value.position.inMilliseconds;
    if (!force && progressMs <= 0) return;

    final now = DateTime.now();
    final last = _lastReportAt[dramaId];
    if (!force && last != null && now.difference(last) < reportInterval) return;
    _lastReportAt[dramaId] = now;

    try {
      await play.reportProgress(
        ReportProgressRequest(
          dramaId: dramaId,
          episodeId: episodeId,
          progressMs: progressMs,
          durationMs: durationMs,
        ),
      );
    } catch (_) {
      // 上报失败**绝不影响播放**（服务端还有 3s 节流，静默丢弃也是 code:0）
    }
  }

  /// 切后台：暂停播放与进度上报（规格 `states.app_backgrounded`）。
  Future<void> onAppPaused() async {
    _wasPlayingBeforeBackground = state.playing.value;
    await _reportProgress(force: true);
    await _player?.pause();
    state.playing.value = false;
    state.paused.value = true;
  }

  /// 回前台：从原位置继续（播放器位置没动），**不自动跳下一条**。
  Future<void> onAppResumed() async {
    if (!_wasPlayingBeforeBackground) return;
    _wasPlayingBeforeBackground = false;
    // 回前台时本页还被整页路由盖着（少见但会发生）→ 等回到本页再接着播
    if (!_pageVisible) {
      _resumeWhenVisible = true;
      return;
    }
    await _resumePlayback();
  }

  /// 本页被**整页路由**盖住（剧详情 / 搜索 / 登录 / 交易页），或主壳切到了别的 Tab
  /// → 暂停播放（**不重载、不改进度、不换剧**）。
  ///
  /// 与 [onAppPaused] 分开记标志：两者会叠加（先 push、再切后台），共用会丢状态。
  /// 用户本来就没在播（手动暂停 / 付费墙 / 错误态）时不置续播标志 —— 回来保持原样。
  Future<void> onPageHidden() async {
    if (!_pageVisible) return;
    _pageVisible = false;
    if (!state.playing.value) return;
    _resumeWhenVisible = true;
    await _reportProgress(force: true); // 离开本页顺手结一次进度，与上滑换剧同口径
    await _player?.pause();
    state.playing.value = false;
    state.paused.value = true;
    state.stageBadge.value = '';
  }

  /// 回到本页（盖住的路由弹回，或切回推荐 Tab）→ 离开前在播就继续播。
  Future<void> onPageShown() async {
    if (_pageVisible) return;
    _pageVisible = true;
    if (!_resumeWhenVisible) return;
    _resumeWhenVisible = false;
    await _resumePlayback();
  }

  /// 「接着播」的唯一落点：付费墙态 / 播放器缺失时**不假装播放**（状态与播放器对齐）。
  Future<void> _resumePlayback() async {
    if (state.paywall.value != null) return;
    final player = _player;
    if (player == null) return;
    await player.play();
    state.playing.value = true;
    state.paused.value = false;
    state.stageBadge.value = '';
  }

  // ══════════════════════════ 内部工具 ══════════════════════════

  void _onPlayback() {
    final player = _player;
    if (player == null) return;
    final value = player.playback.value;
    state.buffering.value = value.isBuffering;
    if (value.duration > Duration.zero) {
      state.progress.value = value.progress;
      // 进度上报**由播放位置驱动**（不另起 `Timer.periodic`）：
      // 播放器每次位置更新都走这里，`_reportProgress` 内部按 5 秒节流。
      // 好处：后台/暂停时天然不报（播放位置不再推进），也没有游离的定时器
      // （widget 测试里挂着 `Timer.periodic` 会以「Timer is still pending」失败）。
      if (value.isPlaying) unawaited(_reportProgress());
    }

    final error = value.error;
    final dramaId = _playingDramaId;
    if (error != null && dramaId != null) {
      state.runtime[dramaId] = (state.runtime[dramaId] ??
              const FeedItemRuntime())
          .copyWith(error: error, loading: false);
      state.playing.value = false;
      state.paused.value = true;
      return;
    }

    if (value.isCompleted && state.playing.value) {
      state.playing.value = false;
      unawaited(_onEpisodeEnd());
    }
  }

  int? get _currentDramaId {
    final item = state.current;
    return item?.id;
  }

  FeedItem? _itemOf(int dramaId) {
    for (final item in state.items) {
      if (item.id == dramaId) return item;
    }
    return null;
  }

  /// 单条的错误文案。`20802` 必须用「视频处理中」而不是故障文案（规格 `item_error`）。
  String _itemErrorMessage(Object e) {
    if (e is BizException) {
      switch (e.code) {
        case ErrorCode.episodeUnavailable:
          return '该剧已下架，可上滑跳过';
        case ErrorCode.videoNotReady:
          return '视频处理中，请稍后再试';
        case ErrorCode.dramaUnavailable:
          return '该剧暂不可看，可上滑跳过';
        default:
          return e.message;
      }
    }
    return describeError(e);
  }
}
