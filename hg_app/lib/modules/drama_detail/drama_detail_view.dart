import 'dart:ui' show ImageFilter;

import 'package:flutter/material.dart';
import 'package:get/get.dart';

import '../../core/format/money.dart';
import '../../core/network/content_api.dart';
import '../../core/network/models/content_models.dart';
import '../../core/theme/yemei_colors.dart';
import '../../core/theme/yemei_radius.dart';
import '../../core/theme/yemei_spacing.dart';
import '../../core/theme/yemei_typography.dart';
import 'drama_detail_logic.dart';
import 'drama_detail_state.dart';

/// 剧详情 —— 对应 `specs/content_drama_detail.yaml`，视觉按
/// `design/od/content_drama_detail.html`，数据接真实 c03。
///
/// ## 结构（从上到下）
/// 返回浮层（滚动后渐变出剧名；**右上角是举报本剧入口**）→ 封面主视觉（模糊封面底 + 118 海报 +
/// 剧名/分类/标签/状态/播放量）→ 剧情简介（3 行折叠可展开）→ 剧集信息
/// （**集数 = episodes 数组长度**）→ 选集宫格（可播/加锁两态 + 续播高亮）
/// → 底部固定操作栏（收藏 + 主按钮）。
///
/// ## 契约硬线（照规格，别"顺手简化"）
/// - **集数用 `episodes` 数组长度**，`totalEpisodes` 只作参考展示，绝不补位；
/// - **锁只信 `canPlay`**（不用 `isFree` 自己推）；
/// - **`isFavorite == null` = 未登录** → 按「未收藏」默认态渲染，绝不显示「已收藏」；
/// - **本页不出现评论区**、**不请求播放地址**、**不在本页弹付费墙**（加锁集也先进播放页）。
///
/// ## 收藏（c06 已接线）
/// - **剧维度**：与播放器里的收藏是同一份记录（规格 `:24`）；
/// - **三态 `isFavorite`**（规格 `:25`）：`null` = 未登录/未知 → 按钮按「未收藏默认态」渲染，
///   **绝不显示已收藏**；点击**先走登录流程**（规格 `:124`）；
/// - 切换后用**服务端返回的 `favorited`** 更新（不做本地取反）；
/// - 收藏数取 `state.favoriteCount`：**动作后**用 c06 响应的值，**动作前**回落
///   `DramaDetail.favoriteCount`（c03 详情）。两处缺一不可 —— 只认 c06 的话，
///   用户一进页面就永远看不到数字。
///
/// ## 其它
/// - 播放页属 B2：`/play` 由路由守卫兜底（未登记时给提示，不落 `/notfound`）。
/// - **举报本剧**（右上角，产品口径 2026-10）：目标是**整部剧**（`ReportTargetType.drama`），
///   未登录先走登录流程，见 `DramaDetailLogic.tapReport`。原推荐流互动栏的
///   「更多 → 举报本集」已随该栏改版（收藏 / 评论 / 点赞）一并移除 ——
///   但**剧维度**的举报入口只有本页右上角（`DRAMA`）；**评论举报（`COMMENT`）仍在评论行**，
///   且**不报单集**；`EPISODE` **无客户端入口**。
class DramaDetailView extends StatefulWidget {
  const DramaDetailView({super.key});

  @override
  State<DramaDetailView> createState() => _DramaDetailViewState();
}

class _DramaDetailViewState extends State<DramaDetailView> {
  late final DramaDetailLogic _logic;
  final _scroll = ScrollController();

  /// 返回浮层是否已「吸顶」（稿子 `.float-bar.is-stuck`）。
  bool _stuck = false;

  /// 简介是否展开（3 行 → 全部）。
  bool _expanded = false;

