import 'package:get/get.dart';

import '../../core/network/models/content_models.dart';
import '../../core/network/models/play_models.dart';
import 'playback_engine.dart';

/// 播放页状态 —— 对应 `specs/play_player.yaml` 的 `states`。
///
/// 页面级错误态**互斥**：`notPlayable`（20801）/ `notReady`（20802）/
/// `ticketExpired`（重签仍失败）/ `networkError`（网络或 5xx）。
/// 付费墙**不是错误态** —— 它是 `code:0` 的业务状态（`paywall`）。
class PlayPlayerState {
  /// 正在请求播放凭证（`initial_loading`）。
  final loading = true.obs;

  /// 当前集的凭证（付费闸门的唯一入口）。
  final credential = Rxn<EpisodeCredential>();

  /// 剧名（来自 c03 详情，用于控制层与选集面板标题）。
  final dramaTitle = ''.obs;

  /// 剧集数组 —— ⚠️ **只用于选集面板**，集数一律以数组长度为准，
  /// 绝不用 `totalEpisodes` 补空位（`play_episode_picker` 硬线）。
  final episodes = <EpisodeItem>[].obs;

  /// 剧集列表是否在加载（选集面板的骨架）。
  final episodesLoading = false.obs;

  /// 剧集列表加载失败（仅影响选集面板，不阻断播放）。
  final episodesError = RxnString();

  /// 免费试看集数 / 单集金币价（来自 c03 详情，**只用于说明性文案**）。
  ///
  /// ⚠️ 加成锁标记的判据永远只是 `EpisodeItem.canPlay`，不是 `isFree`
  /// （`play_episode_picker` 硬线）。
  final freeEpisodeCount = 0.obs;
  final episodePriceCoin = 0.obs;

  /// 会员折后单价（**金币，服务端已取整**，来自 c03 详情，与 [episodePriceCoin] 同源）。
  ///
  /// ⚠️ 客户端不自己乘折扣；老服务端不返回 → `null`，说明行退回只显示原价。
  final RxnInt vipPriceCoin = RxnInt();

  /// 播放事实（引擎快照）。
  ///
  /// ⚠️ 里面**既有每集事实**（进度 / 时长 / 播放中 / 缓冲 / 完播 / 错误），
  /// **也有跨集设定**（`speed`，用户选的倍速）—— 复位时见 [resetPlaybackFacts]。
  final playback = PlaybackSnapshot.idle.obs;

  /// 复位**每集**的播放事实（换集 / 自动连播都走它）。
  ///
  /// ⚠️ **倍速不是每集事实** —— 它是用户选的**跨集设定**（`PlaybackSnapshot.speed`）。
  /// 用裸 `PlaybackSnapshot.idle` 覆盖（`idle.speed` 恒为 `1.0`），会让右上角倍速按钮在
  /// 「本集播完 → 下一集凭证回来」这段**真实网络窗口**里显示成 `1.0x`、随后又跳回用户选的档
  /// —— 就是 2026-10-10 用户报的「自动切到 1.0x 又自动切回 0.75x」。
  ///
  /// 所以**复位一律走本方法**，不要在任何地方直接写 `playback.value = PlaybackSnapshot.idle`。
  void resetPlaybackFacts() {
    playback.value = PlaybackSnapshot.idle.withSpeed(playback.value.speed);
  }

  // ── 页面级错误态（互斥）──

  /// `code == 20801`：本集已下架/不存在。**不重复重试同一集**。
  final notPlayable = false.obs;
  final notPlayableMessage = RxnString();

  /// `code == 20802`：视频处理中（**正常状态而非故障**）。
  final notReady = false.obs;

  /// 凭证过期且自动重签失败（保留进度，可重试）。
  final ticketExpired = false.obs;

  /// 网络异常 / 5xx 的文案（保留进度，可重试）。
  final networkError = RxnString();

  // ── 首集起播的整页兜底态（仅 `/play/:dramaId` 模式）──
  //
  // ⚠️ 与 [notPlayable]（20801：**某一集**不可播）不是一回事 ——
  //    这里连「该播哪一集」都还没定，所以**不请求播放凭证**。
  //    只有「只给 dramaId 的首集起播」入口（剧场 / 榜单 / 搜索 / 我的收藏）会出现。

  /// 播不了（剧不存在/已下架、剧集信息拉取失败、剧在架但没有任何可播集）。
  final blocked = false.obs;

  /// 兜底态的标题与说明（文案由 logic 按原因给，视图只渲染）。
  final blockedTitle = RxnString();
  final blockedMessage = RxnString();

  /// 兜底态是否可重试：详情拉取失败 → 可重试；剧不存在 / 无可播集 → 不可重试。
  final blockedRetryable = false.obs;

  // ── 付费墙（业务状态，不弹 toast）──

  /// 待展示的付费墙数据；null 表示不展示。
  final paywall = Rxn<Paywall>();

  /// 付费墙针对的集（卡片上下文行「剧名 · 第 N 集」用）。
  ///
  /// ⚠️ 一律是**当前集**：2026-10 移除「撞墙前轻提示」后，卡片只可能由当前集的凭证
  ///    （`canPlay == false`）驱动，不再有「展示下一集付费墙」的路径。
  final paywallEpisodeId = RxnInt();
  final paywallEpNo = RxnInt();

