import 'dart:async';

import 'package:get/get.dart';

import '../../core/constants/error_code.dart';
import '../../core/network/api_exception.dart';
import '../../core/network/content_api.dart';
import '../../core/network/interaction_api.dart';
import '../../core/network/dio_client.dart';
import '../../core/network/models/content_models.dart';
import '../../core/network/models/play_models.dart';
import '../../core/network/play_api.dart';
import '../../core/network/trade_api.dart';
import '../../core/session/session_controller.dart';
import '../interaction/comment_sheet_view.dart';
import 'play_paywall_logic.dart';
import 'play_paywall_state.dart';
import 'play_player_state.dart';
import 'play_route.dart';
import 'playback_engine.dart';
import 'video_playback_engine.dart';

/// 播放页逻辑 —— 对应 `specs/play_player.yaml`，接真实 c05（凭证 + 进度上报）。
///
/// ## 规格硬线（逐条落地，别"顺手简化"）
/// 1. **地址只能来自凭证接口**（`episodeCredential`）；播放列表与密钥由播放器自己
///    带 `playUrl` 里的 query token 去取，**客户端不注入任何 header**、不代取密钥。
/// 2. **凭证有 2 小时有效期** —— 过期或失败时**销毁重建 controller 并 seek 回原进度**
///    （`VideoPlayerController` 不能换 URL，见 `docs/05` §4.2）。
/// 3. **每次拉播放列表都会重跑服务端闸门** —— seek 可能被拦：这时要以
///    **重新取凭证**的结果判定「是不是付费墙」，而不是把播放器错误当成崩溃。
/// 4. **进度每 5 秒上报一次**，用**独立定时器**（不依赖播放器回调）；
///    暂停 / 退出 / 切后台各补报一次。上报失败**不得打断播放**。
///    ⚠️ 服务端对同一 `(userId, dramaId)` 有 3 秒节流：窗口内**静默丢弃但仍返回 `code:0`**
///    —— 所以"没落库"不是失败，客户端不据此做任何 UI 反应。
/// 5. **「已看完」由客户端判定**：`position / duration > 0.9`，与上报共用同一份数据。
/// 6. `nextEpisodeId == null` = 已看完 → **不得再请求下一集**。
/// 7. **D7 配套**：连播撞到付费集**之前**给一次轻提示（不打断播放、不自动扣费、同一集只提示一次）。
/// 8. **付费墙是 `code:0` 的业务状态** → 渲染面板，**绝不弹错误 toast**。
/// 9. **两种进入模式**（`specs/play_player.yaml` 的 `route_arguments` / `auto_resume`）：
///    - `/play/:dramaId/:episodeId` —— **显式选集**。起播位只认 `arguments.startPositionMs`
///      （剧详情主按钮「继续观看」与观看历史两个入口才携带），缺省从 0 开始；
///    - `/play/:dramaId` —— **自动续播**。**只有**剧场 / 榜单 / 搜索 / 我的收藏四个入口走它：
///      起播集与起播位由本页用 c03 详情的 `resumeEpisodeId` / `resumeProgressMs` 解析
///      （[resolveAutoResumeStart]），不额外请求 c05 观看历史。
///    ⚠️ **剧详情宫格/主按钮**与**观看历史**一律显式带集，**不自动消费观看记录**；
///    推荐流**不进本路由**（它在页内用 c04 的 `firstEpisodeId` 直播）。
///
/// ## 轻互动（c06，已接线）
/// 点赞（**集维度**）/ 收藏（**剧维度**）/ 评论（面板）都接真实 c06：
/// - 未登录 → 本页统一的 `_askLogin` 门（不静默失败）；
/// - **写接口返回的计数直接用于更新 UI**（规格 `:27`）—— 不做本地 ±1；
/// - 点赞态没有初值来源（c03/c05 都不吐）→ `isLiked` 首帧 `null`，只影响图标选中态，
///   收藏态初值取 c03 详情的三态 `isFavorite`（`null` 不得当 false 渲染）。
/// 解锁 / 开通会员 / 充值属 c07（付费墙（提醒卡）本体是 B3）→ 已接。
///
/// ⚠️ **举报不在本页**（产品口径 2026-10）：原右侧互动栏第 5 颗「更多 → 举报本集」连同
/// `tapMore()` 一并移除 —— **本页（播放页）已无举报入口**；**剧维度**入口在**剧详情右上角**
/// （`ReportTargetType.drama`），**评论维度**入口在**评论行**（`ReportTargetType.comment`）。
/// 一次 c03 剧集详情请求的结果：详情 +（失败时的）服务端错误码与文案。
///
/// 之所以是返回值而不是实例字段：`_loadEpisodes()` 会被并发调用
/// （`boot()` 并行取数 / `openPicker()` 补拉 / 登录与发评论后重拉），
/// 用字段承接会让「迟到的 20601」被后一次调用清掉 → 兜底语义从
/// 「剧不存在（不可重试）」退化成「网络失败（可重试）」。
typedef EpisodesLoad = ({DramaDetail? detail, int? errorCode, String? errorMessage});

class PlayPlayerLogic extends GetxController {
  PlayPlayerLogic({
    PlayApi? api,
    ContentApi? contentApi,
    InteractionApi? interactionApi,
    PlaybackEngine? engine,
    bool Function()? isLoggedIn,
  }) : _api = api,
       _contentApi = contentApi,
       _interactionApi = interactionApi ?? _defaultInteractionApi(),
       _engine = engine ?? VideoPlaybackEngine(),
       _isLoggedIn = isLoggedIn ?? _defaultIsLoggedIn {
    _engine.addListener(_onEngineChanged);
  }

  final PlayApi? _api;
  final ContentApi? _contentApi;

  /// 轻互动（c06）。`InteractionApi` 已在 `lib/core/di/app_injector.dart` 全局注册，
  /// 所以这里默认从 DI 取 —— **不需要改 `app_pages.dart` 的 binding**（那是 Lead 的域）。
  final InteractionApi? _interactionApi;

  final PlaybackEngine _engine;
  final bool Function() _isLoggedIn;

  final state = PlayPlayerState();

  // ── 常量（照规格）────────────────────────────────────────────────────

  /// 进度上报间隔（`play_player`：每 5 秒一次）。
  static const int progressIntervalSeconds = 5;

  /// 自动连播倒计时（设计稿 `play_player.html`：6 秒后自动播放下一集）。
  static const int endCountdownSeconds = 6;

  /// D7 轻提示的提前量：距结尾还差 15 秒时给一次。
  static const int hintLeadMs = 15000;

  /// 「已看完」阈值（与服务端同口径：> 0.9）。
  static const double finishedRatio = 0.9;

  /// 凭证剩余不足 60 秒就主动重签（避免播放中途被 20804/20805 打断）。
  static const int ticketRefreshMarginSeconds = 60;

  // ── 页内变量 ─────────────────────────────────────────────────────────

