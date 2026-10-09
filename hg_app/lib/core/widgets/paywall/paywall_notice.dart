import 'package:flutter/material.dart';

import '../../format/money.dart';
import '../../network/models/play_models.dart';
import '../../theme/yemei_colors.dart';
import '../../theme/yemei_radius.dart';
import '../../theme/yemei_spacing.dart';
import '../../theme/yemei_typography.dart';

/// 付费墙**提醒卡** —— 跨页面复用的公共组件（播放页 / 推荐流共用同一份实现）。
///
/// ## 为什么是"卡"而不是"面板"
/// 原播放页是贴底面板（会员卡 + 金币卡 + 充值行 + 脚注，最高 66% 屏高、面板内滚动），
/// 推荐流是一张居中说明卡。两处展示同一份服务端数据（`Paywall`）却有两套版式，
/// 口径只能靠人肉对齐。现在收敛成这一张卡，由调用方决定放在哪、给哪些动作。
///
/// ## 语义硬线（从 `specs/play_paywall_sheet.yaml` 抄下来，别"顺手简化"）
/// 1. **付费墙不是错误** —— 它是 `code:0` 的业务状态，渲染卡片，**绝不弹错误 toast**；
/// 2. **价格只以服务端 `paywall.priceCoin` 为准**，客户端不传价、不改价；余额同理；
/// 3. **一次点击即解锁**（产品口径 2026-10：**去掉二次确认**）——
///    扣费动作只靠「按钮在途禁用 + 服务端幂等」兜底，不再弹确认弹层；
/// 4. `vipPlan == null` 时**不出现会员相关行与按钮**（不留空块）；
/// 5. `busy`（processing）期间按钮禁用、卡片不可被误关闭（防重复下单/重复扣费）；
/// 6. 余额不足（差额由 `priceCoin - coinBalance` 算出，或服务端 21001 置 `insufficient`）
///    → 给充值引导，**不产生任何扣费**。
///
/// ## Key 约定
/// 所有交互 key 由 [keyPrefix] 派生（`'$keyPrefix-notice'` / `-unlock` / `-vip` /
/// `-recharge` / `-not-now` / `-error` / `-retry` / `-short-note` /
/// `-processing` / `-limit`），调用方传自己的前缀即可保住既有测试断点
/// （播放页 `play-paywall`、推荐流 `feed-paywall`）。
///
/// ⚠️ **动作行最多两枚按钮**：`-vip`（开通会员）+ `-unlock`（金币动作 ——
/// 余额 ≥ 价格时是「N 金币解锁」，余额不足时**同一枚**文案变「去充值」、动作切到充值）。
/// 余额不足时**不再另挂一枚** `-recharge`：那会与 `-unlock` 撞成两枚文案与动作
/// 完全相同的「去充值」（2026-10 修正，规格见 `specs/play_paywall_sheet.yaml` 的 `states.initial`）。
/// `-recharge` 只在 **`paywall == null`** 时出现 —— 那时价格与解锁都拿不到，
/// 它是卡片唯一的去向按钮（对应本类 `paywall` 字段文档的「只保留标题与去向按钮」）。
///
/// ## 调用方负责「不吃掉别人的点击」
/// 卡片自己只管自身区域。压暗层 / 遮罩**必须由调用方**用 `IgnorePointer` 包住 ——
/// 播放页的右侧互动栏（选集 / 收藏 / 评论 / 点赞）与返回键在付费墙期间**必须仍可点**，
/// 否则用户除了付费就只剩「离开页面」一条路。
class PaywallNotice extends StatelessWidget {
  const PaywallNotice({
    super.key,
    this.paywall,
    this.epNo,
    this.keyPrefix = 'paywall',
    this.busy = false,
    this.errorMessage,
    this.insufficient = false,
    this.showContext = true,
    this.title = '本集需解锁',
    this.unlockPromise = '解锁后会在本条继续播放，不会跳走。',
    this.closeLabel = '暂不解锁，返回播放',
    this.onUnlock,
    this.onVip,
    this.onRecharge,
    this.onRetryUnlock,
    this.onClose,
  });

  /// 服务端下发的付费墙数据。**为 null 时不显示价格/余额与解锁按钮**
  /// （推荐流的凭证理论上可能没带 `paywall`），只保留标题与去向按钮。
  final Paywall? paywall;

