import 'dart:async';

import 'package:flutter/material.dart';
import 'package:get/get.dart';

import '../../core/network/models/play_models.dart';
import '../../core/network/play_api.dart';
import '../../core/theme/yemei_colors.dart';
import '../../core/theme/yemei_radius.dart';
import '../../core/theme/yemei_spacing.dart';
import 'play_format.dart';
import 'play_history_logic.dart';
import 'play_history_state.dart';

/// 观看历史 —— 对应 `specs/play_watch_history.yaml`，视觉按
/// `design/od/play_watch_history.html`。
///
/// ## 结构
/// 顶栏（返回 / 标题 / 清空）→ 下拉刷新 → 错误提示条（已有内容时保留内容）
/// → 骨架 / 列表 + 底部加载更多 / 空态 / 未登录态 / 整块错误态 → 清空二次确认。
///
/// ## 契约硬线
/// - **每剧一条**，条目展示「看到第 N 集」+ 进度；
/// - 游标**不透明**（`nextCursor` 原样回传），`hasMore == false` 不再请求；
/// - 点击条目带 `startPositionMs = progressMs` 进播放页；
/// - 删除单条 / 清空都幂等，失败要恢复并提示；
/// - **未登录不请求历史接口**。
class PlayHistoryView extends StatefulWidget {
  const PlayHistoryView({super.key});

  @override
  State<PlayHistoryView> createState() => _PlayHistoryViewState();
}

class _PlayHistoryViewState extends State<PlayHistoryView> {
  late final PlayHistoryLogic _logic;
  final _scroll = ScrollController();

  @override
  void initState() {
    super.initState();
    if (Get.isRegistered<PlayHistoryLogic>()) {
      _logic = Get.find<PlayHistoryLogic>();
    } else {
      _logic = Get.put(
        PlayHistoryLogic(
          api: Get.isRegistered<PlayApi>() ? Get.find<PlayApi>() : null,
        ),
      );
    }
    _scroll.addListener(_onScroll);
  }

  @override
  void dispose() {
    _scroll.removeListener(_onScroll);
    _scroll.dispose();
    super.dispose();
  }

