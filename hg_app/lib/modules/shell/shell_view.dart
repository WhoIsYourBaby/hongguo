import 'package:flutter/material.dart';
import 'package:get/get.dart';

import '../../core/debug/page_tag.dart';
import '../../core/storage/local_store.dart';
import '../../core/theme/yemei_colors.dart';
import '../feed/feed_view.dart';
import '../profile/profile_view.dart';
import '../ranking/ranking_view.dart';
import '../theater/theater_view.dart';

/// 主壳：4 Tab（**D2 已定**：推荐 / 剧场 / 榜单 / 我的；搜索是顶栏入口，不占 Tab）。
///
/// 用 `IndexedStack` 而不是 `PageView`：切换 Tab 要**保留各 Tab 的滚动位置与状态**
/// （沉浸式首页尤其重要——切回来不该从头加载）。
class MainShellView extends StatelessWidget {
  const MainShellView({super.key});

  static const _tabs = <_TabSpec>[
    _TabSpec(
      label: '推荐',
      icon: Icons.play_circle_outline,
      activeIcon: Icons.play_circle_fill,
    ),
    _TabSpec(
      label: '剧场',
      icon: Icons.grid_view_outlined,
      activeIcon: Icons.grid_view_rounded,
    ),
    _TabSpec(
      label: '榜单',
      icon: Icons.leaderboard_outlined,
      activeIcon: Icons.leaderboard,
    ),
    _TabSpec(
      label: '我的',
      icon: Icons.person_outline,
      activeIcon: Icons.person,
    ),
  ];

  @override
  Widget build(BuildContext context) {
    final logic = Get.put(ShellLogic(), permanent: false);
    return Scaffold(
      backgroundColor: YemeiColors.ink,
      body: Obx(
        () => IndexedStack(
          index: logic.index.value,
          // ⚠️ 每个 Tab 子视图都包了一层 `PageTagFrame`（debug 角标）：这 4 个页面
          // **没有自己的路由**，只在路由层包的话它们会全显示成 `MainShellView`。
          // 默认左下角；推荐流底部有信息区，所以它单独放到左上（顶部搜索入口在右侧）。
          children: const [
            PageTagFrame(alignment: Alignment.topLeft, child: FeedView()),
            PageTagFrame(child: TheaterView()),
            PageTagFrame(child: RankingView()),
            PageTagFrame(child: ProfileView()),
          ],
        ),
      ),
      bottomNavigationBar: Obx(
        () => _YemeiBottomBar(
          currentIndex: logic.index.value,
          tabs: _tabs,
          onTap: logic.switchTo,
        ),
      ),
    );
  }
}

/// 主壳当前 Tab。
///
/// ⚠️ **冷启动一律落在「推荐」（index 0）** —— 产品口径（2026-10-10）：推荐流就是首页；
/// 原来「记住上次所在 Tab」是落盘的（`SharedPreferences.last_tab_index`），
/// 结果用户停在「剧场」再打开 App，首屏直接是剧场。现在 `lastTabIndex` 只在**进程内**
/// 记忆（见 `LocalStore`），进程一重启自然回到 0。
///
/// 进程内的记忆不能丢：登录 / 注册成功、设置页返回等 `Get.offAllNamed(AppRoutes.shell)`
/// 会重新装配主壳 —— 那时要回到用户刚才所在的 Tab，而不是甩回推荐流。
class ShellLogic extends GetxController {
  final index = 0.obs;

  @override
  void onInit() {
    super.onInit();
    // 冷启动（新进程）时 `lastTabIndex` 恒为 0 = 推荐；同一次运行内回壳时才可能非 0。
    index.value = LocalStore.instance.lastTabIndex.clamp(0, 3);
  }

  void switchTo(int next) {
    if (next == index.value) return;
    index.value = next;
    LocalStore.instance.saveLastTabIndex(next);
  }
}

class _TabSpec {
  const _TabSpec({
    required this.label,
    required this.icon,
    required this.activeIcon,
  });

  final String label;
  final IconData icon;
  final IconData activeIcon;
}

class _YemeiBottomBar extends StatelessWidget {
  const _YemeiBottomBar({
    required this.currentIndex,
    required this.tabs,
    required this.onTap,
  });

  final int currentIndex;
  final List<_TabSpec> tabs;
  final void Function(int index) onTap;

  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: const BoxDecoration(
        color: YemeiColors.surface,
        border: Border(top: BorderSide(color: YemeiColors.line)),
      ),
      child: SafeArea(
        top: false,
        child: SizedBox(
          // S0-5（08 第四节第 4 项）：稿子 `--tabbar-h: 64px`（见 feed_home.html:301）。
          // 落点就在这儿 —— `app_theme.dart` 里没有高度字段；B0 原值 56 已按实测改为 64。
          // ⚠️ 该令牌只在 feed_home 单页出现，属单页抽样，观感复核由主壳批次做。
          height: 64,
          child: Row(
            children: [
              for (var i = 0; i < tabs.length; i++)
                Expanded(
                  child: InkWell(
                    onTap: () => onTap(i),
                    child: Column(
                      mainAxisAlignment: MainAxisAlignment.center,
                      children: [
                        Icon(
                          i == currentIndex ? tabs[i].activeIcon : tabs[i].icon,
                          size: 22,
                          color: i == currentIndex
                              ? YemeiColors.text
                              : YemeiColors.muted,
                        ),
                        const SizedBox(height: 4),
                        Text(
                          tabs[i].label,
                          style: TextStyle(
                            fontSize: 11,
                            color: i == currentIndex
                                ? YemeiColors.text
                                : YemeiColors.muted,
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
}