  int dramaId = 0;
  int episodeId = 0;

  /// 起播位置（来自路由参数 / 观看历史条目 / **自动续播解析**）。
  int startPositionMs = 0;

  /// 是否处于**自动续播**模式（`/play/:dramaId`：路由只给剧、没给集）。
  ///
  /// 口径（产品 2026-10）：**只有**剧场 / 榜单 / 搜索 / 我的收藏四个入口走这条路；
  /// 剧详情宫格与主按钮、观看历史一律显式带 `episodeId`，**不自动续播**。
  /// 解析成功后置回 false（此后与显式选集模式完全同构）。
  bool _autoResume = false;

  /// 自动续播解析出的起播位（毫秒）。**只在引擎还没起来时**用作兜底 ——
  /// 「续播集是付费集 → 付费墙 → 解锁后重取凭证」这条路上引擎从未 load
  /// （`snapshot.position` 恒为 0），不兜底就会从 0 重播，与页面文案
  /// 「解锁后从本条继续播放」和规格 `auto_resume` 都相悖。
  int _resumePositionMs = 0;

  /// 请求序号：只允许最新一次请求写回（防迟到响应）。
  int _seq = 0;

  /// 剧集列表的请求序号 —— 与 [_seq] **分开**：`_loadEpisodes` 可能被并发调用
  /// （`boot()` 的并行取数 + `openPicker()` 的补拉），而它承载互动初值，
  /// 旧响应后落地会让点赞/收藏初值回退。用独立计数器才不会与凭证的守卫互相干扰。
  int _episodesSeq = 0;

  Timer? _ticker;
  int _ticks = 0;
  bool _refreshing = false;
  bool _recovering = false;
  String? _lastHandledError;

  /// D7 轻提示：同一集只提示一次。
  bool _hintShown = false;

  /// 用户已「取消自动播放」——**本集不再自动弹回结束浮层**。
  ///
  /// 否则播放器停在结尾（`completed == true`）时每一秒都会把浮层弹回来，
  /// 用户点掉一次又被弹一次。拖回进度后（不再 finished）自动复位。
  bool _endDismissed = false;

  /// 预取到的下一集是否可播（null = 未知 → **不提示**，宁可不提示也不误报）。
  bool? _nextCanPlay;
  Paywall? _nextPaywall;
  int? _nextEpNo;

  @override
  void onInit() {
    super.onInit();
    _readRouteArguments();
    unawaited(boot());
  }

  @override
  void onClose() {
    // 退出页面：停止播放 + 补报一次最终进度。
    unawaited(_reportProgress(force: true));
    _stopTicker();
    _engine.removeListener(_onEngineChanged);
    unawaited(_engine.dispose());
    super.onClose();
  }

  /// 引擎实例（视图渲染画面用；测试注入假实现）。
  PlaybackEngine get engine => _engine;

  /// 预取到的下一集集号（结束浮层展示「即将播放 第 N 集」；未知则 null）。
  int? get nextEpNo => _nextEpNo;


  // ══════════════════════════ 启动 / 切集 ══════════════════════════

  /// 拉凭证并起播（页面进入与切集都走它）。
  Future<void> boot() async {
    final api = _api;
    final seq = ++_seq;
    // ⚠️ 整页兜底态的复位必须放在**任何 early return 之前** —— 否则
    //    「播放服务未就绪」这条会把上一轮的兜底卡片留在屏幕上。
    _clearBlocked();
    if (api == null) {
      state.loading.value = false;
      state.networkError.value = '播放服务未就绪';
      return;
    }

    state.loading.value = true;
    state.networkError.value = null;

    // 剧集列表与播放**并行**取 —— `_loadEpisodes` 只依赖 `dramaId`（`onInit` 已就绪），
    // 不依赖凭证。串行会白白多等一个 RTT，而那段时间里 rail 的点赞/收藏态是「未知」
    // （详情还没到 → 显示成未选中），正是本批要根治的那类「显示与事实不符」。
    // 失败只影响选集面板与互动初值，不阻断播放。
    final episodesTask = _loadEpisodes();

    // ⚠️ **自动续播**（`/play/:dramaId`）必须先等 c03 详情：起播集与起播位都在它里面。
    //    显式选集模式（剧详情/观看历史）保持原来的「不等详情」。
    if (_autoResume) {
      final resolution = await _resolveAutoResume(episodesTask);
      if (seq != _seq) return; // 迟到响应：**连同兜底态一起丢弃**（`_resolveAutoResume` 不再写 state）
      final blocked = resolution.blocked;
      if (blocked != null) {
        // 播不了：写兜底态，**不取凭证**
        _block(blocked.title, blocked.message, retryable: blocked.retryable);
        state.loading.value = false;
        return;
      }
      final start = resolution.start!;
      episodeId = start.episodeId;
      startPositionMs = start.startPositionMs;
      _resumePositionMs = start.startPositionMs;
      _autoResume = false; // 之后与显式选集模式完全同构
    } else {
      episodesTask.ignore();
    }

    try {
      final credential = (await api.episodeCredential(episodeId)).unwrap();
      if (seq != _seq) return; // 迟到响应：丢弃
      state.credential.value = credential;

      if (credential.canPlay && (credential.playUrl?.isNotEmpty ?? false)) {
        await _startPlayback(credential, from: _initialPosition());
      } else {
        // ⚠️ 付费墙：`code:0` 的正常业务状态 —— 渲染面板，绝不 toast。
        _showPaywall(
          credential.paywall,
          episodeId: credential.episodeId,
          epNo: credential.epNo,
          blocking: true,
        );
        await _engine.unload();
      }
    } on BizException catch (e) {
      if (seq != _seq) return;
      _applyBizError(e);
    } catch (e) {
      if (seq != _seq) return;
      state.networkError.value = describeError(e);
    } finally {
      if (seq == _seq) state.loading.value = false;
    }
  }

