// 登录页 widget 测试 —— 对应 `specs/user_login.yaml`。
//
// 本文件目前只守一个回归点：**服务端 message 位出现/消失时，整棵树不得抛异常**。
//
// 背景（2026-10-13 定位）：`LoginView` 的 `ListView(children: [...])` 里，错误位原本写成
// `if (errorMessage != null) ...[SizedBox, _ServerError]` —— 0/2 个 child 的条件展开。
// ListView 的 children **没有 key 时按 index 复用 Element**：错误位一出现，后面每个 child
// 的 index 整体平移 2 位，于是「先逛逛」那颗 `OutlinedButton`（`styleFrom` 里没有 textStyle，
// 落到 M3 默认 `Theme.of(context).textTheme.labelLarge`，`inherit: false`）被**就地更新**成
// 「还没有账号？注册新账号」那颗（`textStyle: TextStyle(fontSize: 14)`，`inherit: true`）。
// 同一个 Element 里 `Material` 的 `AnimatedDefaultTextStyle` 随即在两个 inherit 不同的
// TextStyle 之间插值，debug 下断言：
//
//   Failed to interpolate TextStyles with different inherit values.
//   The relevant error-causing widget was: OutlinedButton
//   OutlinedButton:file:///.../login_view.dart:138:15
//
// 修法不是改样式，而是**让 children 数量恒定**（错误位恒为一个 child，不可见时
// `SizedBox.shrink()`），从根上消掉 index 平移与跨按钮的 Element 复用。
// 本用例就是把这个不变量钉住：一旦有人再把错误位改回条件展开，这里会红。
//
// 三条用例：
// 1. 直接驱动 Rx 状态，错误位反复出现/消失，逐帧断言不抛异常；
// 2. 走真实 `LoginLogic.submit()`（只把 c01 网络出口换成返回 20002 的假实现）；
// 3. 锁布局：错误位不可见时不占位，可见时只把下方内容下推。
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/core/network/api_envelope.dart';
import 'package:hg_app/core/network/auth_api.dart';
import 'package:hg_app/core/network/dio_client.dart';
import 'package:hg_app/core/network/models/auth_models.dart';
import 'package:hg_app/core/session/session_controller.dart';
import 'package:hg_app/core/storage/local_store.dart';
import 'package:hg_app/core/theme/app_theme.dart';
import 'package:hg_app/modules/auth/login/login_logic.dart';
import 'package:hg_app/modules/auth/login/login_view.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// 假 c01——只替换网络出口，其余全是真实链路。
class _FakeAuthApi implements AuthApi {
  _FakeAuthApi({required this.loginEnvelope});

  final ApiEnvelope<AuthSession> loginEnvelope;

  @override
  Future<ApiEnvelope<AuthSession>> login(LoginRequest body) async => loginEnvelope;

  @override
  Future<ApiEnvelope<AuthSession>> register(RegisterRequest body) =>
      throw UnimplementedError('本用例不覆盖注册');

  @override
  Future<ApiEnvelope<AuthSession>> refresh(RefreshRequest body) =>
      throw UnimplementedError('本用例不覆盖续签');
}

