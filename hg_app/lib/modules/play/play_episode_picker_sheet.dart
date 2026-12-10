import 'package:flutter/material.dart';

import '../../core/format/money.dart';
import '../../core/network/models/content_models.dart';
import '../../core/theme/yemei_colors.dart';
import '../../core/theme/yemei_radius.dart';
import '../../core/theme/yemei_spacing.dart';

/// 选集面板（`specs/play_episode_picker.yaml`，设计稿
/// `design/od/play_episode_picker.html`）。
///
/// ⚠️ 四条硬线（照规格，别"顺手简化"）：
/// 1. **集号与 `episodes` 数组完全一致** —— 数组里没有的集号一个都不出现，
///    绝不用 `totalEpisodes` 补位（数组只含已上线集，集号可能不连续）；
/// 2. **锁标记只信 `canPlay`**，不用 `isFree` 自行推断；
/// 3. 打开面板要**滚动定位到当前集**并高亮；
/// 4. 空数组 → 空态，**不生成占位集号**。
class PlayEpisodePickerSheet extends StatefulWidget {
  const PlayEpisodePickerSheet({
    super.key,
    required this.episodes,
    required this.currentEpisodeId,
    required this.dramaTitle,
    required this.loading,
    required this.error,
    required this.freeEpisodeCount,
    required this.episodePriceCoin,
    this.vipPriceCoin,
    required this.onSelect,
    required this.onClose,
    required this.onRetry,
  });

  final List<EpisodeItem> episodes;
  final int? currentEpisodeId;
  final String dramaTitle;
  final bool loading;
  final String? error;

  /// 仅供「前 M 集免费 · 单集 X 金币」这类说明性文案。
  final int freeEpisodeCount;
  final int episodePriceCoin;

  /// 会员折后单价（**金币，服务端已取整**，来自 c03 详情 —— 与 [episodePriceCoin] 同源）。
  ///
  /// ⚠️ 客户端**不自己乘折扣**；老服务端不返回 → `null`，说明行退回只显示原价。
  final int? vipPriceCoin;

  final void Function(EpisodeItem episode) onSelect;
  final VoidCallback onClose;
  final VoidCallback onRetry;

  @override
  State<PlayEpisodePickerSheet> createState() => _PlayEpisodePickerSheetState();
}

class _PlayEpisodePickerSheetState extends State<PlayEpisodePickerSheet> {
  /// 默认正序（规格 `interactions`：仅改变渲染顺序，不改变数据）。
  bool _descending = false;
  final _scroll = ScrollController();

  /// 宫格：5 列、单元格最小高 48、间距 8（照设计稿 `.epgrid`）。
  static const int _columns = 5;
  static const double _cellExtent = 48 + YemeiSpacing.unit;

  List<EpisodeItem> get _ordered {
    final list = [...widget.episodes];
    list.sort((a, b) => _descending ? b.epNo.compareTo(a.epNo) : a.epNo.compareTo(b.epNo));
    return list;
  }

  @override
  void initState() {
    super.initState();
    // 打开面板时滚动定位到当前集（规格 `initial`）
    WidgetsBinding.instance.addPostFrameCallback((_) => _scrollToCurrent());
  }

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  void _scrollToCurrent() {
    if (!_scroll.hasClients) return;
    final list = _ordered;
    final index = list.indexWhere((e) => e.id == widget.currentEpisodeId);
    if (index < 0) return;
    final row = index ~/ _columns;
    final target = (row * _cellExtent).clamp(
      0.0,
      _scroll.position.maxScrollExtent,
    );
    _scroll.jumpTo(target);
  }

