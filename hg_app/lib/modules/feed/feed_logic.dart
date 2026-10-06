import 'dart:async';

import 'package:get/get.dart';

import '../../core/constants/error_code.dart';
import '../../core/network/api_exception.dart';
import '../../core/network/content_api.dart';
import '../../core/network/dio_client.dart';
import '../../core/network/models/play_models.dart';
import '../../core/network/play_api.dart';
import '../../core/session/session_controller.dart';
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
    FeedPlayerFactory? playerFactory,
  }) : _playerFactory = playerFactory ?? const VideoPlayerFeedPlayerFactory();

  final FeedApi? _api;
  final PlayApi? _play;
  final ContentApi? _content;
  final SessionController? _session;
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

  /// dramaId → 首集 id。
  ///
  /// c04 **只给续播集**，从不给首集 id；无观看记录时按规格「无记录则第 1 集」，
  /// 用 c03 详情（只含 ONLINE 的集）取。取到了才缓存 —— **失败不缓存**，
  /// 下次重试还能再问一次。
  final Map<int, int?> _firstEpisode = <int, int?>{};

  /// 已经成功取过 c03 详情的剧（失败不进这里，允许重试）。
  final Set<int> _metaLoaded = <int>{};

  /// 每条剧上次上报进度的时刻（5 秒节流，按剧分别记）。
  final Map<int, DateTime> _lastReportAt = <int, DateTime>{};

  /// 当前播放器实际承载的是哪部剧（换剧时必须重新 `load`，否则会继续放上一条）。
  int? _playingDramaId;

  bool _wasPlayingBeforeBackground = false;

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
  Future<void> retryItem() async {
    final dramaId = _currentDramaId;
    if (dramaId == null) return;
    await _ensureCredential(dramaId, playNow: true, force: true);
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
      final episodeId = await _resolveEpisodeId(item);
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

  /// 解析「该从哪一集起播」。**三级，顺序不能变**：
  ///
  /// 1. `resumeEpisodeId` —— 看过就从那一集继续（规格 `ready_playing` 的第一条）
  /// 2. `firstEpisodeId` —— 服务端在 c04 条目里直接给的首集（`c04-feed.md` §5.9）；
  ///    **命中就不再打 c03 详情**，这是消除首页 N+1 的关键一步
  /// 3. 兜底：`firstEpisodeId` 为 `null`（该剧当前没有 `ONLINE` 的集，或老版本服务端）
  ///    → 才去问一次 c03 详情。**这条降级路径必须留着**（字段可空）
  Future<int?> _resolveEpisodeId(FeedItem item) async {
    final preferred = item.preferredEpisodeId; // resumeEpisodeId ?? firstEpisodeId
    if (preferred != null) return preferred;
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
    await player.load(
      Uri.parse(playUrl),
      startAt: _startOffsetFor(dramaId, credential),
    );
    state.playing.value = true;
    state.paused.value = false;
    state.stageBadge.value = '';
  }

  /// 「接着上次看」
  /// —— 只有**正好续播同一集**时才生效；剧内连播换集、换剧都从头开始。
  Duration _startOffsetFor(int dramaId, EpisodeCredential credential) {
    final item = _itemOf(dramaId);
    if (item == null || item.resumeEpisodeId != credential.episodeId) {
      return Duration.zero;
    }
    final ms = item.resumeProgressMs ?? 0;
    return ms > 0 ? Duration(milliseconds: ms) : Duration.zero;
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
    await _player?.play();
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

  /// B3 接线点：解锁成功后**在本条继续播放**（不换剧）。
  ///
  /// 本期没有解锁接口（c07 在 B3），所以这里只提供「重取当前集凭证并起播」的动作；
  /// 付费面板的「开通会员 / 金币解锁」按钮在 B3 里调它，即完成规格
  /// `paywall` 的「解锁后在当前条目继续播放」。
  Future<void> continueCurrentEpisode() async {
    final dramaId = _currentDramaId;
    if (dramaId == null) return;
    await _ensureCredential(dramaId, playNow: true, force: true);
  }

  /// 关掉付费面板：**停在这一条**（不换剧、不自动播）。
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

  // ══════════════════════════ ④ 进度上报与生命周期 ══════════════════════════

  /// 上报观看进度。**未登录不上报**（接口需登录）—— 规格 `guest` 的「进度上报触发登录」
  /// 落在显式互动（点赞/收藏/评论）上，静默的后台上报不该把正在看免费集的用户弹去登录页。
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

    final now = DateTime.now();
    final last = _lastReportAt[dramaId];
    if (!force && last != null && now.difference(last) < reportInterval) return;
    _lastReportAt[dramaId] = now;

    try {
      await play.reportProgress(
        ReportProgressRequest(
          dramaId: dramaId,
          episodeId: episodeId,
          progressMs: value.position.inMilliseconds,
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
    if (state.paywall.value != null) return;
    await _player?.play();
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
