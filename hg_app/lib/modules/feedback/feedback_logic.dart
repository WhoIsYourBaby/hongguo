import 'dart:async';

import 'package:get/get.dart';

import '../../core/network/account_api.dart';
import '../../core/network/api_exception.dart';
import '../../core/network/dio_client.dart';
import '../../core/network/models/feedback_models.dart';
import '../../core/session/session_controller.dart';
import 'feedback_state.dart';

/// 意见反馈逻辑 —— 对应 `specs/account_feedback.yaml`，接真实 c02。
///
/// ## 硬规则（照规格实现，别"顺手简化"）
/// 1. **网络调用只在这里**（`docs/05` 第一条）：view 只读 state、调方法。
/// 2. **提交响应只回 `{id, createdAt}`** —— 想拿到 `status` 就得重新 `GET /feedback`，
///    **不要拼一条假的「乐观记录」**（那会把 `status` 编出来）。
/// 3. **列表顺序由服务端保证**（`createdAt DESC` + `id DESC`），客户端**不重排**。
/// 4. **图片错误码是 `20206`**（前缀/张数），`20205` 是**冷静期** —— 见下面的常量注释。
/// 5. `images` 是**完整 URL 原样透传、未签名**（与 `cover` 不同，**不做任何拼接**）。
///
/// ## ⚠️ 配图上传本期**未接入**
/// 规格 `data_model.inputs.images` 是**选填**（`required: false`），所以配图缺失
/// **不阻塞**本期交付；但完整链路（s01 的 `POST /upload/sts` 拿临时凭证 → 客户端
/// `putObject` 直传 COS → 用返回的对象 URL 提交）本次不做。
/// 因此：**界面不假装上传成功**（不放假缩略图、不显示假进度、不置"已上传"），
/// 只把接入口与数据通路留在 `addImage()` / `uploadedImages` 上（见 `addImage()`）。
class FeedbackLogic extends GetxController {
  FeedbackLogic(this._api, this._session);

  final AccountApi? _api;
  final SessionController? _session;

  final state = FeedbackState();

  // ══════════════════ c02 的错误码（**用字面量，不用 `ErrorCode`**） ══════════════════
  //
  // ⚠️ `lib/core/constants/error_code.dart:34` 的 `feedbackImageLimit = 20205` 是**过时的**：
  //    服务端实际口径是 `FEEDBACK_TOO_FREQUENT = 20205`（**同用户 60 秒冷静期**）、
  //    `FEEDBACK_IMAGE_INVALID = 20206`（图片前缀/张数）。
  //    若照 core 那个常量判，会把「冷静期」误当成「图片问题」。
  //    core 属 Lead 独占写域 → 本模块用字面量并已上报（见交付报告）。
  static const int codeFeedbackEmpty = 20204;
  static const int codeFeedbackTooFrequent = 20205;
  static const int codeFeedbackImageInvalid = 20206;

  /// 冷静期的服务端窗口（与 `c02-account` 的 60s 一致）——命中 `20205` 后按它禁用提交。
  static const Duration cooldownWindow = Duration(seconds: 60);

  /// 列表分页大小（页码型，服务端默认 20）。
  static const int pageSize = 20;

  Timer? _cooldownTimer;
  Timer? _cooldownTick;

  @override
  void onInit() {
    super.onInit();
    // 提交与查询都需要登录（规格 `prerequisites`）——未登录先给登录入口，
    // **不静默降级**（与 c04/c05 的 `@OptionalAuth` 页面不同，本页两个接口都是 `需登录`）。
    state.needsLogin.value = !loggedIn;
  }

  @override
  void onClose() {
    _cooldownTimer?.cancel();
    _cooldownTick?.cancel();
    super.onClose();
  }

  bool get loggedIn => _session?.isLoggedIn ?? false;

  // ══════════════════════════ ① 表单 ══════════════════════════

  void onContentChanged(String value) {
    state.content.value = value;
    // 用户重新编辑即撤销上一次的服务端错误提示（但**不清**成功提示以外的状态）
    if (state.submitError.value.isNotEmpty) {
      state.submitError.value = '';
      state.submitErrorOnImages.value = false;
    }
  }

  void onContactChanged(String value) {
    state.contact.value = value;
  }

  void clearFormError() {
    state.submitError.value = '';
    state.submitErrorOnImages.value = false;
  }

  void clearSuccessMessage() {
    state.successMessage.value = '';
  }

