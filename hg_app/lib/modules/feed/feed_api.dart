import 'package:dio/dio.dart';

import '../../core/constants/error_code.dart';
import '../../core/network/api_envelope.dart';
import '../../core/network/api_exception.dart';
import 'feed_models.dart';

/// c04-feed：推荐流（`GET /api/user/feed`）。
///
/// ## 为什么在**本模块**里手写客户端，而不是放进 `lib/core/network/`
///
/// `lib/core/**` 是 Lead 独占写域（本页不许改），且契约禁止跑 `build_runner`
/// 生成 Retrofit 的 `*.g.dart`。所以本页自带一个**薄**客户端：
/// 复用 `DioClient` 的全局拦截器（Authorization 注入、错误归一化、`20003` 统一登出），
/// 只把信封 + 分页体解析出来。
///
/// → 若 Lead 之后把 feed 端点收编进 `lib/core/network/content_api.dart`（Retrofit 版），
/// 删除本文件、把 view 里的装配换成 `Get.find<ContentApi>()` 即可，logic 一行不用改。
abstract class FeedApi {
  /// 推荐流一页。`cursor` 是服务端给的不透明串，**原样回传**；不传 = 首页。
  ///
  /// `seed` 是**会话种子**（c04 §5.10「会话打散」）：同一个 App 会话内**复用同一个值**
  /// （含翻页），冷启动生成、下拉刷新换新值 —— 服务端据此在「分数分层内」换一次顺序，
  /// 于是每次启动看到的推荐流不同。
  ///
  /// ⚠️ 服务端**只有首页看它**：翻页以游标里内嵌的种子为准（游标自洽）。
  /// ⚠️ 不传 = 服务端不打散（加这个参数之前的线上行为）。
  Future<ApiEnvelope<FeedPageData>> feed({String? cursor, int? limit, int? seed});
}

/// `Dio` 实现（手写解析，见类注释）。
class HttpFeedApi implements FeedApi {
  HttpFeedApi(this._dio);

  final Dio _dio;

  @override
  Future<ApiEnvelope<FeedPageData>> feed({
    String? cursor,
    int? limit,
    int? seed,
  }) async {
    final response = await _dio.get<Map<String, dynamic>>(
      '/api/user/feed',
      queryParameters: <String, dynamic>{
        // ⚠️ 首页**不传 cursor**（不是传空串）：服务端两者都当首页处理，
        //    但「不传」能少一个无意义参数。空串在服务端也被宽容成首页，见 feed-page.ts。
        if (cursor != null && cursor.isNotEmpty) 'cursor': cursor,
        // lint `use_null_aware_elements` 要求用 `?` 标记而不是 if（等价语义）
        'limit': ?limit,
        // 不传 = 服务端不打散（老行为）；传了才是「每次启动不同」
        'seed': ?seed,
      },
    );

    final body = response.data;
    if (body == null) {
      // 信封缺失属于契约没对齐 —— 抛业务异常而不是把 null 往下传（`ApiEnvelope.unwrap()` 也这么干）。
      throw const BizException(
        code: ErrorCode.serverError,
        message: '服务端返回了空响应',
      );
    }
    return ApiEnvelope<FeedPageData>.fromJson(
      body,
      (json) => FeedPageData.fromJson(json! as Map<String, dynamic>),
    );
  }
}
