// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'common_models.dart';

// **************************************************************************
// JsonSerializableGenerator
// **************************************************************************

OkResult _$OkResultFromJson(Map<String, dynamic> json) =>
    OkResult(ok: json['ok'] as bool);

Map<String, dynamic> _$OkResultToJson(OkResult instance) => <String, dynamic>{
  'ok': instance.ok,
};

PagedData<T> _$PagedDataFromJson<T>(
  Map<String, dynamic> json,
  T Function(Object? json) fromJsonT,
) => PagedData<T>(
  list: (json['list'] as List<dynamic>).map(fromJsonT).toList(),
  total: (json['total'] as num).toInt(),
  page: (json['page'] as num).toInt(),
  pageSize: (json['pageSize'] as num).toInt(),
);

Map<String, dynamic> _$PagedDataToJson<T>(
  PagedData<T> instance,
  Object? Function(T value) toJsonT,
) => <String, dynamic>{
  'list': instance.list.map(toJsonT).toList(),
  'total': instance.total,
  'page': instance.page,
  'pageSize': instance.pageSize,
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
