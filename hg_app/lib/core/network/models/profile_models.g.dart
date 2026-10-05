// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'profile_models.dart';

// **************************************************************************
// JsonSerializableGenerator
// **************************************************************************

UserProfile _$UserProfileFromJson(Map<String, dynamic> json) => UserProfile(
  id: (json['id'] as num).toInt(),
  username: json['username'] as String,
  nickname: json['nickname'] as String,
  avatar: json['avatar'] as String?,
  isVip: json['isVip'] as bool? ?? false,
  vipExpireAt: json['vipExpireAt'] == null
      ? null
      : DateTime.parse(json['vipExpireAt'] as String),
  coinBalance: (json['coinBalance'] as num?)?.toInt() ?? 0,
  favoriteCount: (json['favoriteCount'] as num?)?.toInt() ?? 0,
  historyCount: (json['historyCount'] as num?)?.toInt() ?? 0,
  createdAt: json['createdAt'] == null
      ? null
      : DateTime.parse(json['createdAt'] as String),
);

Map<String, dynamic> _$UserProfileToJson(UserProfile instance) =>
    <String, dynamic>{
      'id': instance.id,
      'username': instance.username,
      'nickname': instance.nickname,
      'avatar': instance.avatar,
      'isVip': instance.isVip,
      'vipExpireAt': instance.vipExpireAt?.toIso8601String(),
      'coinBalance': instance.coinBalance,
      'favoriteCount': instance.favoriteCount,
      'historyCount': instance.historyCount,
      'createdAt': instance.createdAt?.toIso8601String(),
    };

UpdateProfileRequest _$UpdateProfileRequestFromJson(
  Map<String, dynamic> json,
) => UpdateProfileRequest(nickname: json['nickname'] as String);

Map<String, dynamic> _$UpdateProfileRequestToJson(
  UpdateProfileRequest instance,
) => <String, dynamic>{'nickname': instance.nickname};
