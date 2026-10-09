import 'package:flutter/material.dart';
import 'package:get/get.dart';

import '../../core/network/content_api.dart';
import '../../core/network/models/content_models.dart';
import '../../core/theme/yemei_colors.dart';
import '../../core/theme/yemei_radius.dart';
import '../../core/theme/yemei_spacing.dart';
import '../../core/theme/yemei_typography.dart';
import '../drama_detail/drama_detail_route.dart';
import '../play/play_route.dart';
import 'theater_logic.dart';

/// 剧场（剧库）—— 对应 `specs/content_drama_list.yaml`，视觉按
/// `design/od/content_drama_list.html`，数据接真实 c03（`ContentApi`）。
///
/// ## 结构（从上到下）
/// 顶栏（标题 + 搜索入口）→ 分类横向筛选（含「全部」）
/// → 双列剧卡片栅格（内部滚动 + 下拉刷新 + 上滑加载更多）→ 空 / 错误态。
///
/// ## ⚠️ 三处与规格 `page_structure` 不一致（已上报，未自行取舍）
/// 1. **没有「返回」**：`TheaterView` 是 shell 的 **Tab 子视图**（`IndexedStack` 直接引用，
///    不是路由），规格 `scope.route` 也写的是「底部 Tab『剧场』」；底部 Tab 由 shell 提供
///    （`lib/modules/shell/`，非本任务写域），Tab 页再画一个返回键没有语义。
///    稿子里的「返回」和底部 Tab 栏都是 OD 整机预览的一部分。
/// 2. **搜索入口**：稿子顶栏有搜索按钮，但 `/search` 属 B4 批次，`AppRoutes` 里仍是注释
///    → 按钮保留，点击走路由守卫提示（不跳 `/notfound`）。
/// 3. **`.filter-bar` 整块移除**（产品口径，2026-10）：稿子那一栏的**标签行**、**排序切换**、
///    **生效条件回显**、**清除筛选**与**分类加载失败重试行**都不再渲染 —— 页面上只剩
///    **分类**一个筛选 UI（空态里那颗「清除筛选」是另一处，仍在）。
///    ⚠️ **接口与 logic 能力都保留**：`selectSort()` / `sort`（请求里的 `dramas?sort=`）、
///    `loadFilters()` / `clearFilters()` / `hasActiveFilter` / `filtersError` 一个没删，
///    只是当前**没有 UI 入口**（排序缺省 = 不传 `sort`；`open_questions` 里留了回头路）。
///    分类加载失败后页面内不再有重试入口，但**下拉刷新会顺带重试**（`refreshList()` 在
///    `filtersError != null || categories.isEmpty` 时会重跑 `loadFilters`）。
///    规格 `content_drama_list.yaml` 已同步。
///
/// ## ⚠️ 骨架屏是**静态**的（无 shimmer 扫光动画）
/// 稿子 `.sk-cover/.sk-line` 带 `animation:sk-sweep infinite`。这里刻意不做：
/// shell 用 `IndexedStack` 承载 4 个 Tab，而 Flutter 的 `IndexedStack` 会给**未选中**的
/// 子页也保留 `maintainAnimation: true`（`basic.dart` 的 `Visibility` 包装）—— 一个无限
/// 循环的动画会让未选中 Tab 一直调度帧，从而让既有的
/// `test/modules/splash_boot_test.dart`（它 pump 整个 shell）在 `pumpAndSettle()` 上永不收敛。
/// 属「未实现的视觉细节」，已写入交付报告。
class TheaterView extends StatefulWidget {
  const TheaterView({super.key});

  @override
  State<TheaterView> createState() => _TheaterViewState();
}

class _TheaterViewState extends State<TheaterView> {
  late final TheaterLogic _logic;

