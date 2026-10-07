import 'package:get/get.dart';

import '../../core/network/models/content_models.dart';
import '../../core/network/models/play_models.dart';
import 'feed_models.dart';

/// 一条剧的**互动覆盖**（c06 写接口返回的**变更后**值）。
///
/// feed 条目自带初值（服务端 `c04-feed.md` §九），用户点过之后以**响应值**覆盖它
/// —— 规格 `feed_home.yaml:178-180`「集维度点赞、剧维度收藏；**用响应计数更新 UI**」。
///
/// ⚠️ 这里每个字段都是「**覆盖值**」，`null` = 还没被覆盖（不是「值是 null」）：
/// 生效值一律用 `覆盖 ?? 条目初值`，而 `isLiked`/`isFavorite` 的三态语义由条目字段承载。
class FeedInteraction {
  const FeedInteraction({
    this.likeCount,
    this.isLiked,
    this.favoriteCount,
    this.isFavorite,
    this.commentCount,
  });

  final int? likeCount;
  final bool? isLiked;
  final int? favoriteCount;
  final bool? isFavorite;
  final int? commentCount;

  FeedInteraction copyWith({
    int? likeCount,
    bool? isLiked,
    int? favoriteCount,
    bool? isFavorite,
    int? commentCount,
  }) => FeedInteraction(
    likeCount: likeCount ?? this.likeCount,
    isLiked: isLiked ?? this.isLiked,
    favoriteCount: favoriteCount ?? this.favoriteCount,
    isFavorite: isFavorite ?? this.isFavorite,
    commentCount: commentCount ?? this.commentCount,
  );
}

/// 一条剧的**运行时状态**（凭证 / 当前集 / 进度 / 错误）。
///
/// 做成不可变值对象：每次变更整体替换 `runtime[dramaId]`，
/// 让 `RxMap` 的通知语义简单可靠（同 `RankingTabData` 的做法）。
class FeedItemRuntime {
  const FeedItemRuntime({
    this.episodeId,
    this.epNo,
    this.credential,
    this.error,
    this.loading = false,
  });

  /// 当前正在播（或准备播）的集 id。
  final int? episodeId;
  final int? epNo;

  /// c05 的播放凭证；`canPlay:false` 时它**也是有效的**（里面带 `paywall`）。
  final EpisodeCredential? credential;

  /// 该条的错误文案（`20801` 已下架 / `20802` 视频处理中 / 网络）。
  /// **只在该条成为当前条目时展示** —— 预取失败要静默（规格 `prefetching`）。
  final String? error;

  final bool loading;

  FeedItemRuntime copyWith({
    int? episodeId,
    int? epNo,
    EpisodeCredential? credential,
    String? error,
    bool? loading,
    bool clearError = false,
  }) {
    return FeedItemRuntime(
      episodeId: episodeId ?? this.episodeId,
      epNo: epNo ?? this.epNo,
      credential: credential ?? this.credential,
      error: clearError ? null : (error ?? this.error),
      loading: loading ?? this.loading,
    );
  }
}

/// 推荐流页面状态 —— 对应 `specs/feed_home.yaml`。
///
/// 只放**原始状态**，不放派生 UI（派生逻辑放 view 或 [FeedLogic] 的 getter）。
class FeedState {
  /// 首屏加载中（整页占位：**不白屏**，规格 `initial_loading`）。
  final loading = true.obs;

  /// 首屏错误（整页错误态）；空串 = 无错误。
  final error = ''.obs;

  /// 该错误是否需要「重新登录」（`20003` / `20004`，规格 `error_unauthorized`）。
  final needLogin = false.obs;

  /// 非首屏的页面级失败（翻页 / 网络）：顶部横幅提示，**保留已加载内容**（规格 `error_network`）。
  final banner = ''.obs;

  final items = <FeedItem>[].obs;

  /// 服务端如实返回；`false` = 到底了，**不再发任何 feed 请求**。
  final hasMore = false.obs;

  /// 下一页游标（不透明串，**原样回传**）。
  final nextCursor = RxnString();

  /// 当前条目下标。
  final index = 0.obs;

  /// 每条剧的运行时（key = dramaId）。
  final runtime = <int, FeedItemRuntime>{}.obs;

