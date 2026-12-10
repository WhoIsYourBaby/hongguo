import 'package:json_annotation/json_annotation.dart';

// `{ok:true}` 是跨模块协议元素，已收敛到 `common_models.dart`。
// ⚠️ 指令顺序 import → export → part。
export 'common_models.dart' show OkResult;

part 'interaction_models.g.dart';

/// c06-interaction 的模型（收藏 / 点赞 / 评论 / 举报）。
///
/// 字段形状的事实来源：契约 `hg_server/docs/c06-interaction.md` +
/// 实抓的线上响应（2026-10-06）+ 服务端各 `*Vo`。
///
/// ⚠️ **三维度别记混**（`schema.prisma` 文件头就点名的约定）：
/// **收藏是「剧」维度**，**点赞与评论是「集」维度**。所以：
/// - 收藏的 `dramaId` 是**剧 id**
/// - 点赞/评论的 `episodeId` 是**集 id**
///
/// ⚠️ 写接口**返回变更后的最新计数**（`favoriteCount` / `likeCount`），
/// 客户端直接拿它更新 UI，**不要再拉一次列表**。

/// `POST/DELETE /interaction/favorites` 的响应（收藏态 + 变更后的计数）。
@JsonSerializable()
class FavoriteState {
  const FavoriteState({required this.favorited, required this.favoriteCount});

  final bool favorited;

  /// **整剧的**收藏总数（变更后）。
  final int favoriteCount;

  factory FavoriteState.fromJson(Map<String, dynamic> json) =>
      _$FavoriteStateFromJson(json);
  Map<String, dynamic> toJson() => _$FavoriteStateToJson(this);
}

/// `GET /interaction/favorites/:dramaId` 的响应（只问「收藏了没」）。
///
/// ⚠️ **未登录时不要调它** —— 这个接口**需登录**（契约里它不是 `@OptionalAuth`）。
/// 剧详情页那个「三态」的 `isFavorite` 来自 **c03 详情**，不是这里。
@JsonSerializable()
class FavoriteCheck {
  const FavoriteCheck({required this.favorited});

  final bool favorited;

  factory FavoriteCheck.fromJson(Map<String, dynamic> json) =>
      _$FavoriteCheckFromJson(json);
  Map<String, dynamic> toJson() => _$FavoriteCheckToJson(this);
}

/// `POST/DELETE /interaction/likes` 与评论点赞的响应。
///
/// ⚠️ **集维度与评论维度共用这个形状**（服务端契约如此），
/// 所以别从「计数」反推它是哪个维度 —— 由调用方自己知道。
@JsonSerializable()
class LikeState {
  const LikeState({required this.liked, required this.likeCount});

  final bool liked;
  final int likeCount;

  factory LikeState.fromJson(Map<String, dynamic> json) =>
      _$LikeStateFromJson(json);
  Map<String, dynamic> toJson() => _$LikeStateToJson(this);
}

/// `GET /interaction/comments` 的列表元素。
@JsonSerializable()
class CommentItem {
  const CommentItem({
    required this.id,
    required this.content,
    this.userId,
    this.nickname,
    this.avatar,
    this.likeCount = 0,
    this.isLiked = false,
    this.createdAt,
  });

  final int id;
  final String content;

  /// 作者 id —— **App 用它判断「这条是我发的」以显示删除入口**。
  final int? userId;
  final String? nickname;

  /// ⚠️ **原样透传、未签名**（与 c01 登录响应同口径）。本期恒为 `null`
  /// （头像不做，c02 §5.1），所以界面必须能优雅降级到预设头像；
  /// 将来开放头像时这里和 `cover` 一样需要签名 —— 届时由服务端改。
  final String? avatar;
  final int likeCount;

  /// **当前用户**是否点赞过这条（未登录恒为 `false`）。
  final bool isLiked;
  final DateTime? createdAt;

  DateTime? get createdAtLocal => createdAt?.toLocal();

  factory CommentItem.fromJson(Map<String, dynamic> json) =>
      _$CommentItemFromJson(json);
  Map<String, dynamic> toJson() => _$CommentItemToJson(this);
}

