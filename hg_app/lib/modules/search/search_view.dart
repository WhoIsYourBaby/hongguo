import 'package:flutter/material.dart';
import 'package:get/get.dart';

import '../../core/network/models/content_models.dart';
import '../../core/network/search_api.dart';
import '../../core/router/app_routes.dart';
import '../../core/session/session_controller.dart';
import '../../core/theme/yemei_colors.dart';
import '../../core/theme/yemei_radius.dart';
import '../../core/theme/yemei_spacing.dart';
import '../../core/theme/yemei_typography.dart';
import '../drama_detail/drama_detail_route.dart' show routeRegistered;
import '../play/play_route.dart';
import 'search_logic.dart';
import 'search_state.dart';

/// 搜索页 —— 对应 `specs/content_search.yaml` + `design/od/content_search.html`，接真实 c08。
///
/// ## 与服务端行为对齐的四条（**看起来像 bug，其实是正确行为**）
/// 1. **结果顺序由服务端定**（完全匹配 > 前缀匹配 > 播放量）→ 本文件**没有任何排序**。
/// 2. **空词 / 纯符号 / 命中 BLOCK 词都返回空列表且不写历史** → 空态是**正确结果**，
///    不报错、不伪造推荐；历史里也不会莫名多出一条。
/// 3. **限流是 30 次/分/IP**（HTTP 429 + `21101`）→ **不做输入即搜的实时联想**；
///    命中后进 `rate_limited` 态 + 冷却禁用提交（不是让用户反复点）。
/// 4. **`/hot` 与 `/history` 不在那条限流里** → 搜不动时热搜与历史仍然可用。
///
/// ## 未登录（规格 `guest` + `navigation`）
/// 可以搜索；**隐藏历史区块**、**不提示必须登录**；只给一个用户可主动点的
/// 「登录查看更多」入口（点了才跳登录，`redirect=search`）。
///
/// ## 空结果文案（为什么不用「没有找到结果」之外的判断）
/// 服务端对「没匹配到」与「命中屏蔽词」返回的是**同一个空响应**，客户端**无法区分**。
/// 所以这里只用稿子的中性文案（`没有找到相关内容` + 换词提示），
/// **不写任何断言原因的话**（既不说「这个词不存在」，也不说「被屏蔽」），也不伪造推荐。
class SearchView extends StatefulWidget {
  const SearchView({super.key});

  @override
  State<SearchView> createState() => _SearchViewState();
}

class _SearchViewState extends State<SearchView> {
  late final SearchLogic _logic;
  final _inputCtrl = TextEditingController();
  final _scrollCtrl = ScrollController();

  @override
  void initState() {
    super.initState();
    if (Get.isRegistered<SearchLogic>()) {
      _logic = Get.find<SearchLogic>();
    } else {
      // 本页由剧场顶栏压栈进入、没有路由 Binding → 自装配（同 TheaterView / RankingView）。
      final SearchApi? api = Get.isRegistered<SearchApi>()
          ? Get.find<SearchApi>()
          : null;
      final SessionController? session = Get.isRegistered<SessionController>()
          ? Get.find<SessionController>()
          : null;
      _logic = Get.put(SearchLogic(api, session));
    }
    _scrollCtrl.addListener(_onScroll);
  }

  @override
  void dispose() {
    _scrollCtrl.removeListener(_onScroll);
    _scrollCtrl.dispose();
    _inputCtrl.dispose();
    super.dispose();
  }