  /// 提交反馈。
  ///
  /// 成功路径：清空表单 + 明确提示 + 切到「我的反馈」并**重新拉取**
  /// （响应只有 `{id, createdAt}`，状态/时间只能从列表拿）。
  Future<void> submit() async {
    if (!loggedIn) {
      state.needsLogin.value = true;
      return;
    }
    if (!state.canSubmit) return; // 空内容 / 超长 / 冷却期 / 提交中

    final api = _api;
    if (api == null) {
      state.submitError.value = '账号服务未就绪，请稍后重试';
      return;
    }

    state.submitting.value = true;
    state.submitError.value = '';
    state.submitErrorOnImages.value = false;
    state.successMessage.value = '';

    try {
      // ⚠️ 先 `await` 再 `unwrap()`（写成 `await api.createFeedback(...).unwrap()`
      //    会被解析成「对 Future 调 unwrap」—— 编译不过）
      final envelope = await api.createFeedback(
        CreateFeedbackRequest(
          content: state.content.value.trim(),
          // ⚠️ 图片 URL **原样上行**（服务端要求是自己 `feedback/{userId}/` 下的完整 URL）。
          //    本期恒为空列表（上传未接入），不是「丢了图」。
          images: state.uploadedImages.toList(),
          contact: state.contact.value.trim().isEmpty
              ? null
              : state.contact.value.trim(),
        ),
      );
      envelope.unwrap();

      _resetForm();
      state.successMessage.value = '反馈已提交，已加入「我的反馈」';
      // 规格 `success` 的「可选跳转到历史列表并在顶部看到新记录」：
      // 跳过去并重拉，顺带拿到服务端算好的 status（**不拼乐观记录**）。
      await showHistory(force: true);
    } catch (error) {
      _handleSubmitError(error);
    } finally {
      state.submitting.value = false;
    }
  }

  void _handleSubmitError(Object error) {
    if (error is BizException) {
      switch (error.code) {
        case codeFeedbackTooFrequent:
          // 规格 `states`：提示「提交过于频繁」并**短暂禁用提交**（不让用户反复点）
          _startCooldown();
          state.submitError.value = '提交过于频繁，请稍后再试';
          return;
        case codeFeedbackImageInvalid:
          // 图片前缀/张数非法 → 定位到**图片区**（规格 `error_images`）
          state.submitErrorOnImages.value = true;
          state.imageNote.value = error.message;
          state.submitError.value = error.message;
          return;
        default:
          // 含 `20204` 内容空/超长：服务端 message 原样展示，**保留输入**
          state.submitError.value = error.message;
          return;
      }
    }
    // 网络 / 5xx：保留输入，按钮仍可用（可重试）
    state.submitError.value = describeError(error);
  }

  void _resetForm() {
    state.content.value = '';
    state.contact.value = '';
    state.submitError.value = '';
    state.submitErrorOnImages.value = false;
    state.imageNote.value = '';
  }

  void _startCooldown() {
    state.cooldownUntil.value = DateTime.now().add(cooldownWindow);
    _cooldownTimer?.cancel();
    _cooldownTick?.cancel();
    // 到点自动解禁；另起一个 1s 心跳只为让「请 N 秒后再试」的倒计时刷新
    _cooldownTimer = Timer(cooldownWindow, _clearCooldown);
    _cooldownTick = Timer.periodic(const Duration(seconds: 1), (_) {
      if (!state.inCooldown) _clearCooldown();
    });
  }

  void _clearCooldown() {
    state.cooldownUntil.value = null;
    _cooldownTimer?.cancel();
    _cooldownTick?.cancel();
    _cooldownTimer = null;
    _cooldownTick = null;
  }

  // ══════════════════════════ ② 图片（接入口，本期不传） ══════════════════════════

  /// 添加图片 —— **本期只给出口径，不做上传**。
  ///
  /// 规格 `interactions.添加图片` 的完整链路是：
  /// `校验数量/大小/类型` → `POST /api/user/upload/sts`（`scene=feedback_image`）
  /// → `putObject` 直传 COS（**不得带 ACL/Grant**）→ 把对象 URL 追加进 `state.uploadedImages`。
  ///
  /// 前端可先做的三步校验（数量 ≤3、单张 ≤5MB、类型 jpg/png/webp）在
  /// [validatePickedImage] 里备好，接上传时直接调用即可。
  ///
  /// ⚠️ **现在这一步不假装成功**：既不加假缩略图，也不置「已上传」，
  ///    只在图片区给一句「上传链路尚未接入」的说明 —— 让用户用文字描述。
  Future<void> addImage() async {
    state.imageNote.value = imageUploadNotice;
  }

