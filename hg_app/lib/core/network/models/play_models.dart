import 'package:json_annotation/json_annotation.dart';

// `{ok:true}` 与游标分页信封已收敛到 `common_models.dart`
// （c01/c02/c05/c06 共用同一个协议元素）。这里 **re-export** 是为了不动
// 已提交的 `play_contract_test.dart` 与调用方。
// ⚠️ 指令顺序必须是 import → export → part（export 在 `part` 之前）。
export 'common_models.dart' show CursorData, OkResult;

part 'play_models.g.dart';

/// c05-play 的模型。
///
/// 字段形状的事实来源：契约 `hg_server/docs/c05-play.md` +
/// **实抓的线上响应**（2026-10-05，`:3200`）。
///
/// ⚠️ 本文件**只覆盖 App 直接调用的 JSON 接口**（凭证 + 观看历史）。
/// `GET /play/playlist/:episodeId` 与 `GET /play/key/:episodeId` **不在这里** ——
/// 它们返回的是 `StreamableFile`（裸 m3u8 / 16 字节密钥），由**播放器自己**带着
/// `playUrl` 里的 query token 去取，App 不解析、也不该代理。
@JsonSerializable()
class VipPlanBrief {
  const VipPlanBrief({
    required this.id,
    required this.name,
    required this.days,
    required this.priceCents,
  });

  final int id;
  final String name;
  final int days;

  /// 金额单位是**分**（展示要 /100）。
  final int priceCents;

  factory VipPlanBrief.fromJson(Map<String, dynamic> json) =>
      _$VipPlanBriefFromJson(json);
  Map<String, dynamic> toJson() => _$VipPlanBriefToJson(this);
}

/// 付费墙。**它是 `code:0` 的业务状态，不是错误码** ——
/// 所以客户端绝不能弹错误 toast，要渲染成面板。
@JsonSerializable()
class Paywall {
  const Paywall({
    required this.dramaId,
    required this.dramaTitle,
    required this.priceCoin,
    required this.coinBalance,
    this.vipPlan,
    this.originalPriceCoin,
    this.vipPriceCoin,
    this.vipDiscount,
    this.isVip = false,
  });

  final int dramaId;
  final String dramaTitle;

  /// **当前用户的实付单价**（金币，不是分）：会员 = 折后价，非会员 = 原价。
  ///
  /// ⚠️ 解锁按钮用它，**不要**再拿 `originalPriceCoin` 去扣费。
  final int priceCoin;

  /// 剧的原价（金币）。老服务端不返回 → `null`，UI 退回只显示实付价。
  final int? originalPriceCoin;

  /// 会员折后单价（金币，**服务端已按折扣取整**）。非会员用它做「会员价」引导。
  ///
  /// ⚠️ 客户端**不自己乘折扣** —— 价格一律以服务端下发为准。
  final int? vipPriceCoin;

  /// 会员折扣（折，0–10）。当前 UI 不直接展示它，留着做诊断 / 后续文案。
  final int? vipDiscount;

  /// 请求者当前**是否是有效会员**（服务端 `isVip(user)`，与放行判定同源）。
  ///
  /// ⚠️ 剧级会员折扣上线后，**会员撞到付费墙是正常状态**（折后价 > 0 时会员也要
  ///    自己买这一集）—— 卡片据此**不**展示「开通VIP」，否则会员点进去只会看到
  ///    「续费」，回来照样被拦。
  ///    老服务端不返回该字段 → `false`，退回旧行为（照常展示开通入口）。
  final bool isVip;

  /// 当前用户金币余额（未登录为 0）。**只用于展示与「余额不足」判断，不用于定价**。
  final int coinBalance;
  final VipPlanBrief? vipPlan;

  /// 余额够不够 —— 只用来决定要不要引导充值；**价格永远以服务端为准**。
  bool get canAfford => coinBalance >= priceCoin;

  /// 是否展示「原价 Y」对比 —— 只在**当前用户确实享到优惠**时展示。
  bool get hasMemberDiscount =>
      originalPriceCoin != null && originalPriceCoin! > priceCoin;

  /// 非会员可看到的会员价（比实付价便宜时才有意义），否则为 `null`。
  int? get memberPriceHint {
    final v = vipPriceCoin;
    if (v == null || v >= priceCoin) return null;
    return v;
  }

  factory Paywall.fromJson(Map<String, dynamic> json) =>
      _$PaywallFromJson(json);
  Map<String, dynamic> toJson() => _$PaywallToJson(this);
}