  /// 上滑到底部附近 → 追加下一页（规格 `loading_more`：同一时刻只允许一个请求，
  /// 由 `SearchLogic.loadMore` 内部保证）。
  void _onScroll() {
    if (!_scrollCtrl.hasClients) return;
    final position = _scrollCtrl.position;
    if (position.pixels >= position.maxScrollExtent - 240) {
      _logic.loadMore();
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: YemeiColors.ink,
      body: SafeArea(
        child: Column(
          children: [
            _SearchBar(
              state: _logic.state,
              controller: _inputCtrl,
              onChanged: _logic.onInputChanged,
              onSubmit: (value) => _logic.submit(value),
              onClear: () {
                _inputCtrl.clear();
                _logic.clearInput();
              },
              canSubmit: () => _logic.state.canSubmit,
              cooldown: () => _logic.state.cooldownSeconds.value,
            ),
            Expanded(
              child: Obx(() {
                final state = _logic.state;
                // ⚠️ `Obx` 只订阅闭包内**直接读到**的 Rx：这里显式读 phase。
                return switch (state.phase.value) {
                  SearchPhase.initial => _InitialPane(
                    logic: _logic,
                    state: state,
                    onLogin: _openLogin,
                  ),
                  SearchPhase.searching => _SearchingPane(
                    word: state.query.value,
                    onCancel: _logic.cancelSearch,
                  ),
                  SearchPhase.rateLimited => _RateLimitedPane(
                    message: state.message.value,
                    cooldown: state.cooldownSeconds.value,
                  ),
                  SearchPhase.error => _ErrorPane(
                    message: state.message.value,
                    onRetry: _logic.retry,
                  ),
                  SearchPhase.results => state.items.isEmpty
                      ? _EmptyPane(onGoTheater: _goTheater)
                      : _ResultPane(
                          logic: _logic,
                          state: state,
                          scrollController: _scrollCtrl,
                          onOpenDrama: _openDrama,
                        ),
                };
              }),
            ),
          ],
        ),
      ),
    );
  }

  /// 点结果行 → **播放页首集起播**（产品口径 2026-10-09：不再经剧详情中转，也不消费观看记录）。
  ///
  /// 只传 `dramaId`（`/play/:dramaId`）—— 播哪一集由播放页取 c03 详情的**第 1 集**决定，
  /// 起播位恒为 0；本页**不查、也不传**观看记录（续播只在剧详情主按钮与观看历史上）。
  void _openDrama(int dramaId) {
    if (playPatternRegistered(playFirstEpisodePattern)) {
      Get.toNamed(
        playFirstEpisodePath(dramaId),
        arguments: <String, dynamic>{'dramaId': dramaId},
      );
      return;
    }
    Get.snackbar('稍后可用', '播放页即将上线', snackPosition: SnackPosition.BOTTOM);
  }

  /// 未登录时用户**主动点**才跳登录（规格 `navigation`：不在本页阻塞）。
  void _openLogin() {
    if (routeRegistered(AppRoutes.login)) {
      Get.toNamed(AppRoutes.login, parameters: {'redirect': 'search'});
      return;
    }
    Get.snackbar('请先登录', '登录后可以查看搜索历史', snackPosition: SnackPosition.BOTTOM);
  }

  /// 「去剧场逛逛」：本页是从剧场压栈进来的 → 返回即可；不可返回时回主壳。
  void _goTheater() {
    final navigator = Get.key.currentState;
    if (navigator?.canPop() ?? false) {
      Get.back();
      return;
    }
    Get.offAllNamed(AppRoutes.shell);
  }
}

// ────────────────────────── 顶栏：返回 + 输入框 + 搜索 ──────────────────────────

class _SearchBar extends StatelessWidget {
  const _SearchBar({
    required this.state,
    required this.controller,
    required this.onChanged,
    required this.onSubmit,
    required this.onClear,
    required this.canSubmit,
    required this.cooldown,
  });