  @override
  void initState() {
    super.initState();
    // Tab 子视图没有路由 Binding 可挂（shell_view 不在本任务写域）→ 在 view 内装配。
    // `ContentApi` 缺失时 logic 走错误态，不抛异常（见 TheaterLogic 的类注释）。
    if (Get.isRegistered<TheaterLogic>()) {
      _logic = Get.find<TheaterLogic>();
    } else {
      final ContentApi? api = Get.isRegistered<ContentApi>()
          ? Get.find<ContentApi>()
          : null;
      _logic = Get.put(TheaterLogic(api));
    }
  }

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      bottom: false,
      child: Obx(() {
        final state = _logic.state;
        // ⚠️ GetX 的 `Obx` **只订阅闭包内直接读到的 Rx**：子 widget 自己的 `build` 里
        // 读到的可观察量不算订阅（否则 GetX 会抛「improper use of a GetX」）。
        // 所以这里先把本页依赖的状态快照成纯值/纯列表，再交给子 widget —— 顺带让
        // 子 widget 完全不依赖 Rx（更好测）。
        final categories = state.categories.toList();
        final items = state.items.toList();
        final selectedCategoryId = state.selectedCategoryId.value;
        return Column(
          children: [
            _TheaterAppBar(onSearch: _openSearch),
            _CategoryBar(
              loading: state.filtersLoading.value,
              categories: categories,
              selectedCategoryId: selectedCategoryId,
              onSelect: _logic.selectCategory,
            ),
            Expanded(
              child: _GridArea(
                firstLoading: state.firstLoading.value,
                error: state.error.value,
                items: items,
                hasMore: items.length < state.total.value,
                loadingMore: state.loadingMore.value,
                loadMoreError: state.loadMoreError.value,
                hasActiveFilter: state.hasActiveFilter,
                onRefresh: _logic.refreshList,
                onRetry: _logic.retry,
                onLoadMore: _logic.loadMore,
                onClearFilters: _logic.clearFilters,
              ),
            ),
          ],
        );
      }),
    );
  }

  /// 搜索页属 B4 批次，路由未登记 → 守卫提示，避免落到 `/notfound`。
  void _openSearch() {
    if (routeRegistered(searchRoute)) {
      Get.toNamed(searchRoute);
      return;
    }
    Get.snackbar('提示', '搜索页将在 B4 批次接入');
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 顶栏 / 筛选条
// ═══════════════════════════════════════════════════════════════════════════

class _TheaterAppBar extends StatelessWidget {
  const _TheaterAppBar({required this.onSearch});

  final VoidCallback onSearch;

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
            const SizedBox(width: 44),
            const Expanded(
              child: Text(
                '剧场',
                textAlign: TextAlign.center,
                style: TextStyle(
                  fontFamily: YemeiTypography.displayFamily,
                  fontFamilyFallback: YemeiTypography.displayFallback,
                  fontSize: 20,
                  height: 1.2,
                  letterSpacing: 20 * 0.08,
                  color: YemeiColors.text,
                ),
              ),
            ),
            SizedBox(
              width: 44,
              height: 44,
              child: IconButton(
                onPressed: onSearch,
                tooltip: '搜索剧集',
                iconSize: 22,
                color: YemeiColors.silver,
                icon: const Icon(Icons.search),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// 分类横向筛选（稿子 `.category-bar`）：分类未返回时给占位片（规格 `initial_loading`）。
class _CategoryBar extends StatelessWidget {
  const _CategoryBar({
    required this.loading,
    required this.categories,
    required this.selectedCategoryId,
    required this.onSelect,
  });

  final bool loading;
  final List<CategoryItem> categories;
  final int? selectedCategoryId;
  final void Function(int? categoryId) onSelect;

  @override
  Widget build(BuildContext context) {
    final showSkeleton = loading && categories.isEmpty;
    return Container(
      decoration: const BoxDecoration(
        border: Border(bottom: BorderSide(color: YemeiColors.line)),
      ),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.fromLTRB(
          YemeiSpacing.md,
          YemeiSpacing.xs,
          YemeiSpacing.md,
          YemeiSpacing.roomy,
        ),
        child: Row(
          children: showSkeleton
              ? List.generate(
                  4,
                  (_) => const Padding(
                    padding: EdgeInsets.only(right: YemeiSpacing.xs),
                    child: _ChipSkeleton(),
                  ),
                )
              : [
                  _Chip(
                    label: '全部',
                    selected: selectedCategoryId == null,
                    onTap: () => onSelect(null),
                  ),
                  for (final category in categories)
                    _Chip(
                      label: category.name,
                      selected: selectedCategoryId == category.id,
                      // 再点已选中的分类 = 取消（规格：「选择分类（可取消选择）」）
                      onTap: () => onSelect(
                        selectedCategoryId == category.id ? null : category.id,
                      ),
                    ),
                ],
        ),
      ),
    );
  }
}

/// 胶囊筛选片（稿子 `.chip`；剧场页把触摸目标抬到 44）。
///
/// ⚠️ 只剩**分类**一种用途了（标签那一行已移除），所以不再有 `tone` 参数与双配色分支。
class _Chip extends StatelessWidget {
  const _Chip({
    required this.label,
    required this.selected,
    required this.onTap,
  });

  final String label;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final background = selected ? YemeiColors.accentSoft : Colors.transparent;
    final borderColor = selected ? YemeiColors.accent : YemeiColors.line;
    return Padding(
      padding: const EdgeInsets.only(right: YemeiSpacing.xs),
      child: InkWell(
        onTap: onTap,
        borderRadius: YemeiRadius.circle,
        child: Container(
          constraints: const BoxConstraints(minHeight: 44),
          padding: const EdgeInsets.symmetric(horizontal: YemeiSpacing.cozy),
          alignment: Alignment.center,
          decoration: BoxDecoration(
            color: background,
            borderRadius: YemeiRadius.circle,
            border: Border.all(color: borderColor),
          ),
          child: Text(
            label,
            style: TextStyle(
              color: selected ? YemeiColors.text : YemeiColors.muted,
              fontSize: 12,
            ),
          ),
        ),
      ),
    );
  }
}

/// 分类未返回时的占位片（稿子 `.chip.is-sk`，静态，无扫光动画）。
class _ChipSkeleton extends StatelessWidget {
  const _ChipSkeleton();

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 60,
      height: 44,
      decoration: const BoxDecoration(
        color: YemeiColors.quiet,
        borderRadius: YemeiRadius.circle,
      ),
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 栅格区（列表 / 骨架 / 空 / 错误 / 加载更多）
// ═══════════════════════════════════════════════════════════════════════════

class _GridArea extends StatelessWidget {
  const _GridArea({
    required this.firstLoading,
    required this.error,
    required this.items,
    required this.hasMore,
    required this.loadingMore,
    required this.loadMoreError,
    required this.hasActiveFilter,
    required this.onRefresh,
    required this.onRetry,
    required this.onLoadMore,
    required this.onClearFilters,
  });

  final bool firstLoading;
  final String? error;
  final List<DramaCard> items;
  final bool hasMore;
  final bool loadingMore;
  final String? loadMoreError;
  final bool hasActiveFilter;
  final Future<void> Function() onRefresh;
  final VoidCallback onRetry;
  final VoidCallback onLoadMore;
  final VoidCallback onClearFilters;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final cardWidth =
            (constraints.maxWidth -
                YemeiSpacing.compact * 2 -
                YemeiSpacing.xs) /
            2;
        // 卡片高度 = 封面 3:4 + 文案区（标题 2 行 + 状态/集数 + 播放/收藏）
        // 文案区固定 104：标题 2 行(≈37) + 状态/集数(≈20) + 播放/收藏(≈14) + 间距(12)
        final cardExtent = cardWidth * 412 / 300 + 104;
        return RefreshIndicator(
          color: YemeiColors.accentHover,
          backgroundColor: YemeiColors.raised,
          onRefresh: onRefresh,
          child: NotificationListener<ScrollNotification>(
            onNotification: (notification) {
              final metrics = notification.metrics;
              if (metrics.axis != Axis.vertical) return false;
              if (metrics.pixels >= metrics.maxScrollExtent - 240) {
                onLoadMore();
              }
              return false;
            },
            child: CustomScrollView(
              physics: const AlwaysScrollableScrollPhysics(),
              slivers: _slivers(cardExtent),
            ),
          ),
        );
      },
    );
  }

  List<Widget> _slivers(double cardExtent) {
    if (firstLoading) {
      return [
        SliverPadding(
          padding: const EdgeInsets.fromLTRB(
            YemeiSpacing.compact,
            YemeiSpacing.roomy,
            YemeiSpacing.compact,
            0,
          ),
          sliver: SliverGrid(
            key: const Key('theater-skeleton'),
            gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
              crossAxisCount: 2,
              mainAxisSpacing: YemeiSpacing.tight,
              crossAxisSpacing: YemeiSpacing.xs,
              mainAxisExtent: cardExtent,
            ),
            delegate: SliverChildBuilderDelegate(
              (_, _) => const _CardSkeleton(),
              childCount: 4,
            ),
          ),
        ),
      ];
    }
    if (error != null) {
      return [
        SliverFillRemaining(
          hasScrollBody: false,
          child: _ErrorState(message: error!, onRetry: onRetry),
        ),
      ];
    }
    if (items.isEmpty) {
      return [
        SliverFillRemaining(
          hasScrollBody: false,
          child: _EmptyState(
            hasFilter: hasActiveFilter,
            onClearFilter: onClearFilters,
          ),
        ),
      ];
    }
    return [
      SliverPadding(
        padding: const EdgeInsets.fromLTRB(
          YemeiSpacing.compact,
          YemeiSpacing.roomy,
          YemeiSpacing.compact,
          0,
        ),
        sliver: SliverGrid(
          gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
            crossAxisCount: 2,
            mainAxisSpacing: YemeiSpacing.tight,
            crossAxisSpacing: YemeiSpacing.xs,
            mainAxisExtent: cardExtent,
          ),
          delegate: SliverChildBuilderDelegate(
            (context, index) => _DramaCardTile(
              card: items[index],
              onTap: () => _openPlay(items[index].id),
            ),
            childCount: items.length,
          ),
        ),
      ),
      SliverToBoxAdapter(
        child: _ListFooter(
          hasMore: hasMore,
          loadingMore: loadingMore,
          loadMoreError: loadMoreError,
          onLoadMore: onLoadMore,
        ),
      ),
    ];
  }

  /// 点剧卡片 → **播放页首集起播**（产品口径 2026-10-09：不再经剧详情中转，也不消费观看记录）。
  ///
  /// 只传 `dramaId`（`/play/:dramaId`）—— 播哪一集由播放页取 c03 详情的**第 1 集**决定，
  /// 起播位恒为 0；本页**不查、也不传**观看记录（续播只在剧详情主按钮与观看历史上）。
  void _openPlay(int dramaId) {
    if (playPatternRegistered(playFirstEpisodePattern)) {
      Get.toNamed(
        playFirstEpisodePath(dramaId),
        arguments: <String, dynamic>{'dramaId': dramaId},
      );
      return;
    }
    Get.snackbar('提示', '播放页路由尚未注册（等 Lead 注册后即可进入）');
  }
}