  @override
  void initState() {
    super.initState();
    if (Get.isRegistered<DramaDetailLogic>()) {
      _logic = Get.find<DramaDetailLogic>();
    } else {
      final ContentApi? api = Get.isRegistered<ContentApi>()
          ? Get.find<ContentApi>()
          : null;
      _logic = Get.put(DramaDetailLogic(api));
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
    final stuck = _scroll.hasClients && _scroll.offset > 80;
    if (stuck != _stuck) setState(() => _stuck = stuck);
  }

  @override
  Widget build(BuildContext context) {
    final topInset = MediaQuery.paddingOf(context).top;
    return Scaffold(
      backgroundColor: YemeiColors.ink,
      body: Obx(() {
        final state = _logic.state;
        final detail = state.detail.value;
        return Stack(
          children: [
            Positioned.fill(child: _buildBody(state)),
            Positioned(
              top: 0,
              left: 0,
              right: 0,
              child: _FloatBar(
                stuck: _stuck,
                title: detail?.title ?? '',
                topInset: topInset,
                onBack: () => Get.back(),
                // 详情未加载完 / 20601 时没有可举报的对象 → 不长出这颗按钮
                onReport: detail != null && !state.notFound.value
                    ? _logic.tapReport
                    : null,
              ),
            ),
            if (detail != null && !state.notFound.value)
              Positioned(
                left: 0,
                right: 0,
                bottom: 0,
                child: _CtaBar(state: state, logic: _logic),
              ),
          ],
        );
      }),
    );
  }

  Widget _buildBody(DramaDetailState state) {
    if (state.notFound.value) {
      return _NotFound(
        message: state.notFoundMessage.value ?? '剧不存在或已下架',
        onBack: () => Get.back(),
      );
    }
    final detail = state.detail.value;
    if (detail == null) {
      // initial_loading / error_network：骨架 + （出错时）重试
      return ListView(
        padding: const EdgeInsets.only(bottom: 116),
        children: [
          const _DetailSkeleton(),
          if (state.error.value != null)
            _NetError(message: state.error.value!, onRetry: _logic.load),
        ],
      );
    }
    final description = detail.description ?? '';
    return RefreshIndicator(
      color: YemeiColors.accentHover,
      backgroundColor: YemeiColors.raised,
      onRefresh: _logic.refreshDetail,
      child: ListView(
        controller: _scroll,
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.only(bottom: 116),
        children: [
          _Hero(detail: detail),
          if (state.error.value != null)
            _InlineError(message: state.error.value!, onRetry: _logic.load),
          if (description.isNotEmpty)
            _SynopsisBlock(
              description: description,
              expanded: _expanded,
              onToggle: () => setState(() => _expanded = !_expanded),
            ),
          _CommerceBlock(detail: detail),
          if (state.hasEpisodes)
            _EpisodeGridBlock(
              episodes: state.episodes,
              resumeEpisodeId: detail.resumeEpisodeId,
              // ⚠️ **不传 `resume: true`**：宫格点集一律从 0 起播（显式选集 = 重看）。
              //    「继续观看」的续播入口只在主按钮（`openPrimary`）与观看历史列表上。
              onTap: _logic.openEpisode,
            )
          else
            _EmptyEpisodes(onReload: _logic.load),
        ],
      ),
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 返回浮层
// ═══════════════════════════════════════════════════════════════════════════

/// 返回浮层（稿子 `.float-bar`：本页无底栏，返回键浮在封面主视觉上；滚动后吸顶并出剧名）。
///
/// ⚠️ **右上角是举报入口**（产品口径 2026-10）：原推荐流互动栏的「更多 → 举报」已移除，
/// 举报统一收到本页，目标是**整部剧**（`ReportTargetType.drama`）。
/// [onReport] 为 null（详情未加载 / 20601）时**不渲染**这颗按钮 —— 没有可举报的对象。
class _FloatBar extends StatelessWidget {
  const _FloatBar({
    required this.stuck,
    required this.title,
    required this.topInset,
    required this.onBack,
    required this.onReport,
  });

  final bool stuck;
  final String title;
  final double topInset;
  final VoidCallback onBack;

  /// 右上角「举报本剧」；详情不可用（加载中 / 不存在）时为 null。
  final VoidCallback? onReport;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: EdgeInsets.fromLTRB(
        YemeiSpacing.compact,
        topInset + YemeiSpacing.xs,
        YemeiSpacing.compact,
        YemeiSpacing.snug,
      ),
      decoration: BoxDecoration(
        color: stuck ? YemeiColors.ink.withValues(alpha: 0.86) : null,
        border: Border(
          bottom: BorderSide(
            color: stuck ? YemeiColors.line : Colors.transparent,
          ),
        ),
      ),
      child: SizedBox(
        height: 44,
        child: Row(
          children: [
            InkWell(
              onTap: onBack,
              customBorder: const CircleBorder(),
              child: Container(
                width: 40,
                height: 40,
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  color: YemeiColors.ink.withValues(alpha: 0.58),
                  shape: BoxShape.circle,
                  border: Border.all(
                    color: YemeiColors.line.withValues(alpha: 0.76),
                  ),
                ),
                child: const Icon(
                  Icons.chevron_left,
                  size: 24,
                  color: YemeiColors.text,
                ),
              ),
            ),
            Expanded(
              child: AnimatedOpacity(
                opacity: stuck ? 1 : 0,
                duration: const Duration(milliseconds: 220),
                child: Text(
                  title,
                  textAlign: TextAlign.center,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    color: YemeiColors.text,
                    fontSize: 15,
                    letterSpacing: 15 * 0.04,
                  ),
                ),
              ),
            ),
            // 右端原本是 `SizedBox(width: 44)` 占位（让剧名居中）—— 现在由举报入口占这一格，
            // 尺寸与左侧返回键相同，标题的居中关系不变。
            if (onReport == null)
              const SizedBox(width: 44)
            else
              _FloatBarAction(
                buttonKey: const Key('detail-report'),
                icon: Icons.flag_outlined,
                onTap: onReport!,
              ),
          ],
        ),
      ),
    );
  }
}

