import 'package:flutter/material.dart';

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
  });

  final Paywall paywall;

  /// 被拦的集号（可能是**下一集** —— D7 轻提示里的「查看解锁方式」）。
  final int? epNo;

  final VoidCallback onVip;
  final VoidCallback onCoinUnlock;
  final VoidCallback onRecharge;
  final VoidCallback onClose;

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
                              onPressed: onVip,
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
                          // ⚠️ 余额不足 → 按钮改为充值引导（规格 initial）
                          onPressed: canAfford ? onCoinUnlock : onRecharge,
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

                  const SizedBox(height: YemeiSpacing.md),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      TextButton(
                        key: const Key('play-paywall-recharge'),
                        onPressed: onRecharge,
                        child: const Text('金币不足？去充值'),
                      ),
                      const SizedBox(width: YemeiSpacing.unit),
                      TextButton(
                        key: const Key('play-paywall-close'),
                        onPressed: onClose,
                        child: const Text('暂不观看'),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
