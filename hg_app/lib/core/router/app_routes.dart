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

  // ── 后续批次登记（B1 起）──
  // static const dramaDetail = '/drama/:id';
  // static const theater = '/theater';
  // static const ranking = '/ranking';
  // static const search = '/search';
  // static const play = '/play';
  // static const favorites = '/favorites';
  // static const history = '/history';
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
