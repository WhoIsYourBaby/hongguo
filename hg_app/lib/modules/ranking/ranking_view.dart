import 'package:flutter/material.dart';
import 'package:get/get.dart';

import '../../core/network/content_api.dart';
import '../../core/network/models/content_models.dart';
import '../../core/theme/yemei_colors.dart';
import '../../core/theme/yemei_radius.dart';
import '../../core/theme/yemei_spacing.dart';
import '../../core/theme/yemei_typography.dart';
import '../play/play_route.dart';
import 'ranking_logic.dart';
import 'ranking_state.dart';

/// 榜单 —— 对应 `specs/content_ranking.yaml`，视觉按 `design/od/content_ranking.html`，
/// 数据接真实 c03（`ContentApi`）。
///
/// ## ⚠️ 与规格 `page_structure` 的两处不一致（已上报，未自行取舍）
/// 1. **没有「返回」**：`RankingView` 是 shell 的 **Tab 子视图**（`IndexedStack` 直接引用），
///    底部 Tab 由 shell 提供（非本任务写域）；稿子里的返回键与底部 Tab 栏都是 OD 整机预览。
/// 2. **飙升榜口径说明**（稿子 `.caliber`）落地了：规格 `open_questions` 只把它列为
///    「产品判断」，但 `immutable` 明确要求「文案不得暗示实时飙升」—— 这句说明正是澄清。
///
/// ## ⚠️ 骨架屏是静态的（无 shimmer 扫光）
/// 理由同 [TheaterView]：`IndexedStack` 给未选中的 Tab 也开着 `maintainAnimation: true`，
/// 无限循环动画会让既有 `splash_boot_test` 的 `pumpAndSettle()` 永不收敛。
class RankingView extends StatefulWidget {
  const RankingView({super.key});

  @override
  State<RankingView> createState() => _RankingViewState();
}

class _RankingViewState extends State<RankingView> {
  late final RankingLogic _logic;

  @override
  void initState() {
    super.initState();
    if (Get.isRegistered<RankingLogic>()) {
      _logic = Get.find<RankingLogic>();
    } else {
      final ContentApi? api = Get.isRegistered<ContentApi>()
          ? Get.find<ContentApi>()
          : null;
      _logic = Get.put(RankingLogic(api));
    }
  }

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      bottom: false,
      child: Obx(() {
        final state = _logic.state;
        // ⚠️ `Obx` 只订阅闭包内直接读到的 Rx（子 widget 的读取不算）：
        // 这里必须显式读 `type` 与**当前 Tab 的数据槽**，否则「数据回来了」不会触发重建。
        final type = state.type.value;
        final data = state.dataOf(type);
        return Column(
          children: [
            const _RankingAppBar(),
            _RankingTabs(current: type, onSelect: _logic.switchTo),
            Expanded(
              child: _RankingBody(
                type: type,
                items: data.items,
                loading: data.loading,
                loaded: data.loaded,
                error: data.error,
                onRefresh: _logic.refreshCurrent,
                onRetry: _logic.retry,
              ),
            ),
          ],
        );
      }),
    );
  }
}

class _RankingAppBar extends StatelessWidget {
  const _RankingAppBar();

