import 'package:get/get.dart';

import '../../core/network/models/trade_models.dart';

/// 解锁结果（把服务端业务码归一成页面可直接分支的语义）。
///
/// 对应 `specs/play_paywall_sheet.yaml` 的 `states`：
/// - [unlocked] `success_unlocked`（含幂等：`coinCost == 0` 也算解锁成功）
/// - [alreadyPlayable] `success_already_playable`（21003 免费 / 21004 已是会员）
/// - [insufficient] `error_insufficient`（21001 余额不足 → 引导充值）
/// - [conflict] `error_conflict`（21002 并发重复解锁 → **视为已解锁**）
/// - [notPlayable] `error_not_playable`（21005 内容不可播 → **不得扣费**）
/// - [needLogin] `error_login`（20003/20004 → 走登录）
/// - [failed] `error_network`（网络/5xx → 保留面板、可重试）
enum PaywallUnlockOutcome {
  unlocked,
  alreadyPlayable,
  insufficient,
  conflict,
  notPlayable,
  needLogin,
  failed,
}

/// 付费墙提醒卡状态 —— 对应 `specs/play_paywall_sheet.yaml`。
///
/// ⚠️ 面板的数据（`priceCoin` / `coinBalance` / `vipPlan`）来自**播放凭证响应的 `paywall`**，
/// 不在本 state 里 —— 本 state 只管**解锁动作**的进行态与结果。
class PlayPaywallState {
  /// `processing`：解锁请求进行中（按钮禁用，防连点重复扣费）。
  final processing = false.obs;

  /// 面板内的失败文案（服务端 message 优先）；非 null 时面板展示「重试」。
  final error = RxnString();

  /// `error_insufficient`：余额不足 → 面板内给充值引导。
  final insufficient = false.obs;

  /// 最后一次解锁响应（成功时用于展示实扣 `coinCost` 与最新 `balance`）。
  final lastUnlock = Rxn<UnlockResult>();

  /// 打开新面板 / 换集时重置动作态（不残留上一集的错误）。
  void reset() {
    processing.value = false;
    error.value = null;
    insufficient.value = false;
    lastUnlock.value = null;
  }
}
