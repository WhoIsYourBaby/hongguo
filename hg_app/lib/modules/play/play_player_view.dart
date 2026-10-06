import 'dart:async';

import 'package:flutter/material.dart';
import 'package:get/get.dart';

import '../../core/network/content_api.dart';
import '../../core/network/play_api.dart';
import '../../core/theme/yemei_colors.dart';
import '../../core/theme/yemei_radius.dart';
import '../../core/theme/yemei_spacing.dart';
import '../../core/theme/yemei_typography.dart';
import 'play_episode_picker_sheet.dart';
import 'play_format.dart';
import 'play_paywall_panel.dart';
import 'play_player_logic.dart';
import 'play_player_state.dart';

/// 播放页 —— 全屏沉浸，对应 `specs/play_player.yaml`，视觉按
/// `design/od/play_player.html`。
///
/// ## 结构（从上到下、从后到前）
/// 全屏画面（引擎提供）→ 上下 scrim → 点击区 → 加载/缓冲指示 → 右侧互动栏
/// → 控制层（返回 / 剧名 / 集号 / 进度条 / 播放暂停）→ D7 轻提示
/// → 一集结束浮层 → 付费墙面板 / 错误态浮层 → 选集面板 → 互动登录拦截。
///
/// ## 契约硬线
/// - 播放地址**只来自凭证接口**；播放列表与密钥由播放器自己取，
///   **不注入任何 header、不预取密钥**（`docs/05` §4.1）；
/// - **付费墙渲染成面板，绝不弹错误 toast**；
/// - 拖动进度可能触发重新拉播放列表而被闸门拦下 —— 由 logic 以
///   「重新取凭证」的结果判定成**付费墙**，不是崩溃/黑屏。
class PlayPlayerView extends StatefulWidget {
  const PlayPlayerView({super.key});

  @override
  State<PlayPlayerView> createState() => _PlayPlayerViewState();
}

