import 'package:flutter/material.dart';
import 'package:get/get.dart';

import '../../core/network/interaction_api.dart';
import '../../core/network/models/content_models.dart';
import '../../core/theme/yemei_colors.dart';
import '../../core/theme/yemei_radius.dart';
import '../../core/theme/yemei_spacing.dart';
import '../../core/theme/yemei_typography.dart';
import 'favorites_logic.dart';
import 'favorites_state.dart';

/// 我的收藏（`specs/interaction_favorites.yaml`，稿 `design/od/interaction_favorites.html`）。
///
/// 结构（与稿一一对应）：
/// - `app_bar`：返回 + 「我的收藏」+ 总数「共 N 部」
/// - `favorite_list`：每行 = 左块（封面 + 《标题》 + 「更新至 N 集」+ 连载/完结 pill）
///   整块点进**播放页自动续播**；右侧 44px「取消收藏」独立按钮（与左块不重叠、不会误触）
/// - 底部：加载更多 / 没有更多了 / 已下架说明
/// - `empty_state`：还没有收藏的剧 + 去剧场逛逛
/// - guest：去登录；error：重试
///
/// ⚠️ 本视图**只读 state、只调 logic**，不发请求（`docs/05` 分层）。
class FavoritesView extends StatefulWidget {
  const FavoritesView({super.key});

  @override
  State<FavoritesView> createState() => _FavoritesViewState();
}

class _FavoritesViewState extends State<FavoritesView> {
  late final FavoritesLogic _logic;
  final _scroll = ScrollController();

  @override
  void initState() {
    super.initState();
    if (Get.isRegistered<FavoritesLogic>()) {
      _logic = Get.find<FavoritesLogic>();
    } else {
      _logic = Get.put(
        FavoritesLogic(
          api: Get.isRegistered<InteractionApi>() ? Get.find<InteractionApi>() : null,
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
    if (remaining < 240) _logic.loadMore();
  }

  @override
  Widget build(BuildContext context) {
    final state = _logic.state;
    return Scaffold(
      backgroundColor: YemeiColors.ink,
      body: SafeArea(
        child: Column(
          children: [
            Obx(() => _AppBar(total: state.total.value, showTotal: !state.guest.value)),
            Expanded(child: Obx(() => _body(state))),
          ],
        ),
      ),
    );
  }

  Widget _body(FavoritesState state) {
    if (state.loading.value) return const _SkeletonList();
    if (state.guest.value) {
      return _Notice(
        key: const Key('favorites-guest'),
        title: '登录后查看你的收藏',
        message: '收藏是跟着账号走的，登录后这里会显示你收藏的剧。',
        actionLabel: '去登录',
        onAction: _logic.goLogin,
      );
    }
    if (state.error.value != null) {
      return _Notice(
        key: const Key('favorites-error'),
        title: '收藏没能加载出来',
        message: state.error.value!,
        actionLabel: '重试',
        onAction: () => _logic.loadFirst(),
      );
    }
    if (state.showEmpty) {
      return _Notice(
        key: const Key('favorites-empty'),
        title: '还没有收藏的剧',
        // 本页点卡片进的是播放页自动续播（不再经剧详情中转）；收藏本身仍可在剧详情与播放页发起
        message: '在剧详情或播放页点收藏，这里就会留下它。',
        actionLabel: '去剧场逛逛',
        onAction: _logic.goTheater,
      );
    }
    return RefreshIndicator(
      color: YemeiColors.accentHover,
      backgroundColor: YemeiColors.raised,
      onRefresh: () => _logic.loadFirst(refreshing: true),
      child: ListView.separated(
        key: const Key('favorites-list'),
        controller: _scroll,
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(
          YemeiSpacing.pageGutter,
          YemeiSpacing.xs,
          YemeiSpacing.pageGutter,
          YemeiSpacing.xl,
        ),
        itemCount: state.items.length + 1,
        separatorBuilder: (_, index) => index >= state.items.length - 1
            ? const SizedBox.shrink()
            : const Divider(height: 1, thickness: 1, color: YemeiColors.line),
        itemBuilder: (context, index) {
          if (index >= state.items.length) return _footer(state);
          final card = state.items[index];
          // 行级 Obx：itemBuilder 里的读取不被外层追踪（busy 要能单独重建）
          return Obx(
            () => _FavoriteRow(
              key: ValueKey('favorite-item-${card.id}'),
              card: card,
              busy: state.removingIds.contains(card.id),
              onOpen: () => _logic.openPlay(card.id),
              onRemove: () => _logic.removeFavorite(card),
            ),
          );
        },
      ),
    );
  }

  Widget _footer(FavoritesState state) {
    if (state.loadMoreError.value != null) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: YemeiSpacing.md),
        child: Center(
          child: TextButton(
            key: const Key('favorites-load-more-retry'),
            onPressed: _logic.loadMore,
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
        child: Column(
          children: [
            Text(
              '没有更多了',
              key: const Key('favorites-no-more'),
              style: _types(context).bodySmall,
            ),
            const SizedBox(height: YemeiSpacing.snug),
            // 稿子里的固定说明：让「下架的剧看不见」不至于让人以为丢了收藏
            Text(
              '已下架的剧暂不展示，收藏记录仍保留；重新上架后会自动回到这里。',
              textAlign: TextAlign.center,
              style: _types(context).bodySmall!.copyWith(color: YemeiColors.muted),
            ),
          ],
        ),
      );
    }
    if (state.hasMore.value) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: YemeiSpacing.md),
        child: Center(
          child: TextButton(
            key: const Key('favorites-load-more'),
            onPressed: _logic.loadMore,
            child: Text('加载更多', style: _types(context).bodySmall),
          ),
        ),
      );
    }
    return const SizedBox(height: YemeiSpacing.md);
  }
}

