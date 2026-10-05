import 'package:flutter/material.dart';

import '../../core/widgets/tab_placeholder.dart';

/// 剧场（剧库）—— **B1 批次实现**，依赖 `c03-content`。
///
/// 落地时的结构（摘自 specs/content_drama_list.yaml）：
/// 顶栏（标题 + 搜索入口）→ 分类横向筛选（含「全部」）→ 标签/排序 → 双列剧卡片 → 加载更多；
/// 切筛选必须回第 1 页并**丢弃迟到响应**；`pageSize` 默认 20、上限 100，服务端夹取以回显为准。
class TheaterView extends StatelessWidget {
  const TheaterView({super.key});

  @override
  Widget build(BuildContext context) {
    return const TabPlaceholder(
      title: '剧场',
      subtitle: '分类 · 标签 · 剧库',
      dependency: '等待后端 c03-content 交付（B1 批次）',
    );
  }
}
