import 'package:flutter/material.dart';
import 'package:get/get.dart';

import '../../core/network/interaction_api.dart';
import '../../core/network/models/interaction_models.dart';
import '../../core/theme/yemei_colors.dart';
import '../../core/theme/yemei_radius.dart';
import '../../core/theme/yemei_spacing.dart';
import '../../core/theme/yemei_typography.dart';
import '../play/play_format.dart';
import 'comment_sheet_logic.dart';
import 'comment_sheet_state.dart';
import 'report_dialog_view.dart';

/// 评论面板（`specs/interaction_comment_sheet.yaml`，稿 `design/od/interaction_comment_sheet.html`）。
///
/// 它是**播放页内的浮层**（不是路由）：用 [showCommentSheet] 从播放页唤起。
///
/// 结构：拖柄 → 头部（「评论」+ 共 N 条 + 「第 N 集」chip）→ 列表 →
/// 底部输入区（写评论 · 当前集 + 字数 + 发送）。
///
/// ⚠️ 视图**只读 state、只调 logic**，不发请求。
///
/// ⚠️ **举报弹窗的入口有两处**：本页评论行（`COMMENT`，**只有他人评论**，自己的评论不给
/// 举报按钮）与剧详情右上角（`DRAMA`）；`EPISODE` 目标类型仍合法但**已无客户端入口**
/// （产品口径 2026-10）。
class CommentSheetView extends StatefulWidget {
  const CommentSheetView({
    super.key,
    required this.episodeId,
    this.episodeNo,
    this.commentCount,
    this.logic,
    this.onCommentPosted,
  });

  final int episodeId;

  /// 当前集号（头部「第 N 集」；上游没给就不显示）。
  final int? episodeNo;

  /// 上游已知的评论数（**只在给过值时才展示/递增**，不凭空编）。
  final int? commentCount;

  /// 发评论成功时回调一次 —— 让**面板外**（调用方页面上）的评论数也能跟上。
  /// 只在自建 logic 时透传；注入了 `logic` 的话由注入方自己接。
  final VoidCallback? onCommentPosted;

  /// 测试注入用；为空时自建（`docs/05` 的分层：logic 自己装配 api）。
  final CommentSheetLogic? logic;

  @override
  State<CommentSheetView> createState() => _CommentSheetViewState();
}

class _CommentSheetViewState extends State<CommentSheetView> {
  late final CommentSheetLogic _logic;
  late final bool _ownsLogic;
  final _input = TextEditingController();
  final _focus = FocusNode();
  final _scroll = ScrollController();

  @override
  void initState() {
    super.initState();
    final injected = widget.logic;
    if (injected != null) {
      _logic = injected;
      _ownsLogic = false;
    } else if (Get.isRegistered<CommentSheetLogic>()) {
      _logic = Get.find<CommentSheetLogic>();
      _ownsLogic = false;
    } else {
      _logic = Get.put(
        CommentSheetLogic(
          api: Get.isRegistered<InteractionApi>() ? Get.find<InteractionApi>() : null,
          episodeId: widget.episodeId,
          episodeNo: widget.episodeNo,
          initialCommentCount: widget.commentCount,
          onCommentPosted: widget.onCommentPosted,
        ),
      );
      _ownsLogic = true;
    }
    _scroll.addListener(_onScroll);
    _input.text = _logic.draft.value;
  }

  @override
  void dispose() {
    _scroll.removeListener(_onScroll);
    _scroll.dispose();
    _input.dispose();
    _focus.dispose();
    if (_ownsLogic) Get.delete<CommentSheetLogic>();
    super.dispose();
  }

  void _onScroll() {
    if (!_scroll.hasClients) return;
    final remaining = _scroll.position.maxScrollExtent - _scroll.position.pixels;
    if (remaining < 200) _logic.loadMore();
  }

