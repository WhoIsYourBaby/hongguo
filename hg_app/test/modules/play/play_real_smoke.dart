// ignore_for_file: avoid_print
// 播放链路**真实请求**冒烟脚本（手动执行，**不属于 `flutter test` 用例集**）。
//
// ⚠️ 文件名不带 `_test` 后缀 —— `flutter test` 只收集 `*_test.dart`。
//    它需要：
//      ① hg_server 在本机 `:3200` 运行；
//      ② 现网测试数据（S0-6：剧 4485 / 免费集 7279 / 付费集 7280）；
//      ③ 口令从**环境变量**读，不写进仓库。
//
// 用法（在 hg_app/ 下）：
//   PAID_TEST_PASSWORD='<测试口令>' .flutter-sdk-writable-tmp/bin/dart \
//     run test/modules/play/play_real_smoke.dart
//
// 它走的是 **App 自己的网络层**（`PlayApi` / `AuthApi` + json_serializable 模型），
// 因此同时验证了两件事：
//   · 服务端契约没变；
//   · **App 的模型能解析真实响应**（含付费墙的显式 null 字段）。
//
// ⚠️ 会写 `play_history` 一行，脚本末尾用 DELETE 清理（幂等删除）。
// ⚠️ 全程**不打印 playUrl 里的 token**。
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:hg_app/core/constants/app_config.dart';
import 'package:hg_app/core/network/auth_api.dart';
import 'package:hg_app/core/network/models/auth_models.dart';
import 'package:hg_app/core/network/models/play_models.dart';
import 'package:hg_app/core/network/play_api.dart';

const int dramaId = 4485;
const int freeEpisodeId = 7279;
const int paidEpisodeId = 7280;

int passed = 0;
int failed = 0;

void check(String label, bool ok, [String detail = '']) {
  if (ok) {
    passed += 1;
    print('  ✓ $label${detail.isEmpty ? '' : '  — $detail'}');
  } else {
    failed += 1;
    print('  ✗ $label${detail.isEmpty ? '' : '  — $detail'}');
  }
}

/// 抹掉 query 里的 token（**任何输出里都不出现凭证**）。
String redactToken(String url) =>
    url.replaceAll(RegExp(r'token=[^&]*'), 'token=***');

Future<void> main(List<String> args) async {
  final password =
      Platform.environment['PAID_TEST_PASSWORD'] ??
      (args.isNotEmpty ? args.first : '');
  if (password.isEmpty) {
    stderr.writeln(
      '缺少测试口令：PAID_TEST_PASSWORD=<口令> 或把口令作为第一个参数。',
    );
    exitCode = 2;
    return;
  }

  final base = AppConfig.apiBaseUrl;
  print('后端基址：$base（App 网络层实际使用的基址）');

  final dio = Dio(
    BaseOptions(
      baseUrl: base,
      connectTimeout: AppConfig.connectTimeout,
      receiveTimeout: AppConfig.receiveTimeout,
      responseType: ResponseType.json,
      headers: {'Accept': 'application/json'},
    ),
  );
  final play = PlayApi(dio);
  final auth = AuthApi(dio);

  // ── ① 匿名免费集：canPlay:true + playUrl 指向本服务 + 带 token ──
  print('\n① 匿名免费集 $freeEpisodeId');
  final free = (await play.episodeCredential(freeEpisodeId)).unwrap();
  check('canPlay == true', free.canPlay, 'epNo=${free.epNo}');
  check(
    'playUrl 指向本服务的播放列表接口',
    free.playUrl != null &&
        free.playUrl!.contains('/api/user/play/playlist/$freeEpisodeId'),
    redactToken(free.playUrl ?? '(null)'),
  );
  check('expiresAt 非空（凭证有效期）', free.expiresAt != null,
      '${free.expiresAt?.toIso8601String()}');
  check('hasUsableTicket == true', free.hasUsableTicket);
  check('paywall 显式为 null', free.paywall == null);

  // ── ② 匿名付费集：code:0 的业务状态 + paywall ──
  print('\n② 匿名付费集 $paidEpisodeId');
  final paid = (await play.episodeCredential(paidEpisodeId)).unwrap();
  check('canPlay == false', !paid.canPlay);
  check('playUrl 显式为 null', paid.playUrl == null);
  check('expiresAt 显式为 null', paid.expiresAt == null);
  check('paywall 非空', paid.paywall != null);
  if (paid.paywall != null) {
    check('priceCoin > 0', paid.paywall!.priceCoin > 0,
        '${paid.paywall!.priceCoin} 金币');
    check('dramaId == $dramaId', paid.paywall!.dramaId == dramaId);
    check('canAfford 与余额口径一致',
        paid.paywall!.canAfford ==
            (paid.paywall!.coinBalance >= paid.paywall!.priceCoin),
        '余额 ${paid.paywall!.coinBalance}');
  }

  // ── ③ 登录 paid_test_a，验观看历史链路 ──
  print('\n③ 登录 paid_test_a → 历史链路');
  final session = (await auth.login(
    LoginRequest(username: 'paid_test_a', password: password),
  )).unwrap();
  dio.options.headers['Authorization'] = 'Bearer ${session.token}';
  check('登录成功（token 已注入后续请求）', session.token.isNotEmpty);
  check('user.id > 0', session.user.id > 0, 'id=${session.user.id}');

  // 上报进度（服务端对 (userId, dramaId) 3 秒节流：静默丢弃仍返回 code:0）
  final reported = (await play.reportProgress(
    ReportProgressRequest(
      dramaId: dramaId,
      episodeId: freeEpisodeId,
      progressMs: 1234,
      durationMs: free.durationMs > 0 ? free.durationMs : 60000,
    ),
  )).unwrap();
  check('进度上报成功（ok=true）', reported.ok);

  // 历史列表（游标分页：顶层字段是 list）
  final history = (await play.history(limit: 20)).unwrap();
  final mine = history.list.where((item) => item.dramaId == dramaId).toList();
  check('历史能解析（CursorData<PlayHistoryItem>）', true,
      'list=${history.list.length} hasMore=${history.hasMore}');
  check('每剧一条：本剧只有 1 条', mine.length == 1);
  if (mine.isNotEmpty) {
    check('episodeId 与上报一致', mine.first.episodeId == freeEpisodeId);
    check('progressMs 与上报一致', mine.first.progressMs == 1234);
    check('cover 是带签名的绝对 URL 或 null',
        mine.first.cover == null || mine.first.cover!.startsWith('http'));
    check('progressRatio 可算（0–1）',
        mine.first.progressRatio >= 0 && mine.first.progressRatio <= 1);
  }
  check(
    '游标口径：nextCursor 为 null 时 hasMore 必为 false',
    !(history.nextCursor == null && history.hasMore),
  );

  // ── ④ 清理 + 幂等删除 ──
  print('\n④ 清理（幂等删除）');
  final firstDelete = (await play.deleteHistory(dramaId)).unwrap();
  check('删除本剧历史成功', firstDelete.ok);
  final secondDelete = (await play.deleteHistory(dramaId)).unwrap();
  check('再删一次仍成功（幂等）', secondDelete.ok);
  final after = (await play.history(limit: 20)).unwrap();
  check(
    '删除后本剧不再出现在历史里',
    after.list.every((item) => item.dramaId != dramaId),
  );

  print('\n结果：$passed 通过 / $failed 失败');
  if (failed > 0) exitCode = 1;
}