  /// 自动续播模式下解析起播集与起播位（`/play/:dramaId`，见 `specs/play_player.yaml`
  /// 的 `auto_resume`）。
  ///
  /// 返回 `null` = **播不了**：此时 `state.blocked*` 已写好，调用方**不要再取凭证**。
  ///
  /// 数据来源是**本页已有的那次 c03 详情**（[episodesTask]，与选集列表/互动初值同一次请求）
  /// —— 不额外请求 c05 观看历史（那接口没有按剧过滤的能力）。
  /// 解析结果：要么给起播集与起播位，要么给出整页兜底态的内容。
  ///
  /// ⚠️ **本方法不写 state**：它内部要 await c03 详情，而调用方 `boot()` 的
  ///    `seq != _seq` 守卫在 await 之后。直接在这里写 `blocked*` 时，迟到的那次
  ///    boot 会把兜底卡片画到一个已经由新的 boot 正常起播的页面上。
  Future<
    ({
      ({int episodeId, int startPositionMs})? start,
      ({String title, String message, bool retryable})? blocked,
    })
  >
  _resolveAutoResume(Future<EpisodesLoad> episodesTask) async {
    if (dramaId <= 0) {
      // 路由参数缺失/非法 → 与「剧不存在」同态
      return (
        start: null,
        blocked: (
          title: '剧不存在或已下架',
          message: '链接可能已失效，返回上一页看看别的剧。',
          retryable: false,
        ),
      );
    }
    final load = await episodesTask;
    final detail = load.detail;
    if (detail == null) {
      final notFound = load.errorCode == ErrorCode.dramaUnavailable;
      final serverMessage = load.errorMessage;
      return (
        start: null,
        blocked: (
          title: notFound ? '剧不存在或已下架' : '加载失败',
          // 20601 用服务端文案，但**空串要兜住**（否则渲染成空标题）
          message: notFound
              ? ((serverMessage?.isNotEmpty ?? false)
                    ? serverMessage!
                    : '链接可能已失效，返回上一页看看别的剧。')
              : '剧集信息没拉到，请检查网络后重试。',
          retryable: !notFound,
        ),
      );
    }
    final start = resolveAutoResumeStart(detail);
    if (start == null) {
      // 剧在架但**一集可播的都没有**（增量集未过审）—— 与剧详情 `empty_episodes` 同口径
      return (
        start: null,
        blocked: (
          title: '暂无可播放的剧集',
          message: '这部剧已经上架，剧集还在审核中，敬请期待。',
          retryable: false,
        ),
      );
    }
    return (start: start, blocked: null);
  }

  /// 写入整页兜底态（自动续播专有）。
  void _block(String title, String message, {required bool retryable}) {
    state.blocked.value = true;
    state.blockedTitle.value = title;
    state.blockedMessage.value = message;
    state.blockedRetryable.value = retryable;
  }

  /// 复位整页兜底态（`blockedRetryable` 也要一起清 —— 它是四态里唯一
  /// 没有别处复位的字段）。
  void _clearBlocked() {
    state.blocked.value = false;
    state.blockedTitle.value = null;
    state.blockedMessage.value = null;
    state.blockedRetryable.value = false;
  }

  /// 切换集：**重新取凭证**，不是本地放行（`play_episode_picker` 硬线）。
  Future<void> switchToEpisode(int nextEpisodeId) async {
    if (nextEpisodeId <= 0 || nextEpisodeId == episodeId) {
      // 点击当前集：视为重新开始播放（规格 `interactions` 允许两种实现，取"重播"）
      await _restartCurrent();
      return;
    }
    await _reportProgress(force: true);
    _stopTicker();
    _resetPerEpisode();
    // ⚠️ 必须紧挨着 `_resetPerEpisode()`、中间**不能有 await** ——
    //    上面那句 `_reportProgress` 是真网络往返（登录态），会跨帧；
    //    若在那之前就清掉覆盖值，中间这几帧会回落到**旧集换集前**的详情值
    //    （刚点过赞的心形会先变空心、计数先少 1），属于可见的闪回。
    //    放在这里之后：那几帧仍显示旧集的**最新**状态，随后整体进入新集的初值。
    _resetEpisodeInteraction();
    episodeId = nextEpisodeId;
    startPositionMs = 0;
    await boot();
  }

  /// 重试（网络异常 / 处理中 / 凭证过期 / **自动续播兜底态**四个态共用）。
  Future<void> retry() async {
    state.networkError.value = null;
    state.notReady.value = false;
    state.ticketExpired.value = false;
    // 兜底态可重试时（详情拉取失败）`_autoResume` 仍为 true → `boot()` 会重新解析起播集
    _clearBlocked();
    final credential = state.credential.value;
    if (credential == null || !credential.canPlay) {
      await boot();
      return;
    }
    await _startPlayback(
      credential,
      from: _engine.snapshot.initialized
          ? _engine.snapshot.position
          : Duration(milliseconds: _resumePositionMs),
    );
  }

  Future<void> _restartCurrent() async {
    _endDismissed = false;
    state.endOverlayVisible.value = false;
    state.endCountdown.value = 0;
    state.finished.value = false;
    final credential = state.credential.value;
    if (credential == null) {
      await boot();
      return;
    }
    await _startPlayback(credential, from: Duration.zero);
  }

  // ══════════════════════════ 播放控制 ══════════════════════════

  /// 播放 / 暂停。**暂停时立即补报一次进度**（规格 `interactions`）。
  Future<void> togglePlay() async {
    if (state.playback.value.playing) {
      await _engine.pause();
      await _reportProgress(force: true);
    } else {
      // 在结尾浮层上按播放 → 从当前位置继续
      state.endOverlayVisible.value = false;
      state.endCountdown.value = 0;
      await _engine.play();
    }
    state.playback.value = _engine.snapshot;
  }

  /// 拖动进度。
  ///
  /// ⚠️ seek 会触发播放器**重新拉取播放列表**，从而再次过服务端闸门：
  /// 会员到期后此刻被拦是**正确行为** —— 引擎会报错，
  /// [_recoverFromEngine] 以「重新取凭证」的结果判定是不是付费墙。
  Future<void> seekTo(Duration position) async {
    if (!state.canPlayNow) return;
    await _engine.seekTo(position);
    state.playback.value = _engine.snapshot;
  }

  /// 点击画面：显隐控制层，**不切换播放状态**。
  void toggleControls() {
    state.controlsVisible.value = !state.controlsVisible.value;
  }

  /// 切后台：暂停播放并停止上报（`play_player` 的 `app_backgrounded`）。
  void onAppPaused() {
    if (state.playback.value.playing) {
      unawaited(_engine.pause());
      unawaited(_reportProgress(force: true));
    }
  }

  // ══════════════════════════ 选集面板 ══════════════════════════

  void openPicker() {
    // 打开面板时确保剧集列表已拉过（进入页面时已 best-effort 拉了一次）
    if (state.episodes.isEmpty && !state.episodesLoading.value) {
      _loadEpisodes().ignore();
    }
    state.pickerOpen.value = true;
  }

  void closePicker() => state.pickerOpen.value = false;

  /// 面板里点某一集：**加锁集也先切过去**，由付费墙承接（规格 `interactions`）。
  void selectEpisode(EpisodeItem episode) {
    state.pickerOpen.value = false;
    unawaited(switchToEpisode(episode.id));
  }

  // ══════════════════════════ D7 轻提示 / 连播 ══════════════════════════

  /// 「查看解锁方式」：展示**下一集**的付费墙数据（不自动扣费、不打断本集）。
  void openHintUnlock() {
    state.hintVisible.value = false;
    _showPaywall(_nextPaywall, episodeId: null, epNo: _nextEpNo, blocking: false);
  }

  /// 「稍后再说」：本集继续播，播完仍会正常进入付费墙态。
  void dismissHint() => state.hintVisible.value = false;

