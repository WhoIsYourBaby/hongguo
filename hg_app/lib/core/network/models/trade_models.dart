import 'package:json_annotation/json_annotation.dart';

part 'trade_models.g.dart';

/// c07-trade 的模型。
///
/// 字段形状的事实来源：契约 `hg_server/docs/c07-trade.md`（§2 与 §2.1 逐字段定义，
/// 字段又都以 `prisma/schema.prisma` 为唯一出处）+ 实抓的线上响应（2026-10-06）。
///
/// ⚠️ 金额有两个单位，**别混**：
/// - `amountCents` / `priceCents` 是**分**（展示要 /100，`¥` 单位，充值/会员价）
/// - `coinAmount` / `balance` / `change` / `coinCost` 是**金币**（站内虚拟币，解锁单集用）
///
/// ⚠️ 枚举的线格式是**服务端大写**（`schema.prisma` 的 enum 值），
/// 用 `@JsonValue` 显式映射 —— Dart 侧守 lowerCamelCase 的 lint，又不会与线格式悄悄脱钩。

/// 订单状态（`schema.prisma` 的 `OrderStatus`）。
enum OrderStatus {
  @JsonValue('CREATED')
  created,
  @JsonValue('PAID')
  paid,
  @JsonValue('CANCELLED')
  cancelled,
}

/// 支付渠道。**schema 里目前只有 `MOCK`** —— 支付网关是刻意打桩的，
/// 接真支付后才会出现 wechat / alipay。
enum PayChannel {
  @JsonValue('MOCK')
  mock,
}

/// 订单类型（**派生字段**，订单是一张逻辑列表混两类表）。
enum OrderType {
  @JsonValue('VIP')
  vip,
  @JsonValue('COIN')
  coin,
}

/// 金币流水类型（`schema.prisma` 的 `CoinLedgerType`）。
///
/// ⚠️ `REFUND` 枚举值保留但 **MVP 不产生**。
enum CoinLedgerType {
  @JsonValue('RECHARGE')
  recharge,
  @JsonValue('UNLOCK')
  unlock,
  @JsonValue('REFUND')
  refund,
  @JsonValue('ADMIN_ADJUST')
  adminAdjust,
}

/// `GET /api/user/trade/vip-plans` 的元素（**需登录**）。
///
/// 契约接口表没写鉴权，但 App 规格 `trade_vip_plans.yaml` 的 `guest` 态要求
/// 「**先登录再展示套餐与支付**」—— 所以未登录访问是 `20003`，
/// 页面必须先走登录流程，不要把它当成「列表暂时为空」。
@JsonSerializable()
class VipPlan {
  const VipPlan({
    required this.id,
    required this.name,
    required this.days,
    required this.priceCents,
  });

  final int id;
  final String name;
  final int days;

  /// **分**。
  final int priceCents;

  factory VipPlan.fromJson(Map<String, dynamic> json) => _$VipPlanFromJson(json);
  Map<String, dynamic> toJson() => _$VipPlanToJson(this);
}

/// `GET /api/user/trade/coin-plans` 的元素（**需登录**，同 `VipPlan` 的鉴权说明）。
@JsonSerializable()
class CoinPlan {
  const CoinPlan({
    required this.id,
    required this.name,
    required this.coinAmount,
    this.bonusCoin = 0,
    required this.priceCents,
  });

  final int id;
  final String name;

  /// 到账金币数（**金币**）。
  final int coinAmount;

  /// 赠送金币。MVP 只有一档且恒为 `0`，但字段在 schema 上已预留。
  final int bonusCoin;

  /// **分**。
  final int priceCents;

  /// 实际到账 = 购买 + 赠送。**展示与下单都用服务端给的值**，这里只是派生便利。
  int get totalCoin => coinAmount + bonusCoin;

  factory CoinPlan.fromJson(Map<String, dynamic> json) => _$CoinPlanFromJson(json);
  Map<String, dynamic> toJson() => _$CoinPlanToJson(this);
}