  final SearchState state;
  final TextEditingController controller;
  final ValueChanged<String> onChanged;
  final ValueChanged<String> onSubmit;
  final VoidCallback onClear;
  final bool Function() canSubmit;
  final int Function() cooldown;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(
        YemeiSpacing.snug,
        YemeiSpacing.snug,
        YemeiSpacing.md,
        YemeiSpacing.snug,
      ),
      child: Row(
        children: [
          IconButton(
            key: const Key('search-back'),
            onPressed: () => Get.back<void>(),
            icon: const Icon(Icons.arrow_back_ios_new, size: 18),
            color: YemeiColors.silver,
            tooltip: '返回',
          ),
          Expanded(
            child: Container(
              height: 40,
              padding: const EdgeInsets.symmetric(horizontal: YemeiSpacing.compact),
              decoration: BoxDecoration(
                color: YemeiColors.raised,
                borderRadius: YemeiRadius.all(YemeiRadius.control),
                border: Border.all(color: YemeiColors.line, width: 1),
              ),
              child: Row(
                children: [
                  const Icon(Icons.search, size: 18, color: YemeiColors.muted),
                  const SizedBox(width: YemeiSpacing.snug),
                  Expanded(
                    child: TextField(
                      key: const Key('search-input'),
                      controller: controller,
                      onChanged: onChanged,
                      onSubmitted: onSubmit,
                      textInputAction: TextInputAction.search,
                      maxLength: 50,
                      buildCounter:
                          (_, {required currentLength, required isFocused, required maxLength}) =>
                              null,
                      style: const TextStyle(
                        fontSize: YemeiTypography.bodySize - 1,
                        color: YemeiColors.text,
                      ),
                      cursorColor: YemeiColors.accent,
                      decoration: const InputDecoration(
                        isDense: true,
                        border: InputBorder.none,
                        hintText: '搜剧名或剧情',
                        hintStyle: TextStyle(color: YemeiColors.muted),
                      ),
                    ),
                  ),
                  // 输入框右侧的 ×（规格 `search_bar`：输入框带清除）
                  Obx(
                    () => state.input.value.isEmpty
                        ? const SizedBox.shrink()
                        : IconButton(
                            key: const Key('search-clear'),
                            onPressed: onClear,
                            icon: const Icon(Icons.close, size: 16),
                            color: YemeiColors.muted,
                            padding: EdgeInsets.zero,
                            constraints: const BoxConstraints(),
                            tooltip: '清除输入',
                          ),
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(width: YemeiSpacing.snug),
          Obx(() {
            final enabled = state.canSubmit;
            final left = state.cooldownSeconds.value;
            return TextButton(
              key: const Key('search-submit'),
              onPressed: enabled ? () => onSubmit(controller.text) : null,
              style: TextButton.styleFrom(
                minimumSize: const Size(52, 40),
                padding: EdgeInsets.zero,
                foregroundColor: enabled ? YemeiColors.text : YemeiColors.muted,
              ),
              child: Text(
                left > 0 ? '${left}s' : '搜索',
                style: const TextStyle(fontSize: YemeiTypography.bodySize - 2),
              ),
            );
          }),
        ],
      ),
    );
  }
}

// ────────────────────────── initial：热搜 + 历史 ──────────────────────────

class _InitialPane extends StatelessWidget {
  const _InitialPane({
    required this.logic,
    required this.state,
    required this.onLogin,
  });

  final SearchLogic logic;
  final SearchState state;
  final VoidCallback onLogin;

  @override
  Widget build(BuildContext context) {
    return ListView(
      padding: const EdgeInsets.fromLTRB(
        YemeiSpacing.pageGutter,
        YemeiSpacing.snug,
        YemeiSpacing.pageGutter,
        YemeiSpacing.xl,
      ),
      children: [
        // ⚠️ 每个动态区块**各自包一层 Obx**：外层 Obx 只订阅 `phase`，
        //    子 widget 里读的 Rx 不会被外层订阅（GetX 的经典坑）。
        Obx(
          () => state.hotError.value.isNotEmpty
              ? _HintLine(text: state.hotError.value, onRetry: logic.loadHot)
              : _ChipsSection(
                  key: const Key('search-hot-block'),
                  title: '热搜',
                  note: '点击直接搜索',
                  words: state.hotWords.map((h) => h.word).toList(),
                  chipKeyPrefix: 'hot-chip',
                  onTapWord: logic.searchByWord,
                  emptyText: state.hotLoading.value ? '加载中…' : null,
                ),
        ),
        // ⚠️ 历史区块：**需登录且非空**才展示（规格 `search_history.visibility`）。
        Obx(() {
          if (logic.isLoggedIn && state.history.isNotEmpty) {
            return Padding(
              padding: const EdgeInsets.only(top: YemeiSpacing.sectionGap),
              child: _ChipsSection(
                key: const Key('search-history-block'),
                title: '搜索历史',
                words: state.history.map((h) => h.keyword).toList(),
                chipKeyPrefix: 'history-chip',
                onTapWord: logic.searchByWord,
                action: TextButton(
                  key: const Key('search-clear-history'),
                  onPressed: () => _confirmClear(context),
                  style: TextButton.styleFrom(
                    padding: EdgeInsets.zero,
                    minimumSize: const Size(48, 28),
                    foregroundColor: YemeiColors.muted,
                  ),
                  child: const Text(
                    '清空',
                    style: TextStyle(fontSize: YemeiTypography.captionSize),
                  ),
                ),
              ),
            );
          }
          if (state.historyError.value.isNotEmpty) {
            return _HintLine(
              text: state.historyError.value,
              onRetry: logic.loadHistory,
            );
          }
          return const SizedBox.shrink();
        }),
        // 未登录：**不展示历史区块、不打扰**，只留一个用户可主动点的入口。
        //
        // ⚠️ 先读 `historyLoaded`（一定存在的 Rx）再判登录态：未注入 `SessionController`
        //    时 `isLoggedIn` 不读任何 observable，Obx 会抛「improper use of a GetX」。
        Obx(
          () => (!state.historyLoaded.value || logic.isLoggedIn)
              ? const SizedBox.shrink()
              : Padding(
                  padding: const EdgeInsets.only(top: YemeiSpacing.md),
                  child: Align(
                    alignment: Alignment.centerLeft,
                    child: TextButton(
                      key: const Key('search-history-login'),
                      onPressed: onLogin,
                      style: TextButton.styleFrom(
                        padding: EdgeInsets.zero,
                        minimumSize: const Size(80, 28),
                        foregroundColor: YemeiColors.muted,
                      ),
                      child: const Text(
                        '登录查看更多',
                        style: TextStyle(fontSize: YemeiTypography.captionSize),
                      ),
                    ),
                  ),
                ),
        ),
      ],
    );
  }

  /// 清空历史要**二次确认**（规格 `clearing_history`）。
  Future<void> _confirmClear(BuildContext context) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: YemeiColors.raised,
        title: const Text('清空搜索历史？', style: TextStyle(color: YemeiColors.text)),
        actions: [
          TextButton(
            key: const Key('search-clear-cancel'),
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('取消', style: TextStyle(color: YemeiColors.muted)),
          ),
          TextButton(
            key: const Key('search-clear-confirm'),
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('清空', style: TextStyle(color: YemeiColors.accent)),
          ),
        ],
      ),
    );
    if (confirmed ?? false) await logic.clearHistory();
  }
}

