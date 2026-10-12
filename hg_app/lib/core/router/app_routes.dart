/// 路由名常量（GetX）。
///
/// 与 `hg_app/docs/specs/` 的页面一一对应，命名规则：`/模块/页面`。
/// B0 只登记「主壳 + 启动页 + 登录 + 注册」，其余页在对应批次加入。
///
/// ⚠️ 原「设置」页已**整页并入个人中心**（2026-10-12，见 `modules/profile/profile_view.dart`），
/// 这里**不再有** `/settings` —— 别再把它加回来。
class AppRoutes {
  const AppRoutes._();

  /// 启动页（冷启动首屏）
  static const splash = '/splash';

  /// 主壳（4 Tab：推荐 / 剧场 / 榜单 / 我的）
  static const shell = '/';

  static const login = '/login';
  static const register = '/register';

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

  /// 播放页（**首集起播**）：`/play/:dramaId` —— 剧场 / 榜单 / 搜索结果 / 我的收藏
  /// 四个入口点击后走这里（它们只有 `dramaId`）。
  ///
  /// 播哪一集由播放页取 c03 详情的**第 1 集**决定，起播位**恒为 0** —— 这四处
  /// **不消费观看记录**（产品口径 2026-10-09：取消此前的自动续播口径）。
  /// 续播只留两个显式入口：剧详情主按钮、观看历史（都带 `startPositionMs`）。
  ///
  /// ⚠️ 与 [play] 是**同一个页面**的两个模式（`episodeId` 可选），不是两个页面：
  /// [play] 用于显式选集（剧详情宫格/主按钮、观看历史），**行为不变**。
  static const playFirstEpisode = '/play/:dramaId';

  /// 观看历史（`specs/play_watch_history.yaml`）。从「我的」压栈进入。
  static const history = '/history';

  // ── B3（已登记，付费闭环）──
  /// 开通会员（`specs/trade_vip_plans.yaml`）。从付费墙 / 个人中心压栈进入。
  static const vipPlans = '/vip';

  /// 金币充值（`specs/trade_coin_recharge.yaml`）。
  static const coinRecharge = '/coins/recharge';

  /// 金币钱包（`specs/trade_coin_wallet.yaml`）。
  static const wallet = '/wallet';

  /// 我的订单（`specs/trade_order_list.yaml`）。
  /// 可选 `?type=VIP|COIN` 做筛选（规格 `route_arguments.type`），页面自读 `Get.parameters`。
  static const orders = '/orders';

  // ── B4（已登记）──
  /// 意见反馈（`specs/account_feedback.yaml`）。**需登录**（已加进
  /// `SessionController.requiresLoginRoutes`）—— 从设置页 / 个人中心压栈进入。
  static const feedback = '/feedback';

  /// 搜索（`specs/content_search.yaml`）。**游客可用**（历史区需登录），
  /// 所以**不**进 `requiresLoginRoutes` —— 被登出时页面切游客态继续可用。
  /// 剧场页顶栏的搜索按钮已带 `routeRegistered` 守卫，登记后**自动生效**。
  static const search = '/search';

  /// 我的收藏（`specs/interaction_favorites.yaml`）。**需登录**。
  ///
  /// ⚠️ 注意**评论面板与举报弹窗不是路由** —— 它们是 `Get.bottomSheet` / `Get.dialog`，
  /// 分别由播放页调 `showCommentSheet(...)`、由评论行与剧详情调 `showReportDialog(...)` 唤起，
  /// 所以这里**不该**给它们登记路由常量。
  static const favorites = '/favorites';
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