/// `GET /api/user/play/episodes/:id` —— 播放凭证（付费闸门的唯一入口）。
///
/// ⚠️ **`playUrl` / `expiresAt` 可播时也可能为 `null`？不 —— 契约要求「空值显式给 null」**：
/// 可播时两者非空，不可播时两者**都是显式 `null`**（不是省略），
/// 客户端据此区分「拿不到凭证」与「字段缺失」。
///
/// ⚠️ `playUrl` 的 token 有**有效期**（`expiresAt`）；过期后要**重新取凭证**，
/// 不能自己拼地址。
@JsonSerializable()
class EpisodeCredential {
  const EpisodeCredential({
    required this.episodeId,
    required this.epNo,
    required this.durationMs,
    this.playUrl,
    this.expiresAt,
    required this.canPlay,
    this.nextEpisodeId,
    this.paywall,
  });

  final int episodeId;
  final int epNo;
  final int durationMs;

  /// 播放列表地址（**已带 query token**）。直接交给 `video_player`，
  /// **不要加 `Authorization` 头**（它是 `@Public()`，鉴权全在 query）。
  final String? playUrl;
  final DateTime? expiresAt;

  /// 服务端判定的可播性。**付费墙也返回 `code:0`**，所以看这个字段、不看信封。
  final bool canPlay;

  /// 下一集 id（**与能否播放无关，照常给**）；最后一集为 `null`。
  final int? nextEpisodeId;

  /// 可播时为 `null`（显式 null，不是省略）。
  final Paywall? paywall;

  /// 是否已经拿到可用凭证（可播 + 地址 + 未过期）。
  bool get hasUsableTicket =>
      canPlay && (playUrl?.isNotEmpty ?? false) && !isTicketExpired;

  /// 凭证是否已过期（`expiresAt` 缺失时保守判为「已过期」，强制重新取）。
  bool get isTicketExpired {
    final at = expiresAt;
    if (at == null) return true;
    return !at.isAfter(DateTime.now());
  }

  DateTime? get expiresAtLocal => expiresAt?.toLocal();

  factory EpisodeCredential.fromJson(Map<String, dynamic> json) =>
      _$EpisodeCredentialFromJson(json);
  Map<String, dynamic> toJson() => _$EpisodeCredentialToJson(this);
}

/// `POST /api/user/play/history` 的请求体（上报观看进度）。
///
/// ⚠️ 服务端对同一 `(userId, dramaId)` 有 **3 秒节流**：窗口内重复上报被**静默丢弃**
/// （仍返回 `code:0`）。客户端不要据此判断失败。
@JsonSerializable()
class ReportProgressRequest {
  const ReportProgressRequest({
    required this.dramaId,
    required this.episodeId,
    required this.progressMs,
    required this.durationMs,
  });

  final int dramaId;
  final int episodeId;
  final int progressMs;

  /// ⚠️ 必须 **> 0**，否则服务端返回 `10001`。
  final int durationMs;

  factory ReportProgressRequest.fromJson(Map<String, dynamic> json) =>
      _$ReportProgressRequestFromJson(json);
  Map<String, dynamic> toJson() => _$ReportProgressRequestToJson(this);
}

/// 观看历史条目（`GET /api/user/play/history` 的 `list[]`）。
@JsonSerializable()
class PlayHistoryItem {
  const PlayHistoryItem({
    required this.dramaId,
    required this.dramaTitle,
    this.cover,
    required this.episodeId,
    required this.epNo,
    required this.progressMs,
    required this.durationMs,
    this.updatedAt,
  });

  final int dramaId;
  final String dramaTitle;

  /// 带签名的绝对 URL（同 c03/c04 的 cover 口径）。
  final String? cover;
  final int episodeId;
  final int epNo;
  final int progressMs;
  final int durationMs;
  final DateTime? updatedAt;

  /// 观看进度（0–1）。`durationMs <= 0` 时返回 0，避免除零。
  double get progressRatio =>
      durationMs <= 0 ? 0 : (progressMs / durationMs).clamp(0.0, 1.0);

  /// 是否已看完（进度 > 0.9，与服务端「已看完」判定同口径）。
  bool get isFinished => progressRatio > 0.9;

  DateTime? get updatedAtLocal => updatedAt?.toLocal();

  factory PlayHistoryItem.fromJson(Map<String, dynamic> json) =>
      _$PlayHistoryItemFromJson(json);
  Map<String, dynamic> toJson() => _$PlayHistoryItemToJson(this);
}

/// 游标分页信封：`{list,nextCursor,hasMore}`。
///
/// ⚠️ **已收敛到 `common_models.dart`**（c05 观看历史与 c06 评论列表共用同一个协议元素）。
/// 见文件顶部的 re-export。

