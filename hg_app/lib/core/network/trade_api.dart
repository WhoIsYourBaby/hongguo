import 'package:dio/dio.dart';
import 'package:retrofit/retrofit.dart';

import 'api_envelope.dart';
import 'models/content_models.dart' show PagedData;
import 'models/trade_models.dart';

part 'trade_api.g.dart';

/// c07-trade：付费闭环（商品 / 订单 / 钱包 / 解锁）。
///
/// 后端已实现并注册（S2-1，2026-10-06）。
///
/// ⚠️ **9 个接口全部「需登录」**。`vip-plans` / `coin-plans` 两个看起来像公开的
/// 商品列表也是需登录的 —— 依据是 App 规格 `trade_vip_plans.yaml` 与
/// `trade_coin_recharge.yaml` 的 `guest` 态：「**先登录再展示套餐与支付**」、
/// 「未登录不得创建订单」。所以未登录时不要把它们渲染成「列表为空」，
/// 要按 `20003` 走登录流程。
///
/// ⚠️ **支付没有真实网关**：`mock-pay` 就是这个设计（`PayChannel` 枚举里只有 `MOCK`）。
@RestApi()
abstract class TradeApi {
  factory TradeApi(Dio dio, {String baseUrl}) = _TradeApi;

  /// VIP 套餐列表（**需登录**）。`priceCents` 单位是**分**。
  @GET('/api/user/trade/vip-plans')
  Future<ApiEnvelope<List<VipPlan>>> vipPlans();

  /// 金币充值档位（**需登录**）。
  @GET('/api/user/trade/coin-plans')
  Future<ApiEnvelope<List<CoinPlan>>> coinPlans();

  /// 创建 VIP 订单（**需登录**）。返回 `CREATED` 的订单，**此时不扣费也不发货**。
  @POST('/api/user/trade/vip-orders')
  Future<ApiEnvelope<CreateOrderResult>> createVipOrder(@Body() Map<String, dynamic> body);

  /// 创建金币订单（**需登录**）。同上，创建不等于支付。
  @POST('/api/user/trade/coin-orders')
  Future<ApiEnvelope<CreateOrderResult>> createCoinOrder(@Body() Map<String, dynamic> body);

  /// 【mock】支付成功 → 发货（**需登录**）。
  ///
  /// ⚠️ **幂等**：连点多次都成功，但**只发货一次**（第二、三次不会重复加金币/重复延会员）。
  /// ⚠️ 金币订单的响应**不含余额** —— 充值后要刷余额必须再调 [coinAccount]。
  @POST('/api/user/trade/orders/{orderNo}/mock-pay')
  Future<ApiEnvelope<MockPayResult>> mockPay(@Path('orderNo') String orderNo);

  /// 我的订单列表（**需登录**），**页码分页**。
  ///
  /// `type` 可选（`VIP` / `COIN`），缺省 = 两类**混排**（统一 `createdAt DESC`）。
  /// ⚠️ 排序由服务端保证，**客户端不重排**。
  @GET('/api/user/trade/orders')
  Future<ApiEnvelope<PagedData<OrderItem>>> orders({
    @Query('type') String? type,
    @Query('page') int? page,
    @Query('pageSize') int? pageSize,
  });

  /// 金币钱包（**需登录**，返回**单个对象**、无参数）。
  @GET('/api/user/trade/coin-account')
  Future<ApiEnvelope<CoinAccount>> coinAccount();

  /// 金币流水（**需登录**），**页码分页**。
  ///
  /// `type` 取值逐字来自 `CoinLedgerType`（`RECHARGE`/`UNLOCK`/`REFUND`/`ADMIN_ADJUST`）。
  /// ⚠️ 响应**不含 `userId`**。
  @GET('/api/user/trade/coin-ledger')
  Future<ApiEnvelope<PagedData<CoinLedgerItem>>> coinLedger({
    @Query('type') String? type,
    @Query('page') int? page,
    @Query('pageSize') int? pageSize,
  });

  /// 用金币解锁单集（**需登录**）。
  ///
  /// ⚠️ **幂等**：已解锁过再调 → `unlocked:true` 但 `coinCost:0`。
  /// ⚠️ 余额不足是 `21001`（业务失败、HTTP 200）→ `unwrap()` 抛 `BizException`。
  /// ⚠️ **价格永远以服务端为准** —— 不要往请求体里塞价格字段。
  @POST('/api/user/trade/unlock')
  Future<ApiEnvelope<UnlockResult>> unlock(@Body() Map<String, dynamic> body);
}
