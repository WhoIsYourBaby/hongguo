// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'trade_models.dart';

// **************************************************************************
// JsonSerializableGenerator
// **************************************************************************

VipPlan _$VipPlanFromJson(Map<String, dynamic> json) => VipPlan(
  id: (json['id'] as num).toInt(),
  name: json['name'] as String,
  days: (json['days'] as num).toInt(),
  priceCents: (json['priceCents'] as num).toInt(),
);

Map<String, dynamic> _$VipPlanToJson(VipPlan instance) => <String, dynamic>{
  'id': instance.id,
  'name': instance.name,
  'days': instance.days,
  'priceCents': instance.priceCents,
};

CoinPlan _$CoinPlanFromJson(Map<String, dynamic> json) => CoinPlan(
  id: (json['id'] as num).toInt(),
  name: json['name'] as String,
  coinAmount: (json['coinAmount'] as num).toInt(),
  bonusCoin: (json['bonusCoin'] as num?)?.toInt() ?? 0,
  priceCents: (json['priceCents'] as num).toInt(),
);

Map<String, dynamic> _$CoinPlanToJson(CoinPlan instance) => <String, dynamic>{
  'id': instance.id,
  'name': instance.name,
  'coinAmount': instance.coinAmount,
  'bonusCoin': instance.bonusCoin,
  'priceCents': instance.priceCents,
};

CreateOrderResult _$CreateOrderResultFromJson(Map<String, dynamic> json) =>
    CreateOrderResult(
      orderNo: json['orderNo'] as String,
      amountCents: (json['amountCents'] as num).toInt(),
      days: (json['days'] as num?)?.toInt(),
      coinAmount: (json['coinAmount'] as num?)?.toInt(),
      status: $enumDecodeNullable(_$OrderStatusEnumMap, json['status']),
    );

Map<String, dynamic> _$CreateOrderResultToJson(CreateOrderResult instance) =>
    <String, dynamic>{
      'orderNo': instance.orderNo,
      'amountCents': instance.amountCents,
      'days': instance.days,
      'coinAmount': instance.coinAmount,
      'status': _$OrderStatusEnumMap[instance.status],
    };

const _$OrderStatusEnumMap = {
  OrderStatus.created: 'CREATED',
  OrderStatus.paid: 'PAID',
  OrderStatus.cancelled: 'CANCELLED',
};

MockPayResult _$MockPayResultFromJson(Map<String, dynamic> json) =>
    MockPayResult(
      status: $enumDecodeNullable(_$OrderStatusEnumMap, json['status']),
      vipExpireAt: json['vipExpireAt'] == null
          ? null
          : DateTime.parse(json['vipExpireAt'] as String),
    );

Map<String, dynamic> _$MockPayResultToJson(MockPayResult instance) =>
    <String, dynamic>{
      'status': _$OrderStatusEnumMap[instance.status],
      'vipExpireAt': instance.vipExpireAt?.toIso8601String(),
    };

OrderItem _$OrderItemFromJson(Map<String, dynamic> json) => OrderItem(
  orderNo: json['orderNo'] as String,
  orderType: $enumDecodeNullable(_$OrderTypeEnumMap, json['orderType']),
  planId: (json['planId'] as num?)?.toInt(),
  planName: json['planName'] as String?,
  amountCents: (json['amountCents'] as num).toInt(),
  status: $enumDecodeNullable(_$OrderStatusEnumMap, json['status']),
  payChannel: $enumDecodeNullable(_$PayChannelEnumMap, json['payChannel']),
  paidAt: json['paidAt'] == null
      ? null
      : DateTime.parse(json['paidAt'] as String),
  createdAt: json['createdAt'] == null
      ? null
      : DateTime.parse(json['createdAt'] as String),
  days: (json['days'] as num?)?.toInt(),
  startAt: json['startAt'] == null
      ? null
      : DateTime.parse(json['startAt'] as String),
  endAt: json['endAt'] == null ? null : DateTime.parse(json['endAt'] as String),
  coinAmount: (json['coinAmount'] as num?)?.toInt(),
);

Map<String, dynamic> _$OrderItemToJson(OrderItem instance) => <String, dynamic>{
  'orderNo': instance.orderNo,
  'orderType': _$OrderTypeEnumMap[instance.orderType],
  'planId': instance.planId,
  'planName': instance.planName,
  'amountCents': instance.amountCents,
  'status': _$OrderStatusEnumMap[instance.status],
  'payChannel': _$PayChannelEnumMap[instance.payChannel],
  'paidAt': instance.paidAt?.toIso8601String(),
  'createdAt': instance.createdAt?.toIso8601String(),
  'days': instance.days,
  'startAt': instance.startAt?.toIso8601String(),
  'endAt': instance.endAt?.toIso8601String(),
  'coinAmount': instance.coinAmount,
};

const _$OrderTypeEnumMap = {OrderType.vip: 'VIP', OrderType.coin: 'COIN'};

const _$PayChannelEnumMap = {PayChannel.mock: 'MOCK'};

CoinAccount _$CoinAccountFromJson(Map<String, dynamic> json) => CoinAccount(
  balance: (json['balance'] as num?)?.toInt() ?? 0,
  totalRecharged: (json['totalRecharged'] as num?)?.toInt() ?? 0,
  totalConsumed: (json['totalConsumed'] as num?)?.toInt() ?? 0,
);

Map<String, dynamic> _$CoinAccountToJson(CoinAccount instance) =>
    <String, dynamic>{
      'balance': instance.balance,
      'totalRecharged': instance.totalRecharged,
      'totalConsumed': instance.totalConsumed,
    };

CoinLedgerItem _$CoinLedgerItemFromJson(Map<String, dynamic> json) =>
    CoinLedgerItem(
      id: (json['id'] as num).toInt(),
      change: (json['change'] as num).toInt(),
      balanceAfter: (json['balanceAfter'] as num).toInt(),
      type: $enumDecodeNullable(_$CoinLedgerTypeEnumMap, json['type']),
      refType: json['refType'] as String?,
      refId: (json['refId'] as num?)?.toInt(),
      remark: json['remark'] as String?,
      createdAt: json['createdAt'] == null
          ? null
          : DateTime.parse(json['createdAt'] as String),
    );

Map<String, dynamic> _$CoinLedgerItemToJson(CoinLedgerItem instance) =>
    <String, dynamic>{
      'id': instance.id,
      'change': instance.change,
      'balanceAfter': instance.balanceAfter,
      'type': _$CoinLedgerTypeEnumMap[instance.type],
      'refType': instance.refType,
      'refId': instance.refId,
      'remark': instance.remark,
      'createdAt': instance.createdAt?.toIso8601String(),
    };

const _$CoinLedgerTypeEnumMap = {
  CoinLedgerType.recharge: 'RECHARGE',
  CoinLedgerType.unlock: 'UNLOCK',
  CoinLedgerType.refund: 'REFUND',
  CoinLedgerType.adminAdjust: 'ADMIN_ADJUST',
};

UnlockResult _$UnlockResultFromJson(Map<String, dynamic> json) => UnlockResult(
  unlocked: json['unlocked'] as bool,
  coinCost: (json['coinCost'] as num).toInt(),
  balance: (json['balance'] as num).toInt(),
);

Map<String, dynamic> _$UnlockResultToJson(UnlockResult instance) =>
    <String, dynamic>{
      'unlocked': instance.unlocked,
      'coinCost': instance.coinCost,
      'balance': instance.balance,
    };