  @override
  Widget build(BuildContext context) {
    return const Padding(
      padding: EdgeInsets.fromLTRB(
        YemeiSpacing.compact,
        0,
        YemeiSpacing.compact,
        YemeiSpacing.tight,
      ),
      child: SizedBox(
        height: 44,
        child: Row(
          children: [
            SizedBox(width: 44),
            Expanded(
              child: Text(
                '榜单',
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
            SizedBox(width: 44),
          ],
        ),
      ),
    );
  }
}

/// 四个榜单维度 Tab（稿子 `.rank-tabs` / `.rank-tab`：衬线 16px + 22×2 酒红下划线）。
class _RankingTabs extends StatelessWidget {
  const _RankingTabs({required this.current, required this.onSelect});

  final String current;
  final void Function(String type) onSelect;

  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: const BoxDecoration(
        border: Border(bottom: BorderSide(color: YemeiColors.line)),
      ),
      padding: const EdgeInsets.symmetric(horizontal: YemeiSpacing.xs),
      child: Row(
        children: [
          for (final (type, label) in rankingTabs)
            Expanded(
              child: InkWell(
                key: Key('ranking-tab-$type'),
                onTap: () => onSelect(type),
                child: Container(
                  // ⚠️ 必须是**固定高度**：shell 的 Column 里非 flex 子项会被无界约束测量，
                  // 一旦用 `minHeight` + `Spacer` 就会踩
                  // 「RenderFlex children have non-zero flex but incoming height constraints
                  // are unbounded」。
                  // 高度取 52（稿子是 `min-height:46px`）：Flutter 的中文回退字体行高比 CSS
                  // 略高，46 - 12(bottom) - 2(下划线) 只剩 32，实测会溢出 3px。
                  height: 52,
                  padding: const EdgeInsets.only(bottom: YemeiSpacing.compact),
                  child: Column(
                    mainAxisAlignment: MainAxisAlignment.end,
                    children: [
                      Text(
                        label,
                        style: TextStyle(
                          fontFamily: YemeiTypography.displayFamily,
                          fontFamilyFallback: YemeiTypography.displayFallback,
                          fontSize: 16,
                          height: 1.2,
                          letterSpacing: 16 * 0.04,
                          color: current == type
                              ? YemeiColors.text
                              : YemeiColors.muted,
                        ),
                      ),
                      const SizedBox(height: YemeiSpacing.compact),
                      // 选中下划线（未选中时留同宽透明占位，避免文字跳动）
                      Container(
                        width: 22,
                        height: 2,
                        decoration: BoxDecoration(
                          color: current == type
                              ? YemeiColors.accentHover
                              : Colors.transparent,
                          borderRadius: YemeiRadius.all(YemeiRadius.progress),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _RankingBody extends StatelessWidget {
  const _RankingBody({
    required this.type,
    required this.items,
    required this.loading,
    required this.loaded,
    required this.error,
    required this.onRefresh,
    required this.onRetry,
  });

  final String type;
  final List<DramaCard> items;
  final bool loading;
  final bool loaded;
  final String? error;
  final Future<void> Function() onRefresh;
  final Future<void> Function() onRetry;

  @override
  Widget build(BuildContext context) {
    final showSkeleton = loading && items.isEmpty;
    final showError = error != null && items.isEmpty;
    final showEmpty = !loading && error == null && items.isEmpty;

    return RefreshIndicator(
      color: YemeiColors.accentHover,
      backgroundColor: YemeiColors.raised,
      onRefresh: onRefresh,
      child: CustomScrollView(
        physics: const AlwaysScrollableScrollPhysics(),
        slivers: [
          if (showSkeleton) const SliverToBoxAdapter(child: _RankSkeleton()),
          if (showError)
            SliverFillRemaining(
              hasScrollBody: false,
              child: _RankError(message: error!, onRetry: onRetry),
            ),
          if (showEmpty)
            SliverFillRemaining(
              hasScrollBody: false,
              child: _RankEmpty(
                label: _labelOf(type),
                onRefresh: onRefresh,
              ),
            ),
          if (items.isNotEmpty) ...[
            if (type == RankingType.rising)
              const SliverToBoxAdapter(child: _CaliberNote()),
            if (error != null)
              SliverToBoxAdapter(
                child: _InlineError(message: error!, onRetry: onRetry),
              ),
            SliverPadding(
              padding: const EdgeInsets.fromLTRB(
                YemeiSpacing.md,
                YemeiSpacing.snug,
                YemeiSpacing.md,
                YemeiSpacing.lg,
              ),
              sliver: SliverList.separated(
                itemCount: items.length,
                separatorBuilder: (_, _) => const Divider(
                  height: 1,
                  thickness: 1,
                  color: YemeiColors.line,
                ),
                itemBuilder: (context, index) => _RankRow(
                  rank: index + 1, // 名次按数组下标派生（服务端不返回 rank）
                  card: items[index],
                  onTap: () => _openPlay(items[index].id),
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }

  static String _labelOf(String type) {
    for (final (value, label) in rankingTabs) {
      if (value == type) return label;
    }
    return '榜单';
  }

  /// 点榜单行 → **播放页首集起播**（产品口径 2026-10-09：不再经剧详情中转，也不消费观看记录）。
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

/// 飙升榜口径说明（稿子 `.caliber`）。
class _CaliberNote extends StatelessWidget {
  const _CaliberNote();

  @override
  Widget build(BuildContext context) {
    return const Padding(
      padding: EdgeInsets.fromLTRB(
        YemeiSpacing.lg,
        YemeiSpacing.compact,
        0,
        0,
      ),
      child: Text.rich(
        TextSpan(
          style: TextStyle(
            color: YemeiColors.muted,
            fontSize: 12,
            height: 1.55,
          ),
          children: [
            TextSpan(text: '按 '),
            TextSpan(
              text: '历史日均播放量',
              style: TextStyle(color: YemeiColors.silver),
            ),
            TextSpan(text: ' 排序，不是实时涨幅。'),
          ],
        ),
      ),
    );
  }
}

/// 榜单行（稿子 `.rank-row` / `.rank-link`：64 缩略图 + 名次角标 + 标题 + 状态/集数 + 播放量）。
class _RankRow extends StatelessWidget {
  const _RankRow({
    required this.rank,
    required this.card,
    required this.onTap,
  });

  final int rank;
  final DramaCard card;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final champion = rank == 1;
    return Container(
      decoration: champion
          ? BoxDecoration(
              // 稿子：第 1 名整行抬升 + inset 1px 描边
              color: YemeiColors.raised,
              borderRadius: YemeiRadius.all(YemeiRadius.medium),
              border: Border.all(color: YemeiColors.line),
            )
          : null,
      child: InkWell(
        onTap: onTap,
        borderRadius: YemeiRadius.all(YemeiRadius.medium),
        child: Padding(
          padding: const EdgeInsets.symmetric(
            horizontal: YemeiSpacing.xs,
            vertical: YemeiSpacing.compact,
          ),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.center,
            children: [
              SizedBox(
                width: 64,
                child: Stack(
                  children: [
                    _RankCover(url: card.cover),
                    Positioned(
                      top: YemeiSpacing.snug,
                      left: YemeiSpacing.snug,
                      child: _RankBadge(rank: rank),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: YemeiSpacing.compact),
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
                        fontSize: 15,
                        height: 1.36,
                      ),
                    ),
                    const SizedBox(height: YemeiSpacing.snug),
                    Row(
                      children: [
                        if (card.finishStatus != null) ...[
                          _RankStatusPill(status: card.finishStatus!),
                          const SizedBox(width: YemeiSpacing.xs),
                        ],
                        Flexible(
                          child: Text(
                            _episodeText(card),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              color: YemeiColors.muted,
                              fontSize: 12,
                              height: 1,
                            ),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: YemeiSpacing.snug),
                    Row(
                      children: [
                        const Icon(
                          Icons.play_circle_outline,
                          size: 13,
                          color: YemeiColors.muted,
                        ),
                        const SizedBox(width: YemeiSpacing.tight),
                        Text(
                          _formatCount(card.playCount),
                          style: YemeiTypography.monoOf(
                            fontSize: 12,
                            color: YemeiColors.muted,
                          ),
                        ),
                        const Text(
                          '次播放',
                          style: TextStyle(
                            color: YemeiColors.muted,
                            fontSize: 12,
                            height: 1,
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
              const SizedBox(width: YemeiSpacing.compact),
              const Icon(
                Icons.chevron_right,
                size: 16,
                color: YemeiColors.muted,
              ),
            ],
          ),
        ),
      ),
    );
  }

  static String _episodeText(DramaCard card) {
    final total = card.totalEpisodes;
    return switch (card.finishStatus) {
      FinishStatus.finished => '全 $total 集',
      FinishStatus.ongoing => '更新至 $total 集',
      null => '共 $total 集',
    };
  }
}

/// 名次角标（稿子 `.rank-badge`：24×24、圆角 8、第 1 名实底酒红、2–3 名银描边、其余 mono）。
class _RankBadge extends StatelessWidget {
  const _RankBadge({required this.rank});

  final int rank;

  @override
  Widget build(BuildContext context) {
    final isFirst = rank == 1;
    final isTop = rank <= 3;
    return Container(
      width: 24,
      height: 24,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: isFirst ? YemeiColors.accent : YemeiColors.scrim,
        // 稿子角标圆角 8px；圆角阶梯里 8 已被 S0-5 勘误为 12（control 改 12），
        // 就近收敛到 `badge`（6）—— 见交付报告。
        borderRadius: YemeiRadius.all(YemeiRadius.badge),
        border: isTop && !isFirst
            ? Border.all(color: YemeiColors.silver)
            : null,
      ),
      child: Text(
        '$rank',
        style: isFirst
            ? const TextStyle(
                fontFamily: YemeiTypography.displayFamily,
                fontFamilyFallback: YemeiTypography.displayFallback,
                color: YemeiColors.text,
                fontSize: 14,
                height: 1,
                fontWeight: FontWeight.w600,
              )
            : isTop
            ? const TextStyle(
                fontFamily: YemeiTypography.displayFamily,
                fontFamilyFallback: YemeiTypography.displayFallback,
                color: YemeiColors.silver,
                fontSize: 14,
                height: 1,
              )
            : YemeiTypography.monoOf(
                fontSize: 12,
                color: YemeiColors.muted,
              ),
      ),
    );
  }
}

class _RankStatusPill extends StatelessWidget {
  const _RankStatusPill({required this.status});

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

/// 榜单缩略图（64 宽、3:4、10 圆角；`cover` 可能为 null → 占位，不出破图）。
class _RankCover extends StatelessWidget {
  const _RankCover({required this.url});

  final String? url;

  @override
  Widget build(BuildContext context) {
    final placeholder = Container(
      color: YemeiColors.raised,
      alignment: Alignment.center,
      child: const Icon(
        Icons.movie_outlined,
        size: 18,
        color: YemeiColors.muted,
      ),
    );
    return AspectRatio(
      aspectRatio: 300 / 412,
      child: Container(
        clipBehavior: Clip.antiAlias,
        decoration: BoxDecoration(
          color: YemeiColors.raised,
          borderRadius: YemeiRadius.all(YemeiRadius.thumbnail),
          border: Border.all(color: YemeiColors.line),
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

/// 骨架（静态，无扫光 —— 理由见 [RankingView] 类注释）。
class _RankSkeleton extends StatelessWidget {
  const _RankSkeleton();

  @override
  Widget build(BuildContext context) {
    return Padding(
      key: const Key('ranking-skeleton'),
      padding: const EdgeInsets.fromLTRB(
        YemeiSpacing.md,
        YemeiSpacing.snug,
        YemeiSpacing.md,
        0,
      ),
      child: Column(
        children: List.generate(
          4,
          (_) => Padding(
            padding: const EdgeInsets.symmetric(vertical: YemeiSpacing.compact),
            child: Row(
              children: [
                Container(
                  width: 64,
                  height: 88,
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
                      _skLine(double.infinity),
                      const SizedBox(height: YemeiSpacing.xs),
                      _skLine(160),
                      const SizedBox(height: YemeiSpacing.xs),
                      _skLine(90),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  static Widget _skLine(double width) => Container(
    width: width,
    height: 12,
    decoration: BoxDecoration(
      color: YemeiColors.quiet,
      borderRadius: YemeiRadius.all(YemeiRadius.badge),
    ),
  );
}

/// 榜单为空（稿子 `paintEmpty`）。
class _RankEmpty extends StatelessWidget {
  const _RankEmpty({required this.label, required this.onRefresh});

  final String label;
  final Future<void> Function() onRefresh;

  @override
  Widget build(BuildContext context) {
    return Padding(
      key: const Key('ranking-empty'),
      padding: const EdgeInsets.symmetric(
        horizontal: YemeiSpacing.xl,
        vertical: YemeiSpacing.huge,
      ),
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          const Icon(
            Icons.bar_chart_outlined,
            size: 34,
            color: YemeiColors.muted,
          ),
          const SizedBox(height: YemeiSpacing.compact),
          const Text(
            '该榜单暂无数据',
            style: TextStyle(
              color: YemeiColors.text,
              fontSize: 17,
              letterSpacing: 17 * 0.04,
            ),
          ),
          const SizedBox(height: YemeiSpacing.compact),
          Text(
            '$label暂时没有内容。下拉刷新试试，或稍后再来看。',
            textAlign: TextAlign.center,
            style: const TextStyle(
              color: YemeiColors.muted,
              fontSize: 13,
              height: 1.65,
            ),
          ),
          const SizedBox(height: YemeiSpacing.lg),
          OutlinedButton(
            onPressed: onRefresh,
            style: _rankOutlineButtonStyle,
            child: const Text('刷新榜单'),
          ),
        ],
      ),
    );
  }
}

/// 榜单加载失败（稿子 `paintError`；文案只来自服务端 message）。
class _RankError extends StatelessWidget {
  const _RankError({required this.message, required this.onRetry});

  final String message;
  final Future<void> Function() onRetry;

  @override
  Widget build(BuildContext context) {
    return Padding(
      key: const Key('ranking-error'),
      padding: const EdgeInsets.symmetric(
        horizontal: YemeiSpacing.xl,
        vertical: YemeiSpacing.huge,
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
            style: _rankOutlineButtonStyle,
            child: const Text('重试'),
          ),
        ],
      ),
    );
  }
}

/// 已有内容时的错误条（保留列表 + 重试）。
class _InlineError extends StatelessWidget {
  const _InlineError({required this.message, required this.onRetry});

  final String message;
  final Future<void> Function() onRetry;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(
        YemeiSpacing.md,
        YemeiSpacing.xs,
        YemeiSpacing.md,
        0,
      ),
      child: Row(
        children: [
          Expanded(
            child: Text(
              message,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(color: YemeiColors.muted, fontSize: 12),
            ),
          ),
          TextButton(onPressed: onRetry, child: const Text('重试')),
        ],
      ),
    );
  }
}

const _rankOutlineButtonStyle = ButtonStyle(
  minimumSize: WidgetStatePropertyAll(Size(0, 44)),
  shape: WidgetStatePropertyAll(
    RoundedRectangleBorder(borderRadius: YemeiRadius.card),
  ),
);

/// ⚠️ **全仓有五份计数格式化，各自对齐自己的 OD 稿 —— 故意不同，别去合并**
/// 播放量格式化（稿子 `formatPlays`）。
String _formatCount(int count) {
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
