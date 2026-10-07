import 'package:get/get.dart';

import '../../core/network/models/content_models.dart';

/// 剧详情页状态 —— 对应 `specs/content_drama_detail.yaml`。
///
/// 三态互斥：`notFound`（`20601`）/ `error`（网络异常或 5xx）/ 正常渲染。
class DramaDetailState {
  /// 详情数据。**路由切换必须重置** —— 这里靠「一页一 logic」天然保证：
  /// 每次进入路由新建 logic，不存在上一部剧的残留（规格 `initial_loading`）。
  final detail = Rxn<DramaDetail>();

  /// 首屏骨架。
  final loading = true.obs;

  /// 下拉刷新进行中。
  final refreshing = false.obs;

  /// 网络异常 / 5xx 的错误文案（保留骨架并提供重试；已有内容时不清空）。
  final error = RxnString();

  /// `code == 20601`：剧不存在 / 未过审 / 已下架（**统一码，不区分三者**）。
  ///
  /// 触发后**不渲染任何剧数据**。
  final notFound = false.obs;

  /// `20601` 的展示文案（**服务端 message 优先**，缺省回「剧不存在或已下架」）。
  final notFoundMessage = RxnString();

  /// 选集数据 —— ⚠️ 一律以 `episodes` **数组长度**为准，绝不用 `totalEpisodes` 补位。
  List<EpisodeItem> get episodes => detail.value?.episodes ?? const [];

  bool get hasEpisodes => episodes.isNotEmpty;

  /// 续播集（`resumeEpisodeId` 在 `episodes` 里找不到时返回 null → 主按钮退回「开始观看」）。
  EpisodeItem? get resumeEpisode {
    final id = detail.value?.resumeEpisodeId;
    if (id == null) return null;
    for (final episode in episodes) {
      if (episode.id == id) return episode;
    }
    return null;
  }

  /// 续播进度（毫秒）。
  int? get resumeProgressMs => detail.value?.resumeProgressMs;

  // ── 收藏（c06，剧维度）──

  /// 本页操作后的收藏态（**本地优先**：操作成功后以 c06 响应为准，
  /// 而不是等下一次详情刷新）。
  ///
  /// 每次 `load()` 拿到新详情时清空，回到「以服务端详情为准」。
  final favoriteOverride = RxnBool();

  /// 收藏动作**之后**服务端返回的整剧收藏数（c06 写接口的响应）。
  ///
  /// ⚠️ 它**只是覆盖值**，不是取数来源 —— 详情页在**动作发生之前**也要显示数字，
  /// 那个初值来自 `DramaDetail.favoriteCount`（c03 详情）。见 [favoriteCount]。
  final favoriteCountOverride = RxnInt();

  /// 收藏请求在途（防连点）。
  final favoriteSubmitting = false.obs;

  /// 生效的收藏态 —— **三态**（规格 `:25`）：
  /// `null` = 未登录/未知（**不得当 false 渲染成「未收藏」**，只能按默认未选中态渲染
  /// 且点击先走登录）；`true`/`false` 才是已知的收藏状态。
  bool? get isFavorite => favoriteOverride.value ?? detail.value?.isFavorite;

  /// 生效的整剧收藏总数 —— **动作后以 c06 响应为准，动作前用 c03 详情的初值**。
  ///
  /// ⚠️ 这个回落顺序是**必须**的：c06 的收藏接口只在动作之后才回 `favoriteCount`，
  /// 若只认它，用户一进详情页就永远看不到数字（这正是此前的缺陷）。
  ///
  /// ⚠️ `DramaDetail.favoriteCount` **恒为整数、无 `null`**（与 `isFavorite` 不同），
  /// 所以这里 `null` 只可能出现在「详情还没加载出来」时 → 界面此时**不显示数字**，
  /// **不要**用 `?? 0` 把它变成「0 人收藏」。
  int? get favoriteCount =>
      favoriteCountOverride.value ?? detail.value?.favoriteCount;
}