  /// 取消自动连播（本集不再自动弹回浮层）。
  void cancelAutoPlay() {
    _endDismissed = true;
    state.endOverlayVisible.value = false;
    state.endCountdown.value = 0;
  }

  /// 「立即播放下一集」。
  Future<void> playNextNow() => _playNext();

  /// 「重看本集」。
  Future<void> replayCurrent() => _restartCurrent();

  /// 「返回剧详情」。
  void backToDrama() {
    // 规格 `error_not_playable`：提供「返回剧详情」的出路
    if (dramaId > 0 && playRouteRegistered('/drama')) {
      Get.offNamed('/drama/$dramaId');
      return;
    }
    Get.back();
  }

  // ══════════════════════════ 付费墙提醒卡 ══════════════════════════

  /// 关闭付费墙提醒卡。
  ///
  /// ⚠️ 卡片没有固定的 X 按钮（常驻底部的「暂不解锁」是唯一出口），所以 blocking 语义仍由这里决定。
  ///
  /// - 卡住当前集（`blocking`）→ 等同「暂不观看」，离开播放页；
  /// - 只是 D7 提示里查看解锁方式 → 关掉面板，本集继续播。
  void closePaywall() {
    final blocking = state.paywallBlocking.value;
    state.paywall.value = null;
    state.paywallBlocking.value = false;
    if (blocking) {
      Get.back();
    }
  }

  /// 金币解锁本集（**B3 已接真实 c07**）。
  ///
  /// 流程：登录拦截 → `PlayPaywallLogic.unlock`（只传 episodeId，价格由服务端定）
  /// → 成功/已解锁 → **重新取播放凭证**（c05 闸门立刻放行）→ 继续播当前进度。
  void requestCoinUnlock() {
    if (!_isLoggedIn()) {
      _askLogin('unlock:${state.paywallEpisodeId.value ?? episodeId}');
      return;
    }
    unawaited(_unlockPaywallEpisode());
  }

  Future<void> _unlockPaywallEpisode() async {
    final target = state.paywallEpisodeId.value ?? episodeId;
    if (target <= 0) return;
    final outcome = await _paywallLogic.unlock(target);
    switch (outcome) {
      case PaywallUnlockOutcome.unlocked:
      case PaywallUnlockOutcome.alreadyPlayable:
      case PaywallUnlockOutcome.conflict:
        // 成功：关闭面板并**重新取凭证**（规格 navigation：留播放页并重取凭证）
        state.paywall.value = null;
        state.paywallBlocking.value = false;
        await _refreshCredential();
      case PaywallUnlockOutcome.insufficient:
        // 余额不足：保留面板（面板内展示文案 + 充值引导），余额展示保持服务端值
        break;
      case PaywallUnlockOutcome.notPlayable:
        // 内容不可播：提示并关闭面板（**未扣费**）
        state.paywall.value = null;
        state.paywallBlocking.value = false;
        state.notPlayable.value = true;
        state.notPlayableMessage.value =
            _paywallLogic.state.error.value ?? '本集暂不可播放';
      case PaywallUnlockOutcome.needLogin:
        _askLogin('unlock:$target');
      case PaywallUnlockOutcome.failed:
        // 网络/5xx：保留面板，面板内有「重试解锁」
        break;
    }
  }

  /// 开通 / 续费会员（**B3 已接真实 c07**：跳交易模块的会员页下单 + 模拟支付）。
  ///
  /// 返回后**重新取凭证**：若已成为会员，c05 闸门会直接放行并继续播放。
  void requestVip() {
    if (!_isLoggedIn()) {
      _askLogin('vip');
      return;
    }
    unawaited(_openTradePage(playVipPlansRoutePath, '开通会员页'));
  }

  /// 去充值（**B3 已接真实 c07**）。
  ///
  /// 返回后**重新取凭证**：付费墙会拿到最新的 `coinBalance`（规格：回到付费墙余额已刷新）。
  void requestRecharge() {
    if (!_isLoggedIn()) {
      _askLogin('recharge');
      return;
    }
    unawaited(_openTradePage(playCoinRechargeRoutePath, '金币充值页'));
  }

  /// **解锁在途被物理返回键拦下**：给一句解释（否则用户以为 App 卡死）。
  ///
  /// 由 view 的 `PopScope(canPop: !processing)` 在 `didPop == false` 时调用。
  void onLeaveBlocked() => _toast('提示', '解锁处理中，请稍候…');

  /// 跳到交易模块的页面；**未登记路由只提示**（不落 `/notfound`），返回后重取凭证。
  Future<void> _openTradePage(String route, String label) async {
    if (!playRouteRegistered(route)) {
      Get.snackbar('提示', '$label尚未注册路由，等 Lead 注册后即可进入');
      return;
    }
    await Get.toNamed(
      route,
      arguments: {
        'from': 'play',
        'episodeId': state.paywallEpisodeId.value ?? episodeId,
        'dramaId': dramaId,
      },
    );
    // 回来时对齐一次凭证：开通会员 / 充值到账 / 解锁都会让闸门结果变化
    if (state.paywall.value != null ||
        !(state.credential.value?.canPlay ?? true)) {
      await _refreshCredential();
    }
  }

  /// 面板内的「重试解锁」。
  void retryCoinUnlock() {
    if (_paywallLogic.state.processing.value) return;
    requestCoinUnlock();
  }

  /// 付费墙 logic（**解锁动作**的进行态与结果）。
  ///
  /// 面板的数据来自凭证响应的 `paywall`，所以这里只装配「解锁动作」这一个 logic：
  /// 有 Binding 时直接用，否则用 DI 里的 `TradeApi` 现装配（拿不到就降级为错误态，
  /// 与 B1/B2 的 Tab 视图同一套防御策略）。
  PlayPaywallLogic get _paywallLogic {
    if (Get.isRegistered<PlayPaywallLogic>()) {
      return Get.find<PlayPaywallLogic>();
    }
    final TradeApi? api = Get.isRegistered<TradeApi>()
        ? Get.find<TradeApi>()
        : null;
    return Get.put(PlayPaywallLogic(api));
  }

  /// 面板状态（view 用；与 [_paywallLogic] 同一实例）。
  PlayPaywallState get paywallState => _paywallLogic.state;

  // ══════════════════════════ 轻互动（c06）══════════════════════════

