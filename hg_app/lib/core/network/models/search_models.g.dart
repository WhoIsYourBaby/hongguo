// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'search_models.dart';

// **************************************************************************
// JsonSerializableGenerator
// **************************************************************************

HotWord _$HotWordFromJson(Map<String, dynamic> json) => HotWord(
  word: json['word'] as String,
  sort: (json['sort'] as num?)?.toInt() ?? 0,
);

Map<String, dynamic> _$HotWordToJson(HotWord instance) => <String, dynamic>{
  'word': instance.word,
  'sort': instance.sort,
};

SearchHistoryItem _$SearchHistoryItemFromJson(Map<String, dynamic> json) =>
    SearchHistoryItem(
      id: (json['id'] as num).toInt(),
      keyword: json['keyword'] as String,
      createdAt: json['createdAt'] == null
          ? null
          : DateTime.parse(json['createdAt'] as String),
    );

Map<String, dynamic> _$SearchHistoryItemToJson(SearchHistoryItem instance) =>
    <String, dynamic>{
      'id': instance.id,
      'keyword': instance.keyword,
      'createdAt': instance.createdAt?.toIso8601String(),
    };
