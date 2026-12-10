// 个人中心（底部 Tab「我的」）widget 测试 —— 对应 `specs/user_profile_home.yaml`。
//
// 重点覆盖规格的**状态机与验收标准**：
// ① guest 不请求接口；② 已登录展示四项**服务端派生**数据；
// ③ `avatar` 恒为 null → 预设头像（不出现裂图位）；④ 昵称错误绑定在弹层内且不清空输入；
// ⑤ 20003 切 guest 且不再显示旧账号数据；⑥ 网络错误**不**渲染成 guest；
// ⑦ 退出登录二次确认；⑧ 各入口路由；⑨「不在本 Tab 时不请求」——
//    最后一条是既有 `splash_boot_test`（它 pump 整个 shell，断言 `profileCalls == 1`）的前提；
// ⑩ 原「设置」页整页并入后的通用区（清除缓存 / 关于与版本号 / 用户协议与隐私政策）
//    与「页面里不再有任何设置入口」（`/settings` 已删）。
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/core/constants/app_config.dart';
import 'package:hg_app/core/constants/error_code.dart';
import 'package:hg_app/core/network/account_api.dart';
import 'package:hg_app/core/network/api_exception.dart';
import 'package:hg_app/core/network/dio_client.dart';
import 'package:hg_app/core/network/models/auth_models.dart';
import 'package:hg_app/core/router/app_routes.dart';
import 'package:hg_app/core/session/session_controller.dart';
import 'package:hg_app/core/storage/local_store.dart';
import 'package:hg_app/modules/profile/profile_view.dart';
import 'package:hg_app/modules/shell/shell_view.dart' show ShellLogic;
import 'package:shared_preferences/shared_preferences.dart';

import '../fake_content_api.dart' show ok;
import 'fake_account_api.dart';

/// 路由打点页：用来断言「点了入口真的导航了」。
class _Marker extends StatelessWidget {
  const _Marker(this.text);

  final String text;

  @override
  Widget build(BuildContext context) =>
      Scaffold(body: Center(child: Text(text)));
}