  /// 点赞 / 取消点赞（**集维度**）。
  ///
  /// ⚠️ 口径：
  /// - 未登录先登录（复用本页统一的 `_askLogin`，与本页其它入口一致）；
  /// - `isLiked == null`（未知）时按「点赞」发 —— 服务端幂等，不会重复计数；
  /// - 成功后用**服务端返回的 `likeCount`** 更新 UI（规格 `:27`），不本地 ±1；
  /// - 在途防连点（`state.likeSubmitting`）。
  Future<void> tapLike() async {
    if (!_isLoggedIn()) {
      _askLogin('点赞');
      return;
    }
    if (state.likeSubmitting.value) return;
    final api = _interactionApi;
    if (api == null) {
      _toast('提示', '互动服务未就绪');
      return;
    }
    final unliking = state.isLiked == true;
    // ⚠️ 记住这次请求归属的**集**：换集会重置 `state` 的覆盖值，但**在途响应**
    //    仍会在若干帧后落地。不判集的话，用户「在 A 集点赞 → 立刻切到 B」时，
    //    A 的 `liked` / `likeCount` 会被写进 B 的状态 —— B 上显示成「已点赞」，
    //    计数还是 A 的（例如 B 只有 3 个赞却显示 8912），正是本批要根治的那类错。
    final target = episodeId;
    state.likeSubmitting.value = true;
    try {
      final result = unliking
          ? (await api.unlike(target)).unwrap()
          : (await api.like({'episodeId': target})).unwrap();
      // 迟到响应：已经换集了 → 丢弃，不要污染当前集。
      // （服务端那边是幂等的、计数也没错，错的只是本地显示。）
      if (episodeId != target) return;
      state.isLikedOverride.value = result.liked;
      state.likeCountOverride.value = result.likeCount; // 服务端计数（变更后）
    } on BizException catch (e) {
      if (_isAuthError(e.code)) {
        _askLogin('点赞');
        return;
      }
      _toast(unliking ? '取消点赞失败' : '点赞失败', e.message);
    } catch (e) {
      _toast(unliking ? '取消点赞失败' : '点赞失败', describeError(e));
    } finally {
      state.likeSubmitting.value = false;
    }
  }

  /// 收藏 / 取消收藏（**剧维度** —— 播放器里收藏的也是整部剧，与剧详情同一份记录）。
  ///
  /// ⚠️ 初始 `isFavorite` 可能为 `null`（未登录 / c03 未吐）→ 按「收藏」发（幂等）；
  /// 成功后用服务端返回的 `favoriteCount` 更新 UI。
  Future<void> tapFavorite() async {
    if (!_isLoggedIn()) {
      _askLogin('收藏');
      return;
    }
    if (state.favoriteSubmitting.value) return;
    final api = _interactionApi;
    if (api == null) {
      _toast('提示', '互动服务未就绪');
      return;
    }
    final unfavoriting = state.isFavorite == true;
    state.favoriteSubmitting.value = true;
    try {
      final result = unfavoriting
          ? (await api.unfavorite(dramaId)).unwrap()
          : (await api.favorite({'dramaId': dramaId})).unwrap();
      state.favoriteOverride.value = result.favorited;
      state.favoriteCountOverride.value = result.favoriteCount;
      _toast(result.favorited ? '已收藏' : '已取消收藏', state.dramaTitle.value);
    } on BizException catch (e) {
      if (_isAuthError(e.code)) {
        _askLogin('收藏');
        return;
      }
      _toast(unfavoriting ? '取消收藏失败' : '收藏失败', e.message);
    } catch (e) {
      _toast(unfavoriting ? '取消收藏失败' : '收藏失败', describeError(e));
    } finally {
      state.favoriteSubmitting.value = false;
    }
  }

  /// 评论入口 → 唤起评论面板（**不是路由**，是 `Get.bottomSheet`）。
  ///
  /// 口径依据 `specs/interaction_comment_sheet.yaml`：
  /// - `:44` 「**浏览需登录**；发布、点赞、删除均需登录」
  /// - `:105-107` `guest` 态「可提示先登录后查看/发布」「不做静默失败」
  ///
  /// 所以**未登录先登录**（复用本页已有的 `_askLogin`，与其它入口一致），
  /// 不直接弹面板 —— 面板自身的 guest 态仍作为兜底保留。
  void tapComment() {
    if (!_isLoggedIn()) {
      _askLogin('评论');
      return;
    }
    // ⚠️ `commentCount` **要给**：c03 详情的剧集元素里就有这个字段
    //    （`DramaEpisodeVo.commentCount`）。我上一版曾误认为它没有、传了 `null`，
    //    导致面板头部白丢一个计数 —— 已更正。
    final episode = state.currentEpisode;
    showCommentSheet(
      episodeId: episodeId,
      episodeNo: episode?.epNo,
      commentCount: episode?.commentCount,
      // ⚠️ 发出一条评论后**重拉详情**，否则 rail 上的评论数是旧的
      //    （面板内自己 +1 了，但面板外读的是详情里的 `commentCount`）。
      //    只在**真发过**时重拉 —— 不像「关闭面板就重拉」那样每次白跑一个请求。
      onCommentPosted: () => _loadEpisodes().ignore(),
    );
  }

  void closeLoginDialog() => state.loginDialogVisible.value = false;

  /// 「去登录」：带 redirect 回本页与 intent（规格 `guest` 态）。
  Future<void> goLogin() async {
    state.loginDialogVisible.value = false;
    await Get.toNamed(
      '/login',
      arguments: {
        // ⚠️ **自动续播模式下起播集还没解析出来**（加载中就能点 rail → 走到这里，
        //    此时 `episodeId` 仍是 0）—— 必须回「只给剧」的模式，不能拼出
        //    `/play/{dramaId}/0`（3 段路由里 `episodeId` 是必填，靠 0 被拒绝才自愈是撞运气）。
        'redirect': _autoResume
            ? playResumePath(dramaId)
            : playPath(dramaId, episodeId),
        'intent': _pendingIntent ?? 'play',
        // 显式选集模式：把起播位一起带回，否则登录回来会从 0 重播
        if (startPositionMs > 0) 'startPositionMs': startPositionMs,
      },
    );
    // ⚠️ 登录回来**必须重拉剧集列表** —— 登录前拿到的是匿名详情，
    //    `episodes[].isLiked` 与 `DramaDetail.isFavorite` 都是 `null`。
    //    不重拉的话，用户登录后看到的仍是「未点赞 / 未收藏」，
    //    正好复现本批要根治的那个症状（明明赞过却显示未赞）。
    //    这与剧详情页 `toggleFavorite` 登录回来后 `load(refreshing: true)` 是同一口径。
    if (_isLoggedIn()) _loadEpisodes().ignore();
  }

  String? _pendingIntent;

  void _askLogin(String intent) {
    _pendingIntent = intent;
    state.loginDialogVisible.value = true;
  }

  // ══════════════════════════ 内部：播放生命周期 ══════════════════════════