  @override
  Widget build(BuildContext context) {
    final inset = MediaQuery.of(context).viewInsets.bottom;
    final height = MediaQuery.of(context).size.height * 0.72;
    return Padding(
      padding: EdgeInsets.only(bottom: inset),
      child: Container(
        key: const Key('comment-sheet'),
        height: height,
        decoration: const BoxDecoration(
          color: YemeiColors.surface,
          borderRadius: YemeiRadius.sheet,
        ),
        child: Column(
          children: [
            const SizedBox(height: YemeiSpacing.compact),
            Container(
              width: 36,
              height: 4,
              decoration: BoxDecoration(
                color: YemeiColors.line,
                borderRadius: BorderRadius.circular(YemeiRadius.badge),
              ),
            ),
            const SizedBox(height: YemeiSpacing.md),
            // ⚠️ 不要把「整块子 widget」包进外层 Obx：observable 的读取发生在其
            //    **自己的 build** 里，GetX 追踪不到 → 会抛
            //    `[Get] the improper use of a GetX has been detected.`
            //    正确做法是让子 widget **内部**自持 Obx。
            _Header(logic: _logic),
            const Divider(height: 1, thickness: 1, color: YemeiColors.line),
            Expanded(child: Obx(() => _body(_logic.state, _logic))),
            _Composer(logic: _logic, input: _input, focus: _focus),
          ],
        ),
      ),
    );
  }

