import 'package:flutter/material.dart';
import 'package:get/get.dart';

import '../../core/network/models/play_models.dart';
import '../../core/theme/yemei_colors.dart';
import '../../core/theme/yemei_radius.dart';
import '../../core/theme/yemei_spacing.dart';
import '../../core/theme/yemei_typography.dart';
import 'play_format.dart';

/// 播放页内的**付费墙面板**（设计稿 `play_player.html` 的 `#pwBackdrop` 区块）。
///
/// ⚠️ 三条不能错的语义（`specs/play_paywall_sheet.yaml` + `play_player.yaml`）：
/// 1. **它是 `code:0` 的正常业务状态，不是错误** —— 渲染成面板，**绝不弹错误 toast**；
/// 2. **价格只以服务端 `paywall.priceCoin` 为准**，客户端不传价、不改价；
/// 3. **不自动扣费、不自动解锁** —— 面板里的按钮只是入口。
///
/// ⚠️ 解锁 / 开通会员 / 充值属 c07（且面板本体是 **B3 批次**），
///    本期按钮**不假装成功**：未登录先走登录拦截，已登录如实提示接口未接入。
///
/// ⚠️ `vipPlan == null` 时**整块会员区块不出现**（不留空块，规格 `vip_plan_empty`）。
class PlayPaywallPanel extends StatelessWidget {
  const PlayPaywallPanel({
    super.key,
    required this.paywall,
    required this.epNo,
    required this.onVip,
    required this.onCoinUnlock,
    required this.onRecharge,
    required this.onClose,
    this.processing = false,
    this.errorMessage,
    this.insufficient = false,
    this.onRetryUnlock,
  });

  final Paywall paywall;

  /// 被拦的集号（可能是**下一集** —— D7 轻提示里的「查看解锁方式」）。
  final int? epNo;

  final VoidCallback onVip;
  final VoidCallback onCoinUnlock;
  final VoidCallback onRecharge;
  final VoidCallback onClose;

  /// `processing`：解锁/下单在途 → 按钮禁用（防连点重复扣费）。
  final bool processing;

  /// 面板内失败文案（服务端 message 优先）。
  final String? errorMessage;

  /// `error_insufficient`（21001）：余额不足 → 给充值引导。
  final bool insufficient;

  /// 失败后的重试（同一动作）。
  final VoidCallback? onRetryUnlock;

  /// 余额还差多少金币（余额 ≥ 价格时为 0）。
  int get _shortfall {
    final short = paywall.priceCoin - paywall.coinBalance;
    return short > 0 ? short : 0;
  }

