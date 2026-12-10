import 'package:dio/dio.dart';
import 'package:retrofit/retrofit.dart';

import 'api_envelope.dart';
import 'models/common_models.dart' show OkResult, PagedData;
import 'models/content_models.dart' show DramaCard;
import 'models/search_models.dart';

part 'search_api.g.dart';

/// c08-search：搜索 / 热搜 / 我的搜索历史（4 个接口）。
///
/// 后端已实现并注册（S3-2，2026-10-06）。
///
/// ⚠️ **限流**：`GET /search` 是 **30 次/分/IP**，超限返回 **HTTP 429 + `21101`**。
/// 所以：
/// - 不要做「输入一个字打一次」的实时联想（会瞬间打满额度）；
/// - 页面要处理 429 —— 提示「搜索过于频繁」并**短暂禁用输入/提交**，而不是
///   让用户反复点。
/// ⚠️ 另外两个接口（`/hot`、`/history`）**不在这条限流里**（它们走全局 300/min），
/// 所以搜不动的时候热搜与历史仍然是好的。
@RestApi()
abstract class SearchApi {
  factory SearchApi(Dio dio, {String baseUrl}) = _SearchApi;

  /// 搜索（**可选登录**：匿名可用；登录时服务端会记搜索历史）。
  ///
  /// ⚠️ **服务端行为与客户端直觉不同，三条都要注意**：
  /// 1. **匹配 `title` 与 `description` 两列** —— 命中简介也算
  /// 2. **排序是「完全匹配 > 前缀匹配 > 播放量」三档** —— 不是单纯按播放量，
  ///    所以**不要重排**（重排会把完全匹配的挤下去）
  /// 3. **空词 / 纯符号 / 命中 BLOCK 词 → 返回空列表，且不写搜索历史** ——
  ///    所以「搜了没结果」不一定会出现在历史里，这是**正确行为**
  ///
  /// ⚠️ 关键词 **> 50 字会被服务端截断**（不是报错），所以回显时不要用
  /// 本地输入原样回填「当前搜索词」——用你自己提交的那个词即可，
  /// 但要预期结果可能按截断后的词算。
  ///
  /// ⚠️ **页码分页**（`{list,total,page,pageSize}`，无 `totalPages`，越界夹取）。
  @GET('/api/user/search')
  Future<ApiEnvelope<PagedData<DramaCard>>> search({
    @Query('q') required String q,
    @Query('page') int? page,
    @Query('pageSize') int? pageSize,
  });

  /// 热搜词（**公开**，无 `Authorization` 也能取）。
  ///
  /// 返回**裸数组**（不是分页信封）。排序由服务端保证，客户端不重排。
  @GET('/api/user/search/hot')
  Future<ApiEnvelope<List<HotWord>>> hot();

  /// 我的搜索历史（**需登录**）。
  ///
  /// ⚠️ **无请求参数、直接返回数组**（不是分页信封），最多 20 条、按时间倒序。
  @GET('/api/user/search/history')
  Future<ApiEnvelope<List<SearchHistoryItem>>> history();

  /// 清空搜索历史（**需登录**，幂等：本来就是空也返回成功）。
  @DELETE('/api/user/search/history')
  Future<ApiEnvelope<OkResult>> clearHistory();
}