void main() {
  tearDown(Get.reset);

  late SessionController session;
  late FakeAccountApi api;

  void usePhoneSurface(WidgetTester tester) {
    tester.view.physicalSize = const Size(1200, 2400);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
  }

  /// 点一个可能在**折叠线以下**的元素：先滚到可见再点。
  ///
  /// ⚠️ 不做这一步的话 `tester.tap` 会静默点在空处（日志只有 warning），
  /// 表现为「点了但什么都没发生」，很难查。
  Future<void> tapKey(WidgetTester tester, Key key) async {
    final finder = find.byKey(key);
    await tester.ensureVisible(finder);
    await tester.pumpAndSettle();
    await tester.tap(finder);
    await tester.pumpAndSettle();
  }

  /// 等 GetX 的 toast 自己消失（它有 3 秒的自动关闭 Timer；
  /// 测试结束时还挂着会被 flutter_test 判为「Timer is still pending」）。
  Future<void> waitSnackbarGone(WidgetTester tester) async {
    await tester.pump(const Duration(seconds: 4));
    await tester.pumpAndSettle();
  }

  /// 装配依赖（真假掺半：只有网络对象是假的）并 pump 个人中心。
  Future<void> pumpProfile(
    WidgetTester tester, {
    bool loggedIn = true,
    FakeAccountApi? fakeApi,
    List<GetPage<dynamic>> extraRoutes = const <GetPage<dynamic>>[],
    int tabIndex = 3,
    bool withShell = true,
  }) async {
    usePhoneSurface(tester);
    SharedPreferences.setMockInitialValues(<String, Object>{});
    await LocalStore.init();

    final client = DioClient.create();
    Get.put<DioClient>(client, permanent: true);

    session = SessionController(client);
    Get.put<SessionController>(session, permanent: true);
    if (loggedIn) {
      await session.saveSession(
        const AuthSession(
          token: 'token-profile-test',
          user: UserBrief(id: 42, nickname: '张三'),
        ),
      );
    }

    api = fakeApi ?? FakeAccountApi(onProfile: profileOk(profileFixture()));
    Get.put<AccountApi>(api, permanent: true);

    // 主壳的 Tab 索引（只读引用）：默认「我的」= 3
    if (withShell) {
      final shell = ShellLogic();
      Get.put<ShellLogic>(shell, permanent: true);
      shell.index.value = tabIndex;
    }

    await tester.pumpWidget(
      GetMaterialApp(
        initialRoute: '/',
        getPages: [
          // ⚠️ 真实链路里本页是 **shell 的 `Scaffold.body`** 里的 Tab 子视图
          //（`MainShellView` 用 IndexedStack 承载），`InkWell` 需要 Material 祖先 ——
          // 测试里必须同样补一层 Scaffold，否则测的就不是线上那棵树。
          GetPage(
            name: '/',
            page: () => const Scaffold(body: ProfileView()),
          ),
          GetPage(name: AppRoutes.login, page: () => const _Marker('LOGIN-PAGE')),
          GetPage(
            name: AppRoutes.register,
            page: () => const _Marker('REGISTER-PAGE'),
          ),
          GetPage(name: AppRoutes.wallet, page: () => const _Marker('WALLET-PAGE')),
          GetPage(name: AppRoutes.orders, page: () => const _Marker('ORDERS-PAGE')),
          GetPage(
            name: AppRoutes.history,
            page: () => const _Marker('HISTORY-PAGE'),
          ),
          GetPage(name: AppRoutes.vipPlans, page: () => const _Marker('VIP-PAGE')),
          ...extraRoutes,
        ],
      ),
    );
    await tester.pumpAndSettle();
  }

  // ══════════════════════ 未登录（guest） ══════════════════════

  testWidgets('未登录：guest 态、**不发 profile 请求**、有登录/注册入口', (tester) async {
    await pumpProfile(tester, loggedIn: false);

    expect(api.profileCalls, 0, reason: 'guest 态不得请求 profile（规格 states.guest）');
    expect(find.byKey(const Key('profile-guest')), findsOneWidget);
    expect(find.text('登录后，追剧进度跟着你走'), findsOneWidget);
    expect(find.byKey(const Key('profile-login')), findsOneWidget);
    expect(find.byKey(const Key('profile-register')), findsOneWidget);
    // 未登录不展示账号数据区
    expect(find.byKey(const Key('profile-identity')), findsNothing);
    expect(find.byKey(const Key('profile-assets')), findsNothing);
    expect(find.byKey(const Key('profile-logout')), findsNothing);
  });

  testWidgets('未登录点「登录」进登录页；点「注册」进注册页', (tester) async {
    await pumpProfile(tester, loggedIn: false);

    await tapKey(tester, const Key('profile-login'));
    expect(find.text('LOGIN-PAGE'), findsOneWidget);

    Get.back<void>();
    await tester.pumpAndSettle();
    await tapKey(tester, const Key('profile-register'));
    expect(find.text('REGISTER-PAGE'), findsOneWidget);
  });

  testWidgets('未登录：订单入口置灰（点不进），反馈与通用区仍可用', (tester) async {
    await pumpProfile(tester, loggedIn: false);

    await tapKey(tester, const Key('profile-menu-order'));
    expect(find.text('ORDERS-PAGE'), findsNothing, reason: '订单是本人数据，未登录置灰');

    // 原设置页的通用区在未登录时同样可见（规格 `general_section`：visibility 始终）
    expect(find.byKey(const Key('profile-general')), findsOneWidget);
    expect(find.byKey(const Key('profile-general-clear-cache')), findsOneWidget);
    expect(find.byKey(const Key('profile-general-about')), findsOneWidget);
    expect(find.byKey(const Key('profile-general-legal')), findsOneWidget);

    await tapKey(tester, const Key('profile-menu-feedback'));
    expect(
      find.text('意见反馈页路由尚未注册（等 Lead 注册后即可进入）'),
      findsOneWidget,
    );
    expect(Get.currentRoute, '/', reason: '未登记时不得跳走');
    await waitSnackbarGone(tester);
  });

  // ══════════════════════ 已登录：数据渲染 ══════════════════════

  testWidgets('已登录：按服务端派生值渲染昵称/账号 ID/金币/收藏/历史', (tester) async {
    await pumpProfile(
      tester,
      fakeApi: FakeAccountApi(
        onProfile: profileOk(
          profileFixture(
            id: 42,
            nickname: '李四',
            coinBalance: 1240,
            favoriteCount: 3,
            historyCount: 12,
          ),
        ),
      ),
    );

    expect(api.profileCalls, 1);
    expect(find.byKey(const Key('profile-identity')), findsOneWidget);
    expect(find.text('李四'), findsOneWidget);
    // 账号 ID 是 Text.rich（数字部分用 mono）
    expect(find.text('账号 ID 42', findRichText: true), findsOneWidget);
    // 三个派生统计：千分位 + 原样来自接口
    expect(find.text('1,240'), findsOneWidget);
    expect(find.text('3'), findsOneWidget);
    expect(find.text('12'), findsOneWidget);
    // 非会员：没有会员标、卡片是「未开通」文案
    expect(find.byKey(const Key('profile-vip-tag')), findsNothing);
    // 按稿子：这行只在**会员卡**里；账号头在非会员时不重复它（只有账号 ID）
    // ⚠️ 2026-10-12 起文案改「购剧享会员折扣」—— 原「开通后全站剧集通看」已不成立
    expect(find.text('尚未开通，开通后购剧享会员折扣'), findsOneWidget);
    expect(find.text('开通会员'), findsOneWidget);
  });

  testWidgets('isVip=true：显示会员标 + 到期日 + 「续费会员」', (tester) async {
    await pumpProfile(
      tester,
      fakeApi: FakeAccountApi(
        onProfile: profileOk(
          profileFixture(
            isVip: true,
            // 本地时间，避免测试机时区影响 yyyy-MM-dd
            vipExpireAt: DateTime(2026, 11, 5, 12),
          ),
        ),
      ),
    );

    expect(find.byKey(const Key('profile-vip-tag')), findsOneWidget);
    expect(
      find.descendant(
        of: find.byKey(const Key('profile-vip-sub')),
        matching: find.text('会员有效期至 2026-11-05'),
      ),
      findsOneWidget,
    );
    expect(find.text('续费会员'), findsOneWidget);
    expect(find.text('开通会员'), findsNothing);
  });

  testWidgets('⚠️ avatar 恒为 null → 预设头像；页面不出现任何 Image（无裂图位）', (tester) async {
    await pumpProfile(
      tester,
      fakeApi: FakeAccountApi(
        onProfile: profileOk(profileFixture(nickname: '张三', avatar: null)),
      ),
    );

    expect(find.byKey(const Key('profile-avatar')), findsOneWidget);
    // 预设头像 = 昵称首字
    expect(
      find.descendant(
        of: find.byKey(const Key('profile-avatar')),
        matching: find.text('张'),
      ),
      findsOneWidget,
    );
    expect(find.byType(Image), findsNothing, reason: '头像本期不做，不该有任何图片组件');
  });

  testWidgets('首屏骨架：数据未回来时展示骨架，回来后替换为真实内容', (tester) async {
    final completer = Completer<void>();
    final fake = FakeAccountApi(
      onProfile: () async {
        await completer.future;
        return ok(profileFixture(nickname: '回来的昵称'));
      },
    );
    await pumpProfile(tester, fakeApi: fake);

    expect(find.byKey(const Key('profile-skeleton')), findsOneWidget);
    expect(find.byKey(const Key('profile-identity')), findsNothing);

    completer.complete();
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('profile-skeleton')), findsNothing);
    expect(find.text('回来的昵称'), findsOneWidget);
  });

  // ══════════════════════ 错误态 ══════════════════════

  testWidgets('⚠️ 20003：不再显示旧账号数据；session 清空后切 guest', (tester) async {
    await pumpProfile(
      tester,
      fakeApi: FakeAccountApi(
        onProfile: () async => throw const BizException(
          code: ErrorCode.unauthorized,
          message: '登录状态已失效，请重新登录',
        ),
      ),
    );

    // 统一登出由 SessionController.handleUnauthorized 负责（DioClient 的拦截器），
    // 本页只保证**不显示任何账号数据**
    expect(find.byKey(const Key('profile-identity')), findsNothing);
    expect(find.byKey(const Key('profile-assets')), findsNothing);
    expect(find.text('张三'), findsNothing);

    // 拦截器清掉本地凭证后（真实链路同序），页面切 guest
    await session.clearSessionSilently();
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('profile-guest')), findsOneWidget);
  });

  testWidgets('⚠️ 网络错误：保留入口 + 重试，**不**渲染成 guest', (tester) async {
    var calls = 0;
    final fake = FakeAccountApi(
      onProfile: () async {
        calls++;
        if (calls == 1) {
          throw const HttpFailure(statusCode: 500, message: '服务器开小差了');
        }
        return ok(profileFixture(nickname: '重试成功'));
      },
    );
    await pumpProfile(tester, fakeApi: fake);

    expect(find.byKey(const Key('profile-error')), findsOneWidget);
    expect(find.text('服务器开小差了'), findsOneWidget);
    // 不得误显示为未登录（规格 error_network 的原话）
    expect(find.byKey(const Key('profile-guest')), findsNothing);
    // 入口仍在
    expect(find.byKey(const Key('profile-menu')), findsOneWidget);

    await tapKey(tester, const Key('profile-retry'));

    expect(find.byKey(const Key('profile-error')), findsNothing);
    expect(find.text('重试成功'), findsOneWidget);
  });

  // ══════════════════════ 昵称编辑 ══════════════════════

  Future<void> openNicknameSheet(WidgetTester tester) async {
    await tapKey(tester, const Key('profile-identity'));
    expect(find.byKey(const Key('profile-nickname-sheet')), findsOneWidget);
  }

  testWidgets('昵称编辑：预填 + 计数；保存提交 trim 后的值并更新页面', (tester) async {
    final fake = FakeAccountApi(
      onProfile: profileOk(profileFixture(nickname: '张三')),
      onUpdateProfile: (nickname) async =>
          ok(profileFixture(nickname: nickname)),
    );
    await pumpProfile(tester, fakeApi: fake);
    await openNicknameSheet(tester);

    expect(
      tester
          .widget<TextField>(find.byKey(const Key('profile-nickname-input')))
          .controller
          ?.text,
      '张三',
      reason: '弹层要预填当前昵称',
    );
    expect(find.text('2/20'), findsOneWidget);

    await tester.enterText(
      find.byKey(const Key('profile-nickname-input')),
      '  新昵称  ',
    );
    await tester.pumpAndSettle();
    await tapKey(tester, const Key('profile-nickname-save'));

    expect(fake.nicknamesSent, ['新昵称'], reason: '提交前必须 trim');
    expect(find.byKey(const Key('profile-nickname-sheet')), findsNothing);
    expect(find.text('新昵称'), findsOneWidget);
    // 会话摘要同步（其他页读到的昵称也要更新）
    expect(session.user?.nickname, '新昵称');
    await waitSnackbarGone(tester); // 成功 toast 的自动关闭 Timer
  });

  testWidgets('⚠️ 20202 长度非法（服务端）：错误绑定在弹层内、不清空输入、弹层不关', (tester) async {
    final fake = FakeAccountApi(
      onProfile: profileOk(profileFixture(nickname: '张三')),
      onUpdateProfile: (_) async => throw const BizException(
        code: ErrorCode.nicknameLength,
        message: '昵称长度需在 1–20 字符之间',
      ),
    );
    await pumpProfile(tester, fakeApi: fake);
    await openNicknameSheet(tester);

    await tester.enterText(
      find.byKey(const Key('profile-nickname-input')),
      '新昵称',
    );
    await tester.pumpAndSettle();
    await tapKey(tester, const Key('profile-nickname-save'));

    expect(find.byKey(const Key('profile-nickname-sheet')), findsOneWidget);
    expect(
      find.byKey(const Key('profile-nickname-error')),
      findsOneWidget,
      reason: '错误要落在弹层里',
    );
    expect(find.text('昵称长度需在 1–20 字符之间'), findsOneWidget);
    expect(
      tester
          .widget<TextField>(find.byKey(const Key('profile-nickname-input')))
          .controller
          ?.text,
      '新昵称',
      reason: '失败不能清空输入',
    );
  });

  testWidgets('昵称本地校验：空 / 超 20 字 → 保存按钮禁用', (tester) async {
    await pumpProfile(tester);
    await openNicknameSheet(tester);

    final save = find.byKey(const Key('profile-nickname-save'));

    await tester.enterText(find.byKey(const Key('profile-nickname-input')), '   ');
    await tester.pumpAndSettle();
    expect(tester.widget<FilledButton>(save).onPressed, isNull);

    await tester.enterText(
      find.byKey(const Key('profile-nickname-input')),
      '字' * 21,
    );
    await tester.pumpAndSettle();
    expect(tester.widget<FilledButton>(save).onPressed, isNull);
    expect(find.text('21/20'), findsOneWidget);

    await tester.enterText(
      find.byKey(const Key('profile-nickname-input')),
      '字' * 20,
    );
    await tester.pumpAndSettle();
    expect(tester.widget<FilledButton>(save).onPressed, isNotNull);
  });

  // ══════════════════════ 退出登录 ══════════════════════

  testWidgets('退出登录：二次确认；取消则保持登录', (tester) async {
    await pumpProfile(tester);

    await tapKey(tester, const Key('profile-logout'));
    expect(find.byKey(const Key('profile-logout-confirm')), findsOneWidget);

    await tapKey(tester, const Key('profile-logout-cancel'));
    expect(session.isLoggedIn, isTrue, reason: '取消不得登出');
    expect(find.byKey(const Key('profile-identity')), findsOneWidget);
  });

  testWidgets('退出登录：确认 → 清本地凭证并切 guest', (tester) async {
    await pumpProfile(tester);

    await tapKey(tester, const Key('profile-logout'));
    await tapKey(tester, const Key('profile-logout-ok'));

    expect(session.isLoggedIn, isFalse);
    expect(find.byKey(const Key('profile-guest')), findsOneWidget);
    expect(find.byKey(const Key('profile-identity')), findsNothing);
  });

  // ══════════════════════ 入口路由 ══════════════════════

  testWidgets('资产入口：金币→钱包、历史→观看历史', (tester) async {
    await pumpProfile(tester);

    await tapKey(tester, const Key('profile-asset-coin'));
    expect(find.text('WALLET-PAGE'), findsOneWidget);
    Get.back<void>();
    await tester.pumpAndSettle();

    await tapKey(tester, const Key('profile-asset-history'));
    expect(find.text('HISTORY-PAGE'), findsOneWidget);
  });

  testWidgets('收藏：`/favorites` 未登记 → 只提示，不跳 `/notfound`', (tester) async {
    await pumpProfile(tester);

    await tapKey(tester, const Key('profile-asset-favorite'));
    expect(find.text('我的收藏页将在后续批次接入'), findsOneWidget);
    expect(Get.currentRoute, '/', reason: '未登记时不得跳走');
    await waitSnackbarGone(tester);
  });

  testWidgets('收藏：`/favorites` 登记后 → 直接能进（view 一行不用改）', (tester) async {
    await pumpProfile(
      tester,
      extraRoutes: [
        GetPage(name: '/favorites', page: () => const _Marker('FAVORITES-PAGE')),
      ],
    );

    await tapKey(tester, const Key('profile-asset-favorite'));
    expect(find.text('FAVORITES-PAGE'), findsOneWidget);
  });

  testWidgets('会员入口 → VIP 套餐页；订单 → 我的订单', (tester) async {
    await pumpProfile(tester);

    await tapKey(tester, const Key('profile-vip-btn'));
    expect(find.text('VIP-PAGE'), findsOneWidget);
    Get.back<void>();
    await tester.pumpAndSettle();

    await tapKey(tester, const Key('profile-menu-order'));
    expect(find.text('ORDERS-PAGE'), findsOneWidget);
  });

  // ══════════════════════ 通用区（原「设置」页并入） ══════════════════════

  testWidgets('⚠️ 设置页已整页并入：顶栏与列表都不再有「设置」入口', (tester) async {
    await pumpProfile(tester);

    expect(
      find.byKey(const Key('profile-appbar-settings')),
      findsNothing,
      reason: '设置页已删除，顶栏按钮不得残留',
    );
    expect(find.byKey(const Key('profile-menu-settings')), findsNothing);
    expect(find.text('设置'), findsNothing, reason: '页面里不该再出现「设置」字样');
    // 原设置页的四项能力现在都在本页
    expect(find.byKey(const Key('profile-menu-feedback')), findsOneWidget);
    expect(find.byKey(const Key('profile-general-clear-cache')), findsOneWidget);
    expect(find.byKey(const Key('profile-general-about')), findsOneWidget);
    expect(find.byKey(const Key('profile-general-legal')), findsOneWidget);
    expect(find.byKey(const Key('profile-logout')), findsOneWidget);
  });

  testWidgets('清除缓存：提示「已清理」，且**不影响登录态**', (tester) async {
    await pumpProfile(tester);

    await tapKey(tester, const Key('profile-general-clear-cache'));

    expect(find.text('本地缓存已清除（不影响登录状态）'), findsOneWidget);
    expect(session.isLoggedIn, isTrue, reason: '清缓存绝不清凭证');
    expect(find.byKey(const Key('profile-identity')), findsOneWidget);
    await waitSnackbarGone(tester);
  });

  testWidgets('关于与版本号：弹层展示应用名与**本机**版本号，不请求后端', (tester) async {
    await pumpProfile(tester);
    final callsBefore = api.profileCalls;

    await tapKey(tester, const Key('profile-general-about'));

    expect(find.byKey(const Key('profile-about-dialog')), findsOneWidget);
    expect(find.text(AppConfig.appName), findsOneWidget);
    expect(
      tester
          .widget<Text>(find.byKey(const Key('profile-about-version')))
          .data,
      AppConfig.appVersion,
    );
    expect(api.profileCalls, callsBefore, reason: '关于弹层不请求后端');

    await tapKey(tester, const Key('profile-about-close'));
    expect(find.byKey(const Key('profile-about-dialog')), findsNothing);
  });

  testWidgets('用户协议与隐私政策：弹层静态声明', (tester) async {
    await pumpProfile(tester);

    await tapKey(tester, const Key('profile-general-legal'));
    expect(find.byKey(const Key('profile-legal-dialog')), findsOneWidget);
    // 「用户协议与隐私政策」既是列表行文案也是弹层标题，所以限定在弹层里找
    expect(
      find.descendant(
        of: find.byKey(const Key('profile-legal-dialog')),
        matching: find.text('用户协议与隐私政策'),
      ),
      findsOneWidget,
    );

    await tapKey(tester, const Key('profile-legal-close'));
    expect(find.byKey(const Key('profile-legal-dialog')), findsNothing);
  });

  testWidgets('意见反馈：未登记 → 提示（不落 `/notfound`）', (tester) async {
    await pumpProfile(tester);

    await tapKey(tester, const Key('profile-menu-feedback'));
    expect(find.text('意见反馈页路由尚未注册（等 Lead 注册后即可进入）'), findsOneWidget);
    expect(Get.currentRoute, '/');
    await waitSnackbarGone(tester);
  });

  testWidgets('意见反馈：登记后 → 进反馈页', (tester) async {
    await pumpProfile(
      tester,
      extraRoutes: [
        GetPage(name: '/feedback', page: () => const _Marker('FEEDBACK-PAGE')),
      ],
    );

    await tapKey(tester, const Key('profile-menu-feedback'));
    expect(find.text('FEEDBACK-PAGE'), findsOneWidget);
  });

  // ══════════════════════ Tab 可见性（既有 splash_boot_test 的不变量） ══════════════════════

  testWidgets('⚠️ 不在「我的」Tab 时不请求；切到该 Tab 才请求一次', (tester) async {
    await pumpProfile(tester, tabIndex: 0);

    expect(api.profileCalls, 0, reason: '冷启动停在「推荐」Tab 时不得请求 profile');

    Get.find<ShellLogic>().index.value = 3;
    await tester.pumpAndSettle();

    expect(api.profileCalls, 1);
    expect(find.byKey(const Key('profile-identity')), findsOneWidget);
  });

  testWidgets('冷启动就落在「我的」Tab（上次退出在该 Tab）→ 直接请求一次', (tester) async {
    await pumpProfile(tester, tabIndex: 3);
    expect(api.profileCalls, 1);
  });
}