  Widget _body(CommentSheetState state, CommentSheetLogic logic) {
    if (state.loading.value) {
      return const Center(
        key: Key('comment-skeleton'),
        child: SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2)),
      );
    }
    if (state.closed.value) {
      return _Notice(
        key: const Key('comment-closed'),
        title: '评论功能暂时关闭',
        message: '后台已关闭这一集的评论，已发布的评论仍可查看。',
      );
    }
    if (state.guest.value) {
      return _Notice(
        key: const Key('comment-guest'),
        title: '登录后才能评论',
        message: '登录后可以查看并参与这一集的讨论。',
        actionLabel: '去登录',
        onAction: () => logic.goLogin('/'),
      );
    }
    if (state.invisible.value) {
      return _Notice(
        key: const Key('comment-invisible'),
        title: '这一集暂不可评论',
        message: '内容已下架或尚未开放，稍后再来看看。',
      );
    }
    if (state.error.value != null) {
      return _Notice(
        key: const Key('comment-error'),
        title: '评论没能加载出来',
        message: state.error.value!,
        actionLabel: '重试',
        onAction: logic.loadFirst,
      );
    }
    if (state.showEmpty) {
      return _Notice(
        key: const Key('comment-empty'),
        title: '还没有评论',
        message: '这一集还没有人说话，来说两句吧。',
        actionLabel: '写第一条评论',
        onAction: () => _focus.requestFocus(),
      );
    }
    return ListView.separated(
      key: const Key('comment-list'),
      controller: _scroll,
      padding: const EdgeInsets.symmetric(horizontal: YemeiSpacing.pageGutter),
      itemCount: state.items.length + 1,
      separatorBuilder: (_, _) =>
          const Divider(height: 1, thickness: 1, color: YemeiColors.line),
      itemBuilder: (context, index) {
        if (index >= state.items.length) return _footer(state, logic);
        final item = state.items[index];
        return _CommentRow(
          key: ValueKey('comment-item-${item.id}'),
          item: item,
          mine: logic.isMine(item),
          liking: state.likingIds.contains(item.id),
          deleting: state.deletingIds.contains(item.id),
          onLike: () => logic.toggleLike(item),
          onDelete: () => _confirmDelete(logic, item),
          onReport: () => showReportDialog(
            targetType: ReportTargetType.comment,
            targetId: item.id,
            targetSummary: '举报这条评论',
          ),
        );
      },
    );
  }

  Widget _footer(CommentSheetState state, CommentSheetLogic logic) {
    if (state.loadMoreError.value != null) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: YemeiSpacing.md),
        child: Center(
          child: TextButton(
            key: const Key('comment-load-more-retry'),
            onPressed: logic.loadMore,
            child: Text('加载失败，点击重试', style: _types(context).bodySmall),
          ),
        ),
      );
    }
    if (state.loadingMore.value) {
      return const Padding(
        padding: EdgeInsets.symmetric(vertical: YemeiSpacing.md),
        child: Center(
          child: SizedBox(
            width: 18,
            height: 18,
            child: CircularProgressIndicator(strokeWidth: 2),
          ),
        ),
      );
    }
    if (state.showNoMore) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: YemeiSpacing.md),
        child: Center(
          child: Text(
            '没有更多评论',
            key: const Key('comment-no-more'),
            style: _types(context).bodySmall,
          ),
        ),
      );
    }
    return const SizedBox(height: YemeiSpacing.md);
  }

  Future<void> _confirmDelete(CommentSheetLogic logic, CommentItem item) async {
    final confirmed = await Get.dialog<bool>(
      AlertDialog(
        key: const Key('comment-delete-confirm'),
        backgroundColor: YemeiColors.raised,
        title: Text('删除这条评论？', style: _types(context).bodyMedium),
        content: Text(
          '删除后从这一集的评论里移除，操作不可撤销。',
          style: _types(context).bodySmall,
        ),
        actions: [
          TextButton(onPressed: () => Get.back<bool>(result: false), child: const Text('取消')),
          TextButton(
            key: const Key('comment-delete-confirm-ok'),
            onPressed: () => Get.back<bool>(result: true),
            child: Text('删除', style: TextStyle(color: YemeiColors.danger)),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    final outcome = await logic.deleteComment(item);
    switch (outcome) {
      case CommentDeleteOutcome.deleted:
        Get.snackbar('已删除', '这条评论已从列表移除');
      case CommentDeleteOutcome.notMine:
        Get.snackbar('无法删除', '只能删除自己发布的评论');
      case CommentDeleteOutcome.needLogin:
        await logic.goLogin('/');
      case CommentDeleteOutcome.failed:
        break;
    }
  }
}

class _Header extends StatelessWidget {
  const _Header({required this.logic});

  final CommentSheetLogic logic;

  @override
  Widget build(BuildContext context) {
    // 自持 Obx：读了才重建（外层包 Obx 无效，见 CommentSheetView.build 的注释）
    return Obx(() {
      final count = logic.state.totalCount.value;
      return Padding(
      padding: const EdgeInsets.fromLTRB(
        YemeiSpacing.pageGutter,
        0,
        YemeiSpacing.md,
        YemeiSpacing.compact,
      ),
      child: Row(
        children: [
          Text('评论', style: _types(context).headlineSmall),
          if (count != null) ...[
            const SizedBox(width: YemeiSpacing.xs),
            Text(
              '$count 条',
              key: const Key('comment-count'),
              style: YemeiTypography.mono.copyWith(color: YemeiColors.muted),
            ),
          ],
          const Spacer(),
          if (logic.episodeNo != null)
            Container(
              key: const Key('comment-episode-chip'),
              padding: const EdgeInsets.symmetric(
                horizontal: YemeiSpacing.xs,
                vertical: YemeiSpacing.hair,
              ),
              decoration: BoxDecoration(
                color: YemeiColors.quiet,
                borderRadius: BorderRadius.circular(YemeiRadius.badge),
              ),
              child: Text(
                '第 ${logic.episodeNo} 集',
                style: _types(context).labelSmall!.copyWith(color: YemeiColors.silver),
              ),
            ),
          IconButton(
            key: const Key('comment-close'),
            onPressed: () => Get.back<void>(),
            icon: const Icon(Icons.close, size: 18),
            color: YemeiColors.muted,
            tooltip: '关闭',
          ),
        ],
      ),
      );
    });
  }
}

class _CommentRow extends StatelessWidget {
  const _CommentRow({
    super.key,
    required this.item,
    required this.mine,
    required this.liking,
    required this.deleting,
    required this.onLike,
    required this.onDelete,
    required this.onReport,
  });

  final CommentItem item;
  final bool mine;
  final bool liking;
  final bool deleting;
  final VoidCallback onLike;
  final VoidCallback onDelete;
  final VoidCallback onReport;

  @override
  Widget build(BuildContext context) {
    final name = item.nickname ?? '用户';
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: YemeiSpacing.cozy),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          // 预设头像：--quiet 圆底 + 衬线首字（不做真人照片、不做上传）
          Container(
            width: 40,
            height: 40,
            decoration: BoxDecoration(
              color: YemeiColors.quiet,
              shape: BoxShape.circle,
              border: Border.all(color: YemeiColors.line),
            ),
            alignment: Alignment.center,
            child: Text(
              name.isEmpty ? '评' : name.characters.first,
              style: _types(context).headlineSmall!.copyWith(color: YemeiColors.silver),
            ),
          ),
          const SizedBox(width: YemeiSpacing.compact),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Flexible(
                      child: Text(
                        name,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: _types(context).bodySmall!.copyWith(color: YemeiColors.text),
                      ),
                    ),
                    if (mine) ...[
                      const SizedBox(width: YemeiSpacing.xs),
                      Container(
                        key: const Key('comment-mine-badge'),
                        padding: const EdgeInsets.symmetric(
                          horizontal: YemeiSpacing.snug,
                          vertical: 1,
                        ),
                        decoration: BoxDecoration(
                          color: YemeiColors.accentSoft,
                          borderRadius: BorderRadius.circular(YemeiRadius.badge),
                        ),
                        child: Text(
                          '我',
                          style: _types(context).labelSmall!.copyWith(color: YemeiColors.text),
                        ),
                      ),
                    ],
                  ],
                ),
                const SizedBox(height: YemeiSpacing.tight),
                Text(item.content, style: _types(context).bodyMedium),
                const SizedBox(height: YemeiSpacing.snug),
                Row(
                  children: [
                    Text(
                      formatRelativeTime(item.createdAt),
                      style: _types(context).bodySmall!.copyWith(color: YemeiColors.muted),
                    ),
                    const Spacer(),
                    // 举报：别人的评论才给（自己的评论举报没意义，服务端也会 20904）
                    if (!mine)
                      TextButton(
                        key: Key('comment-report-${item.id}'),
                        onPressed: onReport,
                        style: TextButton.styleFrom(
                          foregroundColor: YemeiColors.muted,
                          minimumSize: const Size(0, 28),
                          padding: const EdgeInsets.symmetric(horizontal: YemeiSpacing.xs),
                        ),
                        child: Text('举报', style: _types(context).labelSmall),
                      ),
                    if (mine)
                      TextButton(
                        key: Key('comment-delete-${item.id}'),
                        onPressed: deleting ? null : onDelete,
                        style: TextButton.styleFrom(
                          foregroundColor: YemeiColors.muted,
                          minimumSize: const Size(0, 28),
                          padding: const EdgeInsets.symmetric(horizontal: YemeiSpacing.xs),
                        ),
                        child: Text('删除', style: _types(context).labelSmall),
                      ),
                    TextButton.icon(
                      key: Key('comment-like-${item.id}'),
                      onPressed: liking ? null : onLike,
                      icon: Icon(
                        item.isLiked ? Icons.favorite : Icons.favorite_border,
                        size: 16,
                        color: item.isLiked ? YemeiColors.accentHover : YemeiColors.muted,
                      ),
                      label: Text(
                        formatCount(item.likeCount),
                        style: YemeiTypography.mono.copyWith(
                          color: item.isLiked ? YemeiColors.accentHover : YemeiColors.muted,
                        ),
                      ),
                      style: TextButton.styleFrom(
                        minimumSize: const Size(0, 28),
                        padding: const EdgeInsets.symmetric(horizontal: YemeiSpacing.xs),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _Composer extends StatelessWidget {
  const _Composer({required this.logic, required this.input, required this.focus});

  final CommentSheetLogic logic;
  final TextEditingController input;
  final FocusNode focus;

  /// 输入上限：与服务端默认一致（真实上限由服务端 `min(配置, 列宽)` 决定，
  /// 超限会返回 `20906` 并在提示里带上准确字数）。
  static const int maxLength = 1000;

  @override
  Widget build(BuildContext context) {
    return Obx(() {
    final state = logic.state;
    if (state.closed.value || state.invisible.value) {
      return const SizedBox.shrink();
    }
    if (state.guest.value) {
      return Container(
        key: const Key('comment-composer-guest'),
        width: double.infinity,
        padding: const EdgeInsets.all(YemeiSpacing.md),
        decoration: const BoxDecoration(
          color: YemeiColors.surface,
          border: Border(top: BorderSide(color: YemeiColors.line)),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              '登录后才能发布评论，也可以先看看大家在说什么。',
              style: _types(context).bodySmall,
            ),
            const SizedBox(height: YemeiSpacing.xs),
            FilledButton(
              key: const Key('comment-composer-login'),
              onPressed: () => logic.goLogin('/'),
              style: FilledButton.styleFrom(backgroundColor: YemeiColors.accent),
              child: const Text('去登录'),
            ),
          ],
        ),
      );
    }
    return Container(
      padding: const EdgeInsets.fromLTRB(
        YemeiSpacing.pageGutter,
        YemeiSpacing.compact,
        YemeiSpacing.pageGutter,
        YemeiSpacing.md,
      ),
      decoration: const BoxDecoration(
        color: YemeiColors.surface,
        border: Border(top: BorderSide(color: YemeiColors.line)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('写评论 · 当前集', style: _types(context).labelSmall),
          const SizedBox(height: YemeiSpacing.xs),
          Row(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Expanded(
                child: TextField(
                  key: const Key('comment-input'),
                  controller: input,
                  focusNode: focus,
                  maxLines: 3,
                  minLines: 1,
                  maxLength: maxLength,
                  enabled: !state.posting.value,
                  style: _types(context).bodyMedium,
                  onChanged: (value) => logic.draft.value = value,
                  decoration: InputDecoration(
                    counterText: '',
                    hintText: '这一集大家都在说什么…',
                    hintStyle: _types(context).bodyMedium!.copyWith(color: YemeiColors.muted),
                    filled: true,
                    fillColor: YemeiColors.quiet,
                    contentPadding: const EdgeInsets.symmetric(
                      horizontal: YemeiSpacing.compact,
                      vertical: YemeiSpacing.roomy,
                    ),
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(YemeiRadius.control),
                      borderSide: BorderSide.none,
                    ),
                  ),
                ),
              ),
              const SizedBox(width: YemeiSpacing.xs),
              FilledButton(
                  key: const Key('comment-send'),
                  onPressed: state.posting.value ? null : _submit,
                  style: FilledButton.styleFrom(
                    backgroundColor: YemeiColors.accent,
                    disabledBackgroundColor: YemeiColors.quiet,
                    padding: const EdgeInsets.symmetric(
                      horizontal: YemeiSpacing.md,
                      vertical: YemeiSpacing.roomy,
                    ),
                  ),
                  child: Text(state.posting.value ? '发送中' : '发送'),
                ),
            ],
          ),
          state.composerError.value == null
              ? const SizedBox.shrink()
              : Padding(
                  padding: const EdgeInsets.only(top: YemeiSpacing.xs),
                  child: Text(
                    state.composerError.value!,
                    key: const Key('comment-composer-error'),
                    style: _types(context).bodySmall!.copyWith(color: YemeiColors.danger),
                  ),
                ),
        ],
      ),
    );
    });
  }

  Future<void> _submit() async {
    final outcome = await logic.send(input.text);
    switch (outcome) {
      case CommentSendOutcome.success:
        input.clear();
        Get.snackbar('已发布', '你的评论已发布');
      case CommentSendOutcome.empty:
        logic.state.composerError.value = '说点什么再发送吧';
      case CommentSendOutcome.blocked:
      case CommentSendOutcome.tooLong:
      case CommentSendOutcome.failed:
        break; // 文案已在 composerError 里，输入保留
      case CommentSendOutcome.closed:
      case CommentSendOutcome.invisible:
        break;
      case CommentSendOutcome.needLogin:
        await logic.goLogin('/');
      case CommentSendOutcome.busy:
        break;
    }
  }
}

class _Notice extends StatelessWidget {
  const _Notice({
    super.key,
    required this.title,
    required this.message,
    this.actionLabel,
    this.onAction,
  });

  final String title;
  final String message;
  final String? actionLabel;
  final VoidCallback? onAction;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: YemeiSpacing.xl),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(title, style: _types(context).headlineSmall),
            const SizedBox(height: YemeiSpacing.compact),
            Text(message, textAlign: TextAlign.center, style: _types(context).bodySmall),
            if (actionLabel != null) ...[
              const SizedBox(height: YemeiSpacing.lg),
              FilledButton(
                key: const Key('comment-notice-action'),
                onPressed: onAction,
                style: FilledButton.styleFrom(backgroundColor: YemeiColors.accent),
                child: Text(actionLabel!),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

/// 从播放页唤起评论面板。
///
/// 接入点：`showCommentSheet(episodeId:, episodeNo:, commentCount:, onCommentPosted:)`
/// —— 由 `lib/modules/play/play_player_logic.dart` 的 `tapComment()` 调用。
///
/// ⚠️ `onCommentPosted` 不是「关闭面板」也不是「面板内计数变了」，而是
/// **成功发出一条评论** —— 调用方据此重拉详情，好让**面板外**的评论数也跟上。
Future<void> showCommentSheet({
  required int episodeId,
  int? episodeNo,
  int? commentCount,
  CommentSheetLogic? logic,
  VoidCallback? onCommentPosted,
}) {
  return Get.bottomSheet<void>(
    CommentSheetView(
      episodeId: episodeId,
      episodeNo: episodeNo,
      commentCount: commentCount,
      logic: logic,
      onCommentPosted: onCommentPosted,
    ),
    isScrollControlled: true,
    backgroundColor: Colors.transparent,
  );
}

/// 文本样式统一从主题取（`YemeiTypography.textTheme()` 的两级映射：
/// `headlineSmall` 标题 / `bodyMedium` 正文 / `bodySmall` 次要 / `labelSmall` 标签）。
TextTheme _types(BuildContext context) => Theme.of(context).textTheme;
