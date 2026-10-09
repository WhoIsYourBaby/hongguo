import 'package:get/get.dart';

import '../../modules/auth/login/login_logic.dart';
import '../../modules/auth/login/login_view.dart';
import '../../modules/auth/register/register_logic.dart';
import '../../modules/auth/register/register_view.dart';
import '../../modules/drama_detail/drama_detail_logic.dart';
import '../../modules/drama_detail/drama_detail_view.dart';
import '../../modules/feedback/feedback_logic.dart';
import '../../modules/feedback/feedback_view.dart';
import '../../modules/play/play_history_logic.dart';
import '../../modules/play/play_history_view.dart';
import '../../modules/play/play_player_logic.dart';
import '../../modules/play/play_player_view.dart';
import '../../modules/settings/settings_logic.dart';
import '../../modules/settings/settings_view.dart';
import '../../modules/shell/shell_view.dart';
import '../../modules/splash/splash_logic.dart';
import '../../modules/splash/splash_view.dart';
import '../../modules/trade/coin_recharge/coin_recharge_logic.dart';
import '../../modules/trade/coin_recharge/coin_recharge_view.dart';
import '../../modules/trade/coin_wallet/coin_wallet_logic.dart';
import '../../modules/trade/coin_wallet/coin_wallet_view.dart';
import '../../modules/trade/order_list/order_list_logic.dart';
import '../../modules/trade/order_list/order_list_view.dart';
import '../../modules/trade/vip_plans/vip_plans_logic.dart';
import '../../modules/interaction/favorites_logic.dart';
import '../../modules/interaction/favorites_view.dart';
import '../../modules/search/search_logic.dart';
import '../../modules/search/search_view.dart';
import '../../modules/trade/vip_plans/vip_plans_view.dart';
import '../debug/page_tag.dart';
import '../network/account_api.dart';
import '../network/auth_api.dart';
import '../network/content_api.dart';
import '../network/interaction_api.dart';
import '../network/play_api.dart';
import '../network/search_api.dart';
import '../network/trade_api.dart';
import '../session/session_controller.dart';
import 'app_routes.dart';

/// 播放页的两个路由模式（`/play/:dramaId/:episodeId` 与 `/play/:dramaId`）共用这一份
/// 工厂：**同一个页面 + 同一份 binding**，唯一差别是 `GetPage.name`。
///
/// ⚠️ 别把这两段复制成两份 —— binding 将来多一个依赖时，只改一处会让两条模式行为不一致。
/// 两个模式都必须在 [AppPages.pages] 里登记，否则列表入口会落 `/notfound`
/// （`test/core/play_route_contract_test.dart` 守住这条）。
GetPage _playPage(String name) => GetPage(
  name: name,
  page: () => const PageTagFrame(child: PlayPlayerView()),
  binding: BindingsBuilder(() {
    Get.lazyPut<PlayPlayerLogic>(
      () => PlayPlayerLogic(
        api: Get.find<PlayApi>(),
        contentApi: Get.find<ContentApi>(),
      ),
    );
  }),
);

/// 路由表 + 每页的依赖绑定（GetX）。
///
/// 纪律：**一页一 Binding**，页面用到的 logic 在这里装配，视图里不 `Get.put` 业务对象。
///
/// ⚠️ 每个 `page` 外面都包了一层 `PageTagFrame`：debug 运行（`flutter run`）时在页面
/// 角落显示该页类名，便于「看到界面 → 定位代码」。它在 `flutter test` 与 release 下
/// 完全关闭且不产生任何额外布局，见 `core/debug/page_tag.dart`。
/// **新增路由时照抄这层包装**（`test/core/page_tag_test.dart` 会检查有没有漏包）；
/// 4 个 Tab 子视图不是路由，它们在 `shell_view.dart` 里各自包了一层。
class AppPages {
  const AppPages._();