void main() {
  late LoginLogic logic;

  setUp(() async {
    Get.testMode = true;
    SharedPreferences.setMockInitialValues(<String, Object>{});
    await LocalStore.init();
    final client = DioClient.create();
    final session = SessionController(client);
    Get.put<SessionController>(session, permanent: true);
    logic = LoginLogic(AuthApi(client.dio), session);
    Get.put<LoginLogic>(logic, permanent: true);
  });

  tearDown(Get.reset);

  Future<void> pumpLogin(WidgetTester tester) async {
    await tester.pumpWidget(
      GetMaterialApp(
        theme: AppTheme.dark(),
        themeMode: ThemeMode.dark,
        home: const LoginView(),
      ),
    );
    await tester.pumpAndSettle();
  }

  /// 连推若干帧，**每帧都断言没有异常**（动画只在帧之间推进，所以必须逐帧看）。
  Future<void> pumpFrames(WidgetTester tester, {int frames = 40}) async {
    for (var i = 0; i < frames; i++) {
      await tester.pump(const Duration(milliseconds: 16));
      expect(tester.takeException(), isNull, reason: '第 $i 帧抛异常');
    }
  }

  testWidgets('错误位出现/消失不改变 children 数量，也就不会跨按钮复用 Element', (tester) async {
    await pumpLogin(tester);

    // 两颗次级入口都在，且各自是独立的 Element。
    expect(find.text('还没有账号？注册新账号'), findsOneWidget);
    expect(find.text('先逛逛'), findsOneWidget);

    // ── 错误位出现 ──
    logic.state.errorMessage.value = '用户名或密码错误';
    await tester.pump();
    expect(find.text('用户名或密码错误'), findsOneWidget);
    await pumpFrames(tester);

    // 文案被清掉（例如重新提交）后同样要安静。
    // ── 错误位消失 ──
    logic.state.errorMessage.value = null;
    await tester.pump();
    expect(find.text('用户名或密码错误'), findsNothing);
    await pumpFrames(tester);

    // 反复横跳：index 平移若存在，这里必然复现
    for (var i = 0; i < 3; i++) {
      logic.state.errorMessage.value = '账号或密码错误';
      await tester.pump();
      await pumpFrames(tester, frames: 20);
      logic.state.errorMessage.value = null;
      await tester.pump();
      await pumpFrames(tester, frames: 20);
    }
  });

  testWidgets('走真实 submit()：20002 失败链路（错误位上屏 + 清空密码）全程不抛异常', (tester) async {
    // 用返回 20002 的假 AuthApi 换掉 setUp 里那个 —— 只为不发真实请求，
    // 其余链路（canSubmit → submit → BizException → errorMessage/清密码 → 重建）全是真的。
    Get.replace<LoginLogic>(
      LoginLogic(
        _FakeAuthApi(
          loginEnvelope: const ApiEnvelope<AuthSession>(
            code: 20002,
            message: '用户名或密码错误',
          ),
        ),
        Get.find<SessionController>(),
      ),
    );
    logic = Get.find<LoginLogic>();
    await pumpLogin(tester);

    await tester.enterText(find.byType(TextField).at(0), 'alice');
    await tester.pump();
    await tester.enterText(find.byType(TextField).at(1), 'secret');
    await tester.pump();

    await tester.tap(find.widgetWithText(ElevatedButton, '登录'));
    await tester.pump(); // 提交在途
    await pumpFrames(tester, frames: 30);

    // 服务端 message 上屏，密码框按规格被清空。
    expect(find.text('用户名或密码错误'), findsOneWidget);
    expect(
      tester.widget<TextField>(find.byType(TextField).at(1)).controller!.text,
      isEmpty,
    );
    // 再横跳一次（错误位消失），把双向的 index 平移都覆盖到。
    logic.state.errorMessage.value = null;
    await tester.pump();
    await pumpFrames(tester, frames: 20);
  });

  testWidgets('空错误位在视觉上不占位（与没有错误位时布局一致）', (tester) async {
    await pumpLogin(tester);
    final double gapWithout = tester.getTopLeft(find.text('还没有账号？注册新账号')).dy;

    logic.state.errorMessage.value = '用户名或密码错误';
    await tester.pump();
    await tester.pumpAndSettle();
    final double gapWith = tester.getTopLeft(find.text('还没有账号？注册新账号')).dy;

    // 错误文案只把下面的内容**往下推**，且「先逛逛」等后续 child 的相对间距不变：
    // 相邻 child 之间该多的就是 12（snug）+ 文案行高，不做精确断言，只锁「确实变高」。
    expect(gapWith, greaterThan(gapWithout));

    logic.state.errorMessage.value = null;
    await tester.pump();
    await tester.pumpAndSettle();
    expect(tester.getTopLeft(find.text('还没有账号？注册新账号')).dy, gapWithout);
  });
}