  @override
  Widget build(BuildContext context) {
    final episodes = _ordered;
    final unlocked = widget.episodes.where((e) => e.canPlay).length;
    final locked = widget.episodes.length - unlocked;

    return Positioned.fill(
      key: const Key('play-picker-backdrop'),
      child: GestureDetector(
        onTap: widget.onClose,
        child: ColoredBox(
          color: YemeiColors.scrim,
          child: Align(
            alignment: Alignment.bottomCenter,
            child: GestureDetector(
              onTap: () {},
              child: Container(
                key: const Key('play-picker'),
                constraints: BoxConstraints(
                  maxHeight: MediaQuery.sizeOf(context).height * 0.72,
                ),
                padding: const EdgeInsets.fromLTRB(
                  YemeiSpacing.md,
                  YemeiSpacing.unit,
                  YemeiSpacing.md,
                  YemeiSpacing.compact,
                ),
                decoration: const BoxDecoration(
                  color: YemeiColors.surface,
                  borderRadius: YemeiRadius.sheet,
                ),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Center(
                      child: Container(
                        width: 36,
                        height: 4,
                        decoration: BoxDecoration(
                          color: YemeiColors.line,
                          borderRadius:
                              BorderRadius.circular(YemeiRadius.progress),
                        ),
                      ),
                    ),
                    const SizedBox(height: YemeiSpacing.compact),
                    _buildHeader(unlocked: unlocked, locked: locked),
                    const SizedBox(height: YemeiSpacing.compact),
                    Flexible(child: _buildGridHost(episodes)),
                    const SizedBox(height: YemeiSpacing.compact),
                    _buildLegend(),
                    const SizedBox(height: YemeiSpacing.unit),
                    SizedBox(
                      width: double.infinity,
                      child: OutlinedButton(
                        key: const Key('play-picker-close'),
                        onPressed: widget.onClose,
                        style: OutlinedButton.styleFrom(
                          foregroundColor: YemeiColors.text,
                          side: const BorderSide(color: YemeiColors.line),
                          minimumSize: const Size.fromHeight(44),
                          shape: RoundedRectangleBorder(
                            borderRadius:
                                BorderRadius.circular(YemeiRadius.control),
                          ),
                        ),
                        child: const Text('关闭'),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildHeader({required int unlocked, required int locked}) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                '选集',
                style: Theme.of(context).textTheme.headlineSmall,
              ),
            ),
            Text(
              // ⚠️ 集数是**数组长度**，不是 totalEpisodes
              '共 ${widget.episodes.length} 集',
              key: const Key('play-picker-count'),
              style: const TextStyle(color: YemeiColors.muted, fontSize: 12.5),
            ),
          ],
        ),
        const SizedBox(height: YemeiSpacing.hair),
        Text(
          widget.episodes.isEmpty
              ? '暂无剧集'
              : '前 ${widget.freeEpisodeCount} 集免费 · 单集 ${widget.episodePriceCoin} 金币'
                  // ⚠️ `vipPriceCoin == 0`（0 折剧）由 `memberPriceText` 写成
                  //    「会员免费」，**不印「会员 0 金币」**
                  '${widget.vipPriceCoin != null && widget.vipPriceCoin! < widget.episodePriceCoin ? ' · ${memberPriceText(widget.vipPriceCoin!)}' : ''}',
          style: const TextStyle(color: YemeiColors.muted, fontSize: 12.5),
        ),
        const SizedBox(height: YemeiSpacing.unit),
        Row(
          children: [
            Expanded(
              child: Text(
                '已解锁 $unlocked · 未解锁 $locked',
                key: const Key('play-picker-summary'),
                style: const TextStyle(
                  color: YemeiColors.muted,
                  fontSize: 12.5,
                ),
              ),
            ),
            _OrderToggle(
              descending: _descending,
              onChanged: (value) => setState(() => _descending = value),
            ),
          ],
        ),
      ],
    );
  }

  Widget _buildGridHost(List<EpisodeItem> episodes) {
    if (widget.loading && widget.episodes.isEmpty) {
      return GridView.builder(
        key: const Key('play-picker-skeleton'),
        controller: _scroll,
        gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
          crossAxisCount: _columns,
          mainAxisSpacing: YemeiSpacing.unit,
          crossAxisSpacing: YemeiSpacing.unit,
          mainAxisExtent: 48,
        ),
        itemCount: 15,
        itemBuilder: (_, _) => Container(
          decoration: BoxDecoration(
            color: YemeiColors.quiet,
            borderRadius: BorderRadius.circular(YemeiRadius.container),
          ),
        ),
      );
    }

    if (widget.error != null && widget.episodes.isEmpty) {
      return Padding(
        key: const Key('play-picker-error'),
        padding: const EdgeInsets.symmetric(vertical: YemeiSpacing.xl),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              widget.error!,
              textAlign: TextAlign.center,
              style: const TextStyle(color: YemeiColors.muted, fontSize: 13),
            ),
            const SizedBox(height: YemeiSpacing.md),
            OutlinedButton(
              key: const Key('play-picker-retry'),
              onPressed: widget.onRetry,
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

    if (episodes.isEmpty) {
      // 空态：**不生成占位集号**
      return const Padding(
        key: Key('play-picker-empty'),
        padding: EdgeInsets.symmetric(vertical: YemeiSpacing.xxl),
        child: Center(
          child: Text(
            '暂无剧集，敬请期待',
            style: TextStyle(color: YemeiColors.muted, fontSize: 13),
          ),
        ),
      );
    }

    return GridView.builder(
      key: const Key('play-picker-grid'),
      controller: _scroll,
      gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
        crossAxisCount: _columns,
        mainAxisSpacing: YemeiSpacing.unit,
        crossAxisSpacing: YemeiSpacing.unit,
        mainAxisExtent: 48,
      ),
      itemCount: episodes.length,
      itemBuilder: (_, index) {
        final episode = episodes[index];
        final current = episode.id == widget.currentEpisodeId;
        return _EpisodeCell(
          episode: episode,
          current: current,
          onTap: () => widget.onSelect(episode),
        );
      },
    );
  }

  Widget _buildLegend() {
    return const Row(
      children: [
        _LegendItem(label: '当前播放', current: true, locked: false),
        SizedBox(width: YemeiSpacing.md),
        _LegendItem(label: '未解锁（可点，由付费墙承接）', current: false, locked: true),
      ],
    );
  }
}

/// 正序 / 倒序（设计稿 `.picker-order` 的两段式）。
class _OrderToggle extends StatelessWidget {
  const _OrderToggle({required this.descending, required this.onChanged});

  final bool descending;
  final void Function(bool descending) onChanged;

  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: BoxDecoration(
        border: Border.all(color: YemeiColors.line),
        borderRadius: BorderRadius.circular(YemeiRadius.control),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          _OrderButton(
            key: const Key('play-picker-order-asc'),
            label: '正序',
            selected: !descending,
            onTap: () => onChanged(false),
          ),
          Container(width: 1, height: 44, color: YemeiColors.line),
          _OrderButton(
            key: const Key('play-picker-order-desc'),
            label: '倒序',
            selected: descending,
            onTap: () => onChanged(true),
          ),
        ],
      ),
    );
  }
}