  final loadingMore = false.obs;

  /// 播放中 / 已暂停（暂停有两种来源：用户点击、切后台、付费墙）。
  final playing = false.obs;
  final paused = false.obs;
  final buffering = false.obs;

  /// 当前条目播放进度 0–1（进度条的 `i` 宽度）。
  final progress = 0.0.obs;

  /// 付费墙：**当前集不可播时**挂上的凭证（`canPlay:false` + `paywall{}`）。
  final paywall = Rxn<EpisodeCredential>();

  /// 简介是否展开（按 dramaId）。
  final expanded = <int>{}.obs;

  /// dramaId → 剧简介（**兜底来源**）。
  ///
  /// ⚠️ 简介的**主来源是条目自带的 `FeedItem.description`**（服务端 c04 条目已带该字段，
  /// 与其它标量列同批读出、零额外查询）。这里只存「`firstEpisodeId` 缺失时那次
  /// c03 兜底顺带拿到的简介」，供条目没带简介时兜一下 —— view 的优先级是
  /// `item.description ?? state.synopsis[id]`。
  final synopsis = <int, String>{}.obs;

  /// dramaId → 标签名。**只有走了 c03 兜底的条目才有**（c04 刻意不带 `tags`，规格没要求）。
  final tags = <int, List<String>>{}.obs;

  /// 「已看完，上滑可换下一部」之类的居中徽标文案（空串 = 不显示）。
  final stageBadge = ''.obs;

  /// 上滑提示是否还没被消耗（首条、且用户还没滑动过）。
  final showSwipeHint = true.obs;

  /// 当前条目（越界/空库时为 null）。
  FeedItem? get current {
    final list = items;
    if (list.isEmpty) return null;
    final i = index.value.clamp(0, list.length - 1);
    return list[i];
  }

  FeedItemRuntime? runtimeOf(int dramaId) => runtime[dramaId];

  bool isExpanded(int dramaId) => expanded.contains(dramaId);

  // ── 互动（c06）────────────────────────────────────────────────────────

  /// dramaId → 互动覆盖（写接口返回的变更后计数/状态）。
  final interaction = <int, FeedInteraction>{}.obs;

  /// 点赞 / 收藏请求在途的剧（各自防连点）。
  final likeSubmitting = <int>{}.obs;
  final favoriteSubmitting = <int>{}.obs;

  /// 解锁请求在途（付费墙的「金币解锁」按钮防连点）。
  final unlocking = false.obs;

  /// 生效的互动值：**覆盖优先，否则用条目初值**（规格 `:178-180`）。
  ///
  /// ⚠️ 三态：`isLiked` / `isFavorite` 返回 `null` 表示**未知**（未登录），
  /// 调用方不得把它当 `false` 渲染成「未点赞/未收藏」。
  int likeCountOf(FeedItem item) => interaction[item.id]?.likeCount ?? item.likeCount;
  bool? isLikedOf(FeedItem item) => interaction[item.id]?.isLiked ?? item.isLiked;
  int commentCountOf(FeedItem item) =>
      interaction[item.id]?.commentCount ?? item.commentCount;
  int favoriteCountOf(FeedItem item) =>
      interaction[item.id]?.favoriteCount ?? item.favoriteCount;
  bool? isFavoriteOf(FeedItem item) =>
      interaction[item.id]?.isFavorite ?? item.isFavorite;

  // ── 选集面板（feed 条目没有剧集列表 → 打开时懒加载一次 c03 详情并缓存）──

  /// 面板是否打开。
  final pickerOpen = false.obs;

  /// 面板针对哪部剧（null = 未打开）。
  final pickerDramaId = RxnInt();

  /// 面板里的剧集（**只放该剧的**，切换剧时整体替换）。
  final pickerEpisodes = <EpisodeItem>[].obs;
  final pickerLoading = false.obs;
  final pickerError = RxnString();

  /// 面板头部要用到的两个 `c03` 字段（与剧集同一次请求拿到）。
  final pickerFreeEpisodeCount = 0.obs;
  final pickerEpisodePriceCoin = 0.obs;

  /// 首屏整页空态（内容库为空，**不造数据**）。
  bool get isEmptyFeed => items.isEmpty && !loading.value && error.value.isEmpty;
}
