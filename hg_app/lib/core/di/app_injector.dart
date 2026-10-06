import 'package:get/get.dart';

import '../network/account_api.dart';
import '../network/auth_api.dart';
import '../network/content_api.dart';
import '../network/dio_client.dart';
import '../network/interaction_api.dart';
import '../network/play_api.dart';
import '../network/search_api.dart';
import '../network/trade_api.dart';
import '../session/session_controller.dart';
import '../storage/local_store.dart';

/// 依赖装配（唯一入口，别在页面里 `Get.put` 网络对象）。
///
/// 装配顺序是有依赖的，不要调整：
/// 1. `LocalStore`（要先 await 才拿得到 token）
/// 2. `DioClient` → `AuthApi`（Retrofit 用同一个 Dio 实例）
/// 3. `SessionController`（读本地 token）→ 回填 `DioClient` 的 tokenProvider / onUnauthorized
class AppInjector {
  const AppInjector._();

  static Future<void> init() async {
    await LocalStore.init();

    final client = DioClient.create();
    Get.put<DioClient>(client, permanent: true);
    Get.put<AuthApi>(AuthApi(client.dio), permanent: true);
    Get.put<AccountApi>(AccountApi(client.dio), permanent: true);
    Get.put<ContentApi>(ContentApi(client.dio), permanent: true);
    Get.put<PlayApi>(PlayApi(client.dio), permanent: true);
    Get.put<TradeApi>(TradeApi(client.dio), permanent: true);
    Get.put<InteractionApi>(InteractionApi(client.dio), permanent: true);
    Get.put<SearchApi>(SearchApi(client.dio), permanent: true);

    final session = SessionController(client);
    Get.put<SessionController>(session, permanent: true);
    await session.loadFromStorage();

    client.tokenProvider = () => session.token;
    client.onUnauthorized = session.handleUnauthorized;
    client.onError = (message) {
      if (Get.context == null) return;
      Get.snackbar('提示', message);
    };
  }
}
