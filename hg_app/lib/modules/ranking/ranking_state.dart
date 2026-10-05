import 'package:get/get.dart';

import '../../core/network/models/content_models.dart';

/// 单个榜单 Tab 的数据 —— 四个 Tab **各自独立**维护（规格 `tab_switching`）。
///
/// 做成不可变值对象：每次变更整体替换 `tabs[type]`，让 `RxMap` 的通知语义简单可靠。
class RankingTabData {
  const RankingTabData({
    this.items = const [],
    this.loading = false,
    this.loaded = false,
    this.error,
  });

  final List<DramaCard> items;
  final bool loading;

  /// 是否成功加载过（用于「已加载过的 Tab 直接展示缓存」）。
  final bool loaded;

  /// 该 Tab 的错误（失败时保留 `items`，规格 `error`：保留已加载内容）。
  final String? error;
}

/// 榜单页状态 —— 对应 `specs/content_ranking.yaml`。
///
/// ⚠️ **没有 `rank` 字段**：名次由 view 按数组下标派生（服务端不返回 rank，客户端不重排）。
class RankingState {
  /// 当前选中的榜单维度：`hot` / `rising` / `newest` / `finished`。
  final type = RankingType.hot.obs;

  /// 每个 Tab 独立的数据。
  final tabs = <String, RankingTabData>{}.obs;

  RankingTabData dataOf(String type) => tabs[type] ?? const RankingTabData();

  List<DramaCard> get items => dataOf(type.value).items;
  bool get loading => dataOf(type.value).loading;
  bool get loaded => dataOf(type.value).loaded;
  String? get error => dataOf(type.value).error;
}

/// Tab 顺序与文案（规格 `ranking_tabs`：热播榜 / 飙升榜 / 新剧榜 / 完结榜）。
const List<(String, String)> rankingTabs = <(String, String)>[
  (RankingType.hot, '热播榜'),
  (RankingType.rising, '飙升榜'),
  (RankingType.newest, '新剧榜'),
  (RankingType.finished, '完结榜'),
];
