import 'package:flutter/material.dart';
import 'package:get/get.dart';

import '../../core/network/account_api.dart';
import '../../core/network/models/feedback_models.dart';
import '../../core/router/app_routes.dart';
import '../../core/session/session_controller.dart';
import '../../core/theme/yemei_colors.dart';
import '../../core/theme/yemei_radius.dart';
import '../../core/theme/yemei_spacing.dart';
import '../../core/theme/yemei_typography.dart';
import 'feedback_logic.dart';
import 'feedback_state.dart';

/// 意见反馈 —— 对应 `specs/account_feedback.yaml`，视觉按
/// `design/od/account_feedback.html`，数据接真实 c02（`AccountApi`）。
///
/// ## 页面结构
/// 顶栏（返回 / 标题「意见反馈」/「我的反馈」↔「写反馈」）→ 表单视图
/// （内容 1000 字 + 图片选填 + 联系方式选填 + 提交）→ 历史视图
/// （骨架 / 空态 / 错误态 / 记录列表，含状态与回复）。
///
/// ## ⚠️ 三处与稿子/规格的取舍（已写进交付报告）
/// 1. **稿子的底部 Tab 栏不在本页**：它是 OD 整机预览的一部分；本页是**路由页**
///    （规格 `scope.route = /feedback`，从设置/个人中心进入），底部 Tab 由 shell 提供。
/// 2. **配图上传本期未接入**（见 `FeedbackLogic.addImage()`）：图片区结构照稿子保留，
///    点「添加图片」给明确口径提示，**不放假缩略图、不假装上传成功**。
/// 3. **没有无限循环动画**：骨架与「提交中」的转圈都做成**静态**（与 `TheaterView`
///    骨架、`FeedView` 的 spinner 同一理由 —— 无限动画会让 `pumpAndSettle()` 永不收敛）。
class FeedbackView extends StatefulWidget {
  const FeedbackView({super.key});

  @override
  State<FeedbackView> createState() => _FeedbackViewState();
}

class _FeedbackViewState extends State<FeedbackView> {
  late final FeedbackLogic _logic;

  @override
  void initState() {
    super.initState();
    _logic = _assembleLogic();
  }

  /// 路由页的正式装配在 `app_pages.dart` 的 Binding 里（Lead 注册）；
  /// 这里兜底自装配是为了「跑起来不炸」与测试可注入 —— 依赖缺失时降级为错误态。
  FeedbackLogic _assembleLogic() {
    if (Get.isRegistered<FeedbackLogic>()) return Get.find<FeedbackLogic>();
    final AccountApi? api = Get.isRegistered<AccountApi>()
        ? Get.find<AccountApi>()
        : null;
    final SessionController? session = Get.isRegistered<SessionController>()
        ? Get.find<SessionController>()
        : null;
    return Get.put(FeedbackLogic(api, session));
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: YemeiColors.ink,
      body: SafeArea(
        child: Obx(() {
          final state = _logic.state;
          final needsLogin = state.needsLogin.value;
          final pane = state.pane.value;

          return Column(
            children: [
              _FeedbackAppBar(
                viewingHistory: pane == FeedbackPane.history,
                onBack: _close,
                onToggle: _logic.togglePane,
              ),
              if (state.successMessage.value.isNotEmpty)
                _SuccessBanner(
                  message: state.successMessage.value,
                  onDismiss: _logic.clearSuccessMessage,
                ),
              Expanded(
                child: needsLogin
                    ? _NeedLoginState(onLogin: _openLogin)
                    : (pane == FeedbackPane.form
                          ? _getForm(state)
                          : _HistoryPane(
                              // ⚠️ 逐项**取纯值**再传下去：子 widget 自己的 `build` 里读 Rx
                              // 不算订阅（GetX 只认闭包内直接读到的），与 feed 页同一个坑。
                              records: state.records.toList(),
                              loading: state.historyLoading.value,
                              loaded: state.historyLoaded.value,
                              error: state.historyError.value,
                              hasMore: state.hasMore,
                              loadingMore: state.loadingMore.value,
                              onRefresh: _logic.refreshHistory,
                              onRetry: _logic.retryHistory,
                              onWrite: _logic.showForm,
                              onLoadMore: _logic.loadMoreHistory,
                            )),
              ),
            ],
          );
        }),
      ),
    );
  }

  Widget _getForm(FeedbackState state) {
    return _FeedbackForm(
      content: state.content.value,
      contact: state.contact.value,
      contentLength: state.contentLength,
      contactLength: state.contactLength,
      canSubmit: state.canSubmit,
      submitting: state.submitting.value,
      cooldownSeconds: state.cooldownSecondsLeft,
      hasContent: state.hasContent,
      submitError: state.submitErrorOnImages.value
          ? ''
          : state.submitError.value,
      imageNote: state.imageNote.value.isNotEmpty
          ? state.imageNote.value
          : (state.submitErrorOnImages.value ? state.submitError.value : ''),
      imageCount: state.uploadedImages.length,
      onContentChanged: _logic.onContentChanged,
      onContactChanged: _logic.onContactChanged,
      onAddImage: () => _logic.addImage(),
      onSubmit: _logic.submit,
    );
  }

  void _close() {
    if (Get.key.currentState?.canPop() ?? false) {
      Get.back<void>();
      return;
    }
    // 直接以 `/feedback` 为初始路由打开时（测试 / 深链）没有可退的栈
    Get.offAllNamed<dynamic>(AppRoutes.shell);
  }

  void _openLogin() {
    Get.toNamed<dynamic>(AppRoutes.login);
  }
}