class _PlayPlayerViewState extends State<PlayPlayerView>
    with WidgetsBindingObserver {
  late final PlayPlayerLogic _logic;

  /// 控制层自动隐藏（设计稿：播放中数秒无操作自动隐藏）。
  Timer? _autoHide;
  bool _dragging = false;
  double _dragValue = 0;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    if (Get.isRegistered<PlayPlayerLogic>()) {
      _logic = Get.find<PlayPlayerLogic>();
    } else {
      // DI 缺失时降级为「服务未就绪」而不是抛异常（与 B1 同构）
      _logic = Get.put(
        PlayPlayerLogic(
          api: Get.isRegistered<PlayApi>() ? Get.find<PlayApi>() : null,
          contentApi: Get.isRegistered<ContentApi>()
              ? Get.find<ContentApi>()
              : null,
        ),
      );
    }
    _scheduleAutoHide();
  }

  @override
  void dispose() {
    _autoHide?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    // 切后台：暂停播放并停止上报（规格 `app_backgrounded`）
    if (state != AppLifecycleState.resumed) _logic.onAppPaused();
  }

  /// 控制层显示后 4 秒无操作自动隐藏（播放中才隐藏）。
  void _scheduleAutoHide() {
    _autoHide?.cancel();
    if (!_logic.state.controlsVisible.value) return;
    if (!_logic.state.playback.value.playing) return;
    _autoHide = Timer(const Duration(seconds: 4), () {
      if (!mounted) return;
      _logic.state.controlsVisible.value = false;
    });
  }

  void _onTapSurface() {
    _logic.toggleControls();
    _scheduleAutoHide();
  }

  @override
  Widget build(BuildContext context) {
    // 黑底：竖屏沉浸；画面用引擎返回的 surface 居中铺满
    return Scaffold(
      backgroundColor: YemeiColors.ink,
      body: Obx(() {
        final state = _logic.state;
        final paywall = state.paywall.value;
        return Stack(
          key: const Key('play-frame'),
          children: [
            Positioned.fill(
              child: ColoredBox(
                color: YemeiColors.ink,
                child: Center(
                  child: _logic.engine.buildSurface(context),
                ),
              ),
            ),
            Positioned.fill(
              child: IgnorePointer(
                child: Column(
                  children: [
                    Container(
                      height: MediaQuery.sizeOf(context).height * 0.28,
                      decoration: const BoxDecoration(
                        gradient: LinearGradient(
                          begin: Alignment.topCenter,
                          end: Alignment.bottomCenter,
                          colors: [Color(0xC70B0A0E), Color(0x000B0A0E)],
                        ),
                      ),
                    ),
                    const Spacer(),
                    Container(
                      height: MediaQuery.sizeOf(context).height * 0.4,
                      decoration: const BoxDecoration(
                        gradient: LinearGradient(
                          begin: Alignment.bottomCenter,
                          end: Alignment.topCenter,
                          colors: [YemeiColors.ink, Color(0x000B0A0E)],
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
            // 点击区：显隐控制层，不做播放状态切换
            Positioned.fill(
              child: GestureDetector(
                key: const Key('play-tap-zone'),
                behavior: HitTestBehavior.opaque,
                onTap: _onTapSurface,
              ),
            ),

            if (state.loading.value) _buildBoot(state),
            // ⚠️ 必须**条件加入**：`_buildBuffering` 返回 `Positioned.fill`，
            //    但若让它返回 `SizedBox.shrink()` 作为 **非定位子节点**，
            //    `Stack` 会退化成「按非定位子节点撑开」→ 整个 Stack 塌成 0×0，
            //    所有 `bottom/right` 定位子节点全部跑到屏幕外（测试里表现为
            //    tap 命不中、`getRect` 全是负坐标）。
            if (!state.loading.value && state.playback.value.buffering)
              _buildBuffering(state),
            _buildRail(state),
            if (state.controlsVisible.value) _buildControls(state),
            if (state.hintVisible.value) _buildHint(state),
            if (state.endOverlayVisible.value) _buildEndOverlay(state),

            if (state.notPlayable.value) _buildGone(state),
            if (state.notReady.value) _buildProcessing(),
            if (state.ticketExpired.value) _buildTicketExpired(state),
            if (state.networkError.value != null) _buildNetwork(state),

            if (paywall != null)
              PlayPaywallPanel(
                paywall: paywall,
                epNo: state.paywallEpNo.value,
                onVip: _logic.requestVip,
                onCoinUnlock: _logic.requestCoinUnlock,
                onRecharge: _logic.requestRecharge,
                onClose: _logic.closePaywall,
                // ⚠️ 在同一个 Obx 闭包内读这几个 Rx：订阅才建立得起来
                processing: _logic.paywallState.processing.value,
                errorMessage: _logic.paywallState.error.value,
                insufficient: _logic.paywallState.insufficient.value,
                onRetryUnlock: _logic.retryCoinUnlock,
              ),

            if (state.pickerOpen.value)
              PlayEpisodePickerSheet(
                episodes: state.episodes,
                currentEpisodeId: state.credential.value?.episodeId,
                dramaTitle: state.dramaTitle.value,
                loading: state.episodesLoading.value,
                error: state.episodesError.value,
                freeEpisodeCount: state.freeEpisodeCount.value,
                episodePriceCoin: state.episodePriceCoin.value,
                onSelect: _logic.selectEpisode,
                onClose: _logic.closePicker,
                onRetry: () => unawaited(_logic.boot()),
              ),

            if (state.loginDialogVisible.value) _buildLoginDialog(),
          ],
        );
      }),
    );
  }

  // ══════════════════════════ 加载 / 缓冲 ══════════════════════════

  Widget _buildBoot(PlayPlayerState state) {
    return Positioned.fill(
      key: const Key('play-boot'),
      child: ColoredBox(
        color: const Color(0xC70B0A0E),
        child: Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const SizedBox(
                width: 26,
                height: 26,
                child: CircularProgressIndicator(
                  strokeWidth: 2,
                  color: YemeiColors.silver,
                ),
              ),
              const SizedBox(height: YemeiSpacing.compact),
              const Text(
                '正在加载播放凭证…',
                style: TextStyle(color: YemeiColors.silver, fontSize: 13),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildBuffering(PlayPlayerState state) {
    return Positioned.fill(
      key: const Key('play-buffering'),
      child: IgnorePointer(
        child: Center(
          child: Container(
            padding: const EdgeInsets.symmetric(
              horizontal: YemeiSpacing.md,
              vertical: YemeiSpacing.compact,
            ),
            decoration: BoxDecoration(
              color: const Color(0x9E0B0A0E),
              borderRadius: BorderRadius.circular(YemeiRadius.medium),
            ),
            child: const Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                SizedBox(
                  width: 18,
                  height: 18,
                  child: CircularProgressIndicator(
                    strokeWidth: 2,
                    color: YemeiColors.text,
                  ),
                ),
                SizedBox(width: YemeiSpacing.unit),
                Text(
                  '正在缓冲…',
                  style: TextStyle(color: YemeiColors.text, fontSize: 13),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  // ══════════════════════════ 右侧互动栏 ══════════════════════════

  Widget _buildRail(PlayPlayerState state) {
    final episode = state.currentEpisode;
    return Positioned(
      key: const Key('play-rail'),
      right: YemeiSpacing.unit,
      bottom: 122,
      child: Column(
        children: [
          // 点赞（集维度）：选中态由 c06 写接口的响应回显（`isLiked` 无初值来源 → 首帧未选中）；
          // 计数优先用服务端返回的变更后计数，未操作过则用 c03 里该集的 `likeCount`（不编数）。
          _RailButton(
            buttonKey: const Key('play-rail-like'),
            icon: state.isLiked.value == true ? Icons.favorite : Icons.favorite_border,
            selected: state.isLiked.value == true,
            label: state.likeCount.value != null
                ? formatCount(state.likeCount.value!)
                : (episode == null ? null : formatCount(episode.likeCount)),
            onTap: _logic.tapLike,
          ),
          // 收藏（**剧维度**）：初值来自 c03 详情的三态 `isFavorite`（null 不得当 false）。
          // ⚠️ `favoriteCount` 只有 c06 写接口会返回（c03 详情没有该字段）→ 未操作过不显示数字。
          _RailButton(
            buttonKey: const Key('play-rail-favorite'),
            icon: state.isFavorite.value == true ? Icons.star : Icons.star_border,
            selected: state.isFavorite.value == true,
            label: state.favoriteCount.value == null
                ? null
                : formatCount(state.favoriteCount.value!),
            onTap: _logic.tapFavorite,
          ),
          _RailButton(
            buttonKey: const Key('play-rail-comment'),
            icon: Icons.mode_comment_outlined,
            label: episode == null ? null : formatCount(episode.commentCount),
            onTap: _logic.tapComment,
          ),
          _RailButton(
            buttonKey: const Key('play-rail-picker'),
            icon: Icons.grid_view_outlined,
            label: '选集',
            onTap: _logic.openPicker,
          ),
          _RailButton(
            buttonKey: const Key('play-rail-more'),
            icon: Icons.more_horiz,
            label: '更多',
            onTap: _logic.tapMore,
          ),
        ],
      ),
    );
  }

  // ══════════════════════════ 控制层 ══════════════════════════

  Widget _buildControls(PlayPlayerState state) {
    final snapshot = state.playback.value;
    final durationMs = state.effectiveDurationMs;
    final positionMs = _dragging
        ? (_dragValue * durationMs)
        : snapshot.position.inMilliseconds.toDouble();
    final maxMs = durationMs > 0 ? durationMs.toDouble() : 1.0;
    final value = positionMs.clamp(0.0, maxMs);

    return Positioned.fill(
      key: const Key('play-controls'),
      child: Column(
        children: [
          // ── 顶部：返回 + 剧名 + 集号 ──
          SafeArea(
            bottom: false,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(
                YemeiSpacing.unit,
                YemeiSpacing.snug,
                YemeiSpacing.unit,
                YemeiSpacing.unit,
              ),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  _IconAction(
                    buttonKey: const Key('play-back'),
                    icon: Icons.arrow_back_ios_new,
                    onTap: () => Get.back(),
                  ),
                  Expanded(
                    child: Padding(
                      padding: const EdgeInsets.only(top: YemeiSpacing.unit),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            state.dramaTitle.value.isEmpty
                                ? '播放中'
                                : state.dramaTitle.value,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontSize: 16,
                              color: YemeiColors.text,
                            ),
                          ),
                          const SizedBox(height: YemeiSpacing.snug),
                          Row(
                            children: [
                              Text(
                                '第 ${state.currentEpNo} 集',
                                key: const Key('play-ep-no'),
                                style: const TextStyle(
                                  color: YemeiColors.muted,
                                  fontSize: 12,
                                ),
                              ),
                              if (state.episodes.isNotEmpty) ...[
                                const SizedBox(width: YemeiSpacing.unit),
                                Text(
                                  // ⚠️ 集数用数组长度（不用 totalEpisodes 补位）
                                  '全 ${state.episodes.length} 集',
                                  style: const TextStyle(
                                    color: YemeiColors.muted,
                                    fontSize: 12,
                                  ),
                                ),
                              ],
                              if (state.finished.value) ...[
                                const SizedBox(width: YemeiSpacing.unit),
                                Container(
                                  key: const Key('play-finished-pill'),
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: YemeiSpacing.unit,
                                    vertical: YemeiSpacing.hair,
                                  ),
                                  decoration: BoxDecoration(
                                    color: YemeiColors.accentSoft,
                                    borderRadius: BorderRadius.circular(
                                      YemeiRadius.pill,
                                    ),
                                  ),
                                  child: const Text(
                                    '已看完',
                                    style: TextStyle(
                                      fontSize: 11,
                                      color: YemeiColors.accentHover,
                                    ),
                                  ),
                                ),
                              ],
                            ],
                          ),
                        ],
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
          const Spacer(),
          // ── 底部：进度条 + 播放暂停 ──
          SafeArea(
            top: false,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(
                YemeiSpacing.md,
                YemeiSpacing.unit,
                YemeiSpacing.md,
                YemeiSpacing.cozy,
              ),
              child: Column(
                children: [
                  Row(
                    children: [
                      Text(
                        formatClock(positionMs.round()),
                        key: const Key('play-position'),
                        style: YemeiTypography.monoOf(fontSize: 12),
                      ),
                      Expanded(
                        child: SliderTheme(
                          data: SliderTheme.of(context).copyWith(
                            activeTrackColor: YemeiColors.accent,
                            inactiveTrackColor: YemeiColors.line,
                            thumbColor: YemeiColors.text,
                            trackHeight: 2,
                          ),
                          child: Slider(
                            key: const Key('play-seek'),
                            value: value,
                            max: maxMs,
                            onChangeStart: (_) => setState(() => _dragging = true),
                            onChanged: (next) =>
                                setState(() => _dragValue = next / maxMs),
                            onChangeEnd: (next) {
                              setState(() => _dragging = false);
                              unawaited(
                                _logic.seekTo(Duration(milliseconds: next.round())),
                              );
                            },
                          ),
                        ),
                      ),
                      Text(
                        formatClock(durationMs),
                        key: const Key('play-duration'),
                        style: YemeiTypography.monoOf(
                          fontSize: 12,
                          color: YemeiColors.muted,
                        ),
                      ),
                    ],
                  ),
                  Row(
                    children: [
                      _IconAction(
                        buttonKey: const Key('play-toggle'),
                        icon: snapshot.playing
                            ? Icons.pause
                            : Icons.play_arrow,
                        large: true,
                        onTap: () {
                          unawaited(_logic.togglePlay());
                          _scheduleAutoHide();
                        },
                      ),
                      const SizedBox(width: YemeiSpacing.compact),
                      const Expanded(
                        child: Text(
                          '进度每 5 秒上报一次',
                          style: TextStyle(
                            color: YemeiColors.muted,
                            fontSize: 12,
                          ),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }

  // ══════════════════════════ D7 轻提示 ══════════════════════════

  Widget _buildHint(PlayPlayerState state) {
    return Positioned(
      key: const Key('play-hint'),
      left: YemeiSpacing.md,
      right: 96,
      bottom: 126,
      child: Container(
        padding: const EdgeInsets.symmetric(
          horizontal: YemeiSpacing.cozy,
          vertical: YemeiSpacing.compact,
        ),
        decoration: BoxDecoration(
          color: YemeiColors.raised,
          border: Border.all(color: YemeiColors.line),
          borderRadius: BorderRadius.circular(YemeiRadius.medium),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              '下一集需要解锁才能继续观看',
              style: TextStyle(color: YemeiColors.text, fontSize: 13),
            ),
            const SizedBox(height: YemeiSpacing.snug),
            const Text(
              '不会自动扣费，本集可以正常播完',
              style: TextStyle(color: YemeiColors.muted, fontSize: 11),
            ),
            const SizedBox(height: YemeiSpacing.unit),
            Row(
              children: [
                FilledButton(
                  key: const Key('play-hint-open'),
                  onPressed: _logic.openHintUnlock,
                  style: FilledButton.styleFrom(
                    backgroundColor: YemeiColors.accent,
                    minimumSize: const Size(0, 44),
                    padding: const EdgeInsets.symmetric(
                      horizontal: YemeiSpacing.cozy,
                    ),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(YemeiRadius.control),
                    ),
                  ),
                  child: const Text('查看解锁方式', style: TextStyle(fontSize: 13)),
                ),
                const SizedBox(width: YemeiSpacing.unit),
                TextButton(
                  key: const Key('play-hint-later'),
                  onPressed: _logic.dismissHint,
                  child: const Text('稍后再说'),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  // ══════════════════════════ 结束浮层 ══════════════════════════

  Widget _buildEndOverlay(PlayPlayerState state) {
    final hasNext = state.hasNextEpisode;
    return Positioned.fill(
      key: const Key('play-end-overlay'),
      child: ColoredBox(
        color: const Color(0xB80B0A0E),
        child: Center(
          child: Container(
            margin: const EdgeInsets.symmetric(horizontal: YemeiSpacing.lg),
            padding: const EdgeInsets.all(YemeiSpacing.lg),
            decoration: BoxDecoration(
              color: YemeiColors.raised,
              border: Border.all(color: YemeiColors.line),
              borderRadius: BorderRadius.circular(YemeiRadius.large),
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  hasNext ? '本集已看完' : '已经是最后一集',
                  style: Theme.of(context).textTheme.headlineSmall,
                ),
                const SizedBox(height: YemeiSpacing.unit),
                if (hasNext)
                  Text(
                    _logic.nextEpNo == null
                        ? '即将播放下一集'
                        : '即将播放 第 ${_logic.nextEpNo} 集',
                    key: const Key('play-end-next-title'),
                    style: const TextStyle(
                      color: YemeiColors.text,
                      fontSize: 16,
                    ),
                  ),
                const SizedBox(height: YemeiSpacing.snug),
                Text(
                  hasNext
                      ? '${state.endCountdown.value} 秒后自动播放下一集'
                      : '可以重看本集，或回到剧详情选择其他集。',
                  key: const Key('play-end-copy'),
                  style: const TextStyle(
                    color: YemeiColors.muted,
                    fontSize: 12.5,
                    height: 1.5,
                  ),
                ),
                const SizedBox(height: YemeiSpacing.md),
                if (hasNext) ...[
                  SizedBox(
                    width: double.infinity,
                    child: FilledButton(
                      key: const Key('play-end-play-next'),
                      onPressed: () => unawaited(_logic.playNextNow()),
                      style: FilledButton.styleFrom(
                        backgroundColor: YemeiColors.accent,
                        minimumSize: const Size.fromHeight(44),
                        shape: RoundedRectangleBorder(
                          borderRadius:
                              BorderRadius.circular(YemeiRadius.control),
                        ),
                      ),
                      child: const Text('立即播放下一集'),
                    ),
                  ),
                  const SizedBox(height: YemeiSpacing.unit),
                  TextButton(
                    key: const Key('play-end-cancel'),
                    onPressed: _logic.cancelAutoPlay,
                    child: const Text('取消自动播放'),
                  ),
                ] else ...[
                  SizedBox(
                    width: double.infinity,
                    child: FilledButton(
                      key: const Key('play-end-replay'),
                      onPressed: () => unawaited(_logic.replayCurrent()),
                      style: FilledButton.styleFrom(
                        backgroundColor: YemeiColors.accent,
                        minimumSize: const Size.fromHeight(44),
                        shape: RoundedRectangleBorder(
                          borderRadius:
                              BorderRadius.circular(YemeiRadius.control),
                        ),
                      ),
                      child: const Text('重看本集'),
                    ),
                  ),
                  const SizedBox(height: YemeiSpacing.unit),
                  TextButton(
                    key: const Key('play-end-back'),
                    onPressed: _logic.backToDrama,
                    child: const Text('返回剧详情'),
                  ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }

  // ══════════════════════════ 错误态 ══════════════════════════

  Widget _buildGone(PlayPlayerState state) {
    return _SystemCard(
      cardKey: const Key('play-gone'),
      title: '本集已下架或不存在',
      message: state.notPlayableMessage.value ?? '可以回到剧详情选择其他集。',
      // 20801：**不重复重试同一集**
      primaryLabel: '返回剧详情',
      onPrimary: _logic.backToDrama,
    );
  }

  Widget _buildProcessing() {
    return _SystemCard(
      cardKey: const Key('play-processing'),
      title: '视频处理中',
      message: '本集正在转码，请稍后再试。',
      primaryLabel: '重试',
      onPrimary: () => unawaited(_logic.retry()),
    );
  }

  Widget _buildTicketExpired(PlayPlayerState state) {
    return _SystemCard(
      cardKey: const Key('play-token-expired'),
      title: '播放凭证已过期',
      message: '正在自动重新签名播放凭证，已保留当前进度。',
      primaryLabel: '重试',
      onPrimary: () => unawaited(_logic.retry()),
      busy: true,
    );
  }

  Widget _buildNetwork(PlayPlayerState state) {
    return _SystemCard(
      cardKey: const Key('play-network'),
      title: '网络异常',
      message: state.networkError.value ?? '已保留当前进度，重试后从这里继续。',
      primaryLabel: '重试',
      onPrimary: () => unawaited(_logic.retry()),
    );
  }

  // ══════════════════════════ 互动登录拦截 ══════════════════════════

  Widget _buildLoginDialog() {
    return Positioned.fill(
      key: const Key('play-login-dialog'),
      child: ColoredBox(
        color: YemeiColors.scrim,
        child: Center(
          child: Container(
            margin: const EdgeInsets.symmetric(horizontal: YemeiSpacing.lg),
            padding: const EdgeInsets.all(YemeiSpacing.lg),
            decoration: BoxDecoration(
              color: YemeiColors.raised,
              borderRadius: BorderRadius.circular(YemeiRadius.large),
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  '登录后才能互动',
                  style: Theme.of(context).textTheme.headlineSmall,
                ),
                const SizedBox(height: YemeiSpacing.unit),
                const Text(
                  '登录后可以点赞、收藏、评论，并同步观看进度。',
                  textAlign: TextAlign.center,
                  style: TextStyle(
                    color: YemeiColors.muted,
                    fontSize: 13,
                    height: 1.5,
                  ),
                ),
                const SizedBox(height: YemeiSpacing.md),
                Row(
                  mainAxisAlignment: MainAxisAlignment.end,
                  children: [
                    TextButton(
                      key: const Key('play-login-cancel'),
                      onPressed: _logic.closeLoginDialog,
                      child: const Text('取消'),
                    ),
                    const SizedBox(width: YemeiSpacing.unit),
                    FilledButton(
                      key: const Key('play-login-go'),
                      onPressed: _logic.goLogin,
                      style: FilledButton.styleFrom(
                        backgroundColor: YemeiColors.accent,
                        shape: RoundedRectangleBorder(
                          borderRadius:
                              BorderRadius.circular(YemeiRadius.control),
                        ),
                      ),
                      child: const Text('去登录'),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// 右侧互动栏的一个按钮。
class _RailButton extends StatelessWidget {
  const _RailButton({
    required this.buttonKey,
    required this.icon,
    required this.label,
    required this.onTap,
    this.selected = false,
  });

  final Key buttonKey;
  final IconData icon;
  final String? label;
  final VoidCallback onTap;

  /// 选中态（已点赞 / 已收藏）—— 图标与描边走强调色。
  final bool selected;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      key: buttonKey,
      onTap: onTap,
      borderRadius: BorderRadius.circular(YemeiRadius.medium),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: YemeiSpacing.tight),
        child: Column(
          children: [
            Container(
              width: 44,
              height: 44,
              decoration: BoxDecoration(
                color: selected ? YemeiColors.accentSoft : const Color(0x940B0A0E),
                shape: BoxShape.circle,
                border: Border.all(
                  color: selected ? YemeiColors.accentHover : const Color(0x29F5F0ED),
                ),
              ),
              child: Icon(
                icon,
                size: 21,
                color: selected ? YemeiColors.accentHover : YemeiColors.text,
              ),
            ),
            if (label != null) ...[
              const SizedBox(height: YemeiSpacing.tight),
              Text(
                label!,
                style: TextStyle(
                  color: selected ? YemeiColors.accentHover : YemeiColors.text,
                  fontSize: 11,
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

/// 控制层里的圆形图标按钮。
class _IconAction extends StatelessWidget {
  const _IconAction({
    required this.buttonKey,
    required this.icon,
    required this.onTap,
    this.large = false,
  });

  final Key buttonKey;
  final IconData icon;
  final VoidCallback onTap;
  final bool large;

  @override
  Widget build(BuildContext context) {
    final size = large ? 56.0 : 44.0;
    return InkWell(
      key: buttonKey,
      onTap: onTap,
      customBorder: const CircleBorder(),
      child: Container(
        width: size,
        height: size,
        decoration: const BoxDecoration(
          color: Color(0x660B0A0E),
          shape: BoxShape.circle,
        ),
        child: Icon(
          icon,
          size: large ? 28 : 20,
          color: YemeiColors.text,
        ),
      ),
    );
  }
}

/// 系统态浮层卡片（20801 / 20802 / 凭证过期 / 网络异常共用）。
class _SystemCard extends StatelessWidget {
  const _SystemCard({
    required this.cardKey,
    required this.title,
    required this.message,
    required this.primaryLabel,
    required this.onPrimary,
    this.busy = false,
  });

  final Key cardKey;
  final String title;
  final String message;
  final String primaryLabel;
  final VoidCallback onPrimary;
  final bool busy;

  @override
  Widget build(BuildContext context) {
    return Positioned.fill(
      key: cardKey,
      child: ColoredBox(
        color: const Color(0xBD0B0A0E),
        child: Center(
          child: Container(
            margin: const EdgeInsets.symmetric(horizontal: YemeiSpacing.lg),
            padding: const EdgeInsets.all(YemeiSpacing.lg),
            decoration: BoxDecoration(
              color: YemeiColors.surface,
              border: Border.all(color: YemeiColors.line),
              borderRadius: BorderRadius.circular(YemeiRadius.large),
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                if (busy)
                  const SizedBox(
                    width: 22,
                    height: 22,
                    child: CircularProgressIndicator(
                      strokeWidth: 2,
                      color: YemeiColors.silver,
                    ),
                  ),
                if (busy) const SizedBox(height: YemeiSpacing.compact),
                Text(
                  title,
                  textAlign: TextAlign.center,
                  style: Theme.of(context).textTheme.headlineSmall,
                ),
                const SizedBox(height: YemeiSpacing.unit),
                Text(
                  message,
                  textAlign: TextAlign.center,
                  style: const TextStyle(
                    color: YemeiColors.muted,
                    fontSize: 13,
                    height: 1.6,
                  ),
                ),
                const SizedBox(height: YemeiSpacing.md),
                OutlinedButton(
                  key: const Key('play-system-primary'),
                  onPressed: onPrimary,
                  style: OutlinedButton.styleFrom(
                    foregroundColor: YemeiColors.text,
                    side: const BorderSide(color: YemeiColors.line),
                    minimumSize: const Size(148, 44),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(YemeiRadius.control),
                    ),
                  ),
                  child: Text(primaryLabel),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
