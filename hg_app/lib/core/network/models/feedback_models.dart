import 'package:json_annotation/json_annotation.dart';

/// `{ok: true}` 形状的响应（设备上报等「只关心成功与否」的写接口）。
///
/// ⚠️ **不在这里重复定义** —— c01/c02/c05/c06 的这个形状是**同一个协议元素**，
/// 已收敛到 `models/common_models.dart` 的 `OkResult`。
export 'common_models.dart' show OkResult;

part 'feedback_models.g.dart';

/// c02-account 的「意见反馈」相关模型。
///
/// 字段形状的事实来源：契约 `hg_server/docs/c02-account.md` +
/// 实抓的线上响应（2026-10-06）+ 服务端 `FeedbackVo`。
///
/// ⚠️ 反馈是**只存不答**的（契约 §八：本期不做回复与推送）——
/// `status` / `reply` 客户端只读展示，不要做成对话流。

/// 反馈处理状态（`schema.prisma` 的 `FeedbackStatus`）。
///
/// ⚠️ **只有三个取值**：`PENDING` / `REPLIED` / `CLOSED`。
/// （我第一版按想象写了 `processing/resolved/rejected` —— 查 schema 才改对。
/// 枚举值不要凭业务直觉猜，去 `schema.prisma` 逐字抄。）
///
/// ⚠️ 本期**不会出现 `REPLIED`**（不做回复功能），但值留着。
enum FeedbackStatus {
  @JsonValue('PENDING')
  pending,
  @JsonValue('REPLIED')
  replied,
  @JsonValue('CLOSED')
  closed,
}

/// `GET /api/user/account/feedback` 的元素（我的反馈记录）。
@JsonSerializable()
class FeedbackItem {
  const FeedbackItem({
    required this.id,
    required this.content,
    this.images = const [],
    this.contact,
    this.status,
    this.reply,
    this.createdAt,
  });

  final int id;
  final String content;

  /// 反馈配图。⚠️ **服务端原样透传、不签名** —— 与 `cover` 不同。
  /// 上传时走 s01 的 STS 直传，落库的是完整 URL（契约 §5.4 校验的是**归属前缀**
  /// `feedback/{userId}/`，不是桶内 key）。所以这里不要做任何拼接。
  final List<String> images;

  /// 联系方式（可选，用户自己填）。
  final String? contact;
  final FeedbackStatus? status;

  /// 官方回复。本期恒为 `null`（不做回复功能）。
  final String? reply;
  final DateTime? createdAt;

  DateTime? get createdAtLocal => createdAt?.toLocal();

  factory FeedbackItem.fromJson(Map<String, dynamic> json) =>
      _$FeedbackItemFromJson(json);
  Map<String, dynamic> toJson() => _$FeedbackItemToJson(this);
}

/// `GET /api/user/account/feedback` 的**请求参数**。
///
/// 页码型分页（`{list,total,page,pageSize}`，**无 `totalPages`**）。
@JsonSerializable()
class FeedbackQuery {
  const FeedbackQuery({this.page = 1, this.pageSize = 20});

  final int page;
  final int pageSize;

  factory FeedbackQuery.fromJson(Map<String, dynamic> json) =>
      _$FeedbackQueryFromJson(json);
  Map<String, dynamic> toJson() => _$FeedbackQueryToJson(this);
}

/// `POST /api/user/account/feedback` 的请求体。
///
/// ⚠️ 服务端会校验：内容非空（否则 `20204`）、同一用户 60 秒冷静期（否则 `20205`）、
/// 图片必须落在**自己的** `feedback/{userId}/` 目录下且不超过 3 张（否则 `20206`）。
/// **图 URL 一律来自 s01 的 STS 直传结果**，不要自己拼。
@JsonSerializable()
class CreateFeedbackRequest {
  const CreateFeedbackRequest({
    required this.content,
    this.images = const [],
    this.contact,
  });

  final String content;
  final List<String> images;
  final String? contact;

  factory CreateFeedbackRequest.fromJson(Map<String, dynamic> json) =>
      _$CreateFeedbackRequestFromJson(json);
  Map<String, dynamic> toJson() => _$CreateFeedbackRequestToJson(this);
}

/// `POST /api/user/account/feedback` 的响应。
///
/// ⚠️ 只回 `{id, createdAt}` —— **不回完整 FeedbackVo**（契约如此）。
/// 所以提交成功后要么把本地草稿拼成一条乐观条目，要么重新 `GET /feedback`；
/// 不要假装拿到了服务端算好的 `status`。
@JsonSerializable()
class CreateFeedbackResult {
  const CreateFeedbackResult({required this.id, this.createdAt});

  final int id;
  final DateTime? createdAt;

  DateTime? get createdAtLocal => createdAt?.toLocal();

  factory CreateFeedbackResult.fromJson(Map<String, dynamic> json) =>
      _$CreateFeedbackResultFromJson(json);
  Map<String, dynamic> toJson() => _$CreateFeedbackResultToJson(this);
}

/// `POST /api/user/account/devices` 的请求体（设备上报）。
///
/// ⚠️ **幂等**：`user_device` 有 `@@unique([userId, deviceId])`，
/// 同一设备重复上报不会报错、也不会插第二行。所以启动时无脑上报即可。
@JsonSerializable()
class DeviceReportRequest {
  const DeviceReportRequest({
    required this.deviceId,
    this.platform,
    this.pushToken,
    this.appVersion,
  });

  /// ⚠️ 必须是**稳定的设备标识**（首次生成后持久化在 `LocalStore`）——
  /// 每次冷启动都换一个值等于每次插一行新设备。
  final String deviceId;
  final String? platform;
  final String? pushToken;
  final String? appVersion;

  factory DeviceReportRequest.fromJson(Map<String, dynamic> json) =>
      _$DeviceReportRequestFromJson(json);
  Map<String, dynamic> toJson() => _$DeviceReportRequestToJson(this);
}