class _AppBar extends StatelessWidget {
  const _AppBar({required this.total, required this.showTotal});

  final int total;
  final bool showTotal;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(
        YemeiSpacing.xs,
        YemeiSpacing.compact,
        YemeiSpacing.md,
        YemeiSpacing.compact,
      ),
      child: Row(
        children: [
          IconButton(
            key: const Key('favorites-back'),
            onPressed: () => Get.back<void>(),
            icon: const Icon(Icons.arrow_back_ios_new, size: 18),
            color: YemeiColors.text,
            tooltip: '返回',
          ),
          const SizedBox(width: YemeiSpacing.tight),
          Expanded(child: Text('我的收藏', style: _types(context).headlineSmall)),
          if (showTotal)
            Text(
              '共 $total 部',
              key: const Key('favorites-total'),
              style: YemeiTypography.mono.copyWith(color: YemeiColors.muted),
            ),
          const SizedBox(width: YemeiSpacing.xs),
        ],
      ),
    );
  }
}

/// 一行收藏 —— 左块整块进**播放页**，右侧独立的「取消收藏」。
class _FavoriteRow extends StatelessWidget {
  const _FavoriteRow({
    super.key,
    required this.card,
    required this.busy,
    required this.onOpen,
    required this.onRemove,
  });

  final DramaCard card;
  final bool busy;
  final VoidCallback onOpen;
  final VoidCallback onRemove;

  @override
  Widget build(BuildContext context) {
    final finished = card.finishStatus == FinishStatus.finished;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: YemeiSpacing.snug),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          Expanded(
            child: InkWell(
              onTap: onOpen,
              borderRadius: YemeiRadius.card,
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: YemeiSpacing.tight),
                child: Row(
                  children: [
                    _Cover(cover: card.cover, title: card.title),
                    const SizedBox(width: YemeiSpacing.compact),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(
                            '《${card.title}》',
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: _types(context).bodyMedium,
                          ),
                          const SizedBox(height: YemeiSpacing.snug),
                          Row(
                            children: [
                              Text(
                                finished
                                    ? '全 ${card.totalEpisodes} 集'
                                    : '更新至 ${card.totalEpisodes} 集',
                                style: _types(context).bodySmall!.copyWith(
                                  color: YemeiColors.silver,
                                ),
                              ),
                              const SizedBox(width: YemeiSpacing.xs),
                              _StatusPill(finished: finished),
                            ],
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
          const SizedBox(width: YemeiSpacing.tight),
          // 独立按钮：与左块不重叠（稿子要求 44px 宽、不会误触）
          SizedBox(
            width: 72,
            child: TextButton(
              key: Key('favorite-remove-${card.id}'),
              onPressed: busy ? null : onRemove,
              style: TextButton.styleFrom(
                foregroundColor: YemeiColors.muted,
                padding: const EdgeInsets.symmetric(vertical: YemeiSpacing.roomy),
              ),
              child: busy
                  ? const SizedBox(
                      width: 14,
                      height: 14,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : Text('取消收藏', style: _types(context).bodySmall),
            ),
          ),
        ],
      ),
    );
  }
}

class _Cover extends StatelessWidget {
  const _Cover({required this.cover, required this.title});

