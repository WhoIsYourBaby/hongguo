import 'package:json_annotation/json_annotation.dart';

part 'search_models.g.dart';

/// c08-search 的模型（搜索 / 热搜 / 历史）。
///
/// 字段形状的事实来源：契约 `hg_server/docs/c08-search.md` +
/// 实抓的线上响应（2026-10-06）。
///
/// ⚠️ **搜索结果复用 c03 的 `DramaCard`**（服务端刻意对齐，两列 `LIKE` 后
/// 按「完全匹配 > 前缀 > 播放量」排序）—— 本文件**不**再定义一份剧卡片模型。

/// `GET /api/user/search/hot` 的元素（热搜词，**公开接口**）。
@JsonSerializable()
class HotWord {
  const HotWord({required this.word, this.sort = 0});

  final String word;

  /// 服务端排序位（越小越靠前）。**客户端不重排**。
  final int sort;

  factory HotWord.fromJson(Map<String, dynamic> json) => _$HotWordFromJson(json);
  Map<String, dynamic> toJson() => _$HotWordToJson(this);
}

/// `GET /api/user/search/history` 的元素（我的搜索历史）。
///
/// ⚠️ 这个接口**无请求参数、直接返回数组**（不是分页信封），最多 20 条。
/// ⚠️ 服务端写入时会**去重**（同一个词只留最近一次），超 20 条**删最旧**。
@JsonSerializable()
class SearchHistoryItem {
  const SearchHistoryItem({
    required this.id,
    required this.keyword,
    this.createdAt,
  });

  final int id;
  final String keyword;
  final DateTime? createdAt;

  DateTime? get createdAtLocal => createdAt?.toLocal();

  factory SearchHistoryItem.fromJson(Map<String, dynamic> json) =>
      _$SearchHistoryItemFromJson(json);
  Map<String, dynamic> toJson() => _$SearchHistoryItemToJson(this);
}