/// 返回浮层右端的圆形图标动作（尺寸/描边与左侧返回键一致）。
///
/// 图标按钮**没有可见文字** → 补一个 `Semantics(label:)`，否则读屏用户只听到「按钮」。
class _FloatBarAction extends StatelessWidget {
  const _FloatBarAction({
    required this.buttonKey,
    required this.icon,
    required this.onTap,
  });

  final Key buttonKey;
  final IconData icon;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      label: '举报',
      button: true,
      child: InkWell(
        key: buttonKey,
        onTap: onTap,
        customBorder: const CircleBorder(),
        child: Container(
          width: 40,
          height: 40,
          alignment: Alignment.center,
          decoration: BoxDecoration(
            color: YemeiColors.ink.withValues(alpha: 0.58),
            shape: BoxShape.circle,
            border: Border.all(
              color: YemeiColors.line.withValues(alpha: 0.76),
            ),
          ),
          child: Icon(icon, size: 22, color: YemeiColors.text),
        ),
      ),
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 封面主视觉
// ═══════════════════════════════════════════════════════════════════════════

class _Hero extends StatelessWidget {
  const _Hero({required this.detail});

  final DramaDetail detail;

  @override
  Widget build(BuildContext context) {
    final topInset = MediaQuery.paddingOf(context).top;
    final cover = detail.cover;
    return Container(
      decoration: const BoxDecoration(
        border: Border(bottom: BorderSide(color: YemeiColors.line)),
      ),
      child: Stack(
        children: [
          // 模糊封面底（稿子 `.hero-bg`：blur(30px) + 降饱和/降亮）
          if (cover != null && cover.isNotEmpty)
            Positioned.fill(
              child: ClipRect(
                child: ImageFiltered(
                  imageFilter: ImageFilter.blur(sigmaX: 30, sigmaY: 30),
                  child: Image.network(
                    cover,
                    fit: BoxFit.cover,
                    errorBuilder: (_, _, _) => const SizedBox.shrink(),
                  ),
                ),
              ),
            ),
          // 压暗遮罩：近似稿子 `saturate(.6) brightness(.66)` + 180° 渐变
          Positioned.fill(
            child: DecoratedBox(
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  begin: Alignment.topCenter,
                  end: Alignment.bottomCenter,
                  colors: [
                    YemeiColors.ink.withValues(alpha: 0.56),
                    YemeiColors.ink.withValues(alpha: 0.82),
                    YemeiColors.ink,
                  ],
                  stops: const [0, 0.58, 1],
                ),
              ),
            ),
          ),
          Padding(
            padding: EdgeInsets.fromLTRB(
              YemeiSpacing.md,
              topInset + YemeiSpacing.huge,
              YemeiSpacing.md,
              YemeiSpacing.lg,
            ),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                _Poster(url: cover),
                const SizedBox(width: YemeiSpacing.md),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        detail.title,
                        maxLines: 3,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                          color: YemeiColors.text,
                          fontSize: 22,
                          height: 1.3,
                          letterSpacing: 22 * 0.01,
                        ),
                      ),
                      if ((detail.categoryName ?? '').isNotEmpty)
                        Padding(
                          padding: const EdgeInsets.only(
                            top: YemeiSpacing.xs,
                          ),
                          child: Text(
                            detail.categoryName!,
                            style: const TextStyle(
                              color: YemeiColors.muted,
                              fontSize: 12,
                              letterSpacing: 12 * 0.04,
                            ),
                          ),
                        ),
                      if (detail.tags.isNotEmpty)
                        Padding(
                          padding: const EdgeInsets.only(
                            top: YemeiSpacing.roomy,
                          ),
                          child: Wrap(
                            spacing: YemeiSpacing.snug,
                            runSpacing: YemeiSpacing.snug,
                            children: [
                              for (final tag in detail.tags)
                                _TagPill(name: tag.name),
                            ],
                          ),
                        ),
                      Padding(
                        padding: const EdgeInsets.only(top: YemeiSpacing.compact),
                        child: Wrap(
                          spacing: YemeiSpacing.roomy,
                          crossAxisAlignment: WrapCrossAlignment.center,
                          children: [
                            if (detail.finishStatus != null)
                              _StatusPill(status: detail.finishStatus!),
                            Text(
                              '播放 ${_formatCount(detail.playCount)}',
                              style: const TextStyle(
                                color: YemeiColors.muted,
                                fontSize: 12,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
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

/// 海报（118 宽、3:4、12 圆角 + `--shade` 投影 —— D18 点名的 4 处真实用法之一）。
class _Poster extends StatelessWidget {
  const _Poster({required this.url});

  final String? url;

  @override
  Widget build(BuildContext context) {
    final placeholder = Container(
      color: YemeiColors.raised,
      alignment: Alignment.center,
      child: const Icon(
        Icons.movie_outlined,
        size: 24,
        color: YemeiColors.muted,
      ),
    );
    return SizedBox(
      width: 118,
      child: DecoratedBox(
        decoration: BoxDecoration(
          borderRadius: YemeiRadius.card,
          boxShadow: const [
            BoxShadow(
              color: YemeiColors.shade,
              blurRadius: 34,
              offset: Offset(0, 18),
            ),
          ],
        ),
        child: AspectRatio(
          aspectRatio: 300 / 412,
          child: Container(
            clipBehavior: Clip.antiAlias,
            decoration: BoxDecoration(
              borderRadius: YemeiRadius.card,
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
        ),
      ),
    );
  }
}

class _TagPill extends StatelessWidget {
  const _TagPill({required this.name});

  final String name;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(
        horizontal: YemeiSpacing.snug + 3,
        vertical: 3,
      ),
      decoration: BoxDecoration(
        borderRadius: YemeiRadius.circle,
        border: Border.all(color: YemeiColors.line),
      ),
      child: Text(
        name,
        style: const TextStyle(color: YemeiColors.silver, fontSize: 11),
      ),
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
        horizontal: YemeiSpacing.snug + 2,
        vertical: YemeiSpacing.hair,
      ),
      decoration: BoxDecoration(
        color: finished ? YemeiColors.quiet : YemeiColors.accentSoft,
        borderRadius: YemeiRadius.all(YemeiRadius.badge),
      ),
      child: Text(
        finished ? '已完结' : '连载中',
        style: TextStyle(
          color: finished ? YemeiColors.muted : YemeiColors.text,
          fontSize: 11,
          height: 1.5,
        ),
      ),
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 简介 / 剧集信息
// ═══════════════════════════════════════════════════════════════════════════

class _Block extends StatelessWidget {
  const _Block({required this.children, this.title, this.trailing});

  final String? title;
  final Widget? trailing;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(
        horizontal: YemeiSpacing.md,
        vertical: YemeiSpacing.lg,
      ),
      decoration: const BoxDecoration(
        border: Border(bottom: BorderSide(color: YemeiColors.line)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (title != null)
            Padding(
              padding: const EdgeInsets.only(bottom: YemeiSpacing.compact),
              child: Row(
                children: [
                  Text(
                    title!,
                    style: const TextStyle(
                      color: YemeiColors.text,
                      fontSize: 16,
                      letterSpacing: 16 * 0.03,
                    ),
                  ),
                  const Spacer(),
                  ?trailing,
                ],
              ),
            ),
          ...children,
        ],
      ),
    );
  }
}

/// 剧情简介：默认 3 行折叠，可展开/收起。
class _SynopsisBlock extends StatelessWidget {
  const _SynopsisBlock({
    required this.description,
    required this.expanded,
    required this.onToggle,
  });

  final String description;
  final bool expanded;
  final VoidCallback onToggle;

  @override
  Widget build(BuildContext context) {
    return _Block(
      title: '剧情简介',
      children: [
        Text(
          description,
          maxLines: expanded ? null : 3,
          overflow: expanded ? TextOverflow.visible : TextOverflow.ellipsis,
          style: const TextStyle(
            color: YemeiColors.silver,
            fontSize: 14,
            height: 1.72,
          ),
        ),
        Align(
          alignment: Alignment.centerLeft,
          child: TextButton(
            key: const Key('detail-synopsis-toggle'),
            onPressed: onToggle,
            style: TextButton.styleFrom(
              minimumSize: const Size(0, 44),
              padding: const EdgeInsets.symmetric(horizontal: YemeiSpacing.xs),
              foregroundColor: YemeiColors.silver,
            ),
            child: Text(expanded ? '收起' : '展开全部'),
          ),
        ),
      ],
    );
  }
}

/// 剧集信息（稿子 `.commerce`：3 格）。
///
/// ⚠️ 「集数」取 `episodes.length`，**不是** `totalEpisodes`（后者可能更大）。
class _CommerceBlock extends StatelessWidget {
  const _CommerceBlock({required this.detail});

  final DramaDetail detail;

  @override
  Widget build(BuildContext context) {
    return _Block(
      title: '剧集信息',
      children: [
        Row(
          children: [
            Expanded(
              child: _CommerceCell(
                label: '集数',
                prefix: '共 ',
                value: '${detail.episodes.length}',
                suffix: ' 集',
              ),
            ),
            const SizedBox(width: YemeiSpacing.roomy),
            Expanded(
              child: _CommerceCell(
                label: '免费试看',
                prefix: '前 ',
                value: '${detail.freeEpisodeCount}',
                suffix: ' 集免费',
              ),
            ),
            const SizedBox(width: YemeiSpacing.roomy),
            Expanded(
              child: _CommerceCell(
                label: '单集解锁',
                value: '${detail.episodePriceCoin}',
                // ⚠️ `vipPriceCoin` 是服务端算好的会员折后价（**不自己乘折扣**）；
                //    老服务端不返回 → `null`，退回只显示原价。
                //    `0` 由 `memberPriceText` 收敛成「会员免费」，**不印「会员 0 金币」**。
                suffix: detail.vipPriceCoin != null &&
                        detail.vipPriceCoin! < detail.episodePriceCoin
                    ? ' 金币 · ${memberPriceText(detail.vipPriceCoin!)}'
                    : ' 金币',
              ),
            ),
          ],
        ),
      ],
    );
  }
}

class _CommerceCell extends StatelessWidget {
  const _CommerceCell({
    required this.label,
    required this.value,
    this.prefix = '',
    this.suffix = '',
  });

  final String label;
  final String value;
  final String prefix;
  final String suffix;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(
        horizontal: YemeiSpacing.xs,
        vertical: YemeiSpacing.compact,
      ),
      decoration: BoxDecoration(
        color: YemeiColors.surface,
        borderRadius: YemeiRadius.all(YemeiRadius.medium),
        border: Border.all(color: YemeiColors.line),
      ),
      child: Column(
        children: [
          Text(
            label,
            style: const TextStyle(
              color: YemeiColors.muted,
              fontSize: 11,
              letterSpacing: 11 * 0.08,
            ),
          ),
          const SizedBox(height: YemeiSpacing.snug),
          Text.rich(
            TextSpan(
              style: const TextStyle(
                color: YemeiColors.silver,
                fontSize: 13,
                height: 1.4,
              ),
              children: [
                if (prefix.isNotEmpty) TextSpan(text: prefix),
                TextSpan(
                  text: value,
                  style: YemeiTypography.monoOf(fontSize: 13),
                ),
                if (suffix.isNotEmpty) TextSpan(text: suffix),
              ],
            ),
            textAlign: TextAlign.center,
          ),
        ],
      ),
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 选集宫格
// ═══════════════════════════════════════════════════════════════════════════

class _EpisodeGridBlock extends StatelessWidget {
  const _EpisodeGridBlock({
    required this.episodes,
    required this.resumeEpisodeId,
    required this.onTap,
  });

  final List<EpisodeItem> episodes;
  final int? resumeEpisodeId;
  final void Function(EpisodeItem episode) onTap;

  @override
  Widget build(BuildContext context) {
    return _Block(
      title: '选集',
      trailing: Text(
        '共 ${episodes.length} 集',
        style: YemeiTypography.monoOf(
          fontSize: 12,
          color: YemeiColors.muted,
        ),
      ),
      children: [
        Padding(
          padding: const EdgeInsets.only(bottom: YemeiSpacing.compact),
          child: Wrap(
            spacing: YemeiSpacing.cozy,
            runSpacing: YemeiSpacing.snug,
            children: [
              const _LegendItem(label: '可播放'),
              const _LegendItem(label: '需解锁', tone: _LegendTone.locked),
              if (resumeEpisodeId != null)
                const _LegendItem(label: '续播', tone: _LegendTone.resume),
            ],
          ),
        ),
        GridView.builder(
          key: const Key('detail-episode-grid'),
          shrinkWrap: true,
          physics: const NeverScrollableScrollPhysics(),
          itemCount: episodes.length,
          gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
            crossAxisCount: 5,
            mainAxisSpacing: YemeiSpacing.roomy,
            crossAxisSpacing: YemeiSpacing.roomy,
            mainAxisExtent: 48,
          ),
          itemBuilder: (context, index) {
            final episode = episodes[index];
            return _EpisodeCell(
              episode: episode,
              current: episode.id == resumeEpisodeId,
              onTap: () => onTap(episode),
            );
          },
        ),
      ],
    );
  }
}

enum _LegendTone { playable, locked, resume }

class _LegendItem extends StatelessWidget {
  const _LegendItem({required this.label, this.tone = _LegendTone.playable});

  final String label;
  final _LegendTone tone;

  @override
  Widget build(BuildContext context) {
    final color = switch (tone) {
      _LegendTone.playable => YemeiColors.raised,
      _LegendTone.locked => YemeiColors.quiet,
      _LegendTone.resume => YemeiColors.accent,
    };
    final borderColor = switch (tone) {
      _LegendTone.playable => YemeiColors.line,
      _LegendTone.locked => YemeiColors.line,
      _LegendTone.resume => YemeiColors.accent,
    };
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Container(
          width: 9,
          height: 9,
          decoration: BoxDecoration(
            color: color,
            // 稿子 `.ep-dot` 是 3px；圆角阶梯无 3 档 → 就近收敛到 `progress`(2)
            borderRadius: YemeiRadius.all(YemeiRadius.progress),
            border: Border.all(color: borderColor),
          ),
        ),
        const SizedBox(width: YemeiSpacing.snug),
        Text(
          label,
          style: const TextStyle(color: YemeiColors.muted, fontSize: 11),
        ),
      ],
    );
  }
}

/// 单个选集格：集号 + 加锁标记；**续播集高亮**。
///
/// ⚠️ 锁只信 `canPlay`（`isFree` 只用于服务端计算 canPlay，客户端不自行推导）。
/// ⚠️ **缺号不补位**：宫格只按 `episodes` 数组渲染（增量集未过审时集号会跳号）。
class _EpisodeCell extends StatelessWidget {
  const _EpisodeCell({
    required this.episode,
    required this.current,
    required this.onTap,
  });

  final EpisodeItem episode;
  final bool current;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final locked = !episode.canPlay;
    final background = current
        ? YemeiColors.accent
        : (locked ? YemeiColors.quiet : YemeiColors.raised);
    final borderColor = current
        ? YemeiColors.accent
        : YemeiColors.line;
    final textColor = current
        ? YemeiColors.text
        : (locked ? YemeiColors.muted : YemeiColors.text);
    return InkWell(
      key: Key('detail-ep-${episode.epNo}'),
      onTap: onTap,
      borderRadius: YemeiRadius.card,
      child: Container(
        alignment: Alignment.center,
        decoration: BoxDecoration(
          color: background,
          borderRadius: YemeiRadius.card,
          border: Border.all(color: borderColor),
        ),
        child: Stack(
          children: [
            Center(
              child: Text(
                '${episode.epNo}',
                style: YemeiTypography.monoOf(
                  fontSize: 14,
                  color: textColor,
                  fontWeight: current ? FontWeight.w600 : FontWeight.w500,
                ),
              ),
            ),
            if (locked)
              Positioned(
                top: 5,
                right: 5,
                child: Icon(
                  Icons.lock_outline,
                  size: 11,
                  color: textColor,
                ),
              ),
          ],
        ),
      ),
    );
  }
}

/// 剧在架但暂无可播集（增量集未过审）：隐藏主按钮与宫格，**收藏仍可用**。
class _EmptyEpisodes extends StatelessWidget {
  const _EmptyEpisodes({required this.onReload});

  final Future<void> Function() onReload;

  @override
  Widget build(BuildContext context) {
    return Padding(
      key: const Key('detail-empty-episodes'),
      padding: const EdgeInsets.symmetric(
        horizontal: YemeiSpacing.xl,
        vertical: YemeiSpacing.xl,
      ),
      child: Column(
        children: [
          const Icon(
            Icons.smart_display_outlined,
            size: 34,
            color: YemeiColors.muted,
          ),
          const SizedBox(height: YemeiSpacing.compact),
          const Text(
            '暂无剧集',
            style: TextStyle(
              color: YemeiColors.text,
              fontSize: 17,
              letterSpacing: 17 * 0.04,
            ),
          ),
          const SizedBox(height: YemeiSpacing.compact),
          const Text(
            '这部剧已经上架，剧集还在审核中，敬请期待。',
            textAlign: TextAlign.center,
            style: TextStyle(
              color: YemeiColors.muted,
              fontSize: 13,
              height: 1.65,
            ),
          ),
          const SizedBox(height: YemeiSpacing.lg),
          OutlinedButton(
            onPressed: onReload,
            style: _outlineButtonStyle,
            child: const Text('重新加载'),
          ),
        ],
      ),
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 底部操作栏
// ═══════════════════════════════════════════════════════════════════════════

class _CtaBar extends StatelessWidget {
  const _CtaBar({required this.state, required this.logic});

  final DramaDetailState state;
  final DramaDetailLogic logic;

  @override
  Widget build(BuildContext context) {
    // ⚠️ 自持 Obx：收藏态是本页**局部可变**的（切换后不等详情刷新），
    //    而 observable 的读取必须发生在这个 widget 自己的 build 里才被 GetX 追踪。
    return Obx(() {
    final bottomInset = MediaQuery.paddingOf(context).bottom;
    final resume = state.resumeEpisode;
    final solo = !state.hasEpisodes;
    // ⚠️ 三态：null = 未登录/未知 → 只按「未收藏」默认态渲染，**绝不显示已收藏**
    final favorited = state.isFavorite == true;
    final favoriteBusy = state.favoriteSubmitting.value;
    // 收藏数：动作后以 c06 响应为准，动作前用 c03 详情的初值（详情没加载完时为 null → 不显示数字）
    final favoriteCount = state.favoriteCount;
    return Container(
      padding: EdgeInsets.fromLTRB(
        YemeiSpacing.md,
        YemeiSpacing.roomy,
        YemeiSpacing.md,
        YemeiSpacing.compact + bottomInset,
      ),
      decoration: BoxDecoration(
        color: YemeiColors.surface.withValues(alpha: 0.94),
        border: const Border(top: BorderSide(color: YemeiColors.line)),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (resume != null && state.resumeProgressMs != null)
            Padding(
              padding: const EdgeInsets.only(bottom: YemeiSpacing.xs),
              child: Text(
                '上次看到 第 ${resume.epNo} 集 · '
                '${_formatDuration(state.resumeProgressMs!)}',
                style: const TextStyle(
                  color: YemeiColors.muted,
                  fontSize: 12,
                ),
              ),
            ),
          Row(
            children: [
              // solo（无剧集）时收藏占满整行；否则按内容宽度（稿子 `.cta-bar.is-solo`）
              if (solo)
                Expanded(
                  child: _FavoriteButton(
                    favorited: favorited,
                    busy: favoriteBusy,
                    count: favoriteCount,
                    onTap: logic.toggleFavorite,
                  ),
                )
              else ...[
                _FavoriteButton(
                  favorited: favorited,
                  busy: favoriteBusy,
                  count: favoriteCount,
                  onTap: logic.toggleFavorite,
                ),
                const SizedBox(width: YemeiSpacing.roomy),
                Expanded(
                  child: ElevatedButton(
                    key: const Key('detail-main-cta'),
                    onPressed: logic.openPrimary,
                    style: ElevatedButton.styleFrom(
                      backgroundColor: YemeiColors.accent,
                      foregroundColor: YemeiColors.text,
                      minimumSize: const Size.fromHeight(44),
                      shape: const RoundedRectangleBorder(
                        borderRadius: YemeiRadius.card,
                      ),
                      textStyle: const TextStyle(
                        fontSize: 14,
                        fontWeight: FontWeight.w500,
                      ),
                    ),
                    child: Text(
                      resume == null ? '开始观看' : '继续观看 · 第 ${resume.epNo} 集',
                    ),
                  ),
                ),
              ],
            ],
          ),
        ],
      ),
    );
    });
  }
}

/// 收藏按钮（稿子 `.fav-btn`：描边 + 心形；已收藏时酒红描边 + 实心）。
///
/// 稿子的 `.fav-count`（收藏数）来自 **c03 详情的 `favoriteCount`**，而不是 c06 ——
/// c06 的收藏接口**只在动作之后**才回计数，光靠它进页面时永远没有数字。
class _FavoriteButton extends StatelessWidget {
  const _FavoriteButton({
    required this.favorited,
    required this.onTap,
    this.count,
    this.busy = false,
  });

  final bool favorited;
  final VoidCallback onTap;

  /// 整剧收藏总数。`null` = 详情尚未加载出来 → **不显示数字**
  /// （**不要**用 `?? 0` 顶上，那会显示成「0 人收藏」）。
  final int? count;

  /// 请求在途（防连点：按钮置灰）。
  final bool busy;

  @override
  Widget build(BuildContext context) {
    final count = this.count;
    return OutlinedButton(
      key: const Key('detail-favorite'),
      onPressed: busy ? null : onTap,
      style: OutlinedButton.styleFrom(
        minimumSize: const Size(0, 44),
        padding: const EdgeInsets.symmetric(horizontal: YemeiSpacing.cozy),
        foregroundColor: YemeiColors.text,
        side: BorderSide(
          color: favorited ? YemeiColors.accentHover : YemeiColors.line,
        ),
        shape: const RoundedRectangleBorder(borderRadius: YemeiRadius.card),
        textStyle: const TextStyle(fontSize: 14),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(
            favorited ? Icons.favorite : Icons.favorite_border,
            size: 19,
            color: favorited ? YemeiColors.accentHover : YemeiColors.silver,
          ),
          const SizedBox(width: YemeiSpacing.snug + 1),
          Text(favorited ? '已收藏' : '收藏'),
          if (count != null) ...[
            const SizedBox(width: YemeiSpacing.snug),
            Text(
              // ⚠️ 用**本页**的 `_formatCount`，不要用 play 模块的 `formatCount`：
              //    两份实现**故意不同**，各自逐字对齐自己的 OD 稿
              //    （本页稿 `content_drama_detail.html:698`：亿 `toFixed(2)`、万 `toFixed(1)`、无空格；
              //     play / ranking 的稿各有各的写法，见各自文件注释）。
              _formatCount(count),
              key: const Key('detail-favorite-count'),
              style: const TextStyle(
                fontSize: 12,
                color: YemeiColors.silver,
              ),
            ),
          ],
        ],
      ),
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 骨架 / 错误 / 不存在
// ═══════════════════════════════════════════════════════════════════════════

/// 骨架（静态，无扫光动画 —— 理由同 `TheaterView` 类注释）。
class _DetailSkeleton extends StatelessWidget {
  const _DetailSkeleton();

  @override
  Widget build(BuildContext context) {
    final topInset = MediaQuery.paddingOf(context).top;
    return Padding(
      key: const Key('detail-skeleton'),
      padding: EdgeInsets.fromLTRB(
        YemeiSpacing.md,
        topInset + YemeiSpacing.huge,
        YemeiSpacing.md,
        YemeiSpacing.lg,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              _skBox(118, 162, YemeiRadius.container),
              const SizedBox(width: YemeiSpacing.md),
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
          const SizedBox(height: YemeiSpacing.lg),
          _skLine(double.infinity),
          const SizedBox(height: YemeiSpacing.xs),
          _skLine(220),
          const SizedBox(height: YemeiSpacing.lg),
          Row(
            children: List.generate(
              5,
              (_) => Expanded(
                child: Padding(
                  padding: const EdgeInsets.only(right: YemeiSpacing.roomy),
                  child: _skBox(double.infinity, 48, YemeiRadius.container),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  static Widget _skBox(double width, double height, double radius) => Container(
    width: width,
    height: height,
    decoration: BoxDecoration(
      color: YemeiColors.quiet,
      borderRadius: YemeiRadius.all(radius),
    ),
  );

  static Widget _skLine(double width) => _skBox(
    width,
    12,
    YemeiRadius.badge,
  );
}

/// 网络异常 / 5xx（骨架保留 + 重试）。
class _NetError extends StatelessWidget {
  const _NetError({required this.message, required this.onRetry});

  final String message;
  final Future<void> Function() onRetry;

  @override
  Widget build(BuildContext context) {
    return Padding(
      key: const Key('detail-net-error'),
      padding: const EdgeInsets.symmetric(
        horizontal: YemeiSpacing.xl,
        vertical: YemeiSpacing.lg,
      ),
      child: Column(
        children: [
          Text(
            message,
            textAlign: TextAlign.center,
            style: const TextStyle(
              color: YemeiColors.text,
              fontSize: 14,
              height: 1.55,
            ),
          ),
          const SizedBox(height: YemeiSpacing.compact),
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

/// 已有内容时的错误条（保留内容 + 重试）。
class _InlineError extends StatelessWidget {
  const _InlineError({required this.message, required this.onRetry});

  final String message;
  final Future<void> Function() onRetry;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(
        YemeiSpacing.md,
        YemeiSpacing.compact,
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

/// `20601`：剧不存在 / 已下架 —— **不渲染任何剧数据**。
class _NotFound extends StatelessWidget {
  const _NotFound({required this.message, required this.onBack});

  final String message;
  final VoidCallback onBack;

  @override
  Widget build(BuildContext context) {
    return Padding(
      key: const Key('detail-not-found'),
      padding: const EdgeInsets.symmetric(horizontal: YemeiSpacing.xl),
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          const Icon(Icons.error_outline, size: 34, color: YemeiColors.muted),
          const SizedBox(height: YemeiSpacing.compact),
          Text(
            message,
            textAlign: TextAlign.center,
            style: const TextStyle(
              color: YemeiColors.text,
              fontSize: 17,
              letterSpacing: 17 * 0.04,
            ),
          ),
          const SizedBox(height: YemeiSpacing.compact),
          const Text(
            '链接可能已失效，返回上一页看看别的剧。',
            textAlign: TextAlign.center,
            style: TextStyle(
              color: YemeiColors.muted,
              fontSize: 13,
              height: 1.65,
            ),
          ),
          const SizedBox(height: YemeiSpacing.lg),
          OutlinedButton(
            onPressed: onBack,
            style: _outlineButtonStyle,
            child: const Text('返回上一页'),
          ),
        ],
      ),
    );
  }
}

const _outlineButtonStyle = ButtonStyle(
  minimumSize: WidgetStatePropertyAll(Size(0, 44)),
  shape: WidgetStatePropertyAll(
    RoundedRectangleBorder(borderRadius: YemeiRadius.card),
  ),
);

/// 播放量 / 收藏数格式化（稿子 `formatCount`）。
String _formatCount(int count) {
  if (count >= 100000000) {
    final value = count / 100000000;
    final text = value.toStringAsFixed(2);
    final trimmed = text
        .replaceAll(RegExp(r'0+$'), '')
        .replaceAll(RegExp(r'\.$'), '');
    return '$trimmed亿';
  }
  if (count >= 10000) {
    final value = count / 10000;
    final text = value.toStringAsFixed(1);
    return '${text.endsWith('.0') ? text.substring(0, text.length - 2) : text}万';
  }
  return '$count';
}

/// 毫秒 → `mm:ss`（稿子 `formatDuration`）。
String _formatDuration(int milliseconds) {
  final total = (milliseconds / 1000).round();
  final minutes = total ~/ 60;
  final seconds = total % 60;
  final mm = minutes < 10 ? '0$minutes' : '$minutes';
  final ss = seconds < 10 ? '0$seconds' : '$seconds';
  return '$mm:$ss';
}
