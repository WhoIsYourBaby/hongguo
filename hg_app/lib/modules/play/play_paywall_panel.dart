import 'package:flutter/material.dart';
import 'package:get/get.dart';

import '../../core/network/models/play_models.dart';
import '../../core/theme/yemei_colors.dart';
import '../../core/theme/yemei_radius.dart';
import '../../core/theme/yemei_spacing.dart';
import '../../core/theme/yemei_typography.dart';

/// 播放页内的**付费墙面板** —— 按 `design/od/play_paywall_sheet.html` 落版
/// （B3 收尾：kv 版式）。
///
/// ## 结构（照稿子，从上到下）
/// `sheet-handle` → **头**（48 封面位 + 剧名 + 「第 N 集」pill + 一句说明 + 右上关闭）
/// → **会员卡**（`推荐 · 会员通看` / 「开通会员，期内通看」/ 3 条权益 / `月卡 · 30 天` + 价格
/// / 「立即开通会员」）→ **金币卡**（「金币解锁本集」+「仅本集」/ `本集价格`、`当前余额`
/// **两行 kv** / 余额不足说明 / 失败重试 / 「用 N 金币解锁本集」）→ **充值引导行**
/// → **脚注**（价格与余额以服务端为准）+「暂不解锁，返回播放」。
///
/// ## 语义硬线（本任务只改版式与文案，这些行为一条都没动）
/// 1. **它是 `code:0` 的正常业务状态，不是错误** —— 渲染面板，**绝不弹错误 toast**；
/// 2. **价格只以服务端 `paywall.priceCoin` 为准**，客户端不传价、不改价；
/// 3. **不自动扣费、不自动解锁** —— 面板里的按钮只是入口（点解锁先弹二次确认）；
/// 4. `vipPlan == null` 时**整块会员卡不出现**（不留空块，规格 `vip_plan_empty`）；
/// 5. `processing` 期间按钮禁用、面板不可被误关闭（防重复下单/重复扣费）。
///
/// ## 最高 66% 屏高（产品口径 2026-10）
/// 稿子画的是**不限高的贴底 sheet**；但内容是「会员卡 + 金币卡 + 充值行 + 脚注」四段，
/// 小屏 / 长文案时贴底一顶就**几乎撑满整屏**（D7 轻提示里点「查看解锁方式」时最明显）。
/// 现在外层限高 `screenHeight * 0.66`，超出部分在**面板内滚动**（底部四段仍够得到）。
///
/// ## 与稿子的三处偏差（如实标注，原因都在 core 模型）
/// - **没有封面图**：`Paywall` 只有 `{dramaId, dramaTitle, priceCoin, coinBalance, vipPlan}`
///   —— **没有封面字段**（core 不可改）→ 头部保留 48 宽封面位但渲染占位块（不出破图）。
/// - **没有「更新至 N 集 · 连载中」那行 meta**：同上，`Paywall` 里没有集数/连载状态。
/// - **没有 `vip_plan_loading` 骨架**：`vipPlan` 随播放凭证一起返回，不存在「VIP 单独在途」
///   的中间态；`vipPlan == null` 就是稿子的 `vip_plan_empty`（整块隐藏）。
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
            _DialogKv(
              label: '消耗金币',
              value: '${paywall.priceCoin}',
              unit: ' 金币',
            ),
            const SizedBox(height: YemeiSpacing.snug),
            _DialogKv(
              label: '解锁后余额',
              value: '${paywall.coinBalance - paywall.priceCoin}',
              unit: ' 金币',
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
    final bottomInset = MediaQuery.paddingOf(context).bottom;

    // ⚠️ **最大高度 = 66% 屏幕高**（产品口径 2026-10）：面板内容在长内容 / 小屏上会超过一屏，
    //    不设限时它从底部顶上来会**几乎撑满整屏**（D7「查看解锁方式」就是这样弹出来的）。
    //    超过 66% 的部分在面板内滚动 —— 底部几行（充值行 / 脚注 / 「暂不解锁」）仍够得到。
    //    取 `sizeOf` 而不是 `paddingOf`：要的是**整屏高**的 66%，不是扣掉安全区后的可用高度。
    final maxHeight = MediaQuery.sizeOf(context).height * 0.66;

    return Positioned.fill(
      key: const Key('play-paywall-backdrop'),
      child: ColoredBox(
        color: YemeiColors.scrim,
        child: Align(
          alignment: Alignment.bottomCenter,
          child: ConstrainedBox(
            // 这个 key 只给回归测试量「可见高度」用（内容高度由里面的 `play-paywall` 量）
            key: const Key('play-paywall-limit'),
            constraints: BoxConstraints(maxHeight: maxHeight),
            // ⚠️ **圆角与底色放在视口层**（`SingleChildScrollView` 之外）：放在滚动内容上时，
            //    内容一滚动顶边就露直角，抓手与右上关闭键也会跟着滚出视野。
            //    `clipBehavior` 不可省 —— 否则滚动内容会溢出圆角。
            child: Container(
              clipBehavior: Clip.antiAlias,
              decoration: const BoxDecoration(
                color: YemeiColors.surface,
                borderRadius: YemeiRadius.sheet,
              ),
              child: SingleChildScrollView(
                child: Container(
                  key: const Key('play-paywall'),
                  width: double.infinity,
                  padding: EdgeInsets.fromLTRB(
                    YemeiSpacing.md,
                    YemeiSpacing.roomy,
                    YemeiSpacing.md,
                    YemeiSpacing.lg + bottomInset,
                  ),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      // ── sheet-handle（稿子 36×4、圆角 9、下留 16）──
                      Center(
                        child: Container(
                          width: 36,
                          height: 4,
                          decoration: BoxDecoration(
                            color: YemeiColors.line,
                            borderRadius: BorderRadius.circular(
                              YemeiRadius.progress + 7,
                            ),
                          ),
                        ),
                      ),
                      const SizedBox(height: YemeiSpacing.md),

                      // ── 头：封面位 + 剧名 / 第 N 集 / 为什么被拦 + 关闭 ──
                      _Header(
                        title: paywall.dramaTitle,
                        epNo: epNo,
                        processing: processing,
                        onClose: onClose,
                      ),
                      const SizedBox(height: YemeiSpacing.cozy),

                      // ── 会员卡（D7 主推路径；`vipPlan == null` 时整块不出现）──
                      if (plan != null) ...[
                        _VipCard(
                          plan: plan,
                          processing: processing,
                          onVip: onVip,
                        ),
                        const SizedBox(height: YemeiSpacing.cozy),
                      ],

                      // ── 金币解锁卡（次要路径：kv 版式）──
                      _CoinCard(
                        priceCoin: paywall.priceCoin,
                        coinBalance: paywall.coinBalance,
                        canAfford: canAfford,
                        shortfall: _shortfall,
                        insufficient: insufficient,
                        processing: processing,
                        errorMessage: errorMessage,
                        onRetryUnlock: onRetryUnlock,
                        onCoinUnlock: () => _confirmUnlock(context),
                        onRecharge: onRecharge,
                      ),
                      const SizedBox(height: YemeiSpacing.cozy),

                      // ── 充值引导行 ──
                      _RechargeRow(processing: processing, onRecharge: onRecharge),
                      const SizedBox(height: YemeiSpacing.md),

                      // ── 脚注 + 暂不解锁 ──
                      const Text(
                        '单集价格与余额以服务端下发为准，客户端不改价；解锁结果以服务端返回的余额为准。',
                        textAlign: TextAlign.center,
                        style: TextStyle(
                          color: YemeiColors.muted,
                          fontSize: 11.5,
                          height: 1.65,
                        ),
                      ),
                      const SizedBox(height: YemeiSpacing.xs),
                      Center(
                        child: TextButton(
                          key: const Key('play-paywall-not-now'),
                          onPressed: processing ? null : onClose,
                          style: TextButton.styleFrom(
                            minimumSize: const Size(0, 44),
                            foregroundColor: YemeiColors.silver,
                          ),
                          child: const Text('暂不解锁，返回播放'),
                        ),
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
        ),
      ),
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 面板头
// ═══════════════════════════════════════════════════════════════════════════

/// 稿子 `.paywall-head`：`48px | 1fr | 44px`，gap 12。
class _Header extends StatelessWidget {
  const _Header({
    required this.title,
    required this.epNo,
    required this.processing,
    required this.onClose,
  });

  final String title;
  final int? epNo;
  final bool processing;
  final VoidCallback onClose;

  @override
  Widget build(BuildContext context) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        // ⚠️ `Paywall` 没有封面字段 → 保留 48 宽封面位，渲染占位（不出破图）
        Container(
          width: 48,
          height: 64,
          alignment: Alignment.center,
          decoration: BoxDecoration(
            color: YemeiColors.raised,
            borderRadius: YemeiRadius.all(YemeiRadius.thumbnail),
            border: Border.all(color: YemeiColors.line),
          ),
          child: const Icon(
            Icons.movie_outlined,
            size: 18,
            color: YemeiColors.muted,
          ),
        ),
        const SizedBox(width: YemeiSpacing.compact),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                title,
                maxLines: 3,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(
                  color: YemeiColors.text,
                  fontSize: 17,
                  height: 1.34,
                  letterSpacing: 17 * 0.03,
                ),
              ),
              if (epNo != null) ...[
                const SizedBox(height: YemeiSpacing.xs),
                Row(
                  children: [
                    Container(
                      key: const Key('play-paywall-ep'),
                      padding: const EdgeInsets.symmetric(
                        horizontal: YemeiSpacing.xs,
                        vertical: YemeiSpacing.hair,
                      ),
                      decoration: const BoxDecoration(
                        color: YemeiColors.quiet,
                        borderRadius: BorderRadius.all(
                          Radius.circular(YemeiRadius.badge),
                        ),
                      ),
                      child: Text(
                        '第 $epNo 集',
                        style: const TextStyle(
                          color: YemeiColors.silver,
                          fontSize: 11,
                          height: 1.5,
                        ),
                      ),
                    ),
                  ],
                ),
              ],
              const SizedBox(height: YemeiSpacing.xs),
              const Text(
                '本集需要付费观看；解锁后从本条继续播放，不用退出重进。',
                style: TextStyle(
                  color: YemeiColors.muted,
                  fontSize: 12.5,
                  height: 1.6,
                ),
              ),
            ],
          ),
        ),
        const SizedBox(width: YemeiSpacing.xs),
        SizedBox(
          width: 44,
          height: 44,
          child: IconButton(
            key: const Key('play-paywall-close'),
            // processing：面板不可被误关闭导致状态丢失（规格 processing）
            onPressed: processing ? null : onClose,
            tooltip: '关闭面板，不解锁本集',
            iconSize: 22,
            color: YemeiColors.silver,
            icon: const Icon(Icons.close),
          ),
        ),
      ],
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 会员卡（主推路径）
// ═══════════════════════════════════════════════════════════════════════════

class _VipCard extends StatelessWidget {
  const _VipCard({
    required this.plan,
    required this.processing,
    required this.onVip,
  });

  final VipPlanBrief plan;
  final bool processing;
  final VoidCallback onVip;

  static const _perks = <String>[
    '会员期内通看全站付费剧集，观看不消耗金币',
    '付费集直接播放，不用一集集解锁',
    '开通后本集立刻解锁，正在看的这条不会中断',
  ];

  @override
  Widget build(BuildContext context) {
    return Container(
      key: const Key('play-paywall-vip'),
      padding: const EdgeInsets.fromLTRB(
        YemeiSpacing.md,
        YemeiSpacing.lg - YemeiSpacing.snug,
        YemeiSpacing.md,
        YemeiSpacing.lg - YemeiSpacing.snug,
      ),
      decoration: BoxDecoration(
        // 稿子：1px `--accent-hover` + 16 圆角 + 160deg 的 accent-soft → surface 渐变
        border: Border.all(color: YemeiColors.accentHover),
        borderRadius: YemeiRadius.all(YemeiRadius.large),
        gradient: const LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [YemeiColors.accentSoft, YemeiColors.surface],
          stops: [0, 0.64],
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          // `vip-flag`：推荐 · 会员通看
          Container(
            padding: const EdgeInsets.symmetric(
              horizontal: YemeiSpacing.roomy,
              vertical: 3,
            ),
            decoration: const BoxDecoration(
              color: YemeiColors.accent,
              borderRadius: YemeiRadius.circle,
            ),
            child: const Text(
              '推荐 · 会员通看',
              style: TextStyle(
                color: YemeiColors.text,
                fontSize: 11,
                height: 1.5,
                letterSpacing: 11 * 0.08,
              ),
            ),
          ),
          const SizedBox(height: YemeiSpacing.cozy),
          const Text(
            '开通会员，期内通看',
            style: TextStyle(
              color: YemeiColors.text,
              fontSize: 19,
              height: 1.2,
              letterSpacing: 19 * 0.04,
            ),
          ),
          const SizedBox(height: YemeiSpacing.xs),
          const Text(
            '期内通看、不用一集集解锁。',
            style: TextStyle(
              color: YemeiColors.silver,
              fontSize: 13.5,
              height: 1.6,
            ),
          ),
          const SizedBox(height: YemeiSpacing.compact),
          for (final perk in _perks)
            Padding(
              padding: const EdgeInsets.only(bottom: 9),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Padding(
                    padding: EdgeInsets.only(top: 3),
                    child: Icon(
                      Icons.check,
                      size: 14,
                      color: YemeiColors.success,
                    ),
                  ),
                  const SizedBox(width: 9),
                  Expanded(
                    child: Text(
                      perk,
                      style: const TextStyle(
                        color: YemeiColors.muted,
                        fontSize: 13,
                        height: 1.5,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          const SizedBox(height: YemeiSpacing.roomy),
          // `vip-price`：套餐名 | 价格（分 → 元，数字 mono）
          Container(
            padding: const EdgeInsets.only(top: YemeiSpacing.cozy),
            decoration: const BoxDecoration(
              border: Border(top: BorderSide(color: YemeiColors.line)),
            ),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.baseline,
              textBaseline: TextBaseline.alphabetic,
              children: [
                Expanded(
                  child: Text(
                    '${plan.name} · ${plan.days} 天',
                    style: const TextStyle(
                      color: YemeiColors.muted,
                      fontSize: 13,
                    ),
                  ),
                ),
                Text(
                  _yuanPlain(plan.priceCents),
                  key: const Key('play-paywall-vip-price'),
                  style: YemeiTypography.monoOf(fontSize: 26),
                ),
                const SizedBox(width: YemeiSpacing.tight),
                const Text(
                  '元',
                  style: TextStyle(color: YemeiColors.muted, fontSize: 12),
                ),
              ],
            ),
          ),
          const SizedBox(height: YemeiSpacing.cozy),
          SizedBox(
            width: double.infinity,
            child: FilledButton(
              key: const Key('play-paywall-vip-btn'),
              onPressed: processing ? null : onVip,
              style: FilledButton.styleFrom(
                backgroundColor: YemeiColors.accent,
                foregroundColor: YemeiColors.text,
                disabledBackgroundColor: YemeiColors.accentSoft,
                disabledForegroundColor: YemeiColors.muted,
                minimumSize: const Size.fromHeight(44),
                shape: const RoundedRectangleBorder(
                  borderRadius: YemeiRadius.card,
                ),
                textStyle: const TextStyle(
                  fontSize: 14,
                  fontWeight: FontWeight.w500,
                ),
              ),
              child: const Text('立即开通会员'),
            ),
          ),
        ],
      ),
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 金币解锁卡（次要路径，kv 版式）
// ═══════════════════════════════════════════════════════════════════════════

class _CoinCard extends StatelessWidget {
  const _CoinCard({
    required this.priceCoin,
    required this.coinBalance,
    required this.canAfford,
    required this.shortfall,
    required this.insufficient,
    required this.processing,
    required this.errorMessage,
    required this.onRetryUnlock,
    required this.onCoinUnlock,
    required this.onRecharge,
  });

  final int priceCoin;
  final int coinBalance;
  final bool canAfford;
  final int shortfall;
  final bool insufficient;
  final bool processing;
  final String? errorMessage;
  final VoidCallback? onRetryUnlock;
  final VoidCallback onCoinUnlock;
  final VoidCallback onRecharge;

  @override
  Widget build(BuildContext context) {
    return Container(
      key: const Key('play-paywall-coin'),
      padding: const EdgeInsets.all(YemeiSpacing.md),
      decoration: BoxDecoration(
        color: YemeiColors.surface,
        border: Border.all(color: YemeiColors.line),
        borderRadius: YemeiRadius.all(YemeiRadius.large),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              const Text(
                '金币解锁本集',
                style: TextStyle(
                  color: YemeiColors.text,
                  fontSize: 16,
                  letterSpacing: 16 * 0.03,
                ),
              ),
              const Spacer(),
              Container(
                padding: const EdgeInsets.symmetric(
                  horizontal: YemeiSpacing.xs,
                  vertical: YemeiSpacing.hair,
                ),
                decoration: const BoxDecoration(
                  color: YemeiColors.quiet,
                  borderRadius: BorderRadius.all(
                    Radius.circular(YemeiRadius.badge),
                  ),
                ),
                child: const Text(
                  '仅本集',
                  style: TextStyle(
                    color: YemeiColors.muted,
                    fontSize: 11,
                    height: 1.5,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: YemeiSpacing.xs),
          // ── kv：本集价格 / 当前余额（稿子的两行）──
          const Divider(height: 1, thickness: 1, color: YemeiColors.line),
          _CoinKv(
            label: '本集价格',
            valueKey: const Key('play-paywall-price-coin'),
            value: '$priceCoin',
            unit: ' 金币',
          ),
          const Divider(height: 1, thickness: 1, color: YemeiColors.line),
          _CoinKv(
            label: '当前余额',
            valueKey: const Key('play-paywall-balance-coin'),
            value: '$coinBalance',
            unit: ' 金币',
          ),
          const Divider(height: 1, thickness: 1, color: YemeiColors.line),

          // 余额不足说明（静态不足或服务端 21001 都会走到这里）
          if (!canAfford || insufficient) ...[
            const SizedBox(height: YemeiSpacing.roomy),
            Container(
              key: const Key('play-paywall-short-note'),
              padding: const EdgeInsets.symmetric(
                horizontal: YemeiSpacing.compact,
                vertical: YemeiSpacing.roomy,
              ),
              decoration: BoxDecoration(
                color: YemeiColors.quiet,
                borderRadius: YemeiRadius.all(YemeiRadius.thumbnail),
              ),
              child: Text(
                '余额不足，还差 $shortfall 金币，先去充值再解锁，本集不会产生扣费。',
                style: const TextStyle(
                  color: YemeiColors.silver,
                  fontSize: 12.5,
                  height: 1.55,
                ),
              ),
            ),
          ],

          // 失败态：保留面板 + 重试（不清空已填选择）
          if (errorMessage != null && !insufficient) ...[
            const SizedBox(height: YemeiSpacing.compact),
            Container(
              key: const Key('play-paywall-error'),
              padding: const EdgeInsets.all(YemeiSpacing.compact),
              decoration: BoxDecoration(
                borderRadius: YemeiRadius.all(YemeiRadius.container),
                border: Border.all(color: YemeiColors.line),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    errorMessage!,
                    style: const TextStyle(
                      color: YemeiColors.muted,
                      fontSize: 12.5,
                      height: 1.55,
                    ),
                  ),
                  if (onRetryUnlock != null)
                    SizedBox(
                      width: double.infinity,
                      child: OutlinedButton(
                        key: const Key('play-paywall-retry'),
                        onPressed: processing ? null : onRetryUnlock,
                        style: _outlineBlockStyle,
                        child: const Text('重试解锁'),
                      ),
                    ),
                ],
              ),
            ),
          ],

          const SizedBox(height: YemeiSpacing.cozy),
          // ── 解锁按钮 ──
          // 够付 → 「用 N 金币解锁本集」（先弹二次确认）；
          // 不足 → 「去充值」（规格 initial：余额不足时按钮改为充值引导）
          OutlinedButton(
            key: const Key('play-paywall-coin-btn'),
            onPressed: processing
                ? null
                : (canAfford ? onCoinUnlock : onRecharge),
            style: _outlineBlockStyle,
            child: Text(canAfford ? '用 $priceCoin 金币解锁本集' : '去充值'),
          ),
        ],
      ),
    );
  }
}

/// 金币卡里的一行 kv（`.coin-card .kv`：上下 11px；dt muted 13、dd 数字 mono）。
class _CoinKv extends StatelessWidget {
  const _CoinKv({
    required this.label,
    required this.value,
    required this.unit,
    required this.valueKey,
  });

  final String label;
  final String value;
  final String unit;
  final Key valueKey;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 11),
      child: Row(
        children: [
          Text(
            label,
            style: const TextStyle(color: YemeiColors.muted, fontSize: 13),
          ),
          const Spacer(),
          Text(
            value,
            key: valueKey,
            style: YemeiTypography.monoOf(fontSize: 14),
          ),
          Text(
            unit,
            style: const TextStyle(color: YemeiColors.muted, fontSize: 12),
          ),
        ],
      ),
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 充值引导行
// ═══════════════════════════════════════════════════════════════════════════

/// 稿子 `.recharge-row`：`1px --line` + 14 圆角 + surface；左侧两句 + 右侧「去充值」。
class _RechargeRow extends StatelessWidget {
  const _RechargeRow({required this.processing, required this.onRecharge});

  final bool processing;
  final VoidCallback onRecharge;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(
        horizontal: YemeiSpacing.md,
        vertical: YemeiSpacing.cozy,
      ),
      decoration: BoxDecoration(
        color: YemeiColors.surface,
        border: Border.all(color: YemeiColors.line),
        borderRadius: YemeiRadius.all(YemeiRadius.medium),
      ),
      child: Row(
        children: [
          const Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  '金币不够？',
                  style: TextStyle(color: YemeiColors.silver, fontSize: 13),
                ),
                SizedBox(height: 3),
                Text(
                  '1 元 = 10 金币，充值后回到本面板继续解锁本集',
                  style: TextStyle(
                    color: YemeiColors.muted,
                    fontSize: 12,
                    height: 1.5,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(width: YemeiSpacing.compact),
          OutlinedButton(
            key: const Key('play-paywall-recharge'),
            onPressed: processing ? null : onRecharge,
            // ⚠️ 行内按钮不能用 `Size.fromHeight`（它是**无限宽**）：放在 Row 里会
            // 「BoxConstraints forces an infinite width」。块级按钮才用 `_outlineBlockStyle`。
            style: _outlineInlineStyle,
            child: const Text('去充值'),
          ),
        ],
      ),
    );
  }
}

/// 二次确认弹层里的 kv 行。
class _DialogKv extends StatelessWidget {
  const _DialogKv({
    required this.label,
    required this.value,
    required this.unit,
  });

  final String label;
  final String value;
  final String unit;

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        Text(
          label,
          style: const TextStyle(color: YemeiColors.muted, fontSize: 13),
        ),
        const Spacer(),
        Text(value, style: YemeiTypography.monoOf(fontSize: 14)),
        Text(
          unit,
          style: const TextStyle(color: YemeiColors.muted, fontSize: 12),
        ),
      ],
    );
  }
}

/// 分 → `100.00`（**不带 `¥`**：稿子的会员价是「数字 + 元」两段）。
///
/// 刻意不用 `trade_format.formatYuanPlain` —— 跨模块 import 会把两个 UI 批次绑在一起；
/// 这里只有一行换算，放在面板内更内聚。
String _yuanPlain(int cents) {
  final abs = cents.abs();
  final yuan = abs ~/ 100;
  final fen = abs % 100;
  return '$yuan.${fen < 10 ? '0$fen' : '$fen'}';
}

/// 稿子 `.btn`（**块级**：占满一行）—— `Size.fromHeight` 即「无限宽 + 44 高」，
/// 只能用在 `SizedBox(width: double.infinity)` 或 `Column(stretch)` 里。
final ButtonStyle _outlineBlockStyle = OutlinedButton.styleFrom(
  foregroundColor: YemeiColors.text,
  side: const BorderSide(color: YemeiColors.line),
  minimumSize: const Size.fromHeight(44),
  shape: const RoundedRectangleBorder(borderRadius: YemeiRadius.card),
  textStyle: const TextStyle(fontSize: 14),
);

/// 稿子 `.btn`（**行内**：按内容宽度）—— 给 `Row` 里的按钮用。
final ButtonStyle _outlineInlineStyle = OutlinedButton.styleFrom(
  foregroundColor: YemeiColors.text,
  side: const BorderSide(color: YemeiColors.line),
  minimumSize: const Size(0, 44),
  padding: const EdgeInsets.symmetric(horizontal: YemeiSpacing.md),
  shape: const RoundedRectangleBorder(borderRadius: YemeiRadius.card),
  textStyle: const TextStyle(fontSize: 14),
);