class _OrderButton extends StatelessWidget {
  const _OrderButton({
    super.key,
    required this.label,
    required this.selected,
    required this.onTap,
  });

  final String label;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onTap,
      child: Container(
        constraints: const BoxConstraints(minHeight: 44, minWidth: 56),
        alignment: Alignment.center,
        color: selected ? YemeiColors.accentSoft : Colors.transparent,
        padding: const EdgeInsets.symmetric(horizontal: YemeiSpacing.compact),
        child: Text(
          label,
          style: TextStyle(
            fontSize: 13,
            color: selected ? YemeiColors.text : YemeiColors.muted,
          ),
        ),
      ),
    );
  }
}

/// 一个集号格：当前集实底高亮；加锁集虚线描边 + 锁形（**形状区分，不只靠颜色**）。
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
    return InkWell(
      key: Key('play-picker-cell-${episode.id}'),
      onTap: onTap,
      borderRadius: BorderRadius.circular(YemeiRadius.container),
      child: Container(
        decoration: BoxDecoration(
          color: current ? YemeiColors.accent : YemeiColors.surface,
          border: Border.all(
            color: current
                ? YemeiColors.accent
                : (locked ? YemeiColors.line : YemeiColors.line),
            style: locked && !current ? BorderStyle.solid : BorderStyle.solid,
          ),
          borderRadius: BorderRadius.circular(YemeiRadius.container),
        ),
        alignment: Alignment.center,
        child: Stack(
          children: [
            Center(
              child: Text(
                '${episode.epNo}',
                style: TextStyle(
                  fontSize: 15,
                  color: locked && !current
                      ? YemeiColors.muted
                      : YemeiColors.text,
                ),
              ),
            ),
            if (locked)
              Positioned(
                top: YemeiSpacing.tight,
                right: YemeiSpacing.tight,
                child: Icon(
                  Icons.lock_outline,
                  size: 12,
                  color: current ? YemeiColors.text : YemeiColors.muted,
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class _LegendItem extends StatelessWidget {
  const _LegendItem({
    required this.label,
    required this.current,
    required this.locked,
  });

  final String label;
  final bool current;
  final bool locked;

  @override
  Widget build(BuildContext context) {
    return Flexible(
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(
            locked ? Icons.lock_outline : Icons.play_arrow,
            size: 13,
            color: current ? YemeiColors.accentHover : YemeiColors.muted,
          ),
          const SizedBox(width: YemeiSpacing.snug),
          Flexible(
            child: Text(
              label,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(color: YemeiColors.muted, fontSize: 11),
            ),
          ),
        ],
      ),
    );
  }
}
