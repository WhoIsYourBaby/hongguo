import 'package:get/get.dart';

import '../../modules/auth/login/login_logic.dart';
import '../../modules/auth/login/login_view.dart';
import '../../modules/auth/register/register_logic.dart';
import '../../modules/auth/register/register_view.dart';
import '../../modules/drama_detail/drama_detail_logic.dart';
import '../../modules/drama_detail/drama_detail_view.dart';
import '../../modules/play/play_history_logic.dart';
import '../../modules/play/play_history_view.dart';
import '../../modules/play/play_player_logic.dart';
import '../../modules/play/play_player_view.dart';
import '../../modules/settings/settings_logic.dart';
import '../../modules/settings/settings_view.dart';
import '../../modules/shell/shell_view.dart';
import '../../modules/splash/splash_logic.dart';
import '../../modules/splash/splash_view.dart';
import '../network/account_api.dart';
import '../network/auth_api.dart';
import '../network/content_api.dart';
import '../network/play_api.dart';
import '../session/session_controller.dart';
import 'app_routes.dart';

/// 路由表 + 每页的依赖绑定（GetX）。
///
/// 纪律：**一页一 Binding**，页面用到的 logic 在这里装配，视图里不 `Get.put` 业务对象。
class AppPages {
  const AppPages._();

  static final pages = <GetPage>[
    GetPage(
      name: AppRoutes.splash,
      page: () => const SplashView(),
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
      page: () => const MainShellView(),
    ),
    GetPage(
      name: AppRoutes.login,
      page: () => const LoginView(),
      binding: BindingsBuilder(() {
        Get.lazyPut<LoginLogic>(
          () => LoginLogic(Get.find<AuthApi>(), Get.find<SessionController>()),
        );
      }),
    ),
    GetPage(
      name: AppRoutes.register,
      page: () => const RegisterView(),
      binding: BindingsBuilder(() {
        Get.lazyPut<RegisterLogic>(
          () =>
              RegisterLogic(Get.find<AuthApi>(), Get.find<SessionController>()),
        );
      }),
    ),
    GetPage(
      name: AppRoutes.settings,
      page: () => const SettingsView(),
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
      page: () => const DramaDetailView(),
      binding: BindingsBuilder(() {
        Get.lazyPut<DramaDetailLogic>(
          () => DramaDetailLogic(Get.find<ContentApi>()),
        );
      }),
    ),
    // ── B2（S2）──
    // 播放页：`dramaId` / `episodeId` 由 logic 自己读 `Get.parameters`，binding 不传参。
    // `engine` / `isLoggedIn` 走生产默认值（`VideoPlaybackEngine` + `SessionController`）。
    GetPage(
      name: AppRoutes.play,
      page: () => const PlayPlayerView(),
      binding: BindingsBuilder(() {
        Get.lazyPut<PlayPlayerLogic>(
          () => PlayPlayerLogic(
            api: Get.find<PlayApi>(),
            contentApi: Get.find<ContentApi>(),
          ),
        );
      }),
    ),
    GetPage(
      name: AppRoutes.history,
      page: () => const PlayHistoryView(),
      binding: BindingsBuilder(() {
        Get.lazyPut<PlayHistoryLogic>(
          () => PlayHistoryLogic(api: Get.find<PlayApi>()),
        );
      }),
    ),
  ];
}