/// 剧卡片（稿子 `.drama-card`：封面 3:4 + 免费 pill + 标题 2 行 + 状态/集数 + 播放/收藏）。
class _DramaCardTile extends StatelessWidget {
  const _DramaCardTile({required this.card, required this.onTap});

  final DramaCard card;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onTap,
      borderRadius: YemeiRadius.all(YemeiRadius.medium),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Stack(
            children: [
              _CoverImage(url: card.cover),
              if (card.freeEpisodeCount > 0)
                Positioned(
                  top: YemeiSpacing.snug,
                  left: YemeiSpacing.snug,
                  child: Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: YemeiSpacing.snug,
                      vertical: YemeiSpacing.hair,
                    ),
                    decoration: const BoxDecoration(
                      color: YemeiColors.scrim,
                      borderRadius: BorderRadius.all(
                        Radius.circular(YemeiRadius.badge),
                      ),
                    ),
                    child: Text(
                      '前 ${card.freeEpisodeCount} 集免费',
                      style: const TextStyle(
                        color: YemeiColors.text,
                        fontSize: 11,
                        height: 1.5,
                      ),
                    ),
                  ),
                ),
            ],
          ),
          const SizedBox(height: YemeiSpacing.xs),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  card.title,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    color: YemeiColors.text,
                    fontSize: 13.5,
                    height: 1.36,
                  ),
                ),
                const SizedBox(height: YemeiSpacing.snug),
                Row(
                  children: [
                    if (card.finishStatus != null) ...[
                      _StatusPill(status: card.finishStatus!),
                      const SizedBox(width: YemeiSpacing.snug),
                    ],
                    Expanded(
                      child: Text(
                        _episodeText(card),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                          color: YemeiColors.muted,
                          fontSize: 11.5,
                          height: 1.5,
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: YemeiSpacing.snug),
                // 播放量 / 收藏数（`.num` = 等宽 tabular，栅格里上下对齐）
                Wrap(
                  spacing: YemeiSpacing.roomy,
                  children: [
                    _Stat(
                      icon: Icons.play_circle_outline,
                      text: formatPlayCount(card.playCount),
                    ),
                    _Stat(
                      icon: Icons.favorite_border,
                      text: formatPlayCount(card.favoriteCount),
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

  static String _episodeText(DramaCard card) {
    final total = card.totalEpisodes;
    final free = card.freeEpisodeCount;
    final base = switch (card.finishStatus) {
      FinishStatus.finished => '全 $total 集',
      FinishStatus.ongoing => '更新至 $total 集',
      null => '共 $total 集',
    };
    return free > 0 ? '$base · 前 $free 集免费' : base;
  }
}

class _Stat extends StatelessWidget {
  const _Stat({required this.icon, required this.text});

  final IconData icon;
  final String text;

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Icon(icon, size: 13, color: YemeiColors.muted),
        const SizedBox(width: YemeiSpacing.tight),
        Text(
          text,
          style: YemeiTypography.monoOf(
            fontSize: 11.5,
            color: YemeiColors.muted,
          ),
        ),
      ],
    );
  }
}

class _StatusPill extends StatelessWidget {
  const _StatusPill({required this.status});

  final FinishStatus status;

  @override
  Widget build(BuildContext context) {
    final finished = status == FinishStatus.finished;
    return Container(
      padding: const EdgeInsets.symmetric(
        horizontal: YemeiSpacing.snug,
        vertical: YemeiSpacing.hair,
      ),
      decoration: const BoxDecoration(
        color: YemeiColors.quiet,
        borderRadius: BorderRadius.all(Radius.circular(YemeiRadius.badge)),
      ),
      child: Text(
        finished ? '已完结' : '连载中',
        style: TextStyle(
          color: finished ? YemeiColors.muted : YemeiColors.silver,
          fontSize: 11,
          height: 1.45,
        ),
      ),
    );
  }
}

/// 封面（带签名的绝对 URL；`cover` 可能为 null）。
///
/// ⚠️ 必须有 `errorBuilder`：库里 `cover` 为空串时服务端给 null，签名 URL 也会过期
/// —— 两种都不允许出现破图。
class _CoverImage extends StatelessWidget {
  const _CoverImage({required this.url});

  final String? url;

  @override
  Widget build(BuildContext context) {
    final placeholder = Container(
      color: YemeiColors.raised,
      alignment: Alignment.center,
      child: const Icon(
        Icons.movie_outlined,
        size: 22,
        color: YemeiColors.muted,
      ),
    );
    return AspectRatio(
      aspectRatio: 300 / 412,
      child: Container(
        clipBehavior: Clip.antiAlias,
        decoration: BoxDecoration(
          borderRadius: YemeiRadius.all(YemeiRadius.container),
          border: Border.all(color: YemeiColors.line),
          color: YemeiColors.raised,
        ),
        child: url == null || url!.isEmpty
            ? placeholder
            : Image.network(
                url!,
                fit: BoxFit.cover,
                errorBuilder: (_, _, _) => placeholder,
              ),
      ),
    );
  }
}

/// 卡片骨架（静态，无扫光动画 —— 理由见 [TheaterView] 类注释）。
class _CardSkeleton extends StatelessWidget {
  const _CardSkeleton();

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        AspectRatio(
          aspectRatio: 300 / 412,
          child: Container(
            decoration: BoxDecoration(
              color: YemeiColors.quiet,
              borderRadius: YemeiRadius.all(YemeiRadius.container),
            ),
          ),
        ),
        const SizedBox(height: YemeiSpacing.xs),
        Container(
          height: 12,
          width: double.infinity,
          decoration: BoxDecoration(
            color: YemeiColors.quiet,
            borderRadius: YemeiRadius.all(YemeiRadius.badge),
          ),
        ),
        const SizedBox(height: YemeiSpacing.snug),
        Container(
          height: 12,
          width: 120,
          decoration: BoxDecoration(
            color: YemeiColors.quiet,
            borderRadius: YemeiRadius.all(YemeiRadius.badge),
          ),
        ),
      ],
    );
  }
}

