import 'package:get/get.dart';

import '../../core/constants/error_code.dart';
import '../../core/network/api_exception.dart';
import '../../core/network/dio_client.dart';
import '../../core/network/trade_api.dart';
import 'play_paywall_state.dart';

/// 付费墙提醒卡逻辑 —— 对应 `specs/play_paywall_sheet.yaml`，接真实 c07 解锁接口。
///
/// ## 规格硬线
/// 1. **价格永远以服务端为准**：请求体**只带 `episodeId`**，绝不塞价格字段。
/// 2. **解锁幂等**：已解锁过再调 → `unlocked:true` + `coinCost:0`（不再扣费）→ 同样算成功。
/// 3. **余额不足是 21001**（HTTP 200 的业务失败）→ 引导充值，**不是通用错误**。
/// 4. **21002 并发重复解锁** → 视为已解锁（刷新凭证继续播），不报错。
/// 5. **21005 内容不可播** → 提示并关闭卡片，**不得扣费**。
/// 6. **连点防线在 logic（`processing`），不靠 view 的防抖**：一旦在途直接返回。
///    ⚠️ 产品口径 2026-10 去掉二次确认后，这里是**唯一**的客户端防重复扣费手段
///    （另一半依赖服务端幂等）—— 别把它简化成「反正服务端幂等」。
/// 7. ⚠️ 解锁成功后**必须重新取播放凭证**才算放行（c05 闸门会立刻放行）——
///    这一步在播放页 logic 里做（`_refreshCredential`），本 logic 只负责解锁动作。
class PlayPaywallLogic extends GetxController {
  PlayPaywallLogic(this._api);

  final TradeApi? _api;

  final PlayPaywallState state = PlayPaywallState();

  /// 用金币解锁某一集。
  Future<PaywallUnlockOutcome> unlock(int episodeId) async {
    if (state.processing.value) {
      // 在途：直接忽略（服务端也幂等，但客户端不该重复发）
      return PaywallUnlockOutcome.failed;
    }
    final api = _api;
    if (api == null) {
      state.error.value = '交易服务未就绪';
      return PaywallUnlockOutcome.failed;
    }
    if (episodeId <= 0) {
      state.error.value = '本集信息缺失，请重试';
      return PaywallUnlockOutcome.failed;
    }
    state.processing.value = true;
    state.error.value = null;
    state.insufficient.value = false;
    try {
      // ⚠️ 只传 episodeId：价格由服务端决定，客户端不传价、不改价
      final result = (await api.unlock({'episodeId': episodeId})).unwrap();
      state.lastUnlock.value = result;
      if (result.unlocked) return PaywallUnlockOutcome.unlocked;
      state.error.value = '解锁未完成，请稍后重试';
      return PaywallUnlockOutcome.failed;
    } on BizException catch (e) {
      switch (e.code) {
        case ErrorCode.coinInsufficient:
          state.insufficient.value = true;
          state.error.value = e.message;
          return PaywallUnlockOutcome.insufficient;
        case ErrorCode.unlockDuplicate:
          // 并发重复解锁：服务端已解锁 → 视为已解锁
          return PaywallUnlockOutcome.conflict;
        case ErrorCode.alreadyFree:
        case ErrorCode.alreadyVip:
          return PaywallUnlockOutcome.alreadyPlayable;
        case ErrorCode.unlockNotPlayable:
          state.error.value = e.message;
          return PaywallUnlockOutcome.notPlayable;
        case ErrorCode.unauthorized:
        case ErrorCode.accountDisabled:
          return PaywallUnlockOutcome.needLogin;
        default:
          state.error.value = e.message;
          return PaywallUnlockOutcome.failed;
      }
    } on HttpFailure catch (e) {
      state.error.value = e.isThrottled
          ? ErrorCode.messageFor(ErrorCode.throttled)
          : e.message;
      return PaywallUnlockOutcome.failed;
    } catch (e) {
      state.error.value = describeError(e);
      return PaywallUnlockOutcome.failed;
    } finally {
      state.processing.value = false;
    }
  }
}