  Future<void> _startPlayback(
    EpisodeCredential credential, {
    Duration? from,
  }) async {
    final url = credential.playUrl;
    if (url == null || url.isEmpty) return;

    state.paywall.value = null;
    state.paywallBlocking.value = false;
    state.notPlayable.value = false;
    state.notReady.value = false;
    state.ticketExpired.value = false;
    state.networkError.value = null;
    // 防御：整页兜底态也归「不能播」这一类，一旦起播就必须撤掉
    _clearBlocked();

    // ⚠️ `VideoPlayerController` 不能换 URL → 引擎内部销毁重建；
    //    这里负责把进度 seek 回去。
    await _engine.load(url);
    var snapshot = _engine.snapshot;
    if (snapshot.hasError) {
      await _recoverFromEngine(snapshot);
      return;
    }

    if (from != null && from > Duration.zero) {
      final total = snapshot.duration > Duration.zero
          ? snapshot.duration
          : Duration(milliseconds: credential.durationMs);
      final target = (total > Duration.zero && from >= total)
          ? Duration.zero
          : from;
      if (target > Duration.zero) {
        await _engine.seekTo(target);
        snapshot = _engine.snapshot;
      }
    }

    await _engine.play();
    state.playback.value = _engine.snapshot;
    _lastHandledError = null;
    _startTicker();
    unawaited(_prefetchNext());
  }

  void _onEngineChanged() {
    final snapshot = _engine.snapshot;
    state.playback.value = snapshot;
    if (snapshot.initialized) {
      state.networkError.value = null;
      state.ticketExpired.value = false;
    }
    if (snapshot.hasError && snapshot.errorDescription != _lastHandledError) {
      _lastHandledError = snapshot.errorDescription;
      unawaited(_recoverFromEngine(snapshot));
    }
  }

  /// 引擎报错后的恢复：**判据永远是"重新取凭证后的 `canPlay`"**。
  Future<void> _recoverFromEngine(PlaybackSnapshot snapshot) async {
    if (_recovering) return;
    _recovering = true;
    try {
      if (snapshot.permissionDenied) {
        // 权限类线索 → 重签 / 闸门判定（seek 被拦、token 过期都走这里）
        await _refreshCredential(resumeFrom: snapshot.position);
        return;
      }
      // 非权限类：网络异常 → 保留进度 + 提供重试
      state.networkError.value =
          snapshot.errorDescription ?? '播放失败，请重试';
      _stopTicker();
    } finally {
      _recovering = false;
    }
  }

  /// 重新取凭证并**从当前进度续播**（凭证过期 / seek 被拦 / 重试）。
  Future<void> _refreshCredential({Duration? resumeFrom}) async {
    final api = _api;
    if (api == null) return;
    if (_refreshing) return;
    _refreshing = true;
    // ⚠️ 引擎**从未起来**时（起播就被付费墙拦下 → 解锁 → 重取凭证）`snapshot.position`
    //    恒为 0，直接用它会从 0 重播、丢掉 `resumeProgressMs` / `startPositionMs` ——
    //    与页面文案「解锁后从本条继续播放」和规格 `auto_resume` 都相悖。
    final position =
        resumeFrom ??
        (!_engine.snapshot.initialized && _resumePositionMs > 0
            ? Duration(milliseconds: _resumePositionMs)
            : _engine.snapshot.position);
    try {
      final fresh = (await api.episodeCredential(episodeId)).unwrap();
      state.credential.value = fresh;
      if (fresh.canPlay && (fresh.playUrl?.isNotEmpty ?? false)) {
        await _startPlayback(fresh, from: position);
        return;
      }
      // 闸门拒绝（VIP 到期 / 已下架由 20801 分支处理；这里是未解锁等）
      _showPaywall(
        fresh.paywall,
        episodeId: fresh.episodeId,
        epNo: fresh.epNo,
        blocking: true,
      );
      await _engine.pause();
      _stopTicker();
    } on BizException catch (e) {
      _applyBizError(e);
      _stopTicker();
    } catch (_) {
      // 规格 error_token_expired：重签仍失败 → 提示「播放凭证已过期，请重试」并保留进度
      state.ticketExpired.value = true;
      _stopTicker();
    } finally {
      _refreshing = false;
    }
  }

  void _applyBizError(BizException e) {
    if (e.code == ErrorCode.episodeUnavailable) {
      // 20801：本集已下架 / 不存在 —— **不重复重试同一集**
      state.notPlayable.value = true;
      state.notPlayableMessage.value = e.message;
      state.credential.value = null;
      return;
    }
    if (e.code == ErrorCode.videoNotReady) {
      // 20802：视频处理中（正常状态而非故障）
      state.notReady.value = true;
      return;
    }
    state.networkError.value = e.message;
  }

  void _showPaywall(
    Paywall? paywall, {
    required int? episodeId,
    required int? epNo,
    required bool blocking,
  }) {
    if (paywall == null) {
      // 没有付费数据却又不能播：只能按"内容不可用"处理，绝不弹付费墙骗用户
      state.notPlayable.value = true;
      state.notPlayableMessage.value = '本集暂不可播放';
      return;
    }
    state.paywall.value = paywall;
    state.paywallEpisodeId.value = episodeId;
    state.paywallEpNo.value = epNo;
    state.paywallBlocking.value = blocking;
    // 新面板/换集：清掉上一集的解锁动作态（错误、余额不足标记、最后一次结果）
    _paywallLogic.state.reset();
  }

  // ══════════════════════════ 内部：定时器（上报 / 重签 / 提示 / 连播）══

  void _startTicker() {
    _ticker ??= Timer.periodic(const Duration(seconds: 1), (_) => _onTick());
  }

  void _stopTicker() {
    _ticker?.cancel();
    _ticker = null;
    _ticks = 0;
  }

  void _onTick() {
    final snapshot = _engine.snapshot;
    state.playback.value = snapshot;
    _ticks += 1;

    // ① 每 5 秒上报一次（独立定时器，不依赖播放器回调）
    if (_ticks % progressIntervalSeconds == 0) {
      unawaited(_reportProgress());
    }

    // ② 凭证快到期 → 主动重签并续播
    final expiresAt = state.credential.value?.expiresAt;
    if (expiresAt != null &&
        DateTime.now()
            .add(const Duration(seconds: ticketRefreshMarginSeconds))
            .isAfter(expiresAt.toLocal())) {
      unawaited(_refreshCredential());
    }

    // ③ D7 轻提示（一次）
    _checkPrePaywallHint(snapshot);

    // ④ 已看完 / 自动连播
    _checkEnd(snapshot);

    // ⑤ 结束浮层的自动连播倒计时：走到 0 就自动请求下一集
    if (state.endOverlayVisible.value && state.endCountdown.value > 0) {
      state.endCountdown.value -= 1;
      if (state.endCountdown.value == 0) unawaited(_playNext());
    }
  }

  void _checkPrePaywallHint(PlaybackSnapshot snapshot) {
    if (_hintShown || state.hintVisible.value) return;
    if (_nextCanPlay != false) return; // 未知或可播 → 不提示
    if (!snapshot.initialized || state.paywall.value != null) return;
    final totalMs = state.effectiveDurationMs;
    if (totalMs <= 0) return;
    final remainMs = totalMs - snapshot.position.inMilliseconds;
    if (remainMs <= hintLeadMs && remainMs > 0) {
      // 在撞墙**之前**给一次轻提示：不遮挡主体、不打断播放、不自动扣费
      _hintShown = true;
      state.hintVisible.value = true;
    }
  }