/// `POST /interaction/comments` 的响应。
///
/// ⚠️ **只有 `{id, content, createdAt}`**（契约明文）——
/// **不带新的 `commentCount`**。所以发评论成功后，页面上的评论数
/// 要么本地 +1、要么重拉列表，**不要指望这个响应给计数**。
/// 这与收藏/点赞的响应（带计数）**不一样**，别照抄。
@JsonSerializable()
class CommentCreated {
  const CommentCreated({
    required this.id,
    required this.content,
    this.createdAt,
  });

  final int id;
  final String content;
  final DateTime? createdAt;

  DateTime? get createdAtLocal => createdAt?.toLocal();

  factory CommentCreated.fromJson(Map<String, dynamic> json) =>
      _$CommentCreatedFromJson(json);
  Map<String, dynamic> toJson() => _$CommentCreatedToJson(this);
}

/// `POST /interaction/comments` 的请求体。
///
/// ⚠️ `parentId` **本期不落库**（契约 §八：MVP 只做一级评论）——
/// 服务端 DTO 留了字段但不写。所以**不要传它**，也别做成回复 UI。
/// 保留字段只是为了将来开放时不改协议。
@JsonSerializable()
class CreateCommentRequest {
  const CreateCommentRequest({required this.episodeId, required this.content});

  /// **集 id**（评论是集维度）。
  final int episodeId;
  final String content;

  factory CreateCommentRequest.fromJson(Map<String, dynamic> json) =>
      _$CreateCommentRequestFromJson(json);
  Map<String, dynamic> toJson() => _$CreateCommentRequestToJson(this);
}

/// `POST /interaction/reports` 的请求体。
@JsonSerializable()
class CreateReportRequest {
  const CreateReportRequest({
    required this.targetType,
    required this.targetId,
    required this.reason,
    this.description,
  });

  final ReportTargetType targetType;
  final int targetId;

  /// 举报原因 —— **线格式是自由文本**（`report.reason` 是 `VarChar(64)`，
  /// schema 里**没有** `ReportReason` 枚举）。App 发的是 [reportReasonOptions]
  /// 里那个**中文标签**，后台读到即人话、无需映射表。
  final String reason;

  /// 补充说明（可选，≤ 512；这是另一个字段，别把用户输入拼进 `reason`）。
  final String? description;

  factory CreateReportRequest.fromJson(Map<String, dynamic> json) =>
      _$CreateReportRequestFromJson(json);
  Map<String, dynamic> toJson() => _$CreateReportRequestToJson(this);
}

/// 举报对象类型（`schema.prisma` 的 `ReportTargetType`）。
enum ReportTargetType {
  @JsonValue('DRAMA')
  drama,
  @JsonValue('EPISODE')
  episode,
  @JsonValue('COMMENT')
  comment,
}

/// 举报理由的**固定选项**（App 侧约定，**不是**服务端枚举）。
///
/// ⚠️ **schema 里没有 `ReportReason` 枚举** —— `report.reason` 是自由文本
/// `VarChar(64)`，服务端 DTO 只做 `@IsString()` + `@MaxLength(64)`。
/// 依据 `specs/interaction_report_dialog.yaml:75`：`reason_picker` 要求
/// 「固定选项列表（**如**：内容违规、色情低俗、虚假信息、侵权、其他）」——
/// 「如」字说明这是举例，具体取值由 App 定。
///
/// **发出去的就是这些中文标签本身**，这样后台（b07 举报处置页）直接读到人话、
/// 不需要映射表。
///
/// ⚠️ 改这里的文案 = 改线上数据的取值，所以**只加不改**（考虑后台已收的历史数据）。
const List<String> reportReasonOptions = [
  '内容违规',
  '色情低俗',
  '虚假信息',
  '侵权',
  '其他',
];

/// 举报对象类型的中文文案（弹窗标题用）。
String reportTargetLabel(ReportTargetType type) => switch (type) {
  ReportTargetType.drama => '举报剧集',
  ReportTargetType.episode => '举报单集',
  ReportTargetType.comment => '举报评论',
};
