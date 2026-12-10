import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:hg_app/modules/feed/feed_api.dart';

/// 记录请求 URI 的假 adapter —— **不连网**，只回答一个合法信封。
///
/// ⚠️ 这个文件存在的理由：`seed` 只被 `_FakeFeedApi` 记录过（view 测试），
/// 而 fake 是**按名字收参数**的 —— 参数名写成 `seeds`、或者压根忘了带，
/// 那些用例**照样全绿**，线上却会静默退化成「每次启动都一样」（正是这次要修的问题）。
/// 所以这里必须打到真正的 `HttpFeedApi` 上，断言**线上线格式**。
class _RecordingAdapter implements HttpClientAdapter {
  final calls = <Uri>[];

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    calls.add(options.uri);
    return ResponseBody.fromString(
      jsonEncode(<String, dynamic>{
        'code': 0,
        'message': 'success',
        'data': <String, dynamic>{
          'list': <dynamic>[],
          'nextCursor': null,
          'hasMore': false,
        },
      }),
      200,
      headers: <String, List<String>>{
        Headers.contentTypeHeader: <String>[Headers.jsonContentType],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}

void main() {
  late Dio dio;
  late _RecordingAdapter adapter;
  late HttpFeedApi api;

  setUp(() {
    dio = Dio(BaseOptions(baseUrl: 'http://feed.test'));
    adapter = _RecordingAdapter();
    dio.httpClientAdapter = adapter;
    api = HttpFeedApi(dio);
  });

  Uri lastUri() => adapter.calls.single;

  test('首页：带 limit 与 seed，且**不带 cursor**', () async {
    await api.feed(limit: 10, seed: 12345);

    final uri = lastUri();
    expect(uri.path, '/api/user/feed');
    expect(uri.queryParameters['limit'], '10');
    // ⚠️ 参数名就是 `seed`（不是 seeds / sessionSeed）
    expect(uri.queryParameters['seed'], '12345');
    // 首页不传 cursor（服务端两者都当首页，但少一个无意义参数）
    expect(uri.queryParameters.containsKey('cursor'), isFalse);
  });

  test('翻页：cursor 与 seed 同时带上（都原样回传）', () async {
    await api.feed(cursor: 'eyJpZCI6NDB9', limit: 10, seed: 987654321);

    final uri = lastUri();
    expect(uri.queryParameters['cursor'], 'eyJpZCI6NDB9');
    expect(uri.queryParameters['limit'], '10');
    expect(uri.queryParameters['seed'], '987654321');
  });

  test('不传 seed → 请求里**没有** seed 键（服务端据此走「不打散」的老行为）', () async {
    await api.feed(limit: 10);

    expect(lastUri().queryParameters.containsKey('seed'), isFalse);
  });

  test('空 cursor 不当作游标发出（服务端两种都宽容，但少发一个空串）', () async {
    await api.feed(cursor: '', limit: 10, seed: 1);

    expect(lastUri().queryParameters.containsKey('cursor'), isFalse);
    expect(lastUri().queryParameters['seed'], '1');
  });
}