  void _onScroll() {
    if (!_scroll.hasClients) return;
    final remaining = _scroll.position.maxScrollExtent - _scroll.position.pixels;
    // 触底附近才请求下一页（logic 内部还有 hasMore/并发守卫）
    if (remaining < 240) unawaited(_logic.loadMore());
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: YemeiColors.ink,
      body: SafeArea(
        child: Obx(() {
          final state = _logic.state;
          return Column(
            children: [
              _buildAppBar(state),
              Expanded(child: _buildBody(state)),
            ],
          );
        }),
      ),
    );
  }

  Widget _buildAppBar(PlayHistoryState state) {
    // 空态 / 未登录态隐藏清空入口（规格 empty / guest）
    final showClear = !state.guest.value && !state.isEmpty;
    return Container(
      key: const Key('play-history-appbar'),
      padding: const EdgeInsets.symmetric(
        horizontal: YemeiSpacing.compact,
        vertical: YemeiSpacing.tight,
      ),
      child: Row(
        children: [
          IconButton(
            key: const Key('play-history-back'),
            onPressed: () => Get.back(),
            icon: const Icon(Icons.arrow_back_ios_new, size: 20),
            color: YemeiColors.silver,
          ),
          const Expanded(
            child: Text(
              '观看历史',
              style: TextStyle(
                fontSize: 20,
                letterSpacing: 1.6,
                color: YemeiColors.text,
              ),
            ),
          ),
          if (showClear)
            IconButton(
              key: const Key('play-history-clear'),
              onPressed: () => unawaited(_confirmClear()),
              icon: const Icon(Icons.delete_outline, size: 22),
              color: YemeiColors.silver,
            ),
        ],
      ),
    );
  }

  Widget _buildBody(PlayHistoryState state) {
    if (state.guest.value) return _buildGuest();
    if (state.loading.value && state.isEmpty) return _buildSkeleton();
    if (state.error.value != null && state.isEmpty) {
      return _buildErrorState(state.error.value!);
    }
    if (state.isEmpty) return _buildEmpty();
    return RefreshIndicator(
      key: const Key('play-history-refresh'),
      onRefresh: () => _logic.loadFirst(refreshing: true),
      color: YemeiColors.accent,
      backgroundColor: YemeiColors.raised,
      child: ListView(
        key: const Key('play-history-list'),
        controller: _scroll,
        padding: const EdgeInsets.symmetric(horizontal: YemeiSpacing.md),
        children: [
          // 刷新失败：**保留已加载内容**，顶部提示 + 重试
          if (state.error.value != null) _buildErrorStrip(state.error.value!),
          for (final item in state.items) _buildItem(item, state),
          _buildFooter(state),
        ],
      ),
    );
  }

  Widget _buildItem(PlayHistoryItem item, PlayHistoryState state) {
    final deleting = state.deletingDramaIds.contains(item.dramaId);
    return Padding(
      key: Key('play-history-item-${item.dramaId}'),
      padding: const EdgeInsets.symmetric(vertical: YemeiSpacing.compact),
      child: InkWell(
        onTap: deleting ? null : () => unawaited(_logic.openItem(item)),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            _buildCover(item),
            const SizedBox(width: YemeiSpacing.compact),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    item.dramaTitle,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      fontSize: 16,
                      color: YemeiColors.text,
                    ),
                  ),
                  const SizedBox(height: YemeiSpacing.snug),
                  Text(
                    '看到第 ${item.epNo} 集',
                    key: Key('play-history-ep-${item.dramaId}'),
                    style: const TextStyle(
                      color: YemeiColors.silver,
                      fontSize: 12.5,
                    ),
                  ),
                  const SizedBox(height: YemeiSpacing.unit),
                  _buildProgress(item),
                  const SizedBox(height: YemeiSpacing.snug),
                  Text(
                    formatRelativeTime(item.updatedAt),
                    style: const TextStyle(
                      color: YemeiColors.muted,
                      fontSize: 11,
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(width: YemeiSpacing.unit),
            deleting
                ? const Padding(
                    padding: EdgeInsets.all(YemeiSpacing.compact),
                    child: SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(
                        strokeWidth: 2,
                        color: YemeiColors.silver,
                      ),
                    ),
                  )
                : IconButton(
                    key: Key('play-history-delete-${item.dramaId}'),
                    onPressed: () => unawaited(_logic.deleteOne(item.dramaId)),
                    icon: const Icon(Icons.close, size: 18),
                    color: YemeiColors.muted,
                  ),
          ],
        ),
      ),
    );
  }

  Widget _buildCover(PlayHistoryItem item) {
    final cover = item.cover;
    return ClipRRect(
      borderRadius: BorderRadius.circular(YemeiRadius.thumbnail),
      child: SizedBox(
        width: 64,
        height: 86,
        child: cover == null || cover.isEmpty
            ? const ColoredBox(color: YemeiColors.raised)
            : Image.network(
                cover,
                fit: BoxFit.cover,
                errorBuilder: (_, _, _) =>
                    const ColoredBox(color: YemeiColors.raised),
              ),
      ),
    );
  }

  Widget _buildProgress(PlayHistoryItem item) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        ClipRRect(
          borderRadius: BorderRadius.circular(YemeiRadius.progress),
          child: LinearProgressIndicator(
            value: item.progressRatio,
            minHeight: 4,
            backgroundColor: YemeiColors.line,
            valueColor: const AlwaysStoppedAnimation<Color>(
              YemeiColors.accent,
            ),
          ),
        ),
        const SizedBox(height: YemeiSpacing.snug),
        Text(
          formatProgressLabel(
            progressMs: item.progressMs,
            durationMs: item.durationMs,
          ),
          style: const TextStyle(color: YemeiColors.muted, fontSize: 11),
        ),
      ],
    );
  }

  Widget _buildFooter(PlayHistoryState state) {
    if (state.loadingMore.value) {
      return const Padding(
        key: Key('play-history-loading-more'),
        padding: EdgeInsets.symmetric(vertical: YemeiSpacing.md),
        child: Center(
          child: SizedBox(
            width: 18,
            height: 18,
            child: CircularProgressIndicator(
              strokeWidth: 2,
              color: YemeiColors.silver,
            ),
          ),
        ),
      );
    }
    if (state.loadMoreError.value != null) {
      return Padding(
        key: const Key('play-history-more-error'),
        padding: const EdgeInsets.symmetric(vertical: YemeiSpacing.md),
        child: Column(
          children: [
            Text(
              state.loadMoreError.value!,
              textAlign: TextAlign.center,
              style: const TextStyle(color: YemeiColors.muted, fontSize: 12),
            ),
            const SizedBox(height: YemeiSpacing.unit),
            OutlinedButton(
              key: const Key('play-history-more-retry'),
              onPressed: () => unawaited(_logic.loadMore()),
              style: OutlinedButton.styleFrom(
                foregroundColor: YemeiColors.text,
                side: const BorderSide(color: YemeiColors.line),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(YemeiRadius.control),
                ),
              ),
              child: const Text('重试'),
            ),
          ],
        ),
      );
    }
    if (state.showNoMore) {
      return const Padding(
        key: Key('play-history-no-more'),
        padding: EdgeInsets.symmetric(vertical: YemeiSpacing.md),
        child: Center(
          child: Text(
            '没有更多了',
            style: TextStyle(color: YemeiColors.muted, fontSize: 12),
          ),
        ),
      );
    }
    if (state.hasMore.value) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: YemeiSpacing.md),
        child: Center(
          child: TextButton(
            key: const Key('play-history-more'),
            onPressed: () => unawaited(_logic.loadMore()),
            child: const Text('加载更多'),
          ),
        ),
      );
    }
    return const SizedBox(height: YemeiSpacing.lg);
  }

  Widget _buildErrorStrip(String message) {
    return Container(
      key: const Key('play-history-error-strip'),
      margin: const EdgeInsets.only(top: YemeiSpacing.unit),
      padding: const EdgeInsets.symmetric(
        horizontal: YemeiSpacing.compact,
        vertical: YemeiSpacing.unit,
      ),
      decoration: BoxDecoration(
        color: YemeiColors.raised,
        borderRadius: BorderRadius.circular(YemeiRadius.container),
      ),
      child: Row(
        children: [
          Expanded(
            child: Text(
              message,
              style: const TextStyle(color: YemeiColors.muted, fontSize: 12),
            ),
          ),
          TextButton(
            key: const Key('play-history-strip-retry'),
            onPressed: () => unawaited(_logic.loadFirst(refreshing: true)),
            child: const Text('重试'),
          ),
        ],
      ),
    );
  }

  Widget _buildSkeleton() {
    return Column(
      key: const Key('play-history-skeleton'),
      children: [
        for (var i = 0; i < 3; i++)
          Padding(
            padding: const EdgeInsets.symmetric(
              horizontal: YemeiSpacing.md,
              vertical: YemeiSpacing.compact,
            ),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Container(
                  width: 64,
                  height: 86,
                  decoration: BoxDecoration(
                    color: YemeiColors.raised,
                    borderRadius:
                        BorderRadius.circular(YemeiRadius.thumbnail),
                  ),
                ),
                const SizedBox(width: YemeiSpacing.compact),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      _skeletonLine(0.82),
                      _skeletonLine(0.54),
                      _skeletonLine(0.38),
                    ],
                  ),
                ),
              ],
            ),
          ),
      ],
    );
  }

  Widget _skeletonLine(double widthFactor) {
    return FractionallySizedBox(
      alignment: Alignment.centerLeft,
      widthFactor: widthFactor,
      child: Container(
        height: 12,
        margin: const EdgeInsets.only(bottom: YemeiSpacing.compact),
        decoration: BoxDecoration(
          color: YemeiColors.quiet,
          borderRadius: BorderRadius.circular(YemeiRadius.badge),
        ),
      ),
    );
  }

  Widget _buildEmpty() {
    return _HistoryStateCard(
      cardKey: const Key('play-history-empty'),
      title: '还没有观看记录',
      message: '看过的剧会按最近观看排在这里，方便你接着上次的位置继续看。',
      actionLabel: '去剧场',
      onAction: _logic.goTheater,
    );
  }

  Widget _buildGuest() {
    return _HistoryStateCard(
      cardKey: const Key('play-history-guest'),
      title: '登录后查看观看历史',
      message: '观看记录跟着账号走；未登录时不会请求历史接口。',
      actionLabel: '去登录',
      onAction: () => unawaited(_logic.goLogin()),
    );
  }

  Widget _buildErrorState(String message) {
    return _HistoryStateCard(
      cardKey: const Key('play-history-error'),
      title: '历史没加载出来',
      message: message,
      actionLabel: '重试',
      onAction: () => unawaited(_logic.loadFirst()),
    );
  }

  /// 清空二次确认（**不可恢复**，规格 `clear_confirm`）。
  Future<void> _confirmClear() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        key: const Key('play-history-clear-dialog'),
        backgroundColor: YemeiColors.raised,
        title: const Text(
          '清空观看历史',
          style: TextStyle(color: YemeiColors.text),
        ),
        content: const Text(
          '全部观看记录会被删除，且无法恢复。剧集本身与已解锁的集不受影响。',
          style: TextStyle(color: YemeiColors.muted, fontSize: 13, height: 1.5),
        ),
        actions: [
          TextButton(
            key: const Key('play-history-clear-cancel'),
            onPressed: () => Navigator.of(context).pop(false),
            child: const Text('取消'),
          ),
          TextButton(
            key: const Key('play-history-clear-confirm'),
            onPressed: () => Navigator.of(context).pop(true),
            child: const Text('确认清空'),
          ),
        ],
      ),
    );
    if (confirmed == true) await _logic.clearAll();
  }
}

