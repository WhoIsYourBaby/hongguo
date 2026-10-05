/// 路由名常量（GetX）。
///
/// 与 `hg_app/docs/specs/` 的页面一一对应，命名规则：`/模块/页面`。
/// B0 只登记「主壳 + 启动页 + 登录 + 注册 + 设置」，其余页在对应批次加入。
class AppRoutes {
  const AppRoutes._();

  /// 启动页（冷启动首屏）
  static const splash = '/splash';

  /// 主壳（4 Tab：推荐 / 剧场 / 榜单 / 我的）
  static const shell = '/';

  static const login = '/login';
  static const register = '/register';
  static const settings = '/settings';

  // ── B1（已登记）──
  /// 剧详情（`specs/content_drama_detail.yaml`）。
  ///
  /// 页面内用 `Get.parameters['id']` 取剧 id；调用方传具体路径
  /// （`Get.toNamed('/drama/4485')`），模式串只用于注册。
  static const dramaDetail = '/drama/:id';

  // ── B2（已登记）──
  /// 播放页（`specs/play_player.yaml`）。**参数模式**：
  /// 调用方传具体路径 `Get.toNamed('/play/4485/7279')`。
  ///
  /// ⚠️ 绝不能登记成裸 `/play` —— 那样 `/play/4485/7279` 匹配不上、会落到 `/notfound`。
  static const play = '/play/:dramaId/:episodeId';

  /// 观看历史（`specs/play_watch_history.yaml`）。从「我的」压栈进入。
  static const history = '/history';

  // ── 后续批次登记（B3 起）──
  // ⚠️ 剧场 / 榜单 / 推荐 **不是路由** —— 它们是 shell 的 `IndexedStack` Tab 子视图
  //    （D2 的 4 Tab），所以这里**不该**给它们登记路由常量。
  // static const search = '/search';
  // static const favorites = '/favorites';
  // static const wallet = '/wallet';
  // static const orders = '/orders';
  // static const feedback = '/feedback';
}

/// 4 个底部 Tab 的元信息（**D2 已定**：推荐 / 剧场 / 榜单 / 我的，搜索走顶栏入口）。
class ShellTab {
  const ShellTab({
    required this.label,
    required this.icon,
    required this.activeIcon,
  });

  final String label;
  final String icon;
  final String activeIcon;
}
