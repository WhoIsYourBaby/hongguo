import 'package:get/get.dart';

import '../../core/network/models/content_models.dart';
import '../../core/network/models/search_models.dart';

/// 搜索页的四个「大态」—— 对应 `specs/content_search.yaml` 的 `states`。
///
/// ⚠️ **`empty` 不是独立态**：`total == 0` 仍属 [results]，由页面按
/// `items.isEmpty` 渲染空态（规格 `empty_result` 的 trigger 是 `total 为 0`）。
/// 这样「搜索成功但没结果」与「搜索失败」在代码里不会混淆。
enum SearchPhase {
  /// 未提交搜索：展示热搜 + 搜索历史（规格 `initial`）。
  initial,

  /// 提交后请求中：骨架 + 「正在搜索 X」+ 可取消（规格 `searching`）。
  searching,

  /// 已有结果（含 `total == 0` 的空结果）。
  results,

  /// 命中限流（HTTP 429 / `21101`）：提示 + **短暂禁用提交**（规格 `rate_limited`）。
  rateLimited,

  /// 网络异常 / 5xx（规格 `error`）。
  error,
}

/// 搜索页状态 —— `specs/content_search.yaml` + `design/od/content_search.html`。
///
/// ⚠️ **结果顺序完全由服务端决定**（完全匹配 > 前缀匹配 > 播放量）——
/// 这里只有一个 `List<DramaCard>`，**没有任何排序逻辑**，页面也不得重排。
class SearchState {
  SearchState({this.pageSize = 20});

  final int pageSize;

  // ── 搜索主流程 ──
  final phase = SearchPhase.initial.obs;

  /// 输入框当前内容（决定「搜索」按钮是否可用；空词提交是**无操作**）。
  final input = ''.obs;

  /// 已提交的关键词（结果计数与「正在搜索 X」都用它，不用输入框的实时值）。
  final query = ''.obs;

  /// 服务端返回的结果，**原序**。
  final items = <DramaCard>[].obs;

  final total = 0.obs;
  final page = 1.obs;
  final loadingMore = false.obs;
  final hasMore = false.obs;

  /// 限流 / 错误态的**主文案**（占满整页的那种）。
  final message = ''.obs;

  /// 顶部错误条（已有结果时失败：**保留结果**，只加一条可重试提示，规格 `error`）。
  final stripMessage = ''.obs;

  /// 限流冷却剩余秒数；> 0 时禁止提交（规格：短暂禁用，不是让用户反复点）。
  final cooldownSeconds = 0.obs;

  // ── 热搜（公开） ──
  final hotWords = <HotWord>[].obs;
  final hotLoading = false.obs;
  final hotError = ''.obs;

  // ── 搜索历史（需登录） ──
  final history = <SearchHistoryItem>[].obs;
  final historyLoading = false.obs;
  final historyLoaded = false.obs;
  final historyError = ''.obs;

  /// 「搜索」按钮是否可用（空词 / 请求中 / 冷却中都禁用 —— 防连点打满 30/min）。
  bool get canSubmit =>
      input.value.trim().isNotEmpty &&
      phase.value != SearchPhase.searching &&
      cooldownSeconds.value == 0;

  /// 空结果（`total == 0`）—— 规格 `empty_result`。
  bool get emptyResult =>
      phase.value == SearchPhase.results && items.isEmpty;

  /// 是否已提交过搜索（决定热搜 / 历史区块的可见性：规格要求「未提交搜索时」才显示）。
  bool get submitted => phase.value != SearchPhase.initial;
}