  /// 被拦的集号（可能是**下一集** —— D7 轻提示里的「查看解锁方式」）。
  final int? epNo;

  /// 交互 key 前缀，见类文档。
  final String keyPrefix;

  /// 解锁/下单在途 → 按钮禁用、关闭禁用、显示进度指示。
  final bool busy;

  /// 卡内失败文案（服务端 message 优先）。
  final String? errorMessage;

  /// `error_insufficient`（21001）：余额不足 → 给充值引导。
  final bool insufficient;

  /// 是否显示「剧名 · 第 N 集」这一行上下文。
  final bool showContext;

  final String title;

  /// 一句承诺文案（各页可改写口吻，但语义必须是"解锁后原地继续"）。
  final String unlockPromise;

  final String closeLabel;

  final VoidCallback? onUnlock;
  final VoidCallback? onVip;
  final VoidCallback? onRecharge;
  final VoidCallback? onRetryUnlock;
  final VoidCallback? onClose;

  /// 余额还差多少金币（余额 ≥ 价格时为 0）。
  int get _shortfall {
    final p = paywall;
    if (p == null) return 0;
    final short = p.priceCoin - p.coinBalance;
    return short > 0 ? short : 0;
  }

  /// 余额不足的说明文案。
  ///
  /// ⚠️ 差额可能算不出来（服务端 21001 说不足，但本地凭据里的余额 ≥ 价格 ——
  /// 余额是上一份凭据的值）：这时**不许**渲染「还差 0 金币」这种自相矛盾的数字。
  String get _shortNoteText {
    final gap = _shortfall;
    if (gap <= 0) return '余额不足（以服务端为准），请先充值再解锁，本集不会产生扣费。';
    return '余额不足，还差 $gap 金币，先去充值再解锁，本集不会产生扣费。';
  }