  void _checkEnd(PlaybackSnapshot snapshot) {
    if (!snapshot.initialized) return;
    final finished = snapshot.completed || snapshot.ratio > finishedRatio;
    if (!finished) {
      // 拖回未看完区间 → 允许下次再看完时重新提示
      _endDismissed = false;
      return;
    }
    state.finished.value = true;
    if (_endDismissed || state.endOverlayVisible.value) {
      return;
    }
    state.endOverlayVisible.value = true;
    if (state.hasNextEpisode) {
      state.endCountdown.value = endCountdownSeconds;
    } else {
      // nextEpisodeId 为 null = 已看完：**不请求下一集**
      state.endCountdown.value = 0;
    }
  }

  Future<void> _playNext() async {
    final nextId = state.credential.value?.nextEpisodeId;
    if (nextId == null) return; // 已看完：不得再请求下一集
    state.endOverlayVisible.value = false;
    state.endCountdown.value = 0;
    await switchToEpisode(nextId);
  }

  // ══════════════════════════ 内部：进度上报 ══════════════════════════

  Future<void> _reportProgress({bool force = false}) async {
    final api = _api;
    final credential = state.credential.value;
    if (api == null || credential == null) return;
    // 需登录；未登录没有历史可存（登录后回到本页会补报一次）
    if (!_isLoggedIn()) return;
    final durationMs = state.effectiveDurationMs;
    if (durationMs <= 0) return;
    final progressMs = _engine.snapshot.position.inMilliseconds
        .clamp(0, durationMs)
        .toInt();
    if (!force && progressMs <= 0) return;
    try {
      await api.reportProgress(
        ReportProgressRequest(
          dramaId: dramaId,
          episodeId: episodeId,
          progressMs: progressMs,
          durationMs: durationMs,
        ),
      );
    } catch (_) {
      // ⚠️ 静默：规格 error_network「上报失败不得打断播放」。
      //    服务端 3 秒窗口内的静默丢弃同样返回 code:0 ——「没落库」不是失败。
      //    ⚠️ 这里**绝不打日志**（playUrl/凭证不进任何日志与埋点）。
    }
  }

  // ══════════════════════════ 内部：剧集列表 / 下一集预取 ══════════════════════════

  /// 换集：清掉**上一集**的点赞态与计数（**剧维度**的收藏绝不动 —— 收藏是整部剧）。
  ///
  /// ⚠️ 只清 `*Override`（写接口的返回值），**不清详情初值** ——
  /// `isLiked` / `likeCount` 是跟随 `currentEpisode` 的 getter，
  /// 清掉覆盖值后会自动回落到**新那一集**的详情值。
  void _resetEpisodeInteraction() {
    state.isLikedOverride.value = null;
    state.likeCountOverride.value = null;
  }

  /// 拉 c03 详情：**选集列表 + 互动初值 + 自动续播的起播依据**（同一个响应）。
  ///
  /// 返回 [EpisodesLoad]（详情 + 失败时的服务端错误码/文案）—— **自动续播模式要 await
  /// 它**来解析起播集；显式选集模式是 fire-and-forget（失败只影响选集面板与互动初值，
  /// 不阻断播放）。
  ///
  /// ⚠️ 错误码/文案**随返回值走**，不再用实例字段承接：本方法可能被并发调用
  /// （`boot()` 的并行取数 + `openPicker()` 补拉 + 登录/发评论后的重拉），
  /// 实例字段会被后一次调用清空，导致「迟到的 20601」被读成「网络失败（可重试）」——
  /// 而这两者的兜底语义完全不同（`play_player.yaml` 的 `auto_resume.rules`）。
  Future<EpisodesLoad> _loadEpisodes() async {
    final api = _contentApi;
    if (api == null || dramaId <= 0) {
      return (detail: null, errorCode: null, errorMessage: null);
    }
    // ⚠️ 防迟到：本方法可能被并发调用（`boot()` 的并行取数 + `openPicker()` 的补拉），
    //    而它现在**承载互动初值**（`dramaIsFavorite` / `dramasFavoriteCount` /
    //    `episodes[].isLiked`）—— 让旧响应后落地会把初值回退成旧的，
    //    从「面板闪一下」升级成「点赞/收藏态回退」。用独立计数器，不与 `boot()` 的 `_seq` 混。
    final seq = ++_episodesSeq;
    state.episodesLoading.value = true;
    state.episodesError.value = null;
    try {
      final detail = (await api.dramaDetail(dramaId)).unwrap();
      if (seq != _episodesSeq) {
        // 迟到响应：不写 state，但详情仍可用（调用方拿去解析起播集）
        return (detail: detail, errorCode: null, errorMessage: null);
      }
      state.dramaTitle.value = detail.title;
      state.freeEpisodeCount.value = detail.freeEpisodeCount;
      state.episodePriceCoin.value = detail.episodePriceCoin;
      // ⚠️ 集数一律以数组长度为准（`totalEpisodes` 可能更大，绝不补空位）
      state.episodes.assignAll(detail.episodes);
      // 收藏是**剧维度**的初值：三态 `isFavorite`（null = 未登录/未知）+ 整剧收藏数
      // （`favoriteCount` **恒为整数、无 null** —— 详情页动作前也要显示数字，只能来自这里）
      state.dramaIsFavorite.value = detail.isFavorite;
      state.dramaFavoriteCount.value = detail.favoriteCount;
      return (detail: detail, errorCode: null, errorMessage: null);
    } on BizException catch (e) {
      // 20601 等业务码要随结果返回：自动续播的兜底态靠它区分「剧不存在」与「网络失败」
      if (seq == _episodesSeq) state.episodesError.value = e.message;
      return (detail: null, errorCode: e.code, errorMessage: e.message);
    } catch (e) {
      final message = describeError(e);
      if (seq == _episodesSeq) state.episodesError.value = message;
      return (detail: null, errorCode: null, errorMessage: message);
    } finally {
      if (seq == _episodesSeq) state.episodesLoading.value = false;
    }
  }

  /// 预取下一集凭证 —— **只为 D7 轻提示**判断"下一集是否需要付费"。
  ///
  /// 自动连播会**重新取一次凭证**（闸门要重跑），不复用这里的预取结果。
  Future<void> _prefetchNext() async {
    final api = _api;
    final nextId = state.credential.value?.nextEpisodeId;
    _nextCanPlay = null;
    _nextPaywall = null;
    _nextEpNo = null;
    if (api == null || nextId == null) return; // null = 已看完，不请求下一集
    try {
      final next = (await api.episodeCredential(nextId)).unwrap();
      _nextCanPlay = next.canPlay;
      _nextPaywall = next.paywall;
      _nextEpNo = next.epNo;
    } catch (_) {
      // 预取失败 → 保持"未知"：不提示（宁可不提示，也不误报下一集要付费）
    }
  }