/// 区块：标题（+ 可选动作）+ 词条胶囊。
class _ChipsSection extends StatelessWidget {
  const _ChipsSection({
    super.key,
    required this.title,
    required this.words,
    required this.chipKeyPrefix,
    required this.onTapWord,
    this.note,
    this.action,
    this.emptyText,
  });

  final String title;
  final String? note;
  final List<String> words;
  final String chipKeyPrefix;
  final Future<void> Function(String word) onTapWord;
  final Widget? action;
  final String? emptyText;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            Text(
              title,
              style: const TextStyle(
                fontFamily: YemeiTypography.displayFamily,
                fontFamilyFallback: YemeiTypography.displayFallback,
                fontSize: YemeiTypography.sectionTitleSize - 4,
                fontWeight: FontWeight.w600,
                color: YemeiColors.text,
              ),
            ),
            if (note != null) ...[
              const SizedBox(width: YemeiSpacing.snug),
              Text(
                note!,
                style: const TextStyle(
                  fontSize: YemeiTypography.labelSize,
                  color: YemeiColors.muted,
                ),
              ),
            ],
            const Spacer(),
            ?action,
          ],
        ),
        const SizedBox(height: YemeiSpacing.compact),
        if (words.isEmpty)
          Text(
            emptyText ?? '暂无',
            style: const TextStyle(
              fontSize: YemeiTypography.captionSize,
              color: YemeiColors.muted,
            ),
          )
        else
          Wrap(
            spacing: YemeiSpacing.xs,
            runSpacing: YemeiSpacing.xs,
            children: [
              for (final word in words)
                _Chip(
                  key: Key('$chipKeyPrefix-$word'),
                  label: word,
                  onTap: () => onTapWord(word),
                ),
            ],
          ),
      ],
    );
  }
}

