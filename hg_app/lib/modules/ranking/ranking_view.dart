import 'package:flutter/material.dart';

import '../../core/widgets/tab_placeholder.dart';

/// 榜单 —— **B1 批次实现**，依赖 `c03-content`。
///
/// 落地时的结构（摘自 specs/content_ranking.yaml）：
/// 四个榜单 Tab（热播 / 飙升 / 新剧 / 完结）**各自独立请求**，客户端**不重排**服务端顺序；
/// 榜单有 5 分钟缓存，"刷新后没变化"是正常现象，不要提示异常。
class RankingView extends StatelessWidget {
  const RankingView({super.key});

  @override
  Widget build(BuildContext context) {
    return const TabPlaceholder(
      title: '榜单',
      subtitle: '热播 · 飙升 · 新剧 · 完结',
      dependency: '等待后端 c03-content 交付（B1 批次）',
    );
  }
}