  // ══════════════════════════ 内部：路由参数 / 重置 ══════════════════════════

  Duration? _initialPosition() {
    if (startPositionMs <= 0) return null;
    return Duration(milliseconds: startPositionMs);
  }

  void _resetPerEpisode() {
    state.credential.value = null;
    state.playback.value = PlaybackSnapshot.idle;
    state.paywall.value = null;
    state.paywallBlocking.value = false;
    state.paywallEpisodeId.value = null;
    state.paywallEpNo.value = null;
    state.hintVisible.value = false;
    state.endOverlayVisible.value = false;
    state.endCountdown.value = 0;
    state.finished.value = false;
    state.notPlayable.value = false;
    state.notPlayableMessage.value = null;
    state.notReady.value = false;
    state.ticketExpired.value = false;
    state.networkError.value = null;
    // ⚠️ 整页兜底态也是「每集状态」的一部分：漏清会让换集后残留上一集的兜底卡片
    //    （`blockedRetryable` 除了 `_block()` 没有任何别的写入点，最容易漏）
    _clearBlocked();
    _hintShown = false;
    _endDismissed = false;
    _nextCanPlay = null;
    _nextPaywall = null;
    _nextEpNo = null;
    _lastHandledError = null;
    _resumePositionMs = 0;
  }

  void _readRouteArguments() {
    // ⚠️ 只认路由里的实名参数（`dramaId` / `episodeId`）：规格 `route_arguments`
    //    明确「**不接受别的别名 key**」。以前的 `id` 兜底既多余又危险 ——
    //    调用方一旦在 arguments 里带 `id`，它会被同时读成 dramaId 与 episodeId，
    //    静默把自动续播模式关掉（退化成「播 id 那一集」）。
    dramaId = _readPositiveInt(const ['dramaId']);
    episodeId = _readPositiveInt(const ['episodeId']);
    // ⚠️ `episodeId` 缺省（`/play/:dramaId`）= **自动续播**模式：起播集与起播位在 `boot()`
    //    里用 c03 详情的 `resumeEpisodeId` / `resumeProgressMs` 解析。
    //    只有剧场 / 榜单 / 搜索 / 我的收藏四入口走这条（产品口径 2026-10）；
    //    显式带集的路由（剧详情宫格/主按钮、观看历史）行为完全不变。
    _autoResume = episodeId <= 0;
    // ⚠️ 起播位置**只认这一个 key**（`play_player.yaml` 的 `route_arguments`）：
    //    剧详情主按钮与观看历史列表都传 `startPositionMs` —— 正是「用户显式确认续播」
    //    的两个入口。**自动续播模式下不接受这个 key**（起播位由本页解析），也不接受别的别名。
    startPositionMs = _readNonNegativeInt(const ['startPositionMs']);
    // 显式模式：起播位同样是「引擎没起来时要兜住的位置」（付费墙→解锁→重取凭证）
    _resumePositionMs = startPositionMs;
  }

  int _readPositiveInt(List<String> keys) {
    for (final key in keys) {
      final parsed = int.tryParse(Get.parameters[key] ?? '');
      if (parsed != null && parsed > 0) return parsed;
    }
    final args = Get.arguments;
    if (args is Map) {
      for (final key in keys) {
        final raw = args[key];
        if (raw is int && raw > 0) return raw;
        if (raw is String) {
          final parsed = int.tryParse(raw);
          if (parsed != null && parsed > 0) return parsed;
        }
      }
    }
    return 0;
  }

  int _readNonNegativeInt(List<String> keys) {
    final args = Get.arguments;
    if (args is Map) {
      for (final key in keys) {
        final raw = args[key];
        if (raw is int && raw >= 0) return raw;
        if (raw is String) {
          final parsed = int.tryParse(raw);
          if (parsed != null && parsed >= 0) return parsed;
        }
      }
    }
    return 0;
  }

  /// 20003/20004 → 当未登录处理（走本页登录门，而不是弹一个看不懂的错误）。
  static bool _isAuthError(int code) =>
      code == ErrorCode.unauthorized || code == ErrorCode.accountDisabled;


  /// 轻提示 —— **提示是 UI 副作用**：没有挂载 UI（纯逻辑单测、页面已卸载）时直接跳过，
  /// 否则 GetX 的 snackbar 队列会抛**异步未捕获异常**，把业务结果一起带崩。
  void _toast(String title, String message) {
    if (Get.context == null) return;
    Get.snackbar(title, message);
  }

  static InteractionApi? _defaultInteractionApi() {
    if (Get.isRegistered<InteractionApi>()) return Get.find<InteractionApi>();
    return null;
  }

  static bool _defaultIsLoggedIn() {
    if (Get.isRegistered<SessionController>()) {
      return Get.find<SessionController>().isLoggedIn;
    }
    return false;
  }
}

/// **自动续播**的起播决策 —— 纯函数（无 IO、无状态），口径见 `specs/play_player.yaml`
/// 的 `auto_resume`，直接单测它比驱动整页便宜。
///
/// 输入 c03 详情，输出 `(episodeId, startPositionMs)`；返回 `null` = **无可播集**
/// （调用方据此走整页兜底态，且**不请求播放凭证**）。
///
/// 规则（产品口径 2026-10）：
/// 1. `resumeEpisodeId` 命中 `episodes[]`（数组**只含已上线集**）→ 用该集；
///    无历史（含未登录 —— c03 不给 resume 字段）或历史集已下线 → **第 1 集从 0 开始**；
/// 2. 命中续播集时：`resumeProgressMs / durationMs > 0.9`（**已看完**）→ **重看该集（从 0）**，
///    否则 seek 到 `resumeProgressMs`。
({int episodeId, int startPositionMs})? resolveAutoResumeStart(
  DramaDetail detail,
) {
  final episodes = detail.episodes;
  if (episodes.isEmpty) return null; // 剧在架但一集可播的都没有

  EpisodeItem? target;
  final resumeEpisodeId = detail.resumeEpisodeId;
  if (resumeEpisodeId != null) {
    for (final episode in episodes) {
      if (episode.id == resumeEpisodeId) {
        target = episode;
        break;
      }
    }
  }
  // 无历史 / 历史集已不在线 → 第 1 集（服务端已按集号升序）从 0 开始
  if (target == null) return (episodeId: episodes.first.id, startPositionMs: 0);

  final progressMs = detail.resumeProgressMs ?? 0;
  final durationMs = target.durationMs;
  final finished =
      durationMs > 0 && progressMs / durationMs > PlayPlayerLogic.finishedRatio;
  return (
    episodeId: target.id,
    startPositionMs: (finished || progressMs <= 0) ? 0 : progressMs,
  );
}
