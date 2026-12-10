import 'package:json_annotation/json_annotation.dart';

part 'common_models.g.dart';

/// 跨模块共用的**协议元素**（不是某个模块的业务模型）。
///
/// 只放「多个模块形状完全一致、且语义就是同一个东西」的类型 ——
/// 业务模型（剧卡片、评论、订单…）仍然各归各模块的文件，
/// 免得某一侧改形状时牵连另一侧。

/// 写接口的 `{ok: true}` 响应。
///
/// 用它的接口（截至 2026-10-06）：
/// `c01` logout · `c02` 设备上报 · `c05` 历史删除/清空 · `c06` 删评论/举报
///
/// ⚠️ **它只表达「成功与否」**：这些接口的契约都明确不回业务数据。
/// 所以别拿它当「服务端确认了某件事」的证据 —— 例如删评论回 `{ok:true}`
/// 不代表列表已经刷新，页面要自己决定重拉还是本地删除。
///
/// ⚠️ 与它长得像但**不是**它的：`CommentCreated`（`{id,content,createdAt}`）、
/// `CreateFeedbackResult`（`{id,createdAt}`）—— 那些带业务字段，各归各模块。
@JsonSerializable()
class OkResult {
  const OkResult({required this.ok});

  final bool ok;

  factory OkResult.fromJson(Map<String, dynamic> json) => _$OkResultFromJson(json);
  Map<String, dynamic> toJson() => _$OkResultToJson(this);
}

/// **页码型**分页信封：`{list,total,page,pageSize}`。
///
/// ⚠️ **没有 `totalPages`**（`00-OVERVIEW.md:203`）—— 总页数由 `total / pageSize` 自算。
/// ⚠️ 越界是**夹取**：`page=999` 不报错，响应回显夹取后的 `page`。
///
/// 用它的接口：c02 反馈列表 · c03 剧列表 · c06 收藏列表 · c07 订单/流水 · c08 搜索。
/// （原先寄居在 `content_models.dart`，四个模块都 import 它 —— 已收敛到这里，
/// `content_models.dart` 保留 re-export 以免动已提交的调用方与测试。）
@JsonSerializable(genericArgumentFactories: true)
class PagedData<T> {
  const PagedData({
    required this.list,
    required this.total,
    required this.page,
    required this.pageSize,
  });

  final List<T> list;
  final int total;
  final int page;
  final int pageSize;

  factory PagedData.fromJson(
    Map<String, dynamic> json,
    T Function(Object? json) fromJsonT,
  ) => _$PagedDataFromJson(json, fromJsonT);

  Map<String, dynamic> toJson(Object? Function(T value) toJsonT) =>
      _$PagedDataToJson(this, toJsonT);
}

/// **游标型**分页信封：`{list,nextCursor,hasMore}`。
///
/// ⚠️ 与 [PagedData] 不同：**没有** `total`/`page`/`pageSize`。
/// `nextCursor` 为 `null` 表示到底了。
///
/// ⚠️ 游标是**不透明串**（base64），客户端**不得解析其内容**，只能原样回传。
/// 自己拼一个游标 = 依赖服务端内部实现，早晚会坏。
///
/// 用它的接口：c05 观看历史 · c06 评论列表。
/// （原先寄居在 `play_models.dart`，已收敛到这里，那边保留 re-export。）
@JsonSerializable(genericArgumentFactories: true)
class CursorData<T> {
  const CursorData({
    required this.list,
    this.nextCursor,
    required this.hasMore,
  });

  final List<T> list;
  final String? nextCursor;
  final bool hasMore;

  factory CursorData.fromJson(
    Map<String, dynamic> json,
    T Function(Object? json) fromJsonT,
  ) => _$CursorDataFromJson(json, fromJsonT);

  Map<String, dynamic> toJson(Object? Function(T value) toJsonT) =>
      _$CursorDataToJson(this, toJsonT);
}