class _Chip extends StatelessWidget {
  const _Chip({super.key, required this.label, required this.onTap});

  final String label;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: YemeiColors.raised,
      borderRadius: YemeiRadius.all(YemeiRadius.pill),
      child: InkWell(
        onTap: onTap,
        borderRadius: YemeiRadius.all(YemeiRadius.pill),
        child: Padding(
          padding: const EdgeInsets.symmetric(
            horizontal: YemeiSpacing.compact,
            vertical: YemeiSpacing.snug,
          ),
          child: Text(
            label,
            style: const TextStyle(
              fontSize: YemeiTypography.captionSize,
              color: YemeiColors.silver,
            ),
          ),
        ),
      ),
    );
  }
}

// ────────────────────────── searching / results / empty / 限流 / 错误 ──────────────────────────

class _SearchingPane extends StatelessWidget {
  const _SearchingPane({required this.word, required this.onCancel});

  final String word;
  final VoidCallback onCancel;

  @override
  Widget build(BuildContext context) {
    return Column(
      key: const Key('search-skeleton'),
      children: [
        Padding(
          padding: const EdgeInsets.symmetric(
            horizontal: YemeiSpacing.pageGutter,
            vertical: YemeiSpacing.compact,
          ),
          child: Row(
            children: [
              const SizedBox(
                width: 14,
                height: 14,
                child: CircularProgressIndicator(
                  strokeWidth: 2,
                  color: YemeiColors.muted,
                ),
              ),
              const SizedBox(width: YemeiSpacing.snug),
              Expanded(
                child: Text(
                  '正在搜索 $word',
                  style: const TextStyle(
                    fontSize: YemeiTypography.captionSize,
                    color: YemeiColors.muted,
                  ),
                ),
              ),
              TextButton(
                key: const Key('search-cancel'),
                onPressed: onCancel,
                style: TextButton.styleFrom(
                  padding: EdgeInsets.zero,
                  minimumSize: const Size(48, 28),
                  foregroundColor: YemeiColors.muted,
                ),
                child: const Text(
                  '取消',
                  style: TextStyle(fontSize: YemeiTypography.captionSize),
                ),
              ),
            ],
          ),
        ),
        // ⚠️ 静态骨架，**不做扫光动画**：无限动画会让既有测试的 `pumpAndSettle` 永不收敛
        //    （同 RankingView 的说明）。
        for (var i = 0; i < 3; i++)
          const Padding(
            padding: EdgeInsets.symmetric(
              horizontal: YemeiSpacing.pageGutter,
              vertical: YemeiSpacing.snug,
            ),
            child: _SkeletonRow(),
          ),
      ],
    );
  }
}

class _SkeletonRow extends StatelessWidget {
  const _SkeletonRow();

  @override
  Widget build(BuildContext context) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Container(
          width: 76,
          height: 102,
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
              _line(double.infinity),
              const SizedBox(height: YemeiSpacing.xs),
              _line(160),
              const SizedBox(height: YemeiSpacing.xs),
              _line(90),
            ],
          ),
        ),
      ],
    );
  }

  Widget _line(double width) => Container(
    width: width,
    height: 12,
    decoration: BoxDecoration(
      color: YemeiColors.quiet,
      borderRadius: YemeiRadius.all(YemeiRadius.badge),
    ),
  );
}