/// 创建订单的响应（`POST /vip-orders` / `POST /coin-orders`）。
///
/// ⚠️ 契约 §2 的示例原先**漏了** `days` / `coinAmount`，两个都是 schema 上的
/// **快照列**（下单时从套餐抄进订单），App 规格也需要 —— 已在 2026-10-06 补进契约。
/// 所以这里是**超集**：拿到订单就不必再回查套餐。
@JsonSerializable()
class CreateOrderResult {
  const CreateOrderResult({
    required this.orderNo,
    required this.amountCents,
    this.days,
    this.coinAmount,
    required this.status,
  });

  final String orderNo;

  /// **分**。
  final int amountCents;

  /// VIP 订单才有；金币订单为 `null`（显式 null，不省略）。
  final int? days;

  /// 金币订单才有；VIP 订单为 `null`。
  final int? coinAmount;

  /// 刚创建时恒为 [OrderStatus.created]。
  final OrderStatus? status;

  factory CreateOrderResult.fromJson(Map<String, dynamic> json) =>
      _$CreateOrderResultFromJson(json);
  Map<String, dynamic> toJson() => _$CreateOrderResultToJson(this);
}

/// `POST /api/user/trade/orders/:orderNo/mock-pay` 的响应（**【mock】支付成功**）。
///
/// ⚠️ **本接口幂等**：同一订单连点多次都返回成功，但**只发货一次**。
/// 所以 UI 不要因为「第二次返回了一样的东西」就以为出错了。
///
/// ⚠️ 响应**严格只有** `{status, vipExpireAt}` —— 金币订单不会改会员，
/// 此时 `vipExpireAt` 是**用户当前的**值（可能 `null`）。
/// **充值后要拿余额必须另调 `GET /coin-account`**，不要指望这个响应给余额。
@JsonSerializable()
class MockPayResult {
  const MockPayResult({required this.status, this.vipExpireAt});

  final OrderStatus? status;

  /// 用户**当前**的会员到期时间（金币订单也会原样回显，可能为 `null`）。
  final DateTime? vipExpireAt;

  DateTime? get vipExpireAtLocal => vipExpireAt?.toLocal();

  /// 是否是「会员已生效」的状态（VIP 订单发货后才为 true）。
  bool get isVipActive {
    final at = vipExpireAt;
    if (at == null) return false;
    return at.isAfter(DateTime.now());
  }

  factory MockPayResult.fromJson(Map<String, dynamic> json) =>
      _$MockPayResultFromJson(json);
  Map<String, dynamic> toJson() => _$MockPayResultToJson(this);
}

/// `GET /api/user/trade/orders` 的元素。
///
/// ⚠️ **该类型不适用的字段显式给 `null`，不省略**（`s00-common` 8.1）——
/// 所以 `days`/`startAt`/`endAt` 在金币订单上是 `null`，`coinAmount` 在 VIP 订单上是 `null`。
/// 客户端的「按类型取字段」必须据此判断，不能假设字段不存在。
@JsonSerializable()
class OrderItem {
  const OrderItem({
    required this.orderNo,
    required this.orderType,
    this.planId,
    this.planName,
    required this.amountCents,
    required this.status,
    this.payChannel,
    this.paidAt,
    this.createdAt,
    this.days,
    this.startAt,
    this.endAt,
    this.coinAmount,
  });

  final String orderNo;
  final OrderType? orderType;
  final int? planId;
  final String? planName;

  /// **分**。
  final int amountCents;
  final OrderStatus? status;
  final PayChannel? payChannel;
  final DateTime? paidAt;
  final DateTime? createdAt;

  /// VIP 专属。
  final int? days;
  final DateTime? startAt;
  final DateTime? endAt;

  /// 金币专属。
  final int? coinAmount;

  bool get isVip => orderType == OrderType.vip;
  bool get isPaid => status == OrderStatus.paid;