  /// 未接入口径的提示文案（界面与测试共用一份，避免两处漂移）。
  static const String imageUploadNotice = '配图上传将在上传链路接入后开放，本期请用文字描述问题';

  /// 选图后的本地校验（数量/大小/类型）——**纯函数**，接上传链路时直接复用。
  ///
  /// 返回 `null` = 通过；否则返回给用户看的拒绝原因（与规格 `picking_images` 三条对应）。
  static String? validatePickedImage({
    required int currentCount,
    required int sizeBytes,
    required String? mimeType,
    String? fileName,
  }) {
    if (currentCount >= FeedbackLogicLimits.maxImages) {
      return '最多只能添加 ${FeedbackLogicLimits.maxImages} 张图片';
    }
    const maxBytes = 5 * 1024 * 1024;
    if (sizeBytes > maxBytes) return '单张图片不能超过 5MB';
    const allowedMime = <String>{
      'image/jpeg',
      'image/png',
      'image/webp',
    };
    const allowedExt = <String>{'jpg', 'jpeg', 'png', 'webp'};
    final ext = fileName?.contains('.') == true
        ? fileName!.split('.').last.toLowerCase()
        : '';
    final mimeOk = mimeType != null && allowedMime.contains(mimeType);
    final extOk = allowedExt.contains(ext);
    if (!mimeOk && !extOk) return '仅支持 jpg / png / webp 格式的图片';
    return null;
  }

  /// 从待提交列表移除一张（规格 `interactions.删除已添加图片`：只移除，不删 COS 对象）。
  void removeImage(String url) {
    state.uploadedImages.remove(url);
  }

  // ══════════════════════════ ③ 视图切换 ══════════════════════════

  /// 切到「我的反馈」。首次（或 `force`）会拉取；已加载过则先展示缓存。
  Future<void> showHistory({bool force = false}) async {
    state.pane.value = FeedbackPane.history;
    if (!loggedIn) {
      state.needsLogin.value = true;
      return;
    }
    if (state.historyLoaded.value && !force) return;
    await loadHistory();
  }

  void showForm() {
    state.pane.value = FeedbackPane.form;
  }

  void togglePane() {
    if (state.pane.value == FeedbackPane.form) {
      unawaited(showHistory());
    } else {
      showForm();
    }
  }

  // ══════════════════════════ ④ 我的反馈 ══════════════════════════

  /// 拉第一页（页码型分页）。
  Future<void> loadHistory() async {
    final api = _api;
    if (!loggedIn) {
      state.needsLogin.value = true;
      return;
    }
    if (api == null) {
      state.historyLoading.value = false;
      state.historyError.value = '账号服务未就绪，请稍后重试';
      return;
    }

    state.historyLoading.value = true;
    state.historyError.value = '';
    try {
      final data = (await api.feedback(page: 1, pageSize: pageSize)).unwrap();
      // ⚠️ 顺序原样使用 —— 服务端已是 `createdAt DESC` + `id DESC`
      state.records.assignAll(data.list);
      state.page.value = data.page;
      state.total.value = data.total;
      state.historyLoaded.value = true;
    } catch (error) {
      state.historyError.value = describeError(error);
      // ⚠️ 失败**不清空**已加载记录（规格 `error`：保留输入与已加载内容）
    } finally {
      state.historyLoading.value = false;
    }
  }

  /// 下拉刷新 / 刷新按钮：重拉第一页。
  Future<void> refreshHistory() => loadHistory();

  /// 错误态重试。
  Future<void> retryHistory() => loadHistory();

  /// 加载下一页（底部「加载更多」）。
  Future<void> loadMoreHistory() async {
    final api = _api;
    if (api == null || !loggedIn) return;
    if (state.loadingMore.value || !state.hasMore || state.historyLoading.value) {
      return;
    }

    state.loadingMore.value = true;
    final next = state.page.value + 1;
    try {
      final data = (await api.feedback(page: next, pageSize: pageSize)).unwrap();
      final known = state.records.map((e) => e.id).toSet();
      state.records.addAll(data.list.where((e) => !known.contains(e.id)));
      state.page.value = data.page;
      state.total.value = data.total;
    } catch (error) {
      state.historyError.value = describeError(error);
    } finally {
      state.loadingMore.value = false;
    }
  }

  /// 页面级重试（登录后 / 服务未就绪）。
  Future<void> retryAll() async {
    state.needsLogin.value = !loggedIn;
    if (state.needsLogin.value) return;
    if (state.pane.value == FeedbackPane.history) {
      await loadHistory();
    }
  }
}