class _ResultPane extends StatelessWidget {
  const _ResultPane({
    required this.logic,
    required this.state,
    required this.scrollController,
    required this.onOpenDrama,
  });

  final SearchLogic logic;
  final SearchState state;
  final ScrollController scrollController;
  final void Function(int dramaId) onOpenDrama;

  @override
  Widget build(BuildContext context) {
    // ⚠️ 结果区内部读的 Rx（total / items / loadingMore / hasMore / stripMessage）
    //    不在外层 Obx 的闭包里 → 这里必须自己包一层，否则「加载更多」回来不刷新。
    return Obx(
      () => Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(
            YemeiSpacing.pageGutter,
            YemeiSpacing.snug,
            YemeiSpacing.pageGutter,
            YemeiSpacing.snug,
          ),
          child: Text(
            '共 ${state.total.value} 个结果',
            key: const Key('search-result-count'),
            style: const TextStyle(
              fontSize: YemeiTypography.captionSize,
              color: YemeiColors.muted,
            ),
          ),
        ),
        // 已有结果时失败：保留结果，顶部一条可重试提示（规格 `error`）
        if (state.stripMessage.value.isNotEmpty)
          Padding(
            key: const Key('search-error-strip'),
            padding: const EdgeInsets.symmetric(
              horizontal: YemeiSpacing.pageGutter,
              vertical: YemeiSpacing.xs,
            ),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    state.stripMessage.value,
                    style: const TextStyle(
                      fontSize: YemeiTypography.captionSize,
                      color: YemeiColors.danger,
                    ),
                  ),
                ),
                TextButton(
                  key: const Key('search-strip-retry'),
                  onPressed: logic.retry,
                  child: const Text('重试'),
                ),
              ],
            ),
          ),
        Expanded(
          child: ListView.builder(
            key: const Key('search-result-list'),
            controller: scrollController,
            padding: const EdgeInsets.fromLTRB(
              YemeiSpacing.pageGutter,
              0,
              YemeiSpacing.pageGutter,
              YemeiSpacing.xl,
            ),
            itemCount: state.items.length + 1,
            itemBuilder: (context, index) {
              if (index == state.items.length) return _footer();
              final card = state.items[index];
              return Padding(
                padding: const EdgeInsets.only(bottom: YemeiSpacing.listGap),
                child: _ResultRow(
                  key: Key('search-result-${card.id}'),
                  card: card,
                  onTap: () => onOpenDrama(card.id),
                ),
              );
            },
          ),
        ),
      ],
      ),
    );
  }

  Widget _footer() {
    if (state.loadingMore.value) {
      return const Padding(
        key: Key('search-loading-more'),
        padding: EdgeInsets.symmetric(vertical: YemeiSpacing.md),
        child: Center(
          child: SizedBox(
            width: 14,
            height: 14,
            child: CircularProgressIndicator(
              strokeWidth: 2,
              color: YemeiColors.muted,
            ),
          ),
        ),
      );
    }
    if (!state.hasMore.value) {
      return const Padding(
        key: Key('search-list-end'),
        padding: EdgeInsets.symmetric(vertical: YemeiSpacing.md),
        child: Center(
          child: Text(
            '已显示全部结果',
            style: TextStyle(
              fontSize: YemeiTypography.labelSize,
              color: YemeiColors.muted,
            ),
          ),
        ),
      );
    }
    // 还有下一页：上滑到底自动加载（`_onScroll`），这里只留一个可点的兜底入口
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: YemeiSpacing.snug),
      child: Center(
        child: TextButton(
          key: const Key('search-load-more'),
          onPressed: logic.loadMore,
          child: const Text(
            '加载更多',
            style: TextStyle(
              fontSize: YemeiTypography.captionSize,
              color: YemeiColors.muted,
            ),
          ),
        ),
      ),
    );
  }
}

/// 结果行：缩略图 + 标题 + 元信息（稿子 `row-title` / `row-meta`）。
class _ResultRow extends StatelessWidget {
  const _ResultRow({super.key, required this.card, required this.onTap});

