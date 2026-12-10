// 冷启动链路冒烟：启动页必须自己跑完 `boot()` 并进主壳。
//
// 这条测试的存在理由（曾经的线上故障）：`SplashLogic` 的唯一入口是
// `onReady → boot()`，而 `GetView` **不会**主动 `Get.find` 控制器。
// 路由 binding 里若只用 `Get.lazyPut` 登记工厂，控制器永远不实例化 →
// `onReady` 不触发 → App 停在启动页，日志止于 `[GETX] GOING TO ROUTE /splash`。
//
// 同时覆盖 `specs/app_splash.yaml` 的三条验收：匿名不请求接口、校验失败放行、
// token 失效静默清本地。
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/core/constants/error_code.dart';
import 'package:hg_app/core/network/account_api.dart';
import 'package:hg_app/core/network/api_envelope.dart';
import 'package:hg_app/core/network/api_exception.dart';
import 'package:hg_app/core/network/dio_client.dart';
import 'package:hg_app/core/network/models/common_models.dart';
import 'package:hg_app/core/network/models/feedback_models.dart';
import 'package:hg_app/core/network/models/profile_models.dart';
import 'package:hg_app/core/router/app_pages.dart';
import 'package:hg_app/core/router/app_routes.dart';
import 'package:hg_app/core/session/session_controller.dart';
import 'package:hg_app/core/storage/local_store.dart';
import 'package:hg_app/modules/feed/feed_view.dart';
import 'package:hg_app/modules/shell/shell_view.dart' show ShellLogic;
import 'package:hg_app/modules/splash/splash_view.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// 与 `LocalStore._kToken` 对齐（私有常量，测试里只能镜像一份）。
const _tokenKey = 'auth_token';

/// 只回放预设结果的假 AccountApi：断言「有没有发请求」和「拿到什么结果」。
class _FakeAccountApi implements AccountApi {
  _FakeAccountApi({this.profileResult});

  /// null 表示不预设 —— 走「接口 404（c02 未实现）」的默认分支。
  final Future<ApiEnvelope<UserProfile>> Function()? profileResult;

  int profileCalls = 0;

  @override
  Future<ApiEnvelope<UserProfile>> profile() {
    profileCalls++;
    final result = profileResult;
    if (result == null) {
      return Future.error(
        const HttpFailure(statusCode: 404, message: '接口未实现'),
      );
    }
    return result();
  }

  @override
  Future<ApiEnvelope<UserProfile>> updateProfile(UpdateProfileRequest body) =>
      throw UnimplementedError();

  // ── c02 的另外 3 个接口（S2-2 补齐）──
  // 冷启动链路只用 `profile()`，这三个不会被调到；
  // 但 `implements AccountApi` 要求实现全部成员，所以显式写明「本 spec 不涉及」，
  // 而不是留个空实现假装它们能用。
  @override
  Future<ApiEnvelope<OkResult>> reportDevice(DeviceReportRequest body) =>
      throw UnimplementedError('冷启动链路不使用设备上报');

  @override
  Future<ApiEnvelope<CreateFeedbackResult>> createFeedback(
    CreateFeedbackRequest body,
  ) => throw UnimplementedError('冷启动链路不使用意见反馈');

  @override
  Future<ApiEnvelope<PagedData<FeedbackItem>>> feedback({
    int? page,
    int? pageSize,
  }) => throw UnimplementedError('冷启动链路不使用意见反馈列表');
}

/// 按 `main()` 的顺序装配依赖后 pump 整个路由表（真假掺半：只有网络对象是假的）。
Future<(_FakeAccountApi, SessionController)> _pumpColdStart(
  WidgetTester tester, {
  String? savedToken,
  _FakeAccountApi? api,
  Map<String, Object> extraPrefs = const <String, Object>{},
}) async {
  SharedPreferences.setMockInitialValues(<String, Object>{
    _tokenKey: ?savedToken,
    ...extraPrefs,
  });
  await LocalStore.init();

  final client = DioClient.create();
  Get.put<DioClient>(client, permanent: true);

  final session = SessionController(client);
  Get.put<SessionController>(session, permanent: true);
  await session.loadFromStorage();

  final accountApi = api ?? _FakeAccountApi();
  Get.put<AccountApi>(accountApi, permanent: true);

  await tester.pumpWidget(
    GetMaterialApp(
      initialRoute: AppRoutes.splash,
      getPages: AppPages.pages,
    ),
  );
  await tester.pumpAndSettle();
  return (accountApi, session);
}

void main() {
  tearDown(() {
    Get.reset();
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  testWidgets('匿名冷启动：不请求接口，自动离开启动页进主壳', (tester) async {
    final (api, _) = await _pumpColdStart(tester);

    expect(api.profileCalls, 0, reason: '本地无 token 时不得发任何请求');
    expect(find.byType(SplashView), findsNothing, reason: '不应卡在启动页');
    expect(find.byType(FeedView), findsOneWidget, reason: '应进入主壳的推荐 Tab');
  });

  testWidgets('冷启动一律落「推荐」：磁盘残留的 last_tab_index 不再生效', (tester) async {
    // 旧版本把「上次所在 Tab = 剧场」写进磁盘；冷启动不得再被它带去剧场。
    await _pumpColdStart(
      tester,
      extraPrefs: <String, Object>{'last_tab_index': 1},
    );

    expect(
      Get.find<ShellLogic>().index.value,
      0,
      reason: '启动应选中第 0 个 Tab（推荐流），不恢复上次所在 Tab',
    );
    expect(find.byType(FeedView), findsOneWidget);
  });

  testWidgets('有 token 但接口 404：保留 token 并进主壳', (tester) async {
    final (api, session) = await _pumpColdStart(tester, savedToken: 'token-x');

    expect(api.profileCalls, 1);
    expect(session.token, 'token-x', reason: '框架级失败不得把用户踢下线');
    expect(find.byType(SplashView), findsNothing);
    expect(find.byType(FeedView), findsOneWidget);
  });

  testWidgets('有 token 且返回 20003：静默清 token 并进主壳', (tester) async {
    final api = _FakeAccountApi(
      profileResult: () => Future.error(
        const BizException(
          code: ErrorCode.unauthorized,
          message: '登录状态已失效，请重新登录',
        ),
      ),
    );
    final (_, session) = await _pumpColdStart(
      tester,
      savedToken: 'token-expired',
      api: api,
    );

    expect(api.profileCalls, 1);
    expect(session.token, isEmpty, reason: 'token 失效要静默清本地');
    expect(find.byType(SplashView), findsNothing);
    expect(find.byType(FeedView), findsOneWidget);
  });
}