  static final pages = <GetPage>[
    GetPage(
      name: AppRoutes.splash,
      page: () => const PageTagFrame(child: SplashView()),
      binding: BindingsBuilder(() {
        // ⚠️ 这里必须用 `Get.put`，**不能**换成 `Get.lazyPut`：
        // 启动页 logic 的唯一入口是 `onReady → boot()`，而 `GetView` 只在视图里
        // 显式读 `controller` 时才会 `Get.find`（`SplashView` 不需要 logic 的任何字段）。
        // lazyPut 只登记工厂不建实例 → 没有实例就没有 onReady → App 永远停在 /splash，
        // 日志止于 `[GETX] GOING TO ROUTE /splash`。
        // 回归用例：`test/modules/splash_boot_test.dart`。
        Get.put<SplashLogic>(
          SplashLogic(Get.find<AccountApi>(), Get.find<SessionController>()),
        );
      }),
    ),
    GetPage(
      name: AppRoutes.shell,
      page: () => const PageTagFrame(child: MainShellView()),
    ),
    GetPage(
      name: AppRoutes.login,
      page: () => const PageTagFrame(child: LoginView()),
      binding: BindingsBuilder(() {
        Get.lazyPut<LoginLogic>(
          () => LoginLogic(Get.find<AuthApi>(), Get.find<SessionController>()),
        );
      }),
    ),
    GetPage(
      name: AppRoutes.register,
      page: () => const PageTagFrame(child: RegisterView()),
      binding: BindingsBuilder(() {
        Get.lazyPut<RegisterLogic>(
          () =>
              RegisterLogic(Get.find<AuthApi>(), Get.find<SessionController>()),
        );
      }),
    ),
    GetPage(
      name: AppRoutes.settings,
      page: () => const PageTagFrame(child: SettingsView()),
      binding: BindingsBuilder(() {
        Get.lazyPut<SettingsLogic>(
          () => SettingsLogic(Get.find<SessionController>()),
        );
      }),
    ),
    // ── B1（S1-4）──
    // 剧详情：`dramaId` 由 logic 自己从 `Get.parameters['id']` 读，binding 不传参。
    GetPage(
      name: AppRoutes.dramaDetail,
      page: () => const PageTagFrame(child: DramaDetailView()),
      binding: BindingsBuilder(() {
        Get.lazyPut<DramaDetailLogic>(
          () => DramaDetailLogic(Get.find<ContentApi>()),
        );
      }),
    ),
    // ── B2（S2）──
    // 播放页：`dramaId` / `episodeId` 由 logic 自己读 `Get.parameters`，binding 不传参。
    // `engine` / `isLoggedIn` 走生产默认值（`VideoPlaybackEngine` + `SessionController`）。
    //
    // ⚠️ 两个模式（显式带集 / 只给剧的首集起播）是**同一个页面 + 同一份 binding**，所以用同一个
    //    工厂函数生成 —— 复制两份的话，将来 binding 多一个依赖只改一处，两条模式行为就会不一致。
    _playPage(AppRoutes.play),
    // 播放页（**首集起播**）：`/play/:dramaId` —— 剧场 / 榜单 / 搜索 / 我的收藏四入口。
    //    两个模式互斥（`/play/4485` 匹配不到带集的模式，反之亦然），顺序无关。
    //    这四处**不消费观看记录**（产品口径 2026-10-09）：播哪一集由 `PlayPlayerLogic`
    //    取 c03 详情的**第 1 集**决定，起播位恒为 0。
    //    契约（字面量一致 + 两条都登记）由 `test/core/play_route_contract_test.dart` 守住。
    _playPage(AppRoutes.playFirstEpisode),
    GetPage(
      name: AppRoutes.history,
      page: () => const PageTagFrame(child: PlayHistoryView()),
      binding: BindingsBuilder(() {
        Get.lazyPut<PlayHistoryLogic>(
          () => PlayHistoryLogic(api: Get.find<PlayApi>()),
        );
      }),
    ),
    // ── B3（S3）：付费闭环四页 ──
    // ⚠️ 付费墙 sheet **不是路由** —— 它是播放页内的 overlay，由凭证响应驱动，
    //    所以这里没有它的 GetPage（`PlayPlayerLogic` 需要时会自行装配 `PlayPaywallLogic`）。
    GetPage(
      name: AppRoutes.vipPlans,
      page: () => const PageTagFrame(child: VipPlansView()),
      binding: BindingsBuilder(() {
        Get.lazyPut<VipPlansLogic>(
          () => VipPlansLogic(
            Get.find<TradeApi>(),
            // 两个可选依赖：支付成功后刷新会员状态；拿不到就降级（不影响「支付成功」）
            accountApi: Get.find<AccountApi>(),
            session: Get.find<SessionController>(),
          ),
        );
      }),
    ),
    GetPage(
      name: AppRoutes.coinRecharge,
      page: () => const PageTagFrame(child: CoinRechargeView()),
      binding: BindingsBuilder(() {
        Get.lazyPut<CoinRechargeLogic>(() => CoinRechargeLogic(Get.find<TradeApi>()));
      }),
    ),
    GetPage(
      name: AppRoutes.wallet,
      page: () => const PageTagFrame(child: CoinWalletView()),
      binding: BindingsBuilder(() {
        Get.lazyPut<CoinWalletLogic>(() => CoinWalletLogic(Get.find<TradeApi>()));
      }),
    ),
    GetPage(
      name: AppRoutes.orders,
      page: () => const PageTagFrame(child: OrderListView()),
      binding: BindingsBuilder(() {
        Get.lazyPut<OrderListLogic>(
          () => OrderListLogic(
            Get.find<TradeApi>(),
            accountApi: Get.find<AccountApi>(),
            // 规格 `route_arguments.type`（可选）：`/orders?type=VIP`
            typeFilter: Get.parameters['type'],
          ),
        );
      }),
    ),
    // ── B4（S4）──
    // 意见反馈：**需登录** —— 已加进 `SessionController.requiresLoginRoutes`，
    // token 失效时由统一登出直接跳登录（页面自身也带未登录态兜底）。
    GetPage(
      name: AppRoutes.feedback,
      page: () => const PageTagFrame(child: FeedbackView()),
      binding: BindingsBuilder(() {
        Get.lazyPut<FeedbackLogic>(
          () => FeedbackLogic(Get.find<AccountApi>(), Get.find<SessionController>()),
        );
      }),
    ),
    // 搜索：**游客可用**（规格 `states.guest`：搜索可用、隐藏历史区块、不提示必须登录），
    // 所以**不**进 `requiresLoginRoutes`。剧场页顶栏的搜索按钮已带守卫，登记后自动生效。
    GetPage(
      name: AppRoutes.search,
      page: () => const PageTagFrame(child: SearchView()),
      binding: BindingsBuilder(() {
        Get.lazyPut<SearchLogic>(
          () => SearchLogic(Get.find<SearchApi>(), Get.find<SessionController>()),
        );
      }),
    ),
    // 我的收藏：**需登录**。评论面板/举报弹窗**不是路由**（bottomSheet/dialog）：
    // 评论面板由**推荐流与播放页**调 `showCommentSheet`；举报弹窗由**评论行**（`COMMENT`，
    // 仅他人评论）与**剧详情右上角**（`DRAMA`）调 `showReportDialog`。
    GetPage(
      name: AppRoutes.favorites,
      page: () => const PageTagFrame(child: FavoritesView()),
      binding: BindingsBuilder(() {
        Get.lazyPut<FavoritesLogic>(
          () => FavoritesLogic(api: Get.find<InteractionApi>()),
        );
      }),
    ),
  ];
}