/// 底部「加载更多 / 没有更多了 / 翻页失败重试」。
class _ListFooter extends StatelessWidget {
  const _ListFooter({
    required this.hasMore,
    required this.loadingMore,
    required this.loadMoreError,
    required this.onLoadMore,
  });

  final bool hasMore;
  final bool loadingMore;
  final String? loadMoreError;
  final VoidCallback onLoadMore;

  @override
  Widget build(BuildContext context) {
    final Widget child;
    if (loadMoreError != null) {
      child = Row(
        key: const Key('theater-load-more-error'),
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Flexible(
            child: Text(
              loadMoreError!,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(color: YemeiColors.muted, fontSize: 12.5),
            ),
          ),
          TextButton(onPressed: onLoadMore, child: const Text('重试')),
        ],
      );
    } else if (loadingMore) {
      child = const Row(
        key: Key('theater-loading-more'),
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          SizedBox(
            width: 15,
            height: 15,
            child: CircularProgressIndicator(
              strokeWidth: 2,
              color: YemeiColors.accentHover,
              backgroundColor: YemeiColors.quiet,
            ),
          ),
          SizedBox(width: YemeiSpacing.compact),
          Text(
            '正在加载…',
            style: TextStyle(color: YemeiColors.muted, fontSize: 12.5),
          ),
        ],
      );
    } else if (!hasMore) {
      child = const Text(
        '没有更多了',
        key: Key('theater-no-more'),
        style: TextStyle(
          color: YemeiColors.muted,
          fontSize: 12.5,
          letterSpacing: 12.5 * 0.06,
        ),
      );
    } else {
      child = const SizedBox.shrink();
    }
    return Container(
      constraints: const BoxConstraints(minHeight: 64),
      padding: const EdgeInsets.fromLTRB(
        YemeiSpacing.md,
        YemeiSpacing.xs,
        YemeiSpacing.md,
        YemeiSpacing.lg,
      ),
      alignment: Alignment.center,
      child: child,
    );
  }
}

