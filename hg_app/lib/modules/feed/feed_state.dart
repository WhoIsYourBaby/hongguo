import 'package:get/get.dart';

import '../../core/network/models/play_models.dart';
import 'feed_models.dart';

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

  /// dramaId → 剧简介。
  ///
  /// ⚠️ **c04 的条目契约里没有 `description`**（只有 id/title/cover/categoryName/
  /// totalEpisodes/freeEpisodeCount/finishStatus/resumeEpisodeId/resumeProgressMs/reason），
  /// 所以简介只能从 c03 详情（`/content/dramas/:id`）补；**补不到就不显示**，
  /// 不编造文案。见交付报告「契约缺口」。
  final synopsis = <int, String>{}.obs;

  /// dramaId → 标签名（同样来自 c03 详情，补不到就只显示分类）。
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

  /// 首屏整页空态（内容库为空，**不造数据**）。
  bool get isEmptyFeed => items.isEmpty && !loading.value && error.value.isEmpty;
}