  DateTime? get createdAtLocal => createdAt?.toLocal();
  DateTime? get paidAtLocal => paidAt?.toLocal();
  DateTime? get startAtLocal => startAt?.toLocal();
  DateTime? get endAtLocal => endAt?.toLocal();

  factory OrderItem.fromJson(Map<String, dynamic> json) => _$OrderItemFromJson(json);
  Map<String, dynamic> toJson() => _$OrderItemToJson(this);
}

/// `GET /api/user/trade/coin-account` 的响应（金币钱包，**无参数、返回单个对象**）。
///
/// ⚠️ `coin_account` 行缺失（数据异常）时服务端**如实返回零余额并记 warn 日志，
/// 绝不 create** —— 所以全 0 是可能的，客户端不要把它当成「请求失败」。
@JsonSerializable()
class CoinAccount {
  const CoinAccount({
    this.balance = 0,
    this.totalRecharged = 0,
    this.totalConsumed = 0,
  });

  /// 当前余额（**金币**）。
  final int balance;

  /// 累计充值（**金币**，不是分 —— 与 `balance` / `totalConsumed` 同单位）。
  final int totalRecharged;

  /// 累计消耗（**金币**）。
  final int totalConsumed;

  factory CoinAccount.fromJson(Map<String, dynamic> json) =>
      _$CoinAccountFromJson(json);
  Map<String, dynamic> toJson() => _$CoinAccountToJson(this);
}

/// `GET /api/user/trade/coin-ledger` 的元素。
///
/// ⚠️ **不返回 `userId`**（永远是本人；服务端不进响应，避免客户端误用）。
@JsonSerializable()
class CoinLedgerItem {
  const CoinLedgerItem({
    required this.id,
    required this.change,
    required this.balanceAfter,
    required this.type,
    this.refType,
    this.refId,
    this.remark,
    this.createdAt,
  });

  final int id;

  /// **正数入账、负数出账**（金币）。
  final int change;

  /// 该笔之后的余额快照（金币）。逐笔回放应与 `coin-account.balance` 对得上。
  final int balanceAfter;
  final CoinLedgerType? type;

  /// 关联对象类型。取值（2026-10-06 定案）：
  /// `UNLOCK → "episode"`、`RECHARGE → "coin_order"`、`ADMIN_ADJUST → "admin_operation_log"`。
  final String? refType;

  /// 关联对象的主键 id（**是 Int，不是 orderNo 字符串**）。
  final int? refId;
  final String? remark;
  final DateTime? createdAt;

  bool get isIncome => change > 0;

  DateTime? get createdAtLocal => createdAt?.toLocal();

  factory CoinLedgerItem.fromJson(Map<String, dynamic> json) =>
      _$CoinLedgerItemFromJson(json);
  Map<String, dynamic> toJson() => _$CoinLedgerItemToJson(this);
}

/// `POST /api/user/trade/unlock` 的响应（**用金币解锁单集**）。
///
/// ⚠️ **幂等**：已解锁过再调，返回 `unlocked: true` 但 **`coinCost: 0`**（不再扣钱）。
/// ⚠️ 余额不足是 `21001`（业务失败、HTTP 200）→ 走 `unwrap()` 抛 `BizException`，
/// 页面据此引导充值，**不要弹成通用错误**。
@JsonSerializable()
class UnlockResult {
  const UnlockResult({
    required this.unlocked,
    required this.coinCost,
    required this.balance,
  });

  final bool unlocked;

  /// 本次实际扣费（金币）。已解锁过时为 `0`。
  final int coinCost;

  /// 扣费后的余额（金币）。
  final int balance;

  factory UnlockResult.fromJson(Map<String, dynamic> json) =>
      _$UnlockResultFromJson(json);
  Map<String, dynamic> toJson() => _$UnlockResultToJson(this);
}

/// `/orders` 的 `type` 取值（**可选**；缺省 = 两类混排）。
abstract final class OrderQueryType {
  static const String vip = 'VIP';
  static const String coin = 'COIN';
  static const List<String> all = [vip, coin];
}
