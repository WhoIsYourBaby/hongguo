// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'auth_models.dart';

// **************************************************************************
// JsonSerializableGenerator
// **************************************************************************

DeviceInfo _$DeviceInfoFromJson(Map<String, dynamic> json) => DeviceInfo(
  deviceId: json['deviceId'] as String,
  platform: json['platform'] as String,
  model: json['model'] as String?,
  pushToken: json['pushToken'] as String?,
);

Map<String, dynamic> _$DeviceInfoToJson(DeviceInfo instance) =>
    <String, dynamic>{
      'deviceId': instance.deviceId,
      'platform': instance.platform,
      'model': instance.model,
      'pushToken': instance.pushToken,
    };

LoginRequest _$LoginRequestFromJson(Map<String, dynamic> json) => LoginRequest(
  username: json['username'] as String,
  password: json['password'] as String,
  device: json['device'] == null
      ? null
      : DeviceInfo.fromJson(json['device'] as Map<String, dynamic>),
);

Map<String, dynamic> _$LoginRequestToJson(LoginRequest instance) =>
    <String, dynamic>{
      'username': instance.username,
      'password': instance.password,
      'device': instance.device,
    };

RegisterRequest _$RegisterRequestFromJson(Map<String, dynamic> json) =>
    RegisterRequest(
      username: json['username'] as String,
      password: json['password'] as String,
      nickname: json['nickname'] as String?,
      inviteCode: json['inviteCode'] as String?,
    );

Map<String, dynamic> _$RegisterRequestToJson(RegisterRequest instance) =>
    <String, dynamic>{
      'username': instance.username,
      'password': instance.password,
      'nickname': instance.nickname,
      'inviteCode': instance.inviteCode,
    };

RefreshRequest _$RefreshRequestFromJson(Map<String, dynamic> json) =>
    RefreshRequest(token: json['token'] as String);

Map<String, dynamic> _$RefreshRequestToJson(RefreshRequest instance) =>
    <String, dynamic>{'token': instance.token};

UserBrief _$UserBriefFromJson(Map<String, dynamic> json) => UserBrief(
  id: (json['id'] as num).toInt(),
  nickname: json['nickname'] as String,
  username: json['username'] as String?,
  avatar: json['avatar'] as String?,
  isVip: json['isVip'] as bool? ?? false,
  vipExpireAt: json['vipExpireAt'] == null
      ? null
      : DateTime.parse(json['vipExpireAt'] as String),
  inviteCode: json['inviteCode'] as String?,
  coinBalance: (json['coinBalance'] as num?)?.toInt(),
);

Map<String, dynamic> _$UserBriefToJson(UserBrief instance) => <String, dynamic>{
  'id': instance.id,
  'nickname': instance.nickname,
  'username': instance.username,
  'avatar': instance.avatar,
  'isVip': instance.isVip,
  'vipExpireAt': instance.vipExpireAt?.toIso8601String(),
  'inviteCode': instance.inviteCode,
  'coinBalance': instance.coinBalance,
};

AuthSession _$AuthSessionFromJson(Map<String, dynamic> json) => AuthSession(
  token: json['token'] as String,
  user: UserBrief.fromJson(json['user'] as Map<String, dynamic>),
);

Map<String, dynamic> _$AuthSessionToJson(AuthSession instance) =>
    <String, dynamic>{'token': instance.token, 'user': instance.user};
