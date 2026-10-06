import 'package:get/get.dart';

import '../../core/constants/error_code.dart';
import '../../core/network/api_exception.dart';
import '../../core/network/dio_client.dart';
import '../../core/network/interaction_api.dart';
import '../../core/network/models/interaction_models.dart';
import '../../core/session/session_controller.dart';
import 'report_dialog_state.dart';

/// 举报结果（视图按它决定提示文案与是否关闭弹层）。
enum ReportOutcome {
  /// 成功（`code == 0`）。
  success,

  /// **重复举报（`20903`）是正常提示**，不是错误（服务端靠唯一索引拦的）。
  duplicate,

  /// 不能举报自己的评论（`20904`）。
  self,

  /// 目标已不存在（`20907`/`20902`；规格里写的 20905 是旧码，服务端实际不用它）。
  targetMissing,

  /// 未登录 → 先登录（**保留已填内容**）。
  needLogin,

  /// 未选原因（本地拦下，不请求）。
  noReason,

  /// 补充说明超长（本地拦下，不请求）。
  descriptionTooLong,

  /// 在途（连点）。
  busy,

  failed,
}

/// 举报弹窗逻辑 —— 对应 `specs/interaction_report_dialog.yaml`，接真实 c06。
///
/// ## 规格硬线
/// 1. **目标类型三类**：评论/剧/集，**不把集报成剧**（[targetType] 由唤起方给）；
/// 2. **未选原因不能提交**（[ReportDialogState.canSubmit]）；
/// 3. ⚠️ **`20903` 是「你已经举报过了」的正常提示**，不是错误弹窗
///    （客户端**绝不先查再插** —— 服务端靠 `(reporterId,targetType,targetId)` 唯一索引）；
/// 4. **`20904`** 举报自己的评论 → 明确提示；
/// 5. **举报成功不改任何本地列表可见性**（举报不改变内容状态）；
/// 6. 未登录 → 先登录，登录后**回到原页面/弹层**且保留选择；
/// 7. `reason` 是**自由文本**：发的是 [reportReasonOptions] 里的中文标签；
///    `description` 是**另一个字段**，不要拼进 `reason`。
class ReportDialogLogic extends GetxController {
  ReportDialogLogic({
    InteractionApi? api,
    required this.targetType,
    required this.targetId,
    bool Function()? isLoggedIn,
  }) : _api = api,
       _isLoggedIn = isLoggedIn ?? _defaultIsLoggedIn;

  final InteractionApi? _api;
  final bool Function() _isLoggedIn;

  /// 举报对象类型（唤起方指定）。
  final ReportTargetType targetType;

  /// 举报对象 id（评论举报时是评论 id）。
  final int targetId;

  final ReportDialogState state = ReportDialogState();

  /// 举报对象类型的中文标签（弹窗标题用）。
  String get targetLabel => reportTargetLabel(targetType);

  /// 选原因（只记录，不发请求）。
  void selectReason(String reason) {
    if (state.submitting.value) return; // 提交中不允许切换
    state.selectedReason.value = reason;
    state.error.value = null;
  }

  /// 补充说明（由输入框 `onChanged` 同步过来）。
  void setDescription(String value) {
    state.description.value = value;
    if (state.error.value != null) state.error.value = null;
  }

  /// 提交举报。
  Future<ReportOutcome> submit() async {
    if (state.submitting.value) return ReportOutcome.busy;
    final reason = state.selectedReason.value;
    if (reason == null) return ReportOutcome.noReason;
    if (state.description.value.length > ReportDialogState.descriptionMaxLength) {
      state.error.value = '补充说明最多 ${ReportDialogState.descriptionMaxLength} 字';
      return ReportOutcome.descriptionTooLong;
    }
    if (!_isLoggedIn()) {
      state.guest.value = true;
      return ReportOutcome.needLogin;
    }
    final api = _api;
    if (api == null) {
      state.error.value = '互动服务未就绪';
      return ReportOutcome.failed;
    }

    state.submitting.value = true;
    state.error.value = null;
    try {
      await api.report(
        CreateReportRequest(
          targetType: targetType,
          targetId: targetId,
          reason: reason, // 自由文本：直接发中文标签
          description: state.description.value.trim().isEmpty
              ? null
              : state.description.value.trim(),
        ),
      );
      return ReportOutcome.success;
    } on BizException catch (e) {
      switch (e.code) {
        case ErrorCode.reportDuplicate:
          // ⚠️ 正常提示，不改本地任何东西
          return ReportOutcome.duplicate;
        case ErrorCode.reportSelf:
          return ReportOutcome.self;
        case ErrorCode.contentInvisible:
        case ErrorCode.commentNotOwned:
        case ErrorCode.reportTargetMissing:
          return ReportOutcome.targetMissing;
        case ErrorCode.unauthorized:
        case ErrorCode.accountDisabled:
          state.guest.value = true;
          return ReportOutcome.needLogin;
        default:
          state.error.value = e.message;
          return ReportOutcome.failed;
      }
    } on HttpFailure catch (e) {
      state.error.value = e.isThrottled
          ? ErrorCode.messageFor(ErrorCode.throttled)
          : e.message;
      return ReportOutcome.failed;
    } catch (e) {
      state.error.value = describeError(e);
      return ReportOutcome.failed;
    } finally {
      state.submitting.value = false;
    }
  }

  static bool _defaultIsLoggedIn() {
    if (Get.isRegistered<SessionController>()) {
      return Get.find<SessionController>().isLoggedIn;
    }
    return false;
  }
}