/// 筛选结果为空（稿子 `#emptyState`）。
class _EmptyState extends StatelessWidget {
  const _EmptyState({required this.hasFilter, required this.onClearFilter});

  final bool hasFilter;
  final VoidCallback onClearFilter;

  @override
  Widget build(BuildContext context) {
    return Padding(
      key: const Key('theater-empty'),
      padding: const EdgeInsets.symmetric(
        horizontal: YemeiSpacing.xl,
        vertical: YemeiSpacing.xxl,
      ),
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          const Icon(
            Icons.filter_alt_off_outlined,
            size: 34,
            color: YemeiColors.muted,
          ),
          const SizedBox(height: YemeiSpacing.compact),
          const Text(
            '该条件下暂无内容',
            style: TextStyle(
              color: YemeiColors.text,
              fontSize: 17,
              letterSpacing: 17 * 0.04,
            ),
          ),
          const SizedBox(height: YemeiSpacing.compact),
          const Text(
            '换个分类试试；也可以下拉刷新，或清除筛选看全部剧集。',
            textAlign: TextAlign.center,
            style: TextStyle(
              color: YemeiColors.muted,
              fontSize: 13,
              height: 1.65,
            ),
          ),
          const SizedBox(height: YemeiSpacing.lg),
          OutlinedButton(
            onPressed: hasFilter ? onClearFilter : null,
            style: _outlineButtonStyle,
            child: const Text('清除筛选'),
          ),
        ],
      ),
    );
  }
}

