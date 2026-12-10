// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'interaction_models.dart';

// **************************************************************************
// JsonSerializableGenerator
// **************************************************************************

FavoriteState _$FavoriteStateFromJson(Map<String, dynamic> json) =>
    FavoriteState(
      favorited: json['favorited'] as bool,
      favoriteCount: (json['favoriteCount'] as num).toInt(),
    );

Map<String, dynamic> _$FavoriteStateToJson(FavoriteState instance) =>
    <String, dynamic>{
      'favorited': instance.favorited,
      'favoriteCount': instance.favoriteCount,
    };

FavoriteCheck _$FavoriteCheckFromJson(Map<String, dynamic> json) =>
    FavoriteCheck(favorited: json['favorited'] as bool);

Map<String, dynamic> _$FavoriteCheckToJson(FavoriteCheck instance) =>
    <String, dynamic>{'favorited': instance.favorited};

LikeState _$LikeStateFromJson(Map<String, dynamic> json) => LikeState(
  liked: json['liked'] as bool,
  likeCount: (json['likeCount'] as num).toInt(),
);

Map<String, dynamic> _$LikeStateToJson(LikeState instance) => <String, dynamic>{
  'liked': instance.liked,
  'likeCount': instance.likeCount,
};

CommentItem _$CommentItemFromJson(Map<String, dynamic> json) => CommentItem(
  id: (json['id'] as num).toInt(),
  content: json['content'] as String,
  userId: (json['userId'] as num?)?.toInt(),
  nickname: json['nickname'] as String?,
  avatar: json['avatar'] as String?,
  likeCount: (json['likeCount'] as num?)?.toInt() ?? 0,
  isLiked: json['isLiked'] as bool? ?? false,
  createdAt: json['createdAt'] == null
      ? null
      : DateTime.parse(json['createdAt'] as String),
);

Map<String, dynamic> _$CommentItemToJson(CommentItem instance) =>
    <String, dynamic>{
      'id': instance.id,
      'content': instance.content,
      'userId': instance.userId,
      'nickname': instance.nickname,
      'avatar': instance.avatar,
      'likeCount': instance.likeCount,
      'isLiked': instance.isLiked,
      'createdAt': instance.createdAt?.toIso8601String(),
    };

CommentCreated _$CommentCreatedFromJson(Map<String, dynamic> json) =>
    CommentCreated(
      id: (json['id'] as num).toInt(),
      content: json['content'] as String,
      createdAt: json['createdAt'] == null
          ? null
          : DateTime.parse(json['createdAt'] as String),
    );

Map<String, dynamic> _$CommentCreatedToJson(CommentCreated instance) =>
    <String, dynamic>{
      'id': instance.id,
      'content': instance.content,
      'createdAt': instance.createdAt?.toIso8601String(),
    };

CreateCommentRequest _$CreateCommentRequestFromJson(
  Map<String, dynamic> json,
) => CreateCommentRequest(
  episodeId: (json['episodeId'] as num).toInt(),
  content: json['content'] as String,
);

Map<String, dynamic> _$CreateCommentRequestToJson(
  CreateCommentRequest instance,
) => <String, dynamic>{
  'episodeId': instance.episodeId,
  'content': instance.content,
};

CreateReportRequest _$CreateReportRequestFromJson(Map<String, dynamic> json) =>
    CreateReportRequest(
      targetType: $enumDecode(_$ReportTargetTypeEnumMap, json['targetType']),
      targetId: (json['targetId'] as num).toInt(),
      reason: json['reason'] as String,
      description: json['description'] as String?,
    );

Map<String, dynamic> _$CreateReportRequestToJson(
  CreateReportRequest instance,
) => <String, dynamic>{
  'targetType': _$ReportTargetTypeEnumMap[instance.targetType]!,
  'targetId': instance.targetId,
  'reason': instance.reason,
  'description': instance.description,
};

const _$ReportTargetTypeEnumMap = {
  ReportTargetType.drama: 'DRAMA',
  ReportTargetType.episode: 'EPISODE',
  ReportTargetType.comment: 'COMMENT',
};
