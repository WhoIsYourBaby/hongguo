import 'package:flutter/material.dart';

import '../../core/widgets/tab_placeholder.dart';

/// 推荐流（沉浸式首页）—— **B2 批次实现**，依赖后端 `c04-feed` + `c05-play`（均未实现）。
///
/// 为什么现在只是占位：契约要求「进入即起播」，没有播放凭证接口就无法产生真实首帧；
/// 用假数据撑起来反而会掩盖契约问题（`specs/feed_home.yaml` 明确：内容为空时如实空态，不造假数据）。
///
/// 实现时要落的硬约束（摘自 specs/feed_home.yaml）：
/// - feed 返回**剧**，剧内连播由客户端做；对「当前可视 + 后 2 条」预取播放凭证；
/// - 预取失败**不影响**当前播放，也不弹错；
/// - 撞付费墙时**不换剧**，解锁后在同一部剧里继续；
/// - `hasMore:false` 时如实展示「没有更多了」，**不做循环推荐**；
/// - 顶部**没有频道条**（D2 已定：搜索走顶栏，分类筛选在「剧场」）。
class FeedView extends StatelessWidget {
  const FeedView({super.key});

  @override
  Widget build(BuildContext context) {
    return const TabPlaceholder(
      title: '推荐',
      subtitle: '沉浸式推荐流 · 一屏一剧 · 上滑换剧',
      dependency: '等待后端 c04-feed / c05-play 交付（B2 批次）',
    );
  }
}