  final String? cover;
  final String title;

  @override
  Widget build(BuildContext context) {
    return ClipRRect(
      borderRadius: BorderRadius.circular(YemeiRadius.thumbnail),
      child: Container(
        width: 62,
        height: 62 * 412 / 300,
        color: YemeiColors.raised,
        child: cover == null || cover!.isEmpty
            ? Center(
                child: Text(
                  title.isEmpty ? '剧' : title.characters.first,
                  style: _types(context).headlineSmall!.copyWith(
                    color: YemeiColors.silver,
                  ),
                ),
              )
            : Image.network(
                cover!,
                fit: BoxFit.cover,
                errorBuilder: (_, _, _) => const Icon(
                  Icons.broken_image_outlined,
                  size: 18,
                  color: YemeiColors.muted,
                ),
              ),
      ),
    );
  }
}

class _StatusPill extends StatelessWidget {
  const _StatusPill({required this.finished});

  final bool finished;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(
        horizontal: YemeiSpacing.xs,
        vertical: YemeiSpacing.hair,
      ),
      decoration: BoxDecoration(
        color: finished ? YemeiColors.quiet : YemeiColors.accentSoft,
        borderRadius: BorderRadius.circular(YemeiRadius.badge),
      ),
      child: Text(
        finished ? '已完结' : '连载中',
        style: _types(context).labelSmall!.copyWith(
          color: finished ? YemeiColors.muted : YemeiColors.text,
        ),
      ),
    );
  }
}

class _SkeletonList extends StatelessWidget {
  const _SkeletonList();

  @override
  Widget build(BuildContext context) {
    return ListView.separated(
      key: const Key('favorites-skeleton'),
      padding: const EdgeInsets.fromLTRB(
        YemeiSpacing.pageGutter,
        YemeiSpacing.xs,
        YemeiSpacing.pageGutter,
        YemeiSpacing.xl,
      ),
      itemCount: 4,
      separatorBuilder: (_, _) => const SizedBox(height: YemeiSpacing.compact),
      itemBuilder: (_, _) => Row(
        children: [
          Container(
            width: 62,
            height: 62 * 412 / 300,
            decoration: BoxDecoration(
              color: YemeiColors.raised,
              borderRadius: BorderRadius.circular(YemeiRadius.thumbnail),
            ),
          ),
          const SizedBox(width: YemeiSpacing.compact),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Container(height: 12, color: YemeiColors.raised),
                const SizedBox(height: YemeiSpacing.xs),
                Container(height: 12, width: 120, color: YemeiColors.raised),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// 空态 / 错误 / guest 共用的提示块。
class _Notice extends StatelessWidget {
  const _Notice({
    super.key,
    required this.title,
    required this.message,
    required this.actionLabel,
    required this.onAction,
  });

  final String title;
  final String message;
  final String actionLabel;
  final VoidCallback onAction;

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
            Text(
              message,
              textAlign: TextAlign.center,
              style: _types(context).bodySmall,
            ),
            const SizedBox(height: YemeiSpacing.lg),
            FilledButton(
              key: const Key('favorites-notice-action'),
              onPressed: onAction,
              style: FilledButton.styleFrom(backgroundColor: YemeiColors.accent),
              child: Text(actionLabel),
            ),
          ],
        ),
      ),
    );
  }
}

/// 文本样式统一从主题取（`YemeiTypography.textTheme()` 的两级映射：
/// `headlineSmall` 标题 / `bodyMedium` 正文 / `bodySmall` 次要 / `labelSmall` 标签）。
TextTheme _types(BuildContext context) => Theme.of(context).textTheme;