  final DramaCard card;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final finished = card.finishStatus == FinishStatus.finished;
    final meta = <String>[
      if ((card.categoryName ?? '').isNotEmpty) card.categoryName!,
      finished ? '已完结' : '连载中',
      '共 ${card.totalEpisodes} 集',
      if (card.freeEpisodeCount > 0) '前 ${card.freeEpisodeCount} 集免费',
    ].join(' · ');

    return Material(
      color: Colors.transparent,
      child: InkWell(
        onTap: onTap,
        borderRadius: YemeiRadius.all(YemeiRadius.container),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            _Thumb(url: card.cover),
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
                      fontFamily: YemeiTypography.displayFamily,
                      fontFamilyFallback: YemeiTypography.displayFallback,
                      fontSize: YemeiTypography.bodySize,
                      fontWeight: FontWeight.w600,
                      color: YemeiColors.text,
                    ),
                  ),
                  const SizedBox(height: YemeiSpacing.snug),
                  Text(
                    meta,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      fontSize: YemeiTypography.captionSize,
                      color: YemeiColors.silver,
                    ),
                  ),
                  const SizedBox(height: YemeiSpacing.tight),
                  Row(
                    children: [
                      Text(
                        _formatPlays(card.playCount),
                        style: YemeiTypography.monoOf(
                          fontSize: 12,
                          color: YemeiColors.muted,
                        ),
                      ),
                      const SizedBox(width: YemeiSpacing.tight),
                      const Text(
                        '播放',
                        style: TextStyle(
                          fontSize: YemeiTypography.labelSize,
                          color: YemeiColors.muted,
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _Thumb extends StatelessWidget {
  const _Thumb({required this.url});

  final String? url;

  @override
  Widget build(BuildContext context) {
    final placeholder = Container(
      width: 76,
      height: 102,
      color: YemeiColors.quiet,
      child: const Icon(Icons.movie_outlined, size: 20, color: YemeiColors.muted),
    );
    return ClipRRect(
      borderRadius: YemeiRadius.all(YemeiRadius.thumbnail),
      child: (url == null || url!.isEmpty)
          ? placeholder
          : Image.network(
              url!,
              width: 76,
              height: 102,
              fit: BoxFit.cover,
              errorBuilder: (_, _, _) => placeholder,
            ),
    );
  }
}

/// 空结果（规格 `no_result`）：**不得本地伪造推荐结果**。
///
/// ⚠️ 文案只陈述「没找到相关内容」这一事实：服务端对「没匹配到」与「命中屏蔽词」
/// 返回的是同一个空响应，客户端无法区分，所以不写任何关于原因的判断。
class _EmptyPane extends StatelessWidget {
  const _EmptyPane({required this.onGoTheater});

  final VoidCallback onGoTheater;

  @override
  Widget build(BuildContext context) {
    return Center(
      key: const Key('search-empty'),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: YemeiSpacing.xl),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Icon(Icons.search_off, size: 40, color: YemeiColors.muted),
            const SizedBox(height: YemeiSpacing.md),
            const Text(
              '没有找到相关内容',
              style: TextStyle(
                fontFamily: YemeiTypography.displayFamily,
                fontFamilyFallback: YemeiTypography.displayFallback,
                fontSize: YemeiTypography.bodySize + 2,
                color: YemeiColors.text,
              ),
            ),
            const SizedBox(height: YemeiSpacing.snug),
            const Text(
              '换个关键词试试，或去剧场看看正在热播的短剧。',
              textAlign: TextAlign.center,
              style: TextStyle(
                fontSize: YemeiTypography.captionSize,
                color: YemeiColors.muted,
              ),
            ),
            const SizedBox(height: YemeiSpacing.lg),
            FilledButton(
              key: const Key('search-go-theater'),
              onPressed: onGoTheater,
              style: FilledButton.styleFrom(
                backgroundColor: YemeiColors.accent,
                foregroundColor: YemeiColors.text,
              ),
              child: const Text('去剧场逛逛'),
            ),
          ],
        ),
      ),
    );
  }
}

