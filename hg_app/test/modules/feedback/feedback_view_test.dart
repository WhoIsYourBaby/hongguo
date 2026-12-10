// 意见反馈页 widget 测试 —— 对应 `specs/account_feedback.yaml`。
//
// 全部用**假 AccountApi** 注入（不发真实请求）；登录态用真实 `SessionController`
// + mock 的 SharedPreferences 造出来，路径与 App 一致。
//
// 覆盖：表单初始态/校验、提交成功（清空 + 明确反馈 + 重拉列表）、
// 20204（内容）、20205（冷静期 + 禁用提交）、20206（图片区）、网络失败（保留输入）、
// 历史列表（状态中文/顺序不重排/回复只在有回复时渲染）、空态、错误态、
// 图片上传未接入的口径、未登录态。
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/core/network/account_api.dart';
import 'package:hg_app/core/network/api_envelope.dart';
import 'package:hg_app/core/network/api_exception.dart';
import 'package:hg_app/core/network/dio_client.dart';
import 'package:hg_app/core/network/models/auth_models.dart';
import 'package:hg_app/core/network/models/content_models.dart' show PagedData;
import 'package:hg_app/core/network/models/feedback_models.dart';
import 'package:hg_app/core/network/models/profile_models.dart';
import 'package:hg_app/core/session/session_controller.dart';
import 'package:hg_app/core/storage/local_store.dart';
import 'package:hg_app/modules/feedback/feedback_logic.dart';
import 'package:hg_app/modules/feedback/feedback_view.dart';
import 'package:shared_preferences/shared_preferences.dart';

// ══════════════════════════ 夹具 ══════════════════════════

ApiEnvelope<T> _ok<T>(T data) => ApiEnvelope<T>(
  code: 0,
  message: 'success',
  data: data,
);

PagedData<FeedbackItem> _page(
  List<FeedbackItem> list, {
  int total = -1,
  int page = 1,
  int pageSize = 20,
}) => PagedData<FeedbackItem>(
  list: list,
  total: total < 0 ? list.length : total,
  page: page,
  pageSize: pageSize,
);

FeedbackItem _record({
  required int id,
  required String content,
  FeedbackStatus? status = FeedbackStatus.pending,
  String? reply,
  DateTime? createdAt,
  List<String> images = const [],
}) => FeedbackItem(
  id: id,
  content: content,
  images: images,
  status: status,
  reply: reply,
  createdAt: createdAt ?? DateTime(2026, 10, 4, 21, 38),
);

// ══════════════════════════ 假 AccountApi ══════════════════════════

class _FakeAccountApi implements AccountApi {
  _FakeAccountApi({this.onCreate, this.onFeedback});

  final Future<ApiEnvelope<CreateFeedbackResult>> Function(
    CreateFeedbackRequest body,
  )?
  onCreate;
  final Future<ApiEnvelope<PagedData<FeedbackItem>>> Function(int page)?
  onFeedback;

  final createCalls = <CreateFeedbackRequest>[];
  final feedbackPages = <int>[];

  @override
  Future<ApiEnvelope<CreateFeedbackResult>> createFeedback(
    CreateFeedbackRequest body,
  ) {
    createCalls.add(body);
    final handler = onCreate;
    if (handler == null) {
      return Future.error(
        const HttpFailure(statusCode: 500, message: '服务开小差了，请稍后重试'),
      );
    }
    return handler(body);
  }

  @override
  Future<ApiEnvelope<PagedData<FeedbackItem>>> feedback({
    int? page,
    int? pageSize,
  }) {
    final p = page ?? 1;
    feedbackPages.add(p);
    final handler = onFeedback;
    if (handler == null) {
      return Future.error(
        const NetworkFailure(message: '网络不可用，请检查网络后重试'),
      );
    }
    return handler(p);
  }

  @override
  Future<ApiEnvelope<UserProfile>> profile() => throw UnimplementedError();

  @override
  Future<ApiEnvelope<UserProfile>> updateProfile(UpdateProfileRequest body) =>
      throw UnimplementedError();

  @override
  Future<ApiEnvelope<OkResult>> reportDevice(DeviceReportRequest body) =>
      throw UnimplementedError();
}

// ══════════════════════════ 用例 ══════════════════════════