/// 首屏 / 筛选后整页错误（稿子 `#errorState`）。
///
/// ⚠️ 文案只来自服务端 message（logic 里经 `describeError` 归一化），view 不自造。
class _ErrorState extends StatelessWidget {
  const _ErrorState({required this.message, required this.onRetry});

  final String message;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return Padding(
      key: const Key('theater-error'),
      padding: const EdgeInsets.symmetric(
        horizontal: YemeiSpacing.xl,
        vertical: YemeiSpacing.xxl,
      ),
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          const Icon(Icons.error_outline, size: 34, color: YemeiColors.muted),
          const SizedBox(height: YemeiSpacing.compact),
          const Text(
            '加载失败',
            style: TextStyle(
              color: YemeiColors.text,
              fontSize: 17,
              letterSpacing: 17 * 0.04,
            ),
          ),
          const SizedBox(height: YemeiSpacing.compact),
          Text(
            message,
            textAlign: TextAlign.center,
            style: const TextStyle(
              color: YemeiColors.text,
              fontSize: 14,
              height: 1.55,
            ),
          ),
          const SizedBox(height: YemeiSpacing.lg),
          OutlinedButton(
            onPressed: onRetry,
            style: _outlineButtonStyle,
            child: const Text('重试'),
          ),
        ],
      ),
    );
  }
}

/// 稿子 `.btn`：min-height 44、12 圆角、1px `--line`。
const _outlineButtonStyle = ButtonStyle(
  minimumSize: WidgetStatePropertyAll(Size(0, 44)),
  shape: WidgetStatePropertyAll(
    RoundedRectangleBorder(borderRadius: YemeiRadius.card),
  ),
);

/// ⚠️ **全仓有五份计数格式化，各自对齐自己的 OD 稿 —— 故意不同，别去合并**
/// 播放量 / 收藏数格式化（稿子 `formatPlays`：≥1 亿 → x.x 亿；≥1 万 → 整数万）。
String formatPlayCount(int count) {
  if (count >= 100000000) {
    final value = count / 100000000;
    final text = value.toStringAsFixed(1);
    return '${text.endsWith('.0') ? text.substring(0, text.length - 2) : text} 亿';
  }
  if (count >= 10000) {
    return '${(count / 10000).round()} 万';
  }
  return '$count';
}
