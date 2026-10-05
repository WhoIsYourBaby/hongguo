// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'play_models.dart';

// **************************************************************************
// JsonSerializableGenerator
// **************************************************************************

VipPlanBrief _$VipPlanBriefFromJson(Map<String, dynamic> json) => VipPlanBrief(
  id: (json['id'] as num).toInt(),
  name: json['name'] as String,
  days: (json['days'] as num).toInt(),
  priceCents: (json['priceCents'] as num).toInt(),
);

Map<String, dynamic> _$VipPlanBriefToJson(VipPlanBrief instance) =>
    <String, dynamic>{
      'id': instance.id,
      'name': instance.name,
      'days': instance.days,
      'priceCents': instance.priceCents,
    };

Paywall _$PaywallFromJson(Map<String, dynamic> json) => Paywall(
  dramaId: (json['dramaId'] as num).toInt(),
  dramaTitle: json['dramaTitle'] as String,
  priceCoin: (json['priceCoin'] as num).toInt(),
  coinBalance: (json['coinBalance'] as num).toInt(),
  vipPlan: json['vipPlan'] == null
      ? null
      : VipPlanBrief.fromJson(json['vipPlan'] as Map<String, dynamic>),
);

Map<String, dynamic> _$PaywallToJson(Paywall instance) => <String, dynamic>{
  'dramaId': instance.dramaId,
  'dramaTitle': instance.dramaTitle,
  'priceCoin': instance.priceCoin,
  'coinBalance': instance.coinBalance,
  'vipPlan': instance.vipPlan,
};

EpisodeCredential _$EpisodeCredentialFromJson(Map<String, dynamic> json) =>
    EpisodeCredential(
      episodeId: (json['episodeId'] as num).toInt(),
      epNo: (json['epNo'] as num).toInt(),
      durationMs: (json['durationMs'] as num).toInt(),
      playUrl: json['playUrl'] as String?,
      expiresAt: json['expiresAt'] == null
          ? null
          : DateTime.parse(json['expiresAt'] as String),
      canPlay: json['canPlay'] as bool,
      nextEpisodeId: (json['nextEpisodeId'] as num?)?.toInt(),
      paywall: json['paywall'] == null
          ? null
          : Paywall.fromJson(json['paywall'] as Map<String, dynamic>),
    );

Map<String, dynamic> _$EpisodeCredentialToJson(EpisodeCredential instance) =>
    <String, dynamic>{
      'episodeId': instance.episodeId,
      'epNo': instance.epNo,
      'durationMs': instance.durationMs,
      'playUrl': instance.playUrl,
      'expiresAt': instance.expiresAt?.toIso8601String(),
      'canPlay': instance.canPlay,
      'nextEpisodeId': instance.nextEpisodeId,
      'paywall': instance.paywall,
    };

ReportProgressRequest _$ReportProgressRequestFromJson(
  Map<String, dynamic> json,
) => ReportProgressRequest(
  dramaId: (json['dramaId'] as num).toInt(),
  episodeId: (json['episodeId'] as num).toInt(),
  progressMs: (json['progressMs'] as num).toInt(),
  durationMs: (json['durationMs'] as num).toInt(),
);

Map<String, dynamic> _$ReportProgressRequestToJson(
  ReportProgressRequest instance,
) => <String, dynamic>{
  'dramaId': instance.dramaId,
  'episodeId': instance.episodeId,
  'progressMs': instance.progressMs,
  'durationMs': instance.durationMs,
};

PlayHistoryItem _$PlayHistoryItemFromJson(Map<String, dynamic> json) =>
    PlayHistoryItem(
      dramaId: (json['dramaId'] as num).toInt(),
      dramaTitle: json['dramaTitle'] as String,
      cover: json['cover'] as String?,
      episodeId: (json['episodeId'] as num).toInt(),
      epNo: (json['epNo'] as num).toInt(),
      progressMs: (json['progressMs'] as num).toInt(),
      durationMs: (json['durationMs'] as num).toInt(),
      updatedAt: json['updatedAt'] == null
          ? null
          : DateTime.parse(json['updatedAt'] as String),
    );

Map<String, dynamic> _$PlayHistoryItemToJson(PlayHistoryItem instance) =>
    <String, dynamic>{
      'dramaId': instance.dramaId,
      'dramaTitle': instance.dramaTitle,
      'cover': instance.cover,
      'episodeId': instance.episodeId,
      'epNo': instance.epNo,
      'progressMs': instance.progressMs,
      'durationMs': instance.durationMs,
      'updatedAt': instance.updatedAt?.toIso8601String(),
    };

CursorData<T> _$CursorDataFromJson<T>(
  Map<String, dynamic> json,
  T Function(Object? json) fromJsonT,
) => CursorData<T>(
  list: (json['list'] as List<dynamic>).map(fromJsonT).toList(),
  nextCursor: json['nextCursor'] as String?,
  hasMore: json['hasMore'] as bool,
);

Map<String, dynamic> _$CursorDataToJson<T>(
  CursorData<T> instance,
  Object? Function(T value) toJsonT,
) => <String, dynamic>{
  'list': instance.list.map(toJsonT).toList(),
  'nextCursor': instance.nextCursor,
  'hasMore': instance.hasMore,
};

OkResult _$OkResultFromJson(Map<String, dynamic> json) =>
    OkResult(ok: json['ok'] as bool);

Map<String, dynamic> _$OkResultToJson(OkResult instance) => <String, dynamic>{
  'ok': instance.ok,
};