void main() {
  tearDown(() {
    Get.reset();
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  void usePhoneSurface(WidgetTester tester) {
    tester.view.physicalSize = const Size(1200, 2400);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
  }

  /// 已登录的 `SessionController`（真实实现 + mock 存储，与 App 同路径）。
  Future<SessionController> loggedInSession() async {
    final session = SessionController(DioClient.create());
    await session.saveSession(
      const AuthSession(
        token: 'unit-test-token',
        user: UserBrief(id: 1, nickname: '测试用户'),
      ),
    );
    return session;
  }

  Future<void> pumpFeedback(
    WidgetTester tester,
    _FakeAccountApi api, {
    SessionController? session,
  }) async {
    usePhoneSurface(tester);
    Get.put<AccountApi>(api);
    if (session != null) Get.put<SessionController>(session);
    await tester.pumpWidget(const GetMaterialApp(home: FeedbackView()));
    await tester.pump();
  }

  Future<_FakeAccountApi> pumpLoggedIn(
    WidgetTester tester, {
    _FakeAccountApi? api,
  }) async {
    SharedPreferences.setMockInitialValues(<String, Object>{});
    await LocalStore.init();
    final session = await loggedInSession();
    final fake = api ?? _FakeAccountApi();
    await pumpFeedback(tester, fake, session: session);
    return fake;
  }

  /// 输入反馈内容。
  Future<void> typeContent(WidgetTester tester, String text) async {
    await tester.enterText(find.byKey(const Key('feedback-content-input')), text);
    await tester.pump();
  }

  // ───────────────────────── 表单 ─────────────────────────

  testWidgets('初始态：内容为空 → 提交禁用；计数与提示按规格', (tester) async {
    await pumpLoggedIn(tester);

    expect(find.text('意见反馈'), findsOneWidget);
    expect(find.text('0 / 1000'), findsOneWidget);
    expect(find.text('0 / 128'), findsOneWidget);
    expect(find.text('0 / 3'), findsOneWidget);
    expect(find.text('填写反馈内容后即可提交。'), findsOneWidget);
    // 未填内容 → 按钮禁用（规格 `initial`）
    final submit = tester.widget<ElevatedButton>(
      find.byKey(const Key('feedback-submit')),
    );
    expect(submit.onPressed, isNull);
  });

  testWidgets('输入内容：计数更新、提交按钮可用', (tester) async {
    await pumpLoggedIn(tester);
    await typeContent(tester, '第 12 集反复卡帧');

    // '第 12 集反复卡帧' = 10 个字符（含空格）
    expect(find.text('10 / 1000'), findsOneWidget);
    final submit = tester.widget<ElevatedButton>(
      find.byKey(const Key('feedback-submit')),
    );
    expect(submit.onPressed, isNotNull);
  });

  testWidgets('提交成功：清空表单 + 明确成功反馈 + 切到历史并重新拉取', (tester) async {
    final api = _FakeAccountApi(
      onCreate: (_) async =>
          _ok(CreateFeedbackResult(id: 77, createdAt: DateTime(2026, 10, 6))),
      onFeedback: (_) async =>
          _ok(_page([_record(id: 77, content: '第 12 集反复卡帧')])),
    );
    await pumpLoggedIn(tester, api: api);
    await typeContent(tester, '第 12 集反复卡帧');
    await tester.tap(find.byKey(const Key('feedback-submit')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 20));

    // 上行内容 trim 后原样提交；本期 images 恒为空
    expect(api.createCalls, hasLength(1));
    expect(api.createCalls.single.content, '第 12 集反复卡帧');
    expect(api.createCalls.single.images, isEmpty);
    expect(api.createCalls.single.contact, isNull);

    // 明确成功反馈（不是静默）
    expect(find.byKey(const Key('feedback-success-banner')), findsOneWidget);
    expect(find.text('反馈已提交，已加入「我的反馈」'), findsOneWidget);
    // 跳历史 + 重新拉取（响应只有 {id,createdAt}，status 只能从列表拿）
    expect(api.feedbackPages, <int>[1]);
    expect(find.byKey(const Key('feedback-history-list')), findsOneWidget);

    // 表单已被清空（切回表单视图看计数）
    await tester.tap(find.byKey(const Key('feedback-history-entry')));
    await tester.pump();
    expect(find.text('0 / 1000'), findsOneWidget);
    expect(find.text('填写反馈内容后即可提交。'), findsOneWidget);
  });

  testWidgets('20204 内容不合规：展示服务端文案并保留输入', (tester) async {
    final api = _FakeAccountApi(
      onCreate: (_) async => throw const BizException(
        code: FeedbackLogic.codeFeedbackEmpty,
        message: '反馈内容不合法',
      ),
    );
    await pumpLoggedIn(tester, api: api);
    // 客户端只拦「空内容」；这里构造「有内容但服务端仍拒」的场景（如词库/超长）
    await typeContent(tester, '某些词不合规的内容');
    await tester.tap(find.byKey(const Key('feedback-submit')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 20));

    expect(find.text('反馈内容不合法'), findsOneWidget);
    // 输入保留（规格 `error_content`）
    expect(
      tester
          .widget<TextField>(find.byKey(const Key('feedback-content-input')))
          .controller
          ?.text,
      '某些词不合规的内容',
    );
  });

  testWidgets('20205 冷静期：提示「提交过于频繁」并短暂禁用提交', (tester) async {
    final api = _FakeAccountApi(
      onCreate: (_) async => throw const BizException(
        code: FeedbackLogic.codeFeedbackTooFrequent,
        message: '提交过于频繁',
      ),
    );
    await pumpLoggedIn(tester, api: api);
    await typeContent(tester, '第一条');
    await tester.tap(find.byKey(const Key('feedback-submit')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 20));

    expect(find.text('提交过于频繁，请稍后再试'), findsOneWidget);
    expect(find.textContaining('提交过于频繁，请'), findsWidgets);
    // 按钮被禁用（不让用户反复点）
    final submit = tester.widget<ElevatedButton>(
      find.byKey(const Key('feedback-submit')),
    );
    expect(submit.onPressed, isNull);
    // 连点也不会产生第二次请求
    await tester.tap(
      find.byKey(const Key('feedback-submit')),
      warnIfMissed: false,
    );
    await tester.pump();
    expect(api.createCalls, hasLength(1));

    // 送走冷却定时器，避免测试结束时留 pending timer
    await tester.pump(const Duration(seconds: 61));
  });

  testWidgets('20206 图片非法：错误落在图片区（服务端文案）', (tester) async {
    final api = _FakeAccountApi(
      onCreate: (_) async => throw const BizException(
        code: FeedbackLogic.codeFeedbackImageInvalid,
        message: '图片必须上传到自己的反馈目录，且不超过 3 张',
      ),
    );
    await pumpLoggedIn(tester, api: api);
    await typeContent(tester, '带图反馈');
    await tester.tap(find.byKey(const Key('feedback-submit')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 20));

    expect(find.byKey(const Key('feedback-image-note')), findsOneWidget);
    expect(find.text('图片必须上传到自己的反馈目录，且不超过 3 张'), findsOneWidget);
  });

  testWidgets('网络失败：保留输入、按钮仍可重试', (tester) async {
    final api = _FakeAccountApi(
      onCreate: (_) async =>
          throw const NetworkFailure(message: '网络不可用，请检查网络后重试'),
    );
    await pumpLoggedIn(tester, api: api);
    await typeContent(tester, '断网时提交');
    await tester.tap(find.byKey(const Key('feedback-submit')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 20));

    expect(find.text('网络不可用，请检查网络后重试'), findsOneWidget);
    final submit = tester.widget<ElevatedButton>(
      find.byKey(const Key('feedback-submit')),
    );
    expect(submit.onPressed, isNotNull);
  });

  // ───────────────────────── 图片（本期未接入上传） ─────────────────────────

  testWidgets('图片区：点「添加图片」给未接入口径，不假装上传成功', (tester) async {
    final api = _FakeAccountApi(
      onCreate: (_) async =>
          _ok(CreateFeedbackResult(id: 1, createdAt: DateTime(2026, 10, 6))),
      onFeedback: (_) async => _ok(_page(const [])),
    );
    await pumpLoggedIn(tester, api: api);

    await tester.tap(find.byKey(const Key('feedback-add-image')));
    await tester.pump();

    // 明确的未接入口径（不是「上传成功」）
    expect(find.text(FeedbackLogic.imageUploadNotice), findsOneWidget);
    expect(find.text('0 / 3'), findsOneWidget); // 没有假缩略图计入
    expect(find.textContaining('上传成功'), findsNothing);

    // 提交上行里 images 依然为空 —— 不送不存在的图
    await typeContent(tester, '只有文字');
    await tester.tap(find.byKey(const Key('feedback-submit')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 20));
    expect(api.createCalls.single.images, isEmpty);
  });

  test('选图本地校验（接上传链路时复用）：数量 / 大小 / 类型', () {
    // 数量：已有 3 张 → 拒绝第 4 张
    expect(
      FeedbackLogic.validatePickedImage(
        currentCount: 3,
        sizeBytes: 100,
        mimeType: 'image/jpeg',
        fileName: 'a.jpg',
      ),
      '最多只能添加 3 张图片',
    );
    // 大小：> 5MB
    expect(
      FeedbackLogic.validatePickedImage(
        currentCount: 0,
        sizeBytes: 5 * 1024 * 1024 + 1,
        mimeType: 'image/png',
        fileName: 'a.png',
      ),
      '单张图片不能超过 5MB',
    );
    // 类型：gif 不在 jpg/png/webp 内
    expect(
      FeedbackLogic.validatePickedImage(
        currentCount: 0,
        sizeBytes: 100,
        mimeType: 'image/gif',
        fileName: 'a.gif',
      ),
      '仅支持 jpg / png / webp 格式的图片',
    );
    // 通过
    expect(
      FeedbackLogic.validatePickedImage(
        currentCount: 1,
        sizeBytes: 1024,
        mimeType: 'image/webp',
        fileName: 'a.webp',
      ),
      isNull,
    );
  });

  // ───────────────────────── 我的反馈 ─────────────────────────

  testWidgets('历史列表：渲染时间/状态中文/内容，且**保持服务端顺序**', (tester) async {
    final api = _FakeAccountApi(
      onFeedback: (_) async => _ok(
        _page([
          _record(
            id: 3,
            content: '最新一条',
            status: FeedbackStatus.pending,
            createdAt: DateTime(2026, 10, 5, 8, 5),
          ),
          _record(
            id: 2,
            content: '中间一条',
            status: FeedbackStatus.replied,
            reply: '已记录，会优化',
            createdAt: DateTime(2026, 10, 2, 9, 14),
          ),
          _record(
            id: 1,
            content: '最早一条',
            status: FeedbackStatus.closed,
            createdAt: DateTime(2026, 9, 28, 15, 2),
          ),
        ]),
      ),
    );
    await pumpLoggedIn(tester, api: api);
    await tester.tap(find.byKey(const Key('feedback-history-entry')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 20));

    expect(find.text('2026-10-05 08:05'), findsOneWidget);
    expect(find.text('待处理'), findsOneWidget);
    expect(find.text('已回复'), findsOneWidget);
    expect(find.text('已关闭'), findsOneWidget);
    // 回复只在真有回复时渲染
    expect(find.text('官方回复'), findsOneWidget);
    expect(find.text('已记录，会优化'), findsOneWidget);

    // 顺序 = 服务端顺序（不重排）：按渲染位置比较
    final first = tester.getTopLeft(find.text('最新一条')).dy;
    final second = tester.getTopLeft(find.text('中间一条')).dy;
    final third = tester.getTopLeft(find.text('最早一条')).dy;
    expect(first, lessThan(second));
    expect(second, lessThan(third));
  });

  testWidgets('历史：无记录 → 空态；点「写一条反馈」回到表单', (tester) async {
    final api = _FakeAccountApi(onFeedback: (_) async => _ok(_page(const [])));
    await pumpLoggedIn(tester, api: api);
    await tester.tap(find.byKey(const Key('feedback-history-entry')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 20));

    expect(find.byKey(const Key('feedback-history-empty')), findsOneWidget);
    expect(find.text('还没有提交过反馈'), findsOneWidget);

    await tester.tap(find.text('写一条反馈'));
    await tester.pump();
    expect(find.byKey(const Key('feedback-content-input')), findsOneWidget);
  });

  testWidgets('历史：加载失败 → 服务端文案 + 重试成功', (tester) async {
    var fail = true;
    final api = _FakeAccountApi(
      onFeedback: (_) async {
        if (fail) {
          throw const NetworkFailure(message: '网络不可用，请检查网络后重试');
        }
        return _ok(_page([_record(id: 9, content: '重试后可见')]));
      },
    );
    await pumpLoggedIn(tester, api: api);
    await tester.tap(find.byKey(const Key('feedback-history-entry')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 20));

    expect(find.byKey(const Key('feedback-history-error')), findsOneWidget);
    expect(find.text('网络不可用，请检查网络后重试'), findsOneWidget);

    fail = false;
    await tester.tap(find.text('重试'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 20));
    expect(find.text('重试后可见'), findsOneWidget);
  });

  testWidgets('历史：无回复时不渲染空的「官方回复」区', (tester) async {
    final api = _FakeAccountApi(
      onFeedback: (_) async => _ok(_page([_record(id: 1, content: '还没有回复')])),
    );
    await pumpLoggedIn(tester, api: api);
    await tester.tap(find.byKey(const Key('feedback-history-entry')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 20));

    expect(find.text('还没有回复'), findsOneWidget);
    expect(find.text('官方回复'), findsNothing);
  });

  // ───────────────────────── 未登录 ─────────────────────────

  testWidgets('未登录：不静默降级，给登录入口', (tester) async {
    final api = _FakeAccountApi();
    await pumpFeedback(tester, api); // 不注入 SessionController → 视为未登录

    expect(find.byKey(const Key('feedback-need-login')), findsOneWidget);
    expect(find.text('去登录'), findsOneWidget);
    // 未登录不发任何请求
    expect(api.createCalls, isEmpty);
    expect(api.feedbackPages, isEmpty);
  });
}