// ══════════════════════════ 顶栏 ══════════════════════════

class _FeedbackAppBar extends StatelessWidget {
  const _FeedbackAppBar({
    required this.viewingHistory,
    required this.onBack,
    required this.onToggle,
  });

  final bool viewingHistory;
  final VoidCallback onBack;
  final VoidCallback onToggle;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(
        YemeiSpacing.compact,
        0,
        YemeiSpacing.compact,
        YemeiSpacing.tight,
      ),
      child: SizedBox(
        height: 44,
        child: Row(
          children: [
            IconButton(
              onPressed: onBack,
              icon: const Icon(Icons.chevron_left_rounded),
              color: YemeiColors.silver,
              iconSize: YemeiSpacing.lg,
              tooltip: '返回',
            ),
            Expanded(
              child: Text(
                '意见反馈',
                textAlign: TextAlign.center,
                style: const TextStyle(
                  fontFamily: YemeiTypography.displayFamily,
                  fontFamilyFallback: YemeiTypography.displayFallback,
                  fontSize: 20,
                  height: 1.2,
                  letterSpacing: 1.6,
                  color: YemeiColors.text,
                ),
              ),
            ),
            TextButton(
              key: const Key('feedback-history-entry'),
              onPressed: onToggle,
              style: TextButton.styleFrom(
                foregroundColor: YemeiColors.silver,
                minimumSize: const Size(64, 44),
                padding: const EdgeInsets.symmetric(
                  horizontal: YemeiSpacing.roomy,
                ),
              ),
              child: Text(
                viewingHistory ? '写反馈' : '我的反馈',
                style: const TextStyle(fontSize: YemeiTypography.captionSize),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// 提交成功的明确反馈（规格 `success`：**不是静默**）。
class _SuccessBanner extends StatelessWidget {
  const _SuccessBanner({required this.message, required this.onDismiss});

  final String message;
  final VoidCallback onDismiss;

  @override
  Widget build(BuildContext context) {
    return Container(
      key: const Key('feedback-success-banner'),
      margin: const EdgeInsets.symmetric(horizontal: YemeiSpacing.pageGutter),
      padding: const EdgeInsets.symmetric(
        horizontal: YemeiSpacing.compact,
        vertical: YemeiSpacing.roomy,
      ),
      decoration: BoxDecoration(
        color: YemeiColors.accentSoft,
        borderRadius: YemeiRadius.card,
      ),
      child: Row(
        children: [
          const Icon(
            Icons.check_circle_outline_rounded,
            color: YemeiColors.text,
            size: 18,
          ),
          const SizedBox(width: YemeiSpacing.xs),
          Expanded(
            child: Text(
              message,
              style: const TextStyle(
                color: YemeiColors.text,
                fontSize: YemeiTypography.captionSize,
              ),
            ),
          ),
          GestureDetector(
            onTap: onDismiss,
            child: const Padding(
              padding: EdgeInsets.all(YemeiSpacing.tight),
              child: Icon(
                Icons.close_rounded,
                size: 16,
                color: YemeiColors.muted,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

// ══════════════════════════ 表单视图 ══════════════════════════

/// 表单视图。
///
/// ⚠️ 做成 **StatefulWidget** 是为了自己持有两个 `TextEditingController`：
/// 在 `build` 里现造 controller 会让每次重建都换一个 controller（光标/输入法抖动），
/// 而外部改动（提交成功后清空）通过 `didUpdateWidget` 回灌。
class _FeedbackForm extends StatefulWidget {
  const _FeedbackForm({
    required this.content,
    required this.contact,
    required this.contentLength,
    required this.contactLength,
    required this.canSubmit,
    required this.submitting,
    required this.cooldownSeconds,
    required this.hasContent,
    required this.submitError,
    required this.imageNote,
    required this.imageCount,
    required this.onContentChanged,
    required this.onContactChanged,
    required this.onAddImage,
    required this.onSubmit,
  });

  final String content;
  final String contact;
  final int contentLength;
  final int contactLength;
  final bool canSubmit;
  final bool submitting;
  final int cooldownSeconds;
  final bool hasContent;
  final String submitError;
  final String imageNote;
  final int imageCount;
  final ValueChanged<String> onContentChanged;
  final ValueChanged<String> onContactChanged;
  final VoidCallback onAddImage;
  final VoidCallback onSubmit;

  @override
  State<_FeedbackForm> createState() => _FeedbackFormState();
}

class _FeedbackFormState extends State<_FeedbackForm> {
  late final TextEditingController _content = TextEditingController(
    text: widget.content,
  );
  late final TextEditingController _contact = TextEditingController(
    text: widget.contact,
  );

  @override
  void didUpdateWidget(covariant _FeedbackForm oldWidget) {
    super.didUpdateWidget(oldWidget);
    _syncText(_content, widget.content);
    _syncText(_contact, widget.contact);
  }

  /// 只在**外部值真的与输入框不同**时回灌（避免每次重建都重置光标）。
  void _syncText(TextEditingController controller, String value) {
    if (controller.text == value) return;
    controller.value = TextEditingValue(
      text: value,
      selection: TextSelection.collapsed(offset: value.length),
    );
  }

  @override
  void dispose() {
    _content.dispose();
    _contact.dispose();
    super.dispose();
  }

  String get _submitNote {
    if (widget.submitting) return '正在提交，请稍候…';
    if (widget.cooldownSeconds > 0) {
      return '提交过于频繁，请 ${widget.cooldownSeconds} 秒后再试';
    }
    if (!widget.hasContent) return '填写反馈内容后即可提交。';
    return '';
  }

  @override
  Widget build(BuildContext context) {
    return ListView(
      padding: const EdgeInsets.fromLTRB(
        YemeiSpacing.pageGutter,
        YemeiSpacing.roomy,
        YemeiSpacing.pageGutter,
        YemeiSpacing.xl,
      ),
      children: [
        // ① 反馈内容
        _Field(
          label: '反馈内容',
          count: '${widget.contentLength} / ${FeedbackLogicLimits.maxContent}',
          hint:
              '不超过 ${FeedbackLogicLimits.maxContent} 字。提交后会出现在「我的反馈」里，回复不做推送。',
          child: TextField(
            key: const Key('feedback-content-input'),
            controller: _content,
            onChanged: widget.onContentChanged,
            maxLines: 5,
            minLines: 5,
            style: const TextStyle(
              color: YemeiColors.text,
              fontSize: YemeiTypography.captionSize + 1,
              height: 1.6,
            ),
            cursorColor: YemeiColors.accentHover,
            decoration: _inputDecoration(
              hint: '说说遇到的问题、发生在哪一集，越具体越好',
            ),
          ),
        ),
        const SizedBox(height: YemeiSpacing.lg),

        // ② 图片（选填，本期不做上传）
        _Field(
          label: '图片（选填）',
          count: '${widget.imageCount} / ${FeedbackLogicLimits.maxImages}',
          hint:
              '最多 ${FeedbackLogicLimits.maxImages} 张，单张不超过 5MB，仅支持 jpg / png / webp。',
          note: widget.imageNote,
          child: Row(
            children: [
              _AddImageButton(onTap: widget.onAddImage),
            ],
          ),
        ),
        const SizedBox(height: YemeiSpacing.lg),

        // ③ 联系方式（选填）
        _Field(
          label: '联系方式（选填）',
          count: '${widget.contactLength} / ${FeedbackLogicLimits.maxContact}',
          child: TextField(
            key: const Key('feedback-contact-input'),
            controller: _contact,
            onChanged: widget.onContactChanged,
            style: const TextStyle(
              color: YemeiColors.text,
              fontSize: YemeiTypography.captionSize + 1,
            ),
            cursorColor: YemeiColors.accentHover,
            decoration: _inputDecoration(hint: '手机号 / 邮箱 / 微信号，便于我们回访'),
          ),
        ),
        const SizedBox(height: YemeiSpacing.lg),

        // ④ 提交
        SizedBox(
          height: 44,
          child: ElevatedButton(
            key: const Key('feedback-submit'),
            onPressed: widget.canSubmit ? widget.onSubmit : null,
            style: ElevatedButton.styleFrom(
              backgroundColor: YemeiColors.accent,
              disabledBackgroundColor: YemeiColors.accent.withValues(
                alpha: 0.42,
              ),
              foregroundColor: YemeiColors.text,
              disabledForegroundColor: YemeiColors.muted,
              elevation: 0,
              shape: RoundedRectangleBorder(borderRadius: YemeiRadius.card),
            ),
            child: Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                if (widget.submitting) ...[
                  const _StaticSpinner(size: 16),
                  const SizedBox(width: YemeiSpacing.xs),
                ],
                Text(widget.submitting ? '提交中' : '提交反馈'),
              ],
            ),
          ),
        ),
        if (_submitNote.isNotEmpty) ...[
          const SizedBox(height: YemeiSpacing.xs),
          Text(
            _submitNote,
            key: const Key('feedback-submit-note'),
            style: const TextStyle(
              color: YemeiColors.muted,
              fontSize: 12,
              height: 1.5,
            ),
          ),
        ],
        if (widget.submitError.isNotEmpty) ...[
          const SizedBox(height: YemeiSpacing.xs),
          Text(
            widget.submitError,
            key: const Key('feedback-submit-error'),
            style: const TextStyle(
              color: YemeiColors.text,
              fontSize: YemeiTypography.captionSize,
              height: 1.5,
            ),
          ),
        ],
      ],
    );
  }
}

/// 一个表单字段：label + 计数 + 内容 + hint / 错误行。
class _Field extends StatelessWidget {
  const _Field({
    required this.label,
    required this.count,
    required this.child,
    this.hint,
    this.note,
  });

  final String label;
  final String count;
  final Widget child;
  final String? hint;
  final String? note;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            Text(
              label,
              style: const TextStyle(
                color: YemeiColors.muted,
                fontSize: YemeiTypography.captionSize,
              ),
            ),
            const Spacer(),
            Text(
              count,
              style: YemeiTypography.monoOf(
                fontSize: 12,
                color: YemeiColors.muted,
              ),
            ),
          ],
        ),
        const SizedBox(height: YemeiSpacing.snug),
        child,
        if (hint != null) ...[
          const SizedBox(height: YemeiSpacing.snug),
          Text(
            hint!,
            style: const TextStyle(
              color: YemeiColors.muted,
              fontSize: 12,
              height: 1.5,
            ),
          ),
        ],
        if (note != null && note!.isNotEmpty) ...[
          const SizedBox(height: YemeiSpacing.snug),
          Text(
            note!,
            key: const Key('feedback-image-note'),
            style: const TextStyle(
              color: YemeiColors.text,
              fontSize: 12,
              height: 1.5,
            ),
          ),
        ],
      ],
    );
  }
}

InputDecoration _inputDecoration({required String hint}) {
  return InputDecoration(
    hintText: hint,
    hintStyle: TextStyle(
      color: YemeiColors.muted.withValues(alpha: 0.78),
      fontSize: YemeiTypography.captionSize,
    ),
    filled: true,
    fillColor: YemeiColors.surface,
    contentPadding: const EdgeInsets.all(YemeiSpacing.compact),
    enabledBorder: OutlineInputBorder(
      borderRadius: YemeiRadius.card,
      borderSide: const BorderSide(color: YemeiColors.line),
    ),
    focusedBorder: OutlineInputBorder(
      borderRadius: YemeiRadius.card,
      borderSide: const BorderSide(color: YemeiColors.silver),
    ),
  );
}

/// 「添加图片」槽位（稿子 `.fb-add`）。
class _AddImageButton extends StatelessWidget {
  const _AddImageButton({required this.onTap});

  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      key: const Key('feedback-add-image'),
      onTap: onTap,
      behavior: HitTestBehavior.opaque,
      child: Container(
        width: 96,
        height: 96,
        decoration: BoxDecoration(
          border: Border.all(color: YemeiColors.line),
          borderRadius: YemeiRadius.card,
        ),
        child: const Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Icon(Icons.add_rounded, color: YemeiColors.silver, size: 22),
            SizedBox(height: YemeiSpacing.tight),
            Text(
              '添加图片',
              style: TextStyle(
                color: YemeiColors.silver,
                fontSize: 12,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

// ══════════════════════════ 我的反馈 ══════════════════════════

/// 我的反馈列表。
///
/// ⚠️ 全部入参都是**纯值**（不在这里读 Rx）——子 widget 的 `build` 不在 `Obx` 的
/// 订阅闭包内，直接读 `state.xxx` 不会建立订阅（表现：数据到了界面不刷新）。
class _HistoryPane extends StatelessWidget {
  const _HistoryPane({
    required this.records,
    required this.loading,
    required this.loaded,
    required this.error,
    required this.hasMore,
    required this.loadingMore,
    required this.onRefresh,
    required this.onRetry,
    required this.onWrite,
    required this.onLoadMore,
  });

  final List<FeedbackItem> records;
  final bool loading;
  final bool loaded;
  final String error;
  final bool hasMore;
  final bool loadingMore;
  final Future<void> Function() onRefresh;
  final Future<void> Function() onRetry;
  final VoidCallback onWrite;
  final Future<void> Function() onLoadMore;

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(
            YemeiSpacing.pageGutter,
            YemeiSpacing.roomy,
            YemeiSpacing.pageGutter,
            YemeiSpacing.xs,
          ),
          child: Row(
            children: [
              const Text(
                '我的反馈',
                style: TextStyle(
                  color: YemeiColors.text,
                  fontSize: 17,
                  fontWeight: FontWeight.w600,
                ),
              ),
              const Spacer(),
              TextButton(
                key: const Key('feedback-history-refresh'),
                onPressed: loading ? null : () => onRefresh(),
                style: TextButton.styleFrom(
                  foregroundColor: YemeiColors.silver,
                ),
                child: const Text('刷新'),
              ),
            ],
          ),
        ),
        Expanded(
          child: Builder(
            builder: (context) {
              if (loading && records.isEmpty) return const _HistorySkeleton();

              if (records.isEmpty && error.isNotEmpty) {
                return _HistoryError(
                  message: error,
                  onRetry: () => onRetry(),
                );
              }
              if (records.isEmpty) {
                // ⚠️ 「空」只在**真的加载成功过**之后才成立，否则会与「还没加载」混淆
                if (!loaded) return const _HistorySkeleton();
                return _HistoryEmpty(onWrite: onWrite);
              }

              return RefreshIndicator(
                onRefresh: onRefresh,
                color: YemeiColors.accentHover,
                backgroundColor: YemeiColors.raised,
                child: ListView.separated(
                  key: const Key('feedback-history-list'),
                  physics: const AlwaysScrollableScrollPhysics(),
                  padding: const EdgeInsets.fromLTRB(
                    YemeiSpacing.pageGutter,
                    YemeiSpacing.xs,
                    YemeiSpacing.pageGutter,
                    YemeiSpacing.xl,
                  ),
                  itemCount: records.length + 1,
                  separatorBuilder: (_, _) =>
                      const SizedBox(height: YemeiSpacing.compact),
                  itemBuilder: (context, i) {
                    if (i == records.length) {
                      if (hasMore) {
                        return _LoadMore(
                          loading: loadingMore,
                          onTap: () => onLoadMore(),
                        );
                      }
                      return const SizedBox.shrink();
                    }
                    return _RecordCard(item: records[i]);
                  },
                ),
              );
            },
          ),
        ),
      ],
    );
  }
}

/// 单条反馈记录（稿子 `.fb-rec`）。
class _RecordCard extends StatelessWidget {
  const _RecordCard({required this.item});

  final FeedbackItem item;

  @override
  Widget build(BuildContext context) {
    final statusLabel = feedbackStatusLabel(item.status);
    final createdAt = item.createdAtLocal;
    final reply = item.reply;

    return Container(
      key: Key('feedback-record-${item.id}'),
      padding: const EdgeInsets.all(YemeiSpacing.compact),
      decoration: BoxDecoration(
        color: YemeiColors.surface,
        border: Border.all(color: YemeiColors.line),
        borderRadius: YemeiRadius.card,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              if (createdAt != null)
                Text(
                  _formatTime(createdAt),
                  style: YemeiTypography.monoOf(
                    fontSize: 12,
                    color: YemeiColors.muted,
                  ),
                ),
              const Spacer(),
              // 服务端没给 status 时**不渲染胶囊**（不编造「待处理」）
              if (statusLabel != null) _StatusPill(item: item),
            ],
          ),
          const SizedBox(height: YemeiSpacing.xs),
          Text(
            item.content,
            style: const TextStyle(
              color: YemeiColors.text,
              fontSize: 14,
              height: 1.65,
            ),
          ),
          if (item.images.isNotEmpty) ...[
            const SizedBox(height: YemeiSpacing.xs),
            _Thumbs(urls: item.images),
          ],
          // ⚠️ 回复区**只在真有回复时**渲染 —— 本期 `reply` 恒为 null，
          //    不留空的「官方回复」占位（规格 `history_list`：回复内容仅在 REPLIED 时）
          if (reply != null && reply.isNotEmpty) ...[
            const SizedBox(height: YemeiSpacing.compact),
            Container(
              padding: const EdgeInsets.symmetric(
                horizontal: YemeiSpacing.compact,
                vertical: YemeiSpacing.roomy,
              ),
              decoration: BoxDecoration(
                color: YemeiColors.raised,
                borderRadius: YemeiRadius.all(YemeiRadius.thumbnail),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    '官方回复',
                    style: TextStyle(
                      color: YemeiColors.muted,
                      fontSize: 12,
                    ),
                  ),
                  const SizedBox(height: YemeiSpacing.tight),
                  Text(
                    reply,
                    style: const TextStyle(
                      color: YemeiColors.text,
                      fontSize: YemeiTypography.captionSize,
                      height: 1.6,
                    ),
                  ),
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _StatusPill extends StatelessWidget {
  const _StatusPill({required this.item});

  final FeedbackItem item;

  @override
  Widget build(BuildContext context) {
    final label = feedbackStatusLabel(item.status) ?? '';
    late final Color background;
    late final Color foreground;
    Border? border;
    switch (item.status) {
      case FeedbackStatus.replied:
        background = YemeiColors.accentSoft;
        foreground = YemeiColors.text;
      case FeedbackStatus.closed:
        background = Colors.transparent;
        foreground = YemeiColors.muted;
        border = Border.all(color: YemeiColors.line);
      case FeedbackStatus.pending:
      case null:
        background = YemeiColors.quiet;
        foreground = YemeiColors.silver;
    }
    return Container(
      padding: const EdgeInsets.symmetric(
        horizontal: YemeiSpacing.xs,
        vertical: YemeiSpacing.hair,
      ),
      decoration: BoxDecoration(
        color: background,
        border: border,
        borderRadius: YemeiRadius.all(YemeiRadius.badge),
      ),
      child: Text(
        label,
        style: TextStyle(
          color: foreground,
          fontSize: YemeiTypography.labelSize,
          height: 1.5,
        ),
      ),
    );
  }
}

/// 记录里的配图缩略图。
///
/// ⚠️ `images` 是**完整 URL 原样透传、未签名**（`feedback_models.dart` 明确）
/// —— 这里**不做任何拼接**；取不到就留个静默占位，不弹错。
class _Thumbs extends StatelessWidget {
  const _Thumbs({required this.urls});

  final List<String> urls;

  @override
  Widget build(BuildContext context) {
    return Wrap(
      spacing: YemeiSpacing.snug,
      runSpacing: YemeiSpacing.snug,
      children: [
        for (final url in urls)
          ClipRRect(
            borderRadius: YemeiRadius.all(YemeiRadius.control),
            child: Container(
              width: 36,
              height: 36,
              color: YemeiColors.quiet,
              child: Image.network(
                url,
                fit: BoxFit.cover,
                errorBuilder: (_, _, _) => const SizedBox.shrink(),
              ),
            ),
          ),
      ],
    );
  }
}

/// 骨架（**静态**，无 shimmer —— 见 `FeedbackView` 类注释第 3 条）。
class _HistorySkeleton extends StatelessWidget {
  const _HistorySkeleton();

  @override
  Widget build(BuildContext context) {
    return ListView(
      key: const Key('feedback-history-skeleton'),
      padding: const EdgeInsets.fromLTRB(
        YemeiSpacing.pageGutter,
        YemeiSpacing.xs,
        YemeiSpacing.pageGutter,
        YemeiSpacing.xl,
      ),
      children: const [
        _SkeletonRow(widthFactor: 0.82),
        SizedBox(height: YemeiSpacing.compact),
        _SkeletonRow(widthFactor: 0.54),
      ],
    );
  }
}

class _SkeletonRow extends StatelessWidget {
  const _SkeletonRow({required this.widthFactor});

  final double widthFactor;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(YemeiSpacing.compact),
      decoration: BoxDecoration(
        color: YemeiColors.surface,
        borderRadius: YemeiRadius.card,
      ),
      child: Row(
        children: [
          Container(
            width: 48,
            height: 48,
            decoration: BoxDecoration(
              color: YemeiColors.quiet,
              borderRadius: YemeiRadius.all(YemeiRadius.thumbnail),
            ),
          ),
          const SizedBox(width: YemeiSpacing.compact),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                FractionallySizedBox(
                  widthFactor: widthFactor,
                  child: Container(
                    height: 12,
                    decoration: BoxDecoration(
                      color: YemeiColors.quiet,
                      borderRadius: YemeiRadius.all(YemeiRadius.badge),
                    ),
                  ),
                ),
                const SizedBox(height: YemeiSpacing.xs),
                FractionallySizedBox(
                  widthFactor: 0.38,
                  child: Container(
                    height: 12,
                    decoration: BoxDecoration(
                      color: YemeiColors.quiet,
                      borderRadius: YemeiRadius.all(YemeiRadius.badge),
                    ),
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _HistoryEmpty extends StatelessWidget {
  const _HistoryEmpty({required this.onWrite});

  final VoidCallback onWrite;

  @override
  Widget build(BuildContext context) {
    return _StateBlock(
      key: const Key('feedback-history-empty'),
      icon: Icons.chat_bubble_outline_rounded,
      title: '还没有提交过反馈',
      message: '遇到问题或者想提建议时提交一条，处理状态与回复都会出现在这里。',
      action: OutlinedButton(
        onPressed: onWrite,
        style: _stateButtonStyle(),
        child: const Text('写一条反馈'),
      ),
    );
  }
}

class _HistoryError extends StatelessWidget {
  const _HistoryError({required this.message, required this.onRetry});

  final String message;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return _StateBlock(
      key: const Key('feedback-history-error'),
      icon: Icons.error_outline_rounded,
      title: '反馈记录加载失败',
      message: message,
      action: OutlinedButton(
        onPressed: onRetry,
        style: _stateButtonStyle(),
        child: const Text('重试'),
      ),
    );
  }
}

class _NeedLoginState extends StatelessWidget {
  const _NeedLoginState({required this.onLogin});

  final VoidCallback onLogin;

  @override
  Widget build(BuildContext context) {
    return _StateBlock(
      key: const Key('feedback-need-login'),
      icon: Icons.lock_outline_rounded,
      title: '登录后才能提交与查看反馈',
      message: '反馈记录与你的账号绑定；登录后回到本页即可继续。',
      action: OutlinedButton(
        onPressed: onLogin,
        style: _stateButtonStyle(),
        child: const Text('去登录'),
      ),
    );
  }
}

class _StateBlock extends StatelessWidget {
  const _StateBlock({
    super.key,
    required this.icon,
    required this.title,
    required this.message,
    this.action,
  });

  final IconData icon;
  final String title;
  final String message;
  final Widget? action;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: YemeiSpacing.xl),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, color: YemeiColors.muted, size: YemeiSpacing.xl),
            const SizedBox(height: YemeiSpacing.compact),
            Text(
              title,
              style: const TextStyle(
                color: YemeiColors.text,
                fontSize: 17,
                fontWeight: FontWeight.w600,
              ),
            ),
            const SizedBox(height: YemeiSpacing.compact),
            Text(
              message,
              textAlign: TextAlign.center,
              style: const TextStyle(
                color: YemeiColors.muted,
                fontSize: YemeiTypography.captionSize,
                height: 1.65,
              ),
            ),
            if (action != null) ...[
              const SizedBox(height: YemeiSpacing.md),
              action!,
            ],
          ],
        ),
      ),
    );
  }
}

ButtonStyle _stateButtonStyle() {
  return OutlinedButton.styleFrom(
    foregroundColor: YemeiColors.text,
    side: const BorderSide(color: YemeiColors.line),
    minimumSize: const Size(0, 44),
    padding: const EdgeInsets.symmetric(horizontal: YemeiSpacing.lg),
    shape: RoundedRectangleBorder(borderRadius: YemeiRadius.card),
  );
}

class _LoadMore extends StatelessWidget {
  const _LoadMore({required this.loading, required this.onTap});

  final bool loading;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: TextButton(
        key: const Key('feedback-history-load-more'),
        onPressed: loading ? null : onTap,
        style: TextButton.styleFrom(foregroundColor: YemeiColors.silver),
        child: Text(loading ? '加载中…' : '加载更多'),
      ),
    );
  }
}

/// **静态**转圈（替代稿子的 `animation:spin infinite`，见 `FeedbackView` 类注释第 3 条）。
class _StaticSpinner extends StatelessWidget {
  const _StaticSpinner({this.size = 18});

  final double size;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        border: Border.all(color: YemeiColors.muted, width: 2),
      ),
    );
  }
}

/// `2026-10-04 21:38`（本地时区）。不引 intl —— 只有这一处格式化需求。
String _formatTime(DateTime local) {
  String two(int v) => v.toString().padLeft(2, '0');
  return '${local.year}-${two(local.month)}-${two(local.day)} '
      '${two(local.hour)}:${two(local.minute)}';
}