/// 限流态（规格 `rate_limited`）：提示 + **短暂禁用提交**，输入内容保留。
class _RateLimitedPane extends StatelessWidget {
  const _RateLimitedPane({required this.message, required this.cooldown});

  final String message;
  final int cooldown;

  @override
  Widget build(BuildContext context) {
    return Center(
      key: const Key('search-rate-limited'),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: YemeiSpacing.xl),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Icon(Icons.error_outline, size: 40, color: YemeiColors.danger),
            const SizedBox(height: YemeiSpacing.md),
            const Text(
              '暂时无法搜索',
              style: TextStyle(
                fontFamily: YemeiTypography.displayFamily,
                fontFamilyFallback: YemeiTypography.displayFallback,
                fontSize: YemeiTypography.bodySize + 2,
                color: YemeiColors.text,
              ),
            ),
            const SizedBox(height: YemeiSpacing.snug),
            Text(
              message,
              key: const Key('search-rate-limited-message'),
              textAlign: TextAlign.center,
              style: const TextStyle(
                fontSize: YemeiTypography.captionSize,
                color: YemeiColors.danger,
              ),
            ),
            const SizedBox(height: YemeiSpacing.snug),
            Text(
              cooldown > 0 ? '${cooldown}s 后可再次搜索' : '可以再试一次了',
              key: const Key('search-rate-limited-countdown'),
              style: const TextStyle(
                fontSize: YemeiTypography.labelSize,
                color: YemeiColors.muted,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// 错误态（规格 `error`）：保留输入，提供重试。
class _ErrorPane extends StatelessWidget {
  const _ErrorPane({required this.message, required this.onRetry});

  final String message;
  final Future<void> Function() onRetry;

  @override
  Widget build(BuildContext context) {
    return Center(
      key: const Key('search-error'),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: YemeiSpacing.xl),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Icon(Icons.wifi_off, size: 40, color: YemeiColors.muted),
            const SizedBox(height: YemeiSpacing.md),
            const Text(
              '加载失败',
              style: TextStyle(
                fontFamily: YemeiTypography.displayFamily,
                fontFamilyFallback: YemeiTypography.displayFallback,
                fontSize: YemeiTypography.bodySize + 2,
                color: YemeiColors.text,
              ),
            ),
            const SizedBox(height: YemeiSpacing.snug),
            Text(
              message,
              key: const Key('search-error-message'),
              textAlign: TextAlign.center,
              style: const TextStyle(
                fontSize: YemeiTypography.captionSize,
                color: YemeiColors.muted,
              ),
            ),
            const SizedBox(height: YemeiSpacing.lg),
            FilledButton(
              key: const Key('search-retry'),
              onPressed: () => onRetry(),
              style: FilledButton.styleFrom(
                backgroundColor: YemeiColors.accent,
                foregroundColor: YemeiColors.text,
              ),
              child: const Text('重试'),
            ),
          ],
        ),
      ),
    );
  }
}

class _HintLine extends StatelessWidget {
  const _HintLine({required this.text, required this.onRetry});

  final String text;
  final Future<void> Function() onRetry;

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        Expanded(
          child: Text(
            text,
            style: const TextStyle(
              fontSize: YemeiTypography.captionSize,
              color: YemeiColors.muted,
            ),
          ),
        ),
        TextButton(onPressed: () => onRetry(), child: const Text('重试')),
      ],
    );
  }
}

/// ⚠️ **全仓有五份计数格式化，各自对齐自己的 OD 稿 —— 故意不同，别去合并**
/// 播放量：≥1 万 折算「万」（稿子 `fmtPlays`）。
String _formatPlays(int count) {
  if (count >= 10000) {
    final wan = count / 10000;
    return '${wan >= 100 ? wan.toStringAsFixed(0) : wan.toStringAsFixed(1)}万';
  }
  return '$count';
}