  @override
  Widget build(BuildContext context) {
    final p = paywall;
    final plan = p?.vipPlan;
    final canAfford = p?.canAfford ?? false;
    // ⚠️ **一个来源决定三件事**（说明文案 / 按钮文案 / 按钮动作）：
    //    静态余额不够（`!canAfford`）与服务端 21001（`insufficient`）都算「不够」。
    //    以前说明看两个来源、按钮只看 `canAfford`，会同时出现「还差 0 金币」和
    //    「N 金币解锁」这种互相打脸的组合。
    final cannotAfford = insufficient || (p != null && !canAfford);
    final showError = errorMessage != null && !insufficient;

    // ⚠️ 最高 66% 屏高（产品口径 2026-10）：卡内内容在长文案 / 小屏上不设限会顶满整屏。
    //    超出部分在**卡内滚动**，底部动作仍够得到。取 `sizeOf`（整屏高）而非 `paddingOf`。
    final maxHeight = MediaQuery.sizeOf(context).height * 0.66;

    return ConstrainedBox(
      key: Key('$keyPrefix-limit'),
      constraints: BoxConstraints(maxHeight: maxHeight),
      child: Container(
        key: Key('$keyPrefix-notice'),
        margin: const EdgeInsets.symmetric(horizontal: YemeiSpacing.xxl),
        padding: const EdgeInsets.all(YemeiSpacing.lg),
        decoration: BoxDecoration(
          color: YemeiColors.scrim,
          borderRadius: YemeiRadius.all(YemeiRadius.large),
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            // ⚠️ **信息区可滚、动作区常驻**：内容的滚动上限由外层 `-limit`（66% 屏高）决定，
            //    但动作行（开通会员 / 金币动作）与唯一出口「暂不解锁」放在滚动区**之外** ——
            //    否则内容一超限，唯一的关闭出口要先滚动才看得见（旧贴底面板把 X 放在固定头部，
            //    这正是不能退化的那条）。
            Flexible(
              child: SingleChildScrollView(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      title,
                      textAlign: TextAlign.center,
                      style: const TextStyle(
                        color: YemeiColors.text,
                        fontSize: 17,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    if (showContext && p != null) ...[
                      const SizedBox(height: YemeiSpacing.xs),
                      Text(
                        epNo == null ? p.dramaTitle : '${p.dramaTitle} · 第 $epNo 集',
                        key: Key('$keyPrefix-context'),
                        textAlign: TextAlign.center,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                          color: YemeiColors.text,
                          fontSize: 14,
                          height: 1.4,
                        ),
                      ),
                    ],
                    if (p != null) ...[
                      const SizedBox(height: YemeiSpacing.xs),
                      Text(
                        '单集 ${p.priceCoin} 金币 · 当前余额 ${p.coinBalance} 金币',
                        key: Key('$keyPrefix-amount'),
                        textAlign: TextAlign.center,
                        style: const TextStyle(
                          color: YemeiColors.silver,
                          fontSize: YemeiTypography.captionSize,
                          height: 1.5,
                        ),
                      ),
                    ],
                    // 会员行（`vipPlan == null` 时**整行不出现**，不留空块）
                    if (plan != null) ...[
                      const SizedBox(height: YemeiSpacing.snug),
                      Text(
                        '会员 ${formatYuanPlain(plan.priceCents)} 元 / ${plan.days} 天'
                        // ⚠️ 「不消耗金币」是规格 `redesign_principle.immutable` 明写的会员权益要件，
                        //    别为了压成一行把它省掉（旧面板的权益列表里就有这一条）。
                        ' · 期内通看全站付费剧集，观看不消耗金币，不用一集集解锁',
                        key: Key('$keyPrefix-vip-line'),
                        textAlign: TextAlign.center,
                        style: const TextStyle(
                          color: YemeiColors.muted,
                          fontSize: YemeiTypography.captionSize,
                          height: 1.5,
                        ),
                      ),
                    ],
                    const SizedBox(height: YemeiSpacing.compact),
                    Text(
                      unlockPromise,
                      textAlign: TextAlign.center,
                      style: const TextStyle(
                        color: YemeiColors.muted,
                        fontSize: YemeiTypography.captionSize,
                        height: 1.5,
                      ),
                    ),

                    // 余额不足说明：**与解锁按钮同源**（`cannotAfford`）——
                    // 以前只按 `insufficient || !canAfford` 显示说明、按钮却只看 `canAfford`，
                    // 于是「服务端说余额不足但本地余额够」时会出现
                    // 「还差 0 金币」+ 按钮仍是「N 金币解锁」的自相矛盾组合。
                    if (cannotAfford) ...[
                      const SizedBox(height: YemeiSpacing.compact),
                      Container(
                        key: Key('$keyPrefix-short-note'),
                        padding: const EdgeInsets.symmetric(
                          horizontal: YemeiSpacing.compact,
                          vertical: YemeiSpacing.roomy,
                        ),
                        decoration: BoxDecoration(
                          color: YemeiColors.quiet,
                          borderRadius: YemeiRadius.all(YemeiRadius.thumbnail),
                        ),
                        child: Text(
                          _shortNoteText,
                          textAlign: TextAlign.center,
                          style: const TextStyle(
                            color: YemeiColors.silver,
                            fontSize: 12.5,
                            height: 1.55,
                          ),
                        ),
                      ),
                    ],

                    // 失败态：**保留卡片** + 重试（不清空已填选择）
                    if (showError) ...[
                      const SizedBox(height: YemeiSpacing.compact),
                      Container(
                        key: Key('$keyPrefix-error'),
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
                            if (onRetryUnlock != null) ...[
                              const SizedBox(height: YemeiSpacing.xs),
                              SizedBox(
                                width: double.infinity,
                                child: OutlinedButton(
                                  key: Key('$keyPrefix-retry'),
                                  onPressed: busy ? null : onRetryUnlock,
                                  style: _outlineBlockStyle,
                                  child: const Text('重试解锁'),
                                ),
                              ),
                            ],
                          ],
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ),

            const SizedBox(height: YemeiSpacing.compact),
            // ── 动作行（常驻，**最多两枚**）：开通会员（主推）+ 金币动作 ──
            // ⚠️ 金币动作**只有一枚**：余额够就是「N 金币解锁」，不够就是「去充值」。
            //    以前这里还挂着一枚常驻的独立「去充值」，余额不足时与上面那枚撞成
            //    两枚文案、动作、回调完全相同的按钮（2026-10 删除，规格 `states.initial`）。
            //    只有 `paywall == null`（拿不到价格与解锁）时才由 `-recharge` 兜底唯一去向。
            // ⚠️ 用 `Wrap` 而不是 `Row`：窄屏 / 长文案下按钮换行而不是溢出；
            //    按钮本身也**不能**用 `Size.fromHeight`
            //    （它是无限宽，放进行内会 "BoxConstraints forces an infinite width"）。
            Wrap(
              alignment: WrapAlignment.center,
              spacing: YemeiSpacing.xs,
              runSpacing: YemeiSpacing.xs,
              children: [
                if (plan != null)
                  _PaywallAction(
                    buttonKey: Key('$keyPrefix-vip'),
                    label: '开通会员',
                    onTap: busy ? null : onVip,
                  ),
                if (p != null)
                  _PaywallAction(
                    buttonKey: Key('$keyPrefix-unlock'),
                    // 余额不足：**同一枚**按钮改为充值引导（规格 `initial`），**不产生扣费**
                    label: busy
                        ? (cannotAfford ? '处理中…' : '解锁中…')
                        : (cannotAfford ? '去充值' : '${p.priceCoin} 金币解锁'),
                    primary: true,
                    // ⚠️ **一次点击即解锁**（产品口径 2026-10：去掉二次确认）：
                    //    防重复扣费靠「`busy` 期间按钮禁用 + 服务端幂等」，不再弹确认弹层。
                    onTap: busy ? null : (cannotAfford ? onRecharge : onUnlock),
                  ),
                // `paywall == null`（推荐流的凭证理论上可能没带 paywall）：价格与解锁都拿不到，
                // 这一枚是全卡**唯一**的去向按钮 —— 别顺手删掉，否则卡片会变成没有任何动作。
                if (p == null)
                  _PaywallAction(
                    buttonKey: Key('$keyPrefix-recharge'),
                    label: '去充值',
                    onTap: busy ? null : onRecharge,
                  ),
              ],
            ),

            // 解锁/下单在途（processing）：卡片不可被误关（见下方 close 的禁用）
            if (busy) ...[
              const SizedBox(height: YemeiSpacing.compact),
              Center(
                key: Key('$keyPrefix-processing'),
                child: const SizedBox(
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

            if (onClose != null) ...[
              const SizedBox(height: YemeiSpacing.unit),
              TextButton(
                key: Key('$keyPrefix-not-now'),
                onPressed: busy ? null : onClose,
                style: TextButton.styleFrom(
                  minimumSize: const Size(0, 44),
                  foregroundColor: YemeiColors.silver,
                ),
                child: Text(closeLabel),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

/// 卡上的小按钮（`_PaywallAction` 的公共版：主推 / 次要两种视觉权重）。
class _PaywallAction extends StatelessWidget {
  const _PaywallAction({
    required this.buttonKey,
    required this.label,
    required this.onTap,
    this.primary = false,
  });

  final Key buttonKey;
  final String label;
  final VoidCallback? onTap;
  final bool primary;

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      key: buttonKey,
      onTap: onTap,
      behavior: HitTestBehavior.opaque,
      child: Container(
        padding: const EdgeInsets.symmetric(
          horizontal: YemeiSpacing.compact,
          vertical: YemeiSpacing.xs,
        ),
        decoration: BoxDecoration(
          color: primary ? YemeiColors.accent : YemeiColors.quiet,
          borderRadius: BorderRadius.circular(YemeiRadius.control),
          border: Border.all(
            color: onTap == null ? YemeiColors.line : Colors.transparent,
          ),
        ),
        child: Text(
          label,
          style: TextStyle(
            color: onTap == null ? YemeiColors.muted : YemeiColors.text,
            fontSize: YemeiTypography.labelSize,
          ),
        ),
      ),
    );
  }
}

/// 块级描边按钮（占满一行）。`Size.fromHeight` = 无限宽，只能配合
/// `SizedBox(width: double.infinity)` 或 `Column(stretch)` 使用。
final ButtonStyle _outlineBlockStyle = OutlinedButton.styleFrom(
  foregroundColor: YemeiColors.text,
  side: const BorderSide(color: YemeiColors.line),
  minimumSize: const Size.fromHeight(44),
  shape: const RoundedRectangleBorder(borderRadius: YemeiRadius.card),
  textStyle: const TextStyle(fontSize: 14),
);
