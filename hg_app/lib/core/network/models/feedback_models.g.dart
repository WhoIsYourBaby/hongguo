// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'feedback_models.dart';

// **************************************************************************
// JsonSerializableGenerator
// **************************************************************************

FeedbackItem _$FeedbackItemFromJson(Map<String, dynamic> json) => FeedbackItem(
  id: (json['id'] as num).toInt(),
  content: json['content'] as String,
  images:
      (json['images'] as List<dynamic>?)?.map((e) => e as String).toList() ??
      const [],
  contact: json['contact'] as String?,
  status: $enumDecodeNullable(_$FeedbackStatusEnumMap, json['status']),
  reply: json['reply'] as String?,
  createdAt: json['createdAt'] == null
      ? null
      : DateTime.parse(json['createdAt'] as String),
);

Map<String, dynamic> _$FeedbackItemToJson(FeedbackItem instance) =>
    <String, dynamic>{
      'id': instance.id,
      'content': instance.content,
      'images': instance.images,
      'contact': instance.contact,
      'status': _$FeedbackStatusEnumMap[instance.status],
      'reply': instance.reply,
      'createdAt': instance.createdAt?.toIso8601String(),
    };

const _$FeedbackStatusEnumMap = {
  FeedbackStatus.pending: 'PENDING',
  FeedbackStatus.replied: 'REPLIED',
  FeedbackStatus.closed: 'CLOSED',
};

FeedbackQuery _$FeedbackQueryFromJson(Map<String, dynamic> json) =>
    FeedbackQuery(
      page: (json['page'] as num?)?.toInt() ?? 1,
      pageSize: (json['pageSize'] as num?)?.toInt() ?? 20,
    );

Map<String, dynamic> _$FeedbackQueryToJson(FeedbackQuery instance) =>
    <String, dynamic>{'page': instance.page, 'pageSize': instance.pageSize};

CreateFeedbackRequest _$CreateFeedbackRequestFromJson(
  Map<String, dynamic> json,
) => CreateFeedbackRequest(
  content: json['content'] as String,
  images:
      (json['images'] as List<dynamic>?)?.map((e) => e as String).toList() ??
      const [],
  contact: json['contact'] as String?,
);

Map<String, dynamic> _$CreateFeedbackRequestToJson(
  CreateFeedbackRequest instance,
) => <String, dynamic>{
  'content': instance.content,
  'images': instance.images,
  'contact': instance.contact,
};

CreateFeedbackResult _$CreateFeedbackResultFromJson(
  Map<String, dynamic> json,
) => CreateFeedbackResult(
  id: (json['id'] as num).toInt(),
  createdAt: json['createdAt'] == null
      ? null
      : DateTime.parse(json['createdAt'] as String),
);

Map<String, dynamic> _$CreateFeedbackResultToJson(
  CreateFeedbackResult instance,
) => <String, dynamic>{
  'id': instance.id,
  'createdAt': instance.createdAt?.toIso8601String(),
};

DeviceReportRequest _$DeviceReportRequestFromJson(Map<String, dynamic> json) =>
    DeviceReportRequest(
      deviceId: json['deviceId'] as String,
      platform: json['platform'] as String?,
      pushToken: json['pushToken'] as String?,
      appVersion: json['appVersion'] as String?,
    );

Map<String, dynamic> _$DeviceReportRequestToJson(
  DeviceReportRequest instance,
) => <String, dynamic>{
  'deviceId': instance.deviceId,
  'platform': instance.platform,
  'pushToken': instance.pushToken,
  'appVersion': instance.appVersion,
};
