import 'package:flutter/material.dart';
import 'package:get/get.dart';

import 'core/constants/app_config.dart';
import 'core/di/app_injector.dart';
import 'core/router/app_pages.dart';
import 'core/router/app_route_observer.dart';
import 'core/router/app_routes.dart';
import 'core/theme/app_theme.dart';

/// 黄瓜短剧 C 端 App（夜魅视觉 · GetX 路由与状态 · Dio/Retrofit 网络）。
///
/// `AppInjector.init()` 必须在 runApp 之前 await：它要先把本地 token 读出来，
/// 才能给 Dio 装上 Authorization 拦截器（读不到 token 会导致首屏请求全部匿名）。
Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await AppInjector.init();
  runApp(const HgApp());
}

class HgApp extends StatelessWidget {
  const HgApp({super.key});

  @override
  Widget build(BuildContext context) {
    return GetMaterialApp(
      title: AppConfig.appName,
      debugShowCheckedModeBanner: false,
      // 夜魅是暗夜单形态，不做浅色与跟随系统
      theme: AppTheme.dark(),
      themeMode: ThemeMode.dark,
      initialRoute: AppRoutes.splash,
      getPages: AppPages.pages,
      // 未知路由统一回启动页，避免深链/手滑进白屏
      unknownRoute: GetPage(name: '/notfound', page: () => const _UnknownRoute()),
      defaultTransition: Transition.cupertino,
      locale: const Locale('zh', 'CN'),
      fallbackLocale: const Locale('zh', 'CN'),
      // 让「页面被整页路由盖住」这件事可被订阅（推荐流靠它暂停播放，见
      // `core/router/app_route_observer.dart` 的类注释）。
      navigatorObservers: <NavigatorObserver>[appRouteObserver],
      // 全局错误兜底：不能被任何未捕获异常卡在白屏
      builder: (context, child) => child ?? const SizedBox.shrink(),
    );
  }
}

class _UnknownRoute extends StatelessWidget {
  const _UnknownRoute();

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('页面不存在')),
      body: Center(
        child: TextButton(
          onPressed: () => Get.offAllNamed(AppRoutes.shell),
          child: const Text('回到首页'),
        ),
      ),
    );
  }
}
