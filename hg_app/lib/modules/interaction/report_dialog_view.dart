import 'package:flutter/material.dart';
import 'package:get/get.dart';

import '../../core/network/interaction_api.dart';
import '../../core/network/models/interaction_models.dart';
import '../../core/theme/yemei_colors.dart';
import '../../core/theme/yemei_radius.dart';
import '../../core/theme/yemei_spacing.dart';
import 'report_dialog_logic.dart';
import 'report_dialog_state.dart';

/// 举报弹窗（`specs/interaction_report_dialog.yaml`，稿 `design/od/interaction_report_dialog.html`）。
///
/// 它是**居中的弹层**（不是路由）：用 [showReportDialog] 从评论行 / 剧详情唤起。
/// ⚠️ 播放页**不再是入口**（2026-10 产品口径：那颗「更多 → 举报本集」已随互动栏改版移除）。
///
/// 结构：标题「举报」+ 对象摘要 → 「请选择举报原因」固定选项 → 「补充说明（可选）」→
/// 取消 / 提交举报。
///
/// ⚠️ 视图**只读 state、只调 logic**，不发请求。
class ReportDialogView extends StatefulWidget {
  const ReportDialogView({
    super.key,
    this.summary,
    this.logic,
    this.redirectPath = '/',
  });

  /// 目标摘要（如「举报本剧」「举报这条评论」）。
  final String? summary;

  /// 测试注入用；为空时自建。
  final ReportDialogLogic? logic;

  /// 未登录去登录后要回到哪里。
  final String redirectPath;

  @override
  State<ReportDialogView> createState() => _ReportDialogViewState();
}

class _ReportDialogViewState extends State<ReportDialogView> {
  late final ReportDialogLogic _logic;
  late final bool _ownsLogic;
  final _description = TextEditingController();

  @override
  void initState() {
    super.initState();
    final injected = widget.logic;
    if (injected != null) {
      _logic = injected;
      _ownsLogic = false;
    } else if (Get.isRegistered<ReportDialogLogic>()) {
      _logic = Get.find<ReportDialogLogic>();
      _ownsLogic = false;
    } else {
      // 没注入也没注册时**无法自建**（缺 targetType/targetId）→ 用 DRAMA/0 兜底会在
      // 提交时被服务端拒掉，所以这里直接暴露编程错误而不是静默发错目标。
      throw StateError('showReportDialog 必须传入 logic');
    }
  }

