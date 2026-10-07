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

  /// 播放事实（引擎快照）。
  final playback = PlaybackSnapshot.idle.obs;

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

  // ── 付费墙（业务状态，不弹 toast）──

  /// 待展示的付费墙数据；null 表示不展示。
  final paywall = Rxn<Paywall>();

  /// 付费墙针对的集（可能是**下一集** —— D7 轻提示里的「查看解锁方式」）。
  final paywallEpisodeId = RxnInt();
  final paywallEpNo = RxnInt();

  /// 该付费墙是否**卡住了当前集**（true：面板关闭意味着离开页面）。
  final paywallBlocking = false.obs;

  // ── 轻互动（c06 写接口）──
  //
  // ⚠️ **一律「写接口覆盖值 ?? 详情初值」**，与剧详情页的 `isFavorite` 同一个模式：
  //   写接口只在**动作之后**才回状态，所以初值必须来自详情，否则用户一进页面
  //   看到的就是「未点赞 / 未收藏」。
  // - `isLiked`   ← c03 详情的 `episodes[].isLiked`（**集维度**，随当前集自动跟随）
  // - `likeCount` ← c03 详情的 `episodes[].likeCount`（同上）
  // - `isFavorite` / `favoriteCount` ← c03 详情的 `DramaDetail`（**剧维度**，不随换集变）
  //
  // ⚠️ 三个 `*Override` 是**写接口的返回值**，只在 `_loadEpisodes` 与换集时清空 ——
  //   换集必须清 `isLiked`/`likeCount`（属上一集），**不能清** `isFavorite`/`favoriteCount`
  //   （剧维度，换集不变）。

  /// 点赞动作**之后** c06 返回的点赞态。
  final isLikedOverride = RxnBool();

  /// 点赞动作**之后** c06 返回的**变更后**计数（规格 `:27`：直接用于更新 UI）。
  final likeCountOverride = RxnInt();

  /// 收藏动作**之后** c06 返回的收藏态。
  final favoriteOverride = RxnBool();

  /// 收藏动作**之后** c06 返回的整剧收藏数。
  final favoriteCountOverride = RxnInt();

  /// 详情带来的**剧维度**初值 —— 换集时**不清**（收藏是整部剧，不是这一集）。
  final dramaIsFavorite = RxnBool();
  final dramaFavoriteCount = RxnInt();

  /// 本集是否已点赞。`null` = 未登录/未知（**不得当 `false` 渲染成「未点赞」**）。
  ///
  /// 初值来自 c03 详情里该集的 `isLiked` —— 这是点赞态**唯一**能在动作之前取到的
  /// 来源（c06 的写接口只在动作后才回 `liked`）。写成 getter 而不是手动播种，
  /// 是为了让它在**换集后自动跟随** `currentEpisode`。
  bool? get isLiked => isLikedOverride.value ?? currentEpisode?.isLiked;

  /// 点赞数：动作后用 c06 的变更后计数，动作前用 c03 详情的**该集**计数
  /// （详情里就有，不是编的）。
  int? get likeCount => likeCountOverride.value ?? currentEpisode?.likeCount;

  /// 是否已收藏（**剧维度**）。三态：`null` = 未登录/未知。
  bool? get isFavorite => favoriteOverride.value ?? dramaIsFavorite.value;

  /// 整剧收藏数：动作后用 c06 的返回值，动作前用 c03 详情的初值。
  ///
  /// ⚠️ `DramaDetail.favoriteCount` **恒为整数、无 `null`**（与 `isFavorite` 不同）；
  /// 这里的 `null` 只可能是「详情还没加载出来」→ 界面不显示数字，
  /// **不要**用 `?? 0` 顶上（会显示成「0 人收藏」）。
  int? get favoriteCount =>
      favoriteCountOverride.value ?? dramaFavoriteCount.value;

  /// 点赞 / 收藏请求在途（防连点）。
  final likeSubmitting = false.obs;
  final favoriteSubmitting = false.obs;

  // ── 交互层 ──

  /// 控制层是否可见（点击画面切换，数秒无操作由视图自动隐藏）。
  final controlsVisible = true.obs;

  /// D7 轻提示：连播撞到付费集**之前**给一次。
  final hintVisible = false.obs;

  /// 已看完浮层 / 自动连播倒计时。
  final endOverlayVisible = false.obs;
  final endCountdown = 0.obs;

  /// 本集是否已判定看完（进度比 > 0.9，客户端判定）。
  final finished = false.obs;

  /// 选集面板是否打开。
  final pickerOpen = false.obs;

  /// 未登录互动拦截弹窗（设计稿 `loginBackdrop`）。
  final loginDialogVisible = false.obs;

  // ── 派生 ──

  /// 当前凭证是否真的可播（可播 + 有地址）。付费墙时恒为 false。
  bool get canPlayNow {
    final cred = credential.value;
    return cred != null && cred.canPlay && (cred.playUrl?.isNotEmpty ?? false);
  }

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