/// 空态 / 未登录态 / 整块错误态共用的整块状态卡。
class _HistoryStateCard extends StatelessWidget {
  const _HistoryStateCard({
    required this.cardKey,
    required this.title,
    required this.message,
    required this.actionLabel,
    required this.onAction,
  });

  final Key cardKey;
  final String title;
  final String message;
  final String actionLabel;
  final VoidCallback onAction;

  @override
  Widget build(BuildContext context) {
    return Center(
      key: cardKey,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: YemeiSpacing.xl),
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Text(
              title,
              textAlign: TextAlign.center,
              style: Theme.of(context).textTheme.headlineSmall,
            ),
            const SizedBox(height: YemeiSpacing.compact),
            Text(
              message,
              textAlign: TextAlign.center,
              style: const TextStyle(
                color: YemeiColors.muted,
                fontSize: 13,
                height: 1.6,
              ),
            ),
            const SizedBox(height: YemeiSpacing.lg),
            FilledButton(
              key: const Key('play-history-state-action'),
              onPressed: onAction,
              style: FilledButton.styleFrom(
                backgroundColor: YemeiColors.accent,
                minimumSize: const Size(148, 44),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(YemeiRadius.control),
                ),
              ),
              child: Text(actionLabel),
            ),
          ],
        ),
      ),
    );
  }
}
