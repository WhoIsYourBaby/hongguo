// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'content_models.dart';

// **************************************************************************
// JsonSerializableGenerator
// **************************************************************************

CategoryItem _$CategoryItemFromJson(Map<String, dynamic> json) => CategoryItem(
  id: (json['id'] as num).toInt(),
  name: json['name'] as String,
  icon: json['icon'] as String?,
  sort: (json['sort'] as num?)?.toInt() ?? 0,
);

Map<String, dynamic> _$CategoryItemToJson(CategoryItem instance) =>
    <String, dynamic>{
      'id': instance.id,
      'name': instance.name,
      'icon': instance.icon,
      'sort': instance.sort,
    };

TagItem _$TagItemFromJson(Map<String, dynamic> json) => TagItem(
  id: (json['id'] as num).toInt(),
  name: json['name'] as String,
  sort: (json['sort'] as num?)?.toInt() ?? 0,
);

Map<String, dynamic> _$TagItemToJson(TagItem instance) => <String, dynamic>{
  'id': instance.id,
  'name': instance.name,
  'sort': instance.sort,
};

DramaCard _$DramaCardFromJson(Map<String, dynamic> json) => DramaCard(
  id: (json['id'] as num).toInt(),
  title: json['title'] as String,
  cover: json['cover'] as String?,
  description: json['description'] as String?,
  categoryName: json['categoryName'] as String?,
  totalEpisodes: (json['totalEpisodes'] as num?)?.toInt() ?? 0,
  freeEpisodeCount: (json['freeEpisodeCount'] as num?)?.toInt() ?? 0,
  playCount: (json['playCount'] as num?)?.toInt() ?? 0,
  favoriteCount: (json['favoriteCount'] as num?)?.toInt() ?? 0,
  likeCount: (json['likeCount'] as num?)?.toInt() ?? 0,
  finishStatus: $enumDecodeNullable(
    _$FinishStatusEnumMap,
    json['finishStatus'],
  ),
);

Map<String, dynamic> _$DramaCardToJson(DramaCard instance) => <String, dynamic>{
  'id': instance.id,
  'title': instance.title,
  'cover': instance.cover,
  'description': instance.description,
  'categoryName': instance.categoryName,
  'totalEpisodes': instance.totalEpisodes,
  'freeEpisodeCount': instance.freeEpisodeCount,
  'playCount': instance.playCount,
  'favoriteCount': instance.favoriteCount,
  'likeCount': instance.likeCount,
  'finishStatus': _$FinishStatusEnumMap[instance.finishStatus],
};

const _$FinishStatusEnumMap = {
  FinishStatus.ongoing: 'ONGOING',
  FinishStatus.finished: 'FINISHED',
};

DramaTagRef _$DramaTagRefFromJson(Map<String, dynamic> json) =>
    DramaTagRef(id: (json['id'] as num).toInt(), name: json['name'] as String);

Map<String, dynamic> _$DramaTagRefToJson(DramaTagRef instance) =>
    <String, dynamic>{'id': instance.id, 'name': instance.name};

EpisodeItem _$EpisodeItemFromJson(Map<String, dynamic> json) => EpisodeItem(
  id: (json['id'] as num).toInt(),
  epNo: (json['epNo'] as num).toInt(),
  title: json['title'] as String?,
  durationMs: (json['durationMs'] as num?)?.toInt() ?? 0,
  isFree: json['isFree'] as bool? ?? false,
  likeCount: (json['likeCount'] as num?)?.toInt() ?? 0,
  commentCount: (json['commentCount'] as num?)?.toInt() ?? 0,
  canPlay: json['canPlay'] as bool? ?? false,
);

Map<String, dynamic> _$EpisodeItemToJson(EpisodeItem instance) =>
    <String, dynamic>{
      'id': instance.id,
      'epNo': instance.epNo,
      'title': instance.title,
      'durationMs': instance.durationMs,
      'isFree': instance.isFree,
      'likeCount': instance.likeCount,
      'commentCount': instance.commentCount,
      'canPlay': instance.canPlay,
    };

DramaDetail _$DramaDetailFromJson(Map<String, dynamic> json) => DramaDetail(
  id: (json['id'] as num).toInt(),
  title: json['title'] as String,
  cover: json['cover'] as String?,
  description: json['description'] as String?,
  categoryId: (json['categoryId'] as num?)?.toInt(),
  categoryName: json['categoryName'] as String?,
  tags:
      (json['tags'] as List<dynamic>?)
          ?.map((e) => DramaTagRef.fromJson(e as Map<String, dynamic>))
          .toList() ??
      const [],
  totalEpisodes: (json['totalEpisodes'] as num?)?.toInt() ?? 0,
  freeEpisodeCount: (json['freeEpisodeCount'] as num?)?.toInt() ?? 0,
  episodePriceCoin: (json['episodePriceCoin'] as num?)?.toInt() ?? 0,
  finishStatus: $enumDecodeNullable(
    _$FinishStatusEnumMap,
    json['finishStatus'],
  ),
  playCount: (json['playCount'] as num?)?.toInt() ?? 0,
  isFavorite: json['isFavorite'] as bool?,
  creatorName: json['creatorName'] as String?,
  resumeEpisodeId: (json['resumeEpisodeId'] as num?)?.toInt(),
  resumeProgressMs: (json['resumeProgressMs'] as num?)?.toInt(),
  episodes:
      (json['episodes'] as List<dynamic>?)
          ?.map((e) => EpisodeItem.fromJson(e as Map<String, dynamic>))
          .toList() ??
      const [],
);

Map<String, dynamic> _$DramaDetailToJson(DramaDetail instance) =>
    <String, dynamic>{
      'id': instance.id,
      'title': instance.title,
      'cover': instance.cover,
      'description': instance.description,
      'categoryId': instance.categoryId,
      'categoryName': instance.categoryName,
      'tags': instance.tags,
      'totalEpisodes': instance.totalEpisodes,
      'freeEpisodeCount': instance.freeEpisodeCount,
      'episodePriceCoin': instance.episodePriceCoin,
      'finishStatus': _$FinishStatusEnumMap[instance.finishStatus],
      'playCount': instance.playCount,
      'isFavorite': instance.isFavorite,
      'creatorName': instance.creatorName,
      'resumeEpisodeId': instance.resumeEpisodeId,
      'resumeProgressMs': instance.resumeProgressMs,
      'episodes': instance.episodes,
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
