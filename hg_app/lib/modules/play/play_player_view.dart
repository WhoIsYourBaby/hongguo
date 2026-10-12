import 'dart:async';

import 'package:flutter/material.dart';
import 'package:get/get.dart';

import '../../core/network/content_api.dart';
import '../../core/network/play_api.dart';
import '../../core/theme/yemei_colors.dart';
import '../../core/theme/yemei_radius.dart';
import '../../core/theme/yemei_spacing.dart';
import '../../core/widgets/paywall/paywall_notice.dart';
import 'play_episode_picker_sheet.dart';
import 'play_format.dart';
import 'play_player_logic.dart';
import 'play_player_state.dart';
import 'play_speed_sheet.dart';

/// 播放页 —— 全屏沉浸，对应 `specs/play_player.yaml`，视觉按
/// `design/od/play_player.html`。
///
/// ## 结构（从后到前 = Stack 子节点顺序）
/// 全屏画面（引擎提供）→ 上下 scrim → 点击区 → 加载/缓冲指示 → **付费墙压暗层**
/// → 右侧互动栏 → 控制层（返回 / 剧名 / **倍速**）
/// → **底部条（进度条 + 合集胶囊 + 沉浸播放按钮）**
/// → 错误态浮层 → **付费墙提醒卡** → 选集面板 → **倍速面板** → 互动登录拦截。
///
/// ⚠️ 倍速面板排在错误卡与付费墙卡**之后**（= 画在它们上面）：撞到付费墙的用户
///    点倍速时要能看见面板（与选集面板同一层级，见 `build` 里那段注释）。
///
/// ⚠️ 压暗层排在互动栏 / 控制层**之前**是硬要求，见 `build` 里那段注释：
///    压暗只负责"压画面"，不许把别的出路压到看不见。
///
/// ## 手势与底栏口径（产品口径 2026-10，按新稿 `design/od/play_player.html` 重做底栏）
/// - **单击画面 = 播放/暂停**（原「单击显隐控制层」已废）：控制层显隐不再挂在这个手势上；
/// - 控制层**默认常显** —— 原「播放中 4 秒无操作自动隐藏」的定时器已移除，
///   显隐只由右下角常驻的**沉浸播放**按钮负责。沉浸态 = 控制层 + 右侧互动栏 + 上下渐隐
///   一起收起，**只剩画面与那颗按钮**；再点按钮恢复；
/// - **进度条不再有两侧时间**（`play-position` / `play-duration` 已删），
///   大号播放/暂停键与「进度每 5 秒上报一次」文案整行移除 —— 暂停入口只剩「单击画面」，
///   暂停时 logic 照旧立即补报一次进度；
/// - **底栏胶囊条**（`[剧集图标] 第 N 集 / 共 M 集 ^`）整条可点 = 打开选集面板 ——
///   它是本页**唯一**的选集入口（原互动栏那颗 `play-rail-picker` 已移除）；
///   `共 M 集` 用 `episodes.length`（已上线集数），与选集面板同一条硬线（不用 `totalEpisodes` 补位）；
/// - ⚠️ **付费墙期间互动栏强制显示**（即使处于沉浸态）：用户不解锁也得有换集/收藏的出路，
///   这条由 `play_paywall_sheet` 的契约与本文件测试的 z 序用例钉住。
/// - **倍速入口在控制层右上角**（`Icon 1.0x`，产品口径 2026-10）：点开倍速面板选
///   `0.75x / 1.0x / 1.25x / 1.5x / 2.0x / 3.0x` 六档；倍速是**纯客户端设定**
///   （无服务端接口、不上报），所以它**不挂登录门**，且沉浸态下随控制层一起收起。
///
/// ## 契约硬线
/// - 播放地址**只来自凭证接口**；播放列表与密钥由播放器自己取，
///   **不注入任何 header、不预取密钥**（`docs/05` §4.1）；
/// - **付费墙渲染成提醒卡（`PaywallNotice`），绝不弹错误 toast**；
///   版式与推荐流的付费卡是**同一个公共组件**，改动一处两边同时生效；
/// - **付费墙期间卡片之外的交互不被吞掉**：压暗层用 `IgnorePointer`，右侧互动栏
///   （收藏、评论、点赞）与返回键、底栏照旧可点 —— 用户不解锁也有别的出路；
/// - **解锁在途（`processing`）禁止误离**：物理返回键 / 侧滑被 `PopScope` 拦下，
///   避免「钱扣了但没看到结果」；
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

  /// 底栏两行共用的尺寸（照新稿实测：胶囊条高 44、左右内边距 20）。
  static const double _bottomRowHeight = 44;
  static const double _bottomRowPadding = 20;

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
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    // 切后台：暂停播放并停止上报（规格 `app_backgrounded`）
    if (state != AppLifecycleState.resumed) _logic.onAppPaused();
  }

  /// 单击画面 = **播放 / 暂停**（产品口径 2026-10）。
  ///
  /// 控制层显隐**不再**挂在这个手势上 —— 那是右下角「沉浸播放」按钮的职责
  /// （见 [_buildImmersiveToggle]）。暂停时 logic 会立即补报一次进度。
  void _onTapSurface() {
    unawaited(_logic.togglePlay());
  }

  @override
  Widget build(BuildContext context) {
    // 黑底：竖屏沉浸；画面的缩放策略由引擎的 `buildSurface` 负责（`contain` 完整显示），
    // 这里只提供黑底与居中 —— `VideoPlayer` 内部是 `Texture`，**自身没有宽高比**，
    // 直接裸放会被拉满整屏（详见 `video_playback_engine.dart` 的注释）。
    return Scaffold(
      backgroundColor: YemeiColors.ink,
      body: Obx(() {
        final state = _logic.state;
        final paywall = state.paywall.value;
        // ⚠️ **解锁在途不许误离**（产品口径 2026-10）：点了解锁之后按 Android 物理返回键 /
        //    iPhone 侧滑，请求仍在飞 —— 页面一 pop，用户就变成「钱扣了、没看到结果」。
        //    在途期间拦下 pop（`canPop: false`）并给一句解释，否则用户以为 App 卡死。
        //
        //    写成 Stack 的**兄弟节点**而不是「包住整个 Stack」：`PopScope` 只要挂在本路由里
        //    就会向 `ModalRoute` 注册 pop entry，不需要包住内容 —— 包一层会把 100+ 行子节点
        //    整体缩进，纯噪声。`Positioned.fill` 是硬要求：非定位子节点会让 Stack 按它撑开、
        //    整页塌成 0×0（与下面 `_buildBuffering` 那条警告同源）。
        final unlocking = _logic.paywallState.processing.value;
        return Stack(
          key: const Key('play-frame'),
          children: [
            Positioned.fill(
              child: PopScope(
                canPop: !unlocking,
                onPopInvokedWithResult: (didPop, _) {
                  if (!didPop) _logic.onLeaveBlocked();
                },
                child: const SizedBox.shrink(),
              ),
            ),
            Positioned.fill(
              child: ColoredBox(
                color: YemeiColors.ink,
                child: Center(child: _logic.engine.buildSurface(context)),
              ),
            ),
            // 上下渐隐：**沉浸态一起收起**（产品口径 2026-10：沉浸 = 只剩画面）
            if (state.controlsVisible.value)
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
            // 点击区：**播放 / 暂停**（产品口径 2026-10），不再显隐控制层。
            // ⚠️ 它排在中途：底栏（胶囊 / 沉浸按钮）与互动栏都画在它**之上**，
            //    所以点这些控件不会被这里吞掉（Stack 越靠后越优先命中）。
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

            // ── 付费墙压暗层（**它在 Stack 里的位置是契约的一部分**）────────────
            // ⚠️ 必须排在 rail / 控制层 / 底栏**之前**（= 画在它们**下面**）：付费墙弹出时，
            //    右侧互动栏（收藏 / 评论 / 点赞）、返回键与底栏要保持**亮的**，
            //    用户一眼就能看出「不解锁也有别的出路」。反例就是它排在这几者之后 ——
            //    黑纱（`scrim` = 84% 不透明）会把它们压到几乎看不见，看上去像被"盖住/禁用"了，
            //    尽管 `IgnorePointer` 之下它们仍可点。`play_player_view_test.dart` 里有条
            //    z 序用例钉住「压暗层 < rail/控制层 < 卡片」这个顺序。
            //    它同时排在卡片之前：卡片照旧浮在最上层。
            //    排在它下面的只有画面 / 上下 scrim / 点击区 / boot / 缓冲；其余整页模态态
            //    （系统错误卡）与付费墙**互斥**（`_resetPerEpisode()` 会清干净），
            //    不参与这个叠放关系。
            if (paywall != null)
              Positioned.fill(
                key: const Key('play-paywall-backdrop'),
                child: IgnorePointer(
                  child: ColoredBox(color: YemeiColors.scrim),
                ),
              ),

            // 右侧互动栏：控制层显示时可见；**付费墙期间强制可见**（沉浸态撞墙也不例外）——
            // 契约要求「不解锁也有别的出路」（换集 / 收藏 / 评论 / 点赞）。
            if (state.controlsVisible.value || paywall != null)
              _buildRail(state),
            if (state.controlsVisible.value) _buildControls(state),

            // 底部条**常驻**（不随控制层条件加入）：沉浸态下控制层整体隐藏，
            // 但沉浸按钮必须仍在屏幕上 —— 它是唯一的退出出口。见 `_buildBottomBar`。
            _buildBottomBar(state),

            if (state.notPlayable.value) _buildGone(state),
            if (state.notReady.value) _buildProcessing(),
            if (state.ticketExpired.value) _buildTicketExpired(state),
            if (state.networkError.value != null) _buildNetwork(state),
            // 首集起播专有：连「该播哪一集」都没定（剧不存在 / 无可播集 / 详情失败）
            if (state.blocked.value) _buildBlocked(state),

            if (paywall != null)
              // 提醒卡本体（与推荐流同一个公共组件：`core/widgets/paywall/paywall_notice.dart`）。
              // key 前缀保持 `play-paywall`，既有测试断点不漂。
              // 压暗层在上面已经画过了（它排在 rail / 控制层之下），这里只剩卡片。
              // ⚠️ 卡内**没有关闭出口**（2026-10 移除「暂不解锁，返回播放」）：
              //    不解锁时的出路是压暗层之上的返回键、底栏（换集）与互动栏（收藏等）。
              Positioned.fill(
                child: Center(
                  child: PaywallNotice(
                    paywall: paywall,
                    epNo: state.paywallEpNo.value,
                    keyPrefix: 'play-paywall',
                    // ⚠️ 不再传 `unlockPromise`（2026-10 组件口径）：卡内那句承诺已从
                    //    `PaywallNotice` 里移除，入参还在但**不渲染** —— 继续传等于让调用方
                    //    假装卡上有这句话。要恢复这句承诺就改组件 + 它的测试，别在调用方"补"。
                    // ⚠️ 在同一个 Obx 闭包内读这几个 Rx：订阅才建立得起来
                    busy: _logic.paywallState.processing.value,
                    errorMessage: _logic.paywallState.error.value,
                    insufficient: _logic.paywallState.insufficient.value,
                    onVip: _logic.requestVip,
                    onUnlock: _logic.requestCoinUnlock,
                    onRecharge: _logic.requestRecharge,
                    onRetryUnlock: _logic.retryCoinUnlock,
                  ),
                ),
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
                // ⚠️ 在同一个 Obx 闭包内读 Rx，订阅才建立得起来（与上面几个值同理）
                vipPriceCoin: state.vipPriceCoin.value,
                onSelect: _logic.selectEpisode,
                onClose: _logic.closePicker,
                onRetry: () => unawaited(_logic.boot()),
              ),

            // 倍速面板：与选集面板同一层级（**在上面的错误卡与付费墙卡之后**）——
            // 它是控制层那颗 `Icon 1.0x` 的出口，弹出来时必须在最上层，否则
            // 撞到付费墙的用户点倍速会看不到面板。
            if (state.speedSheetOpen.value)
              PlaySpeedSheet(
                current: state.playbackSpeed,
                onSelect: _logic.setSpeed,
                onClose: _logic.closeSpeedSheet,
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

  /// 右侧互动栏：**收藏 / 评论 / 点赞**（产品口径 2026-10）。
  ///
  /// ⚠️ 两颗粒子已被移除，别再加回来：
  /// - 原第 5 颗「更多」—— 举报入口现在只在**剧详情右上角**，且是**剧维度**
  ///   （`ReportTargetType.drama`），本页不再有举报入口；
  /// - 原第 4 颗「选集」—— 选集入口收敛到**底栏集号胶囊**（`play-episode-bar`，
  ///   它本身就是"第 N 集 / 共 M 集"+ 上箭头），同一个动作没必要挂两个按钮。
  Widget _buildRail(PlayPlayerState state) {
    final episode = state.currentEpisode;
    return Positioned(
      key: const Key('play-rail'),
      right: YemeiSpacing.unit,
      bottom: 122,
      child: Column(
        children: [
          // 收藏（**剧维度**）：初值来自 c03 详情的三态 `isFavorite`（null 不得当 false）
          // 与整剧 `favoriteCount`；动作后由 c06 响应覆盖。
          _RailButton(
            buttonKey: const Key('play-rail-favorite'),
            icon: state.isFavorite == true ? Icons.star : Icons.star_border,
            selected: state.isFavorite == true,
            label: state.favoriteCount == null
                ? null
                : formatCount(state.favoriteCount!),
            onTap: _logic.tapFavorite,
          ),
          _RailButton(
            buttonKey: const Key('play-rail-comment'),
            icon: Icons.mode_comment_outlined,
            label: episode == null ? null : formatCount(episode.commentCount),
            onTap: _logic.tapComment,
          ),
          // 点赞（集维度）：初值来自 c03 详情里**该集**的 `isLiked`，动作后由 c06 响应覆盖。
          // 计数同理：动作后用 c06 的变更后计数，动作前用该集的 `likeCount`（不编数）。
          _RailButton(
            buttonKey: const Key('play-rail-like'),
            icon: state.isLiked == true
                ? Icons.favorite
                : Icons.favorite_border,
            selected: state.isLiked == true,
            label: state.likeCount == null
                ? null
                : formatCount(state.likeCount!),
            onTap: _logic.tapLike,
          ),
        ],
      ),
    );
  }

  // ══════════════════════════ 控制层（顶部） ══════════════════════════

  /// 控制层**只剩顶部一行**（返回 + 剧名 + 集号）。
  ///
  /// 底栏（进度条 / 合集胶囊 / 沉浸按钮）搬到了 [_buildBottomBar] —— 它必须比控制层
  /// **活得更久**（沉浸态下控制层整块隐藏，沉浸按钮还得留在屏幕上），
  /// 所以不能继续挂在这里的条件子节点里。
  Widget _buildControls(PlayPlayerState state) {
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
                          // ⚠️ 顶部**不再显示集号 / 总集数**（2026-10 产品口径）：底栏胶囊已经写着
                          //    「第 N 集 / 共 M 集」，顶部再来一行「第 N 集 · 全 M 集」是重复信息，
                          //    而且同一个数字要在两处维护。这里只留条件性的「已看完」标记 ——
                          //    规格 `states.episode_end` 要求它**只由这一颗胶囊**表达。
                          if (state.finished.value) ...[
                            const SizedBox(height: YemeiSpacing.snug),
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
                    ),
                  ),
                  // 倍速入口（产品口径 2026-10）：`Icon 1.0x` —— **本页唯一的倍速入口**。
                  // 与返回键同在顶部一行：左侧返回、中间剧名、右侧倍速。
                  _buildSpeedButton(state),
                ],
              ),
            ),
          ),
          const Spacer(),
        ],
      ),
    );
  }

  /// 倍速按钮：`Icon + 文字`（比如 `1.0x`），点击弹出倍速面板。
  ///
  /// - 文字是**当前档**，实时跟着引擎快照走（`state.playbackSpeed`）——
  ///   选完档按钮上立刻是 `1.5x`，不需要等下一次 tick；
  /// - 尺寸对齐同一行的返回键：返回键是 44 的圆形热区，这里是 36 高的胶囊 +
  ///   上下各 4 的补白 = 44，两者在视觉上同一水平线（`crossAxisAlignment.start`）；
  /// - 底色用返回键同一档的 `0x660B0A0E`（压视频的黑纱），不引入新颜色。
  Widget _buildSpeedButton(PlayPlayerState state) {
    final label = formatPlaybackSpeed(state.playbackSpeed);
    return Padding(
      padding: const EdgeInsets.only(top: YemeiSpacing.tight),
      child: Semantics(
        button: true,
        label: '播放速度 $label',
        child: InkWell(
          key: const Key('play-speed'),
          onTap: _logic.openSpeedSheet,
          customBorder: const StadiumBorder(),
          child: Container(
            height: 36,
            padding: const EdgeInsets.symmetric(
              horizontal: YemeiSpacing.roomy,
            ),
            decoration: const BoxDecoration(
              color: Color(0x660B0A0E),
              borderRadius: YemeiRadius.circle,
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Icon(Icons.speed, size: 16, color: YemeiColors.text),
                const SizedBox(width: YemeiSpacing.tight),
                Text(
                  label,
                  key: const Key('play-speed-label'),
                  style: const TextStyle(
                    fontSize: 12.5,
                    fontWeight: FontWeight.w600,
                    color: YemeiColors.text,
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  // ══════════════════════════ 底部条 ══════════════════════════

  /// 底部条：**进度条 + 合集胶囊 + 沉浸播放按钮**（2026-10 新稿的底栏）。
  ///
  /// ⚠️ 它**不进 `_buildControls`**，而是常驻的 Stack 子节点：沉浸态下控制层整块隐藏，
  ///    但沉浸按钮必须留在屏幕上（它是唯一的退出出口）。
  ///    两行都锚在底边（`Column` 在底定位里 `mainAxisSize.min`），所以进度条 / 胶囊
  ///    消失时**沉浸按钮的位置不跳** —— 这正是「右下角只留它一颗」该有的观感。
  ///
  /// 显隐：进度条与胶囊跟着控制层（`controlsVisible`），按钮恒显。
  Widget _buildBottomBar(PlayPlayerState state) {
    // ⚠️ 在 Obx 闭包里读 Rx：订阅才建立得起来（否则沉浸切换不会重绘）
    final controlsVisible = state.controlsVisible.value;
    return Positioned(
      key: const Key('play-bottom-bar'),
      left: 0,
      right: 0,
      bottom: 0,
      child: SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(
            YemeiSpacing.md,
            0,
            YemeiSpacing.md,
            YemeiSpacing.cozy,
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (controlsVisible) _buildSeekBar(state),
              Row(
                children: [
                  Expanded(
                    child: controlsVisible
                        ? _buildEpisodeBar(state)
                        : const SizedBox.shrink(),
                  ),
                  const SizedBox(width: YemeiSpacing.unit),
                  _buildImmersiveToggle(controlsVisible),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }

  /// 进度条：**只有轨道**，两侧时间已按 2026-10 新稿删除
  /// （`play-position` / `play-duration` 两个文案没有了；时长仍由 logic 用于进度比与看完判定）。
  ///
  /// - 轨道 2pt、已播段 accent 主色（产品口径：保留主色，不跟稿子的灰白）、
  ///   未播段白 10%（实测 `(50,49,47)` over `(27,26,22)` 视频 ≈ 白 10%）；
  /// - 滑块改成**小圆点**（稿子上直径约 4.5pt，这里取 6 折中，拖动热区仍是整行宽度）；
  /// - ⚠️ 高度写死 22：稿子上轨道与下面的胶囊只隔约 10pt，而 `Slider` 默认高度 48
  ///   会把这段距离撑到 24pt 以上，底栏就散了。
  Widget _buildSeekBar(PlayPlayerState state) {
    final snapshot = state.playback.value;
    final durationMs = state.effectiveDurationMs;
    final positionMs = _dragging
        ? (_dragValue * durationMs)
        : snapshot.position.inMilliseconds.toDouble();
    final maxMs = durationMs > 0 ? durationMs.toDouble() : 1.0;
    final value = positionMs.clamp(0.0, maxMs);

    return SizedBox(
      height: 22,
      child: SliderTheme(
        data: SliderTheme.of(context).copyWith(
          activeTrackColor: YemeiColors.accent,
          inactiveTrackColor: const Color(0x1AFFFFFF),
          thumbColor: YemeiColors.text,
          trackHeight: 2,
          // 去掉默认的圆形光晕（稿子上没有），滑块本身就是那个白点
          overlayShape: SliderComponentShape.noOverlay,
          thumbShape: const RoundSliderThumbShape(enabledThumbRadius: 3),
        ),
        child: Slider(
          key: const Key('play-seek'),
          value: value,
          max: maxMs,
          onChangeStart: (_) => setState(() => _dragging = true),
          onChanged: (next) => setState(() => _dragValue = next / maxMs),
          onChangeEnd: (next) {
            setState(() => _dragging = false);
            unawaited(_logic.seekTo(Duration(milliseconds: next.round())));
          },
        ),
      ),
    );
  }

  /// 底栏胶囊条：`[剧集图标] 第 N 集 / 共 M 集 ^`
  ///
  /// - **整条可点 = 打开选集面板**（`openPicker`）—— 本页**唯一**的选集入口；
  /// - 文案口径（产品 2026-10）：显示**当前集号 / 已上线集数**，不再是「合集 · 《剧名》」
  ///   （剧名在顶部控制层已经有了，底栏留给"我在第几集"这条更常看的信息）；
  /// - ⚠️ `共 M 集` 的 M 必须用 `episodes.length`（**绝不用 `totalEpisodes` 补位**，
  ///   数组只含已上线集，集号可能不连续 —— 与选集面板同一条硬线）；
  ///   列表还没到（空数组）时**只显示集号**，不编造总数；
  /// - 尺寸照稿实测：高 44、内边距左右各 20、圆角 ≈9（取阶梯上的
  ///   [YemeiRadius.thumbnail]、底色白 10%（与未播轨道同色）。
  Widget _buildEpisodeBar(PlayPlayerState state) {
    final epNo = state.currentEpNo;
    final total = state.episodes.length;
    final label = total == 0 ? '第 $epNo 集' : '第 $epNo 集 / 共 $total 集';
    return InkWell(
      key: const Key('play-episode-bar'),
      onTap: _logic.openPicker,
      borderRadius: BorderRadius.circular(YemeiRadius.thumbnail),
      child: Container(
        height: _bottomRowHeight,
        padding: const EdgeInsets.symmetric(horizontal: _bottomRowPadding),
        decoration: BoxDecoration(
          color: const Color(0x1AFFFFFF),
          borderRadius: BorderRadius.circular(YemeiRadius.thumbnail),
        ),
        child: Row(
          children: [
            const Icon(Icons.layers, size: 18, color: YemeiColors.text),
            const SizedBox(width: YemeiSpacing.snug),
            Expanded(
              child: Text(
                label,
                key: const Key('play-episode-bar-label'),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(
                  fontSize: 15,
                  fontWeight: FontWeight.w600,
                  color: YemeiColors.text,
                ),
              ),
            ),
            const SizedBox(width: YemeiSpacing.lg),
            const Icon(
              Icons.keyboard_arrow_up,
              size: 20,
              color: YemeiColors.text,
            ),
          ],
        ),
      ),
    );
  }

  /// **沉浸播放**按钮 —— 控制层显隐的唯一开关，**任何模式下都留在右下角**。
  ///
  /// - 图标照新稿：圆角方框里嵌两个折角（`Icons.aspect_ratio`），按钮**无底色**、
  ///   热区仍是 44×44；
  /// - 语义会随状态切换（进入 / 退出沉浸播放），给读屏与测试一个稳定断点。
  Widget _buildImmersiveToggle(bool controlsVisible) {
    return Semantics(
      button: true,
      label: controlsVisible ? '进入沉浸播放' : '退出沉浸播放',
      child: InkWell(
        key: const Key('play-immersive'),
        onTap: _logic.toggleControls,
        customBorder: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(YemeiRadius.thumbnail),
        ),
        child: const SizedBox(
          width: 44,
          height: 44,
          child: Icon(Icons.aspect_ratio, size: 19, color: YemeiColors.text),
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

  /// **首集起播**入口（`/play/:dramaId`）的整页兜底态：剧不存在/已下架、无可播集、
  /// 或剧集信息压根没拉到。**不展示播放器**，也不请求凭证。
  ///
  /// 可重试（详情网络失败）→「重试」；不可重试（剧不存在、无剧集）→「返回」。
  Widget _buildBlocked(PlayPlayerState state) {
    final retryable = state.blockedRetryable.value;
    return _SystemCard(
      cardKey: const Key('play-blocked'),
      title: state.blockedTitle.value ?? (retryable ? '加载失败' : '暂无可播放的剧集'),
      message:
          state.blockedMessage.value ?? (retryable ? '请检查网络后重试。' : '稍后再来看看。'),
      primaryLabel: retryable ? '重试' : '返回',
      onPrimary: retryable
          ? () => unawaited(_logic.retry())
          : () => Get.back<void>(),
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
                          borderRadius: BorderRadius.circular(
                            YemeiRadius.control,
                          ),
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
                color: selected
                    ? YemeiColors.accentSoft
                    : const Color(0x940B0A0E),
                shape: BoxShape.circle,
                border: Border.all(
                  color: selected
                      ? YemeiColors.accentHover
                      : const Color(0x29F5F0ED),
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

/// 控制层里的圆形图标按钮（返回键）。
///
/// ⚠️ 原 `large`（56 的大号播放/暂停键）随 2026-10 底栏改版一起删了 ——
/// 那一行整行移除，本组件只剩 44 这一档。
class _IconAction extends StatelessWidget {
  const _IconAction({
    required this.buttonKey,
    required this.icon,
    required this.onTap,
  });

  final Key buttonKey;
  final IconData icon;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      key: buttonKey,
      onTap: onTap,
      customBorder: const CircleBorder(),
      child: Container(
        width: 44,
        height: 44,
        decoration: const BoxDecoration(
          color: Color(0x660B0A0E),
          shape: BoxShape.circle,
        ),
        child: Icon(icon, size: 20, color: YemeiColors.text),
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