  /// 解锁二次确认（规格 `unlock_confirm_dialog`：本集价格 / 解锁后余额 / 确认与取消）。
  ///
  /// 确认后才回调 [onCoinUnlock]（真正发请求）；取消则留在面板。
  Future<void> _confirmUnlock(BuildContext context) async {
    final epSuffix = epNo == null ? '' : ' · 第 $epNo 集';
    final confirmed = await Get.dialog<bool>(
      AlertDialog(
        key: const Key('play-paywall-confirm'),
        shape: const RoundedRectangleBorder(
          borderRadius: BorderRadius.all(Radius.circular(YemeiRadius.large)),
        ),
        title: const Text(
          '确认解锁本集',
          style: TextStyle(
            fontFamily: YemeiTypography.displayFamily,
            fontFamilyFallback: YemeiTypography.displayFallback,
            fontSize: 18,
            fontWeight: FontWeight.w400,
            color: YemeiColors.text,
          ),
        ),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              '${paywall.dramaTitle}$epSuffix',
              style: const TextStyle(
                color: YemeiColors.muted,
                fontSize: 13,
                height: 1.6,
              ),
            ),
            const SizedBox(height: YemeiSpacing.compact),
            Row(
              children: [
                const Text(
                  '消耗金币',
                  style: TextStyle(color: YemeiColors.muted, fontSize: 13),
                ),
                const Spacer(),
                Text(
                  '${paywall.priceCoin} 金币',
                  style: YemeiTypography.monoOf(
                    fontSize: 14,
                    color: YemeiColors.text,
                  ),
                ),
              ],
            ),
            const SizedBox(height: YemeiSpacing.snug),
            Row(
              children: [
                const Text(
                  '解锁后余额',
                  style: TextStyle(color: YemeiColors.muted, fontSize: 13),
                ),
                const Spacer(),
                Text(
                  '${paywall.coinBalance - paywall.priceCoin} 金币',
                  style: YemeiTypography.monoOf(
                    fontSize: 14,
                    color: YemeiColors.text,
                  ),
                ),
              ],
            ),
          ],
        ),
        actions: [
          TextButton(
            key: const Key('play-paywall-confirm-cancel'),
            onPressed: () => Get.back(result: false),
            child: const Text('取消'),
          ),
          TextButton(
            key: const Key('play-paywall-confirm-ok'),
            onPressed: () => Get.back(result: true),
            child: const Text('确认解锁'),
          ),
        ],
      ),
    );
    if (confirmed == true) onCoinUnlock();
  }

  @override
  Widget build(BuildContext context) {
    final plan = paywall.vipPlan;
    final canAfford = paywall.canAfford;

    return Positioned.fill(
      key: const Key('play-paywall-backdrop'),
      child: ColoredBox(
        color: YemeiColors.scrim,
        child: Align(
          alignment: Alignment.bottomCenter,
          child: SingleChildScrollView(
            child: Container(
              key: const Key('play-paywall'),
              width: double.infinity,
              padding: const EdgeInsets.fromLTRB(
                YemeiSpacing.md,
                YemeiSpacing.unit,
                YemeiSpacing.md,
                YemeiSpacing.lg,
              ),
              decoration: const BoxDecoration(
                color: YemeiColors.surface,
                borderRadius: YemeiRadius.sheet,
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Center(
                    child: Container(
                      width: 36,
                      height: 4,
                      decoration: BoxDecoration(
                        color: YemeiColors.line,
                        borderRadius: BorderRadius.circular(YemeiRadius.progress),
                      ),
                    ),
                  ),
                  const SizedBox(height: YemeiSpacing.compact),
                  // ── 为什么被拦 ──
                  Row(
                    children: [
                      Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: YemeiSpacing.unit,
                          vertical: YemeiSpacing.hair,
                        ),
                        decoration: BoxDecoration(
                          color: YemeiColors.accentSoft,
                          borderRadius: BorderRadius.circular(YemeiRadius.pill),
                        ),
                        child: Text(
                          '会员权益',
                          style: TextStyle(
                            fontSize: YemeiTypography.labelSize,
                            color: YemeiColors.accentHover,
                          ),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: YemeiSpacing.unit),
                  Text(
                    epNo == null ? '本集需要解锁' : '第 $epNo 集需要解锁',
                    style: Theme.of(context).textTheme.headlineSmall,
                  ),
                  const SizedBox(height: YemeiSpacing.tight),
                  Text(
                    '${paywall.dramaTitle} · 继续观看有两种方式，都不会自动扣费。',
                    style: const TextStyle(
                      color: YemeiColors.muted,
                      fontSize: 12.5,
                      height: 1.5,
                    ),
                  ),
                  const SizedBox(height: YemeiSpacing.md),

                  // ── 会员（D7：主推路径，批量语义由会员承担）──
                  if (plan != null) ...[
                    Container(
                      key: const Key('play-paywall-vip'),
                      padding: const EdgeInsets.all(YemeiSpacing.md),
                      decoration: BoxDecoration(
                        color: YemeiColors.accentSoft,
                        border: Border.all(color: YemeiColors.accent),
                        borderRadius:
                            BorderRadius.circular(YemeiRadius.large),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            crossAxisAlignment: CrossAxisAlignment.baseline,
                            textBaseline: TextBaseline.alphabetic,
                            children: [
                              const Expanded(
                                child: Text(
                                  '开通会员 · 全剧畅看',
                                  style: TextStyle(
                                    fontSize: 16,
                                    color: YemeiColors.text,
                                  ),
                                ),
                              ),
                              Text(
                                formatYuan(plan.priceCents),
                                style: YemeiTypography.monoOf(fontSize: 18),
                              ),
                              const SizedBox(width: YemeiSpacing.tight),
                              Text(
                                '/ ${plan.days} 天',
                                style: const TextStyle(
                                  color: YemeiColors.muted,
                                  fontSize: 12,
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: YemeiSpacing.snug),
                          Text(
                            '${plan.name} · 会员期内全剧畅看、不消耗金币，也不用一集集解锁。',
                            style: const TextStyle(
                              color: YemeiColors.silver,
                              fontSize: 12.5,
                              height: 1.5,
                            ),
                          ),
                          const SizedBox(height: YemeiSpacing.compact),
                          SizedBox(
                            width: double.infinity,
                            child: FilledButton(
                              key: const Key('play-paywall-vip-btn'),
                              onPressed: processing ? null : onVip,
                              style: FilledButton.styleFrom(
                                backgroundColor: YemeiColors.accent,
                                minimumSize: const Size.fromHeight(44),
                                shape: RoundedRectangleBorder(
                                  borderRadius:
                                      BorderRadius.circular(YemeiRadius.control),
                                ),
                              ),
                              child: const Text('开通会员'),
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: YemeiSpacing.compact),
                  ],

                  // ── 金币解锁（次要路径）──
                  Container(
                    key: const Key('play-paywall-coin'),
                    padding: const EdgeInsets.all(YemeiSpacing.md),
                    decoration: BoxDecoration(
                      color: YemeiColors.surface,
                      border: Border.all(color: YemeiColors.line),
                      borderRadius: BorderRadius.circular(YemeiRadius.large),
                    ),
                    child: Row(
                      children: [
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              const Text(
                                '金币解锁本集',
                                style: TextStyle(
                                  fontSize: 15,
                                  color: YemeiColors.text,
                                ),
                              ),
                              const SizedBox(height: YemeiSpacing.tight),
                              Text(
                                '单集 ${paywall.priceCoin} 金币 · 余额 ${paywall.coinBalance} 金币',
                                style: const TextStyle(
                                  color: YemeiColors.muted,
                                  fontSize: 12,
                                ),
                              ),
                            ],
                          ),
                        ),
                        const SizedBox(width: YemeiSpacing.compact),
                        OutlinedButton(
                          key: const Key('play-paywall-coin-btn'),
                          // ⚠️ 余额不足 → 按钮改为充值引导（规格 initial）；
                          //    够付 → 先弹二次确认（规格 unlock_confirm_dialog）
                          onPressed: processing
                              ? null
                              : (canAfford
                                    ? () => _confirmUnlock(context)
                                    : onRecharge),
                          style: OutlinedButton.styleFrom(
                            foregroundColor: YemeiColors.text,
                            side: const BorderSide(color: YemeiColors.line),
                            minimumSize: const Size(96, 44),
                            shape: RoundedRectangleBorder(
                              borderRadius:
                                  BorderRadius.circular(YemeiRadius.control),
                            ),
                          ),
                          child: Text(canAfford ? '金币解锁' : '去充值'),
                        ),
                      ],
                    ),
                  ),

                  // 余额不足说明（静态不足或服务端 21001 都会走到这里）
                  if (!canAfford || insufficient) ...[
                    const SizedBox(height: YemeiSpacing.compact),
                    Text(
                      key: const Key('play-paywall-short-note'),
                      '余额不足，还差 $_shortfall 金币，先去充值再解锁，本集不会产生扣费。',
                      style: const TextStyle(
                        color: YemeiColors.muted,
                        fontSize: 12,
                        height: 1.55,
                      ),
                    ),
                  ],
                  // 失败态：保留面板 + 重试（不清空已填选择）
                  if (errorMessage != null && !insufficient) ...[
                    const SizedBox(height: YemeiSpacing.compact),
                    Row(
                      key: const Key('play-paywall-error'),
                      children: [
                        Expanded(
                          child: Text(
                            errorMessage!,
                            style: const TextStyle(
                              color: YemeiColors.text,
                              fontSize: 12.5,
                              height: 1.5,
                            ),
                          ),
                        ),
                        if (onRetryUnlock != null)
                          TextButton(
                            key: const Key('play-paywall-retry'),
                            onPressed: processing ? null : onRetryUnlock,
                            child: const Text('重试解锁'),
                          ),
                      ],
                    ),
                  ],

                  const SizedBox(height: YemeiSpacing.md),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      TextButton(
                        key: const Key('play-paywall-recharge'),
                        onPressed: processing ? null : onRecharge,
                        child: const Text('金币不足？去充值'),
                      ),
                      const SizedBox(width: YemeiSpacing.unit),
                      TextButton(
                        key: const Key('play-paywall-close'),
                        // processing：面板不可被误关闭导致状态丢失（规格 processing）
                        onPressed: processing ? null : onClose,
                        child: const Text('暂不观看'),
                      ),
                    ],
                  ),
                  if (processing) ...[
                    const SizedBox(height: YemeiSpacing.xs),
                    const Center(
                      key: Key('play-paywall-processing'),
                      child: SizedBox(
                        width: 16,
                        height: 16,
                        child: CircularProgressIndicator(
                          strokeWidth: 2,
                          color: YemeiColors.accentHover,
                          backgroundColor: YemeiColors.quiet,
                        ),
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