  @override
  void dispose() {
    _description.dispose();
    if (_ownsLogic) Get.delete<ReportDialogLogic>();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final state = _logic.state;
    return Dialog(
      key: const Key('report-dialog'),
      backgroundColor: YemeiColors.raised,
      insetPadding: const EdgeInsets.symmetric(horizontal: YemeiSpacing.lg),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(YemeiRadius.large),
      ),
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(YemeiSpacing.lg),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            Text('举报', style: _types(context).headlineSmall),
            const SizedBox(height: YemeiSpacing.xs),
            Text('我们会尽快核实你提交的内容。', style: _types(context).bodySmall),
            const SizedBox(height: YemeiSpacing.md),
            Container(
              key: const Key('report-target'),
              padding: const EdgeInsets.symmetric(
                horizontal: YemeiSpacing.compact,
                vertical: YemeiSpacing.xs,
              ),
              decoration: BoxDecoration(
                color: YemeiColors.quiet,
                borderRadius: BorderRadius.circular(YemeiRadius.control),
              ),
              child: Text(
                widget.summary ?? _logic.targetLabel,
                style: _types(context).bodySmall!.copyWith(color: YemeiColors.silver),
              ),
            ),
            const SizedBox(height: YemeiSpacing.md),
            Text('请选择举报原因', style: _types(context).labelSmall),
            const SizedBox(height: YemeiSpacing.xs),
            Obx(
              () => Column(
                children: [
                  for (final reason in reportReasonOptions)
                    _ReasonOption(
                      reason: reason,
                      selected: state.selectedReason.value == reason,
                      enabled: !state.submitting.value,
                      onTap: () => _logic.selectReason(reason),
                    ),
                ],
              ),
            ),
            const SizedBox(height: YemeiSpacing.md),
            Text('补充说明（可选）', style: _types(context).labelSmall),
            const SizedBox(height: YemeiSpacing.xs),
            Obx(
              () => TextField(
                key: const Key('report-description'),
                controller: _description,
                enabled: !state.submitting.value,
                maxLines: 4,
                minLines: 3,
                maxLength: ReportDialogState.descriptionMaxLength,
                style: _types(context).bodySmall,
                onChanged: _logic.setDescription,
                decoration: InputDecoration(
                  hintText: '补充时间点、集号或具体情节，便于我们核实',
                  hintStyle: _types(context).bodySmall!.copyWith(color: YemeiColors.muted),
                  filled: true,
                  fillColor: YemeiColors.quiet,
                  counterStyle: _types(context).labelSmall,
                  contentPadding: const EdgeInsets.all(YemeiSpacing.compact),
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(YemeiRadius.control),
                    borderSide: BorderSide.none,
                  ),
                ),
              ),
            ),
            Obx(
              () => state.error.value == null
                  ? const SizedBox.shrink()
                  : Padding(
                      padding: const EdgeInsets.only(bottom: YemeiSpacing.xs),
                      child: Text(
                        state.error.value!,
                        key: const Key('report-error'),
                        style: _types(context).bodySmall!.copyWith(color: YemeiColors.danger),
                      ),
                    ),
            ),
            Obx(
              () => state.guest.value
                  ? Padding(
                      padding: const EdgeInsets.only(bottom: YemeiSpacing.xs),
                      child: Text(
                        '举报需要登录。登录后回到本页，你填写的选择与说明都会保留。',
                        key: const Key('report-guest-note'),
                        style: _types(context).bodySmall,
                      ),
                    )
                  : const SizedBox.shrink(),
            ),
            const SizedBox(height: YemeiSpacing.xs),
            Row(
              children: [
                Expanded(
                  child: TextButton(
                    key: const Key('report-cancel'),
                    onPressed: state.submitting.value
                        ? null
                        : () => Get.back<void>(),
                    child: Text('取消', style: _types(context).bodyMedium),
                  ),
                ),
                const SizedBox(width: YemeiSpacing.xs),
                Expanded(
                  child: Obx(
                    () => FilledButton(
                      key: const Key('report-submit'),
                      onPressed: state.canSubmit ? _submit : null,
                      style: FilledButton.styleFrom(
                        backgroundColor: YemeiColors.accent,
                        disabledBackgroundColor: YemeiColors.quiet,
                        padding: const EdgeInsets.symmetric(vertical: YemeiSpacing.compact),
                      ),
                      child: Text(state.submitting.value ? '提交中…' : '提交举报'),
                    ),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _submit() async {
    final outcome = await _logic.submit();
    switch (outcome) {
      case ReportOutcome.success:
        Get.back<void>();
        Get.snackbar('举报已提交', '我们会尽快核实');
      case ReportOutcome.duplicate:
        // ⚠️ 正常提示：不是错误弹窗
        Get.back<void>();
        Get.snackbar('你已举报过该内容', '我们正在处理中，无需重复举报');
      case ReportOutcome.self:
        Get.back<void>();
        Get.snackbar('无法举报', '不能举报自己发布的内容');
      case ReportOutcome.targetMissing:
        Get.back<void>();
        Get.snackbar('内容已不存在', '刷新后看看其它内容吧');
      case ReportOutcome.needLogin:
        await Get.toNamed('/login', arguments: {'redirect': widget.redirectPath});
      case ReportOutcome.noReason:
      case ReportOutcome.descriptionTooLong:
      case ReportOutcome.busy:
      case ReportOutcome.failed:
        break; // 文案已在 state.error 里，保留已填内容
    }
  }
}

class _ReasonOption extends StatelessWidget {
  const _ReasonOption({
    required this.reason,
    required this.selected,
    required this.enabled,
    required this.onTap,
  });

  final String reason;
  final bool selected;
  final bool enabled;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      key: Key('report-reason-$reason'),
      onTap: enabled ? onTap : null,
      borderRadius: BorderRadius.circular(YemeiRadius.control),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: YemeiSpacing.roomy),
        child: Row(
          children: [
            Container(
              width: 16,
              height: 16,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                border: Border.all(
                  color: selected ? YemeiColors.accentHover : YemeiColors.line,
                  width: selected ? 5 : 1,
                ),
              ),
            ),
            const SizedBox(width: YemeiSpacing.compact),
            Text(
              reason,
              style: _types(context).bodyMedium!.copyWith(
                color: selected ? YemeiColors.text : YemeiColors.muted,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// 从任意页面唤起举报弹窗。
///
/// ⚠️ 必须传 [targetType]/[targetId]（**别把集报成剧**）：
/// - 评论行的「举报」→ `ReportTargetType.comment` + 评论 id
/// - 剧详情右上角「举报本剧」→ `ReportTargetType.drama` + 剧 id
/// - ⚠️ `ReportTargetType.episode` 仍是**合法类型**（弹窗与后端都支持），但 2026-10 起
///   **客户端没有任何入口**报单集（播放页的「更多 → 举报本集」已移除）—— 别照旧注释加回来。
Future<void> showReportDialog({
  required ReportTargetType targetType,
  required int targetId,
  String? targetSummary,
  String redirectPath = '/',
  ReportDialogLogic? logic,
}) {
  final resolved = logic ??
      ReportDialogLogic(
        api: Get.isRegistered<InteractionApi>() ? Get.find<InteractionApi>() : null,
        targetType: targetType,
        targetId: targetId,
      );
  return Get.dialog<void>(
    ReportDialogView(
      summary: targetSummary,
      logic: resolved,
      redirectPath: redirectPath,
    ),
    barrierDismissible: false,
  );
}

/// 文本样式统一从主题取（`YemeiTypography.textTheme()` 的两级映射：
/// `headlineSmall` 标题 / `bodyMedium` 正文 / `bodySmall` 次要 / `labelSmall` 标签）。
TextTheme _types(BuildContext context) => Theme.of(context).textTheme;
