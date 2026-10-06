import 'package:get/get.dart';

/// 举报弹窗状态 —— 对应 `specs/interaction_report_dialog.yaml` 的 `states`。
class ReportDialogState {
  /// 选中的举报原因（**未选时不能提交**）——值是 `reportReasonOptions` 里的中文标签。
  final selectedReason = RxnString();

  /// 补充说明（可选，≤512）。
  final description = ''.obs;

  /// 提交中（按钮禁用防重复提交）。
  final submitting = false.obs;

  /// 未登录（举报需登录 → 先登录，且**保留已填内容**）。
  final guest = false.obs;

  /// 错误提示（网络异常时**保留已填内容**，允许重试）。
  final error = RxnString();

  /// 补充说明上限（与服务端 `description` 的 `VarChar(512)` 一致）。
  static const int descriptionMaxLength = 512;

  /// 能否提交：已选原因 + 不在提交中 + 描述不超长。
  bool get canSubmit =>
      selectedReason.value != null &&
      !submitting.value &&
      description.value.length <= descriptionMaxLength;
}