  // ── 轻互动（c06 写接口）──
  //
  // ⚠️ 一律「**写接口覆盖值 ?? 详情初值**」：c06 的写接口只在**动作之后**才回状态，
  //   所以初值必须来自 c03 详情，否则用户一进页面看到的就是「未点赞 / 未收藏」。
  //   · 集维度（`isLiked` / `likeCount`）→ 初值取该集，写成 getter 以**跟随 `currentEpisode`**
  //   · 剧维度（`isFavorite` / `favoriteCount`）→ 初值取 `DramaDetail`，换集**不清**
  //
  // ⚠️ 换集只清**集维度**那两个覆盖值（属上一集），**绝不能清**剧维度那两个
  //   （收藏是整部剧，与剧详情同一份记录）。

  /// 点赞动作**之后** c06 返回的态与计数（计数是**变更后**的，规格 `:27`）。
  final isLikedOverride = RxnBool();
  final likeCountOverride = RxnInt();

  /// 收藏动作**之后** c06 返回的态与计数。
  final favoriteOverride = RxnBool();
  final favoriteCountOverride = RxnInt();

  /// c03 详情带来的**剧维度**初值（换集时不清）。
  final dramaIsFavorite = RxnBool();
  final dramaFavoriteCount = RxnInt();

  /// 本集是否已点赞。`null` = 未登录/未知。
  ///
  /// ⚠️ **不得据 `null` 判定「没点赞」，更不得据它发取消请求** —— 视图只有「选中/未选中」
  /// 两种视觉，所以 `null` 会渲染成未选中；这是允许的降级（与 `isFavorite` 同口径），
  /// **不代表**界面能区分三态。真正的判定在 logic 里：`isLiked == true` 才发 DELETE。
  bool? get isLiked => isLikedOverride.value ?? currentEpisode?.isLiked;

  /// 点赞数。
  int? get likeCount => likeCountOverride.value ?? currentEpisode?.likeCount;

  /// 是否已收藏（**剧维度**）。三态：`null` = 未登录/未知。
  bool? get isFavorite => favoriteOverride.value ?? dramaIsFavorite.value;

  /// 整剧收藏数。`null` = 详情还没出来 → 界面**不显示数字**，
  /// 不要 `?? 0`（会显示成「0 人收藏」）。
  int? get favoriteCount =>
      favoriteCountOverride.value ?? dramaFavoriteCount.value;

  /// 点赞 / 收藏请求在途（防连点）。
  final likeSubmitting = false.obs;
  final favoriteSubmitting = false.obs;

  // ── 交互层 ──

  /// 控制层是否可见（**沉浸播放**开关：`false` = 沉浸态）。
  ///
  /// 由底部那颗**常驻**的沉浸按钮切换（`PlayPlayerLogic.toggleControls`）；
  /// 沉浸态下控制层、右侧互动栏与上下渐隐一起收起，屏幕上只剩画面与那颗按钮。
  /// ⚠️ 2026-10 口径：**单击画面不再是它的开关**（单击画面 = 播放/暂停），
  /// 也没有「数秒无操作自动隐藏」的定时器 —— 控制层默认常显。
  final controlsVisible = true.obs;

  /// 本集是否已判定看完（进度比 > 0.9，客户端判定）。
  final finished = false.obs;

  /// 选集面板是否打开。
  final pickerOpen = false.obs;

  /// 倍速面板是否打开（控制层右上角那颗 `Icon 1.0x` 的出口）。
  final speedSheetOpen = false.obs;

  /// 未登录互动拦截弹窗（设计稿 `loginBackdrop`）。
  final loginDialogVisible = false.obs;

  // ── 派生 ──

  /// 当前凭证是否真的可播（可播 + 有地址）。付费墙时恒为 false。
  bool get canPlayNow {
    final cred = credential.value;
    return cred != null && cred.canPlay && (cred.playUrl?.isNotEmpty ?? false);
  }

  /// 当前播放倍速（`1.0` = 原速）——**唯一事实来自引擎快照**：
  /// 倍速是用户设定，引擎在重建 controller / 卸载 / 报错时也会把它带着
  /// （见 `PlaybackSnapshot.speed`），所以这里不另存一份，避免两处走偏。
  double get playbackSpeed => playback.value.speed;

  /// 当前集号（凭证为准；拿不到时回退到剧集数组）。
  int get currentEpNo =>
      credential.value?.epNo ?? currentEpisode?.epNo ?? 0;

  /// 当前集在剧集数组里的元素（点赞数/评论数/标题都从这里取）。
  EpisodeItem? get currentEpisode {
    final id = credential.value?.episodeId;
    if (id == null) return null;
    for (final episode in episodes) {
      if (episode.id == id) return episode;
    }
    return null;
  }

  /// 有效时长：**播放器时长优先，服务端 `durationMs` 兜底**
  /// （`docs/05` §4.3：时长不一致时以服务端为准做兜底）。
  int get effectiveDurationMs {
    final engineMs = playback.value.duration.inMilliseconds;
    if (engineMs > 0) return engineMs;
    return credential.value?.durationMs ?? 0;
  }

  /// 播放进度比（客户端判定，与服务端「已看完」口径一致：> 0.9）。
  double get progressRatio {
    final total = effectiveDurationMs;
    if (total <= 0) return 0;
    final position = playback.value.position.inMilliseconds;
    return (position / total).clamp(0.0, 1.0);
  }

  /// 是否还有下一集（`nextEpisodeId` 为 null = 已看完，**不得再请求下一集**）。
  bool get hasNextEpisode => credential.value?.nextEpisodeId != null;

}
