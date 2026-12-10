import 'package:get/get.dart';

import '../../core/network/models/feedback_models.dart';

/// 页面内的两个视图（稿子把它们做成同一页里的两个 pane，**不是两个路由**）。
enum FeedbackPane {
  /// 填写反馈
  form,

  /// 我的反馈
  history,
}

/// 意见反馈页状态 —— 对应 `specs/account_feedback.yaml`。
///
/// 只放原始状态；派生判断（能否提交 / 冷却剩余 / 是否还有更多）放在 getter 里，
/// 免得同一套规则在 view 与 logic 各写一遍。
class FeedbackState {
  // ══════════════════ ① 表单 ══════════════════

  /// 反馈内容（**未 trim** —— 计数与输入框一致，提交时才 trim）。
  final content = ''.obs;

  /// 联系方式（选填）。
  final contact = ''.obs;

  final submitting = false.obs;

  /// 提交失败文案。**服务端 message 原样展示**，不自己造（规格 `error_*`）。
  final submitError = ''.obs;

  /// 该错误是否应落在**图片区**（`20206` 图片前缀/张数非法，规格 `error_images`）。
  final submitErrorOnImages = false.obs;

  /// 提交成功的明确反馈（规格 `success`：**不是静默**）。
  final successMessage = ''.obs;

  /// 冷静期截止时刻（命中 `20205` 后置上；期间提交按钮禁用）。
  final cooldownUntil = Rxn<DateTime>();

  // ══════════════════ ② 图片（本期未接入上传） ══════════════════

  /// 图片区提示（未开放上传 / 服务端图片错误）。
  final imageNote = ''.obs;

  /// 已直传成功、可随提交上行的图片 URL。
  ///
  /// ⚠️ **本期恒为空**：配图直传链路（s01 的 STS + COS putObject）本次不接，
  /// 所以这里既不会出现假缩略图，也不会往服务端送不存在的图。
  /// 接入口留在 `FeedbackLogic.addImage()`（见那里的注释）。
  final uploadedImages = <String>[].obs;

  // ══════════════════ ③ 视图 ══════════════════

  final pane = FeedbackPane.form.obs;

  // ══════════════════ ④ 我的反馈 ══════════════════

  final historyLoading = false.obs;

  /// 是否**成功加载过**（切回历史视图时先展示已加载内容，不白屏）。
  final historyLoaded = false.obs;
  final historyError = ''.obs;

  /// 记录列表 —— **保持服务端顺序**（`createdAt DESC` + `id DESC`），客户端不重排。
  final records = <FeedbackItem>[].obs;

  final page = 1.obs;
  final total = 0.obs;
  final loadingMore = false.obs;

  // ══════════════════ ⑤ 登录 ══════════════════

  /// 未登录（提交与查询都需要登录，规格 `prerequisites`）。
  final needsLogin = false.obs;

  // ══════════════════ 派生 ══════════════════

  int get contentLength => content.value.length;
  int get contactLength => contact.value.length;

  bool get hasContent => content.value.trim().isNotEmpty;

  /// 内容非空 **且** 不超过上限（上限 1000，规格 `data_model.inputs.content`）。
  bool get contentValid => hasContent && contentLength <= FeedbackLogicLimits.maxContent;

  bool get contactValid => contactLength <= FeedbackLogicLimits.maxContact;

  /// 冷却剩余秒数（0 = 不在冷却期）。
  int get cooldownSecondsLeft {
    final until = cooldownUntil.value;
    if (until == null) return 0;
    final left = until.difference(DateTime.now()).inSeconds;
    return left > 0 ? left : 0;
  }

  bool get inCooldown => cooldownSecondsLeft > 0;

  /// 提交按钮可用性：**内容合法 + 不在提交中 + 不在冷静期 + 已登录**。
  ///
  /// ⚠️ 「已有图片必须全部上传成功」这条（规格 `submitting`）本期恒成立 ——
  /// 因为根本没有图片上传（见 `uploadedImages`）。
  bool get canSubmit =>
      contentValid &&
      contactValid &&
      !submitting.value &&
      !inCooldown &&
      !needsLogin.value;

  bool get hasMore => records.length < total.value;

  bool get hasRecords => records.isNotEmpty;
}

/// 表单上限（`specs/account_feedback.yaml` 的 `data_model.inputs`）。
///
/// 单独放一个常量类是为了让 **state 的 getter 与 logic 的校验用同一份数**，
/// 不会出现「界面按 1000、服务端按别的」这种漂移。
class FeedbackLogicLimits {
  const FeedbackLogicLimits._();

  static const int maxContent = 1000;
  static const int maxContact = 128;

  /// 最多 3 张（规格 `immutable`；本期不上传，但数量口径先钉住）。
  static const int maxImages = 3;
}

/// 反馈状态的中文文案（稿子 `STATUS_TEXT`）。
///
/// ⚠️ 服务端 `status` 为 `null` 时**返回 null**（不编造「待处理」）——view 据此不渲染状态胶囊。
String? feedbackStatusLabel(FeedbackStatus? status) {
  switch (status) {
    case FeedbackStatus.pending:
      return '待处理';
    case FeedbackStatus.replied:
      return '已回复';
    case FeedbackStatus.closed:
      return '已关闭';
    case null:
      return null;
  }
}
