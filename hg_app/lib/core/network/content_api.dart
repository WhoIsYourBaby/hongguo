import 'package:dio/dio.dart';
import 'package:retrofit/retrofit.dart';

import 'api_envelope.dart';
import 'models/content_models.dart';

part 'content_api.g.dart';

/// c03-content：C 端内容查询（分类 / 标签 / 剧列表 / 剧详情 / 榜单）。
///
/// 后端已实现并注册（S1-1，2026-10-05），5 个接口都可用。
///
/// 鉴权口径（**两者不同，别搞混**）：
/// - `categories` / `tags` / `rankings` 是 **`@Public()`** —— 不需要登录，坏 token 也不影响
/// - `dramas` / `dramas/:id` 是 **`@OptionalAuth()`** —— 匿名可看，
///   但**头格式非法一律 `20003` 拒绝、绝不降级匿名**（`docs/03` §二.5）。
///   所以这两条在 token 失效时会走 `SessionController` 的统一登出。
@RestApi()
abstract class ContentApi {
  factory ContentApi(Dio dio, {String baseUrl}) = _ContentApi;

  /// 分类列表：**公开**，无请求参数，**不分页**（裸数组）。
  ///
  /// 只返回 `status = ENABLED` 的分类，排序 `sort ASC, id ASC`。
  /// `icon` 是运营手填的完整 URL（服务端不签名），当前库里全为 `null`。
  @GET('/api/user/content/categories')
  Future<ApiEnvelope<List<CategoryItem>>> categories();

  /// 标签列表：**公开**，无请求参数，**不分页**（裸数组）。
  ///
  /// ⚠️ 元素**没有 `icon`** —— `Tag` 表没有该列。
  ///
  /// ⚠️ **App 已无页面调用**（剧场页 2026-10 起不调 `/content/tags`）；**服务端契约保留**
  /// （`hg_server/docs/c03-content.md`，S0-3 已冻结字段），**勿按「无调用方」删除**。
  @GET('/api/user/content/tags')
  Future<ApiEnvelope<List<TagItem>>> tags();

  /// 剧列表：`@OptionalAuth`，**页码分页**。
  ///
  /// 四个参数**正交可组合**：先按 `categoryId`/`tagId` 过滤，再按 `sort` 排序，最后分页。
  /// - `categoryId` / `tagId` 不传 = 「全部」；取消筛选就**不带该参数**（不要传空串）
  /// - `sort` 不传 = `default`；非法值 → `10001`（HTTP 400）
  /// - `page` / `pageSize` 越界**夹取**（不报错，响应回显夹取后的值）
  ///
  /// ⚠️ 只返回 `APPROVED + ONLINE` 的剧。
  ///
  /// ⚠️ `tagId`：**App 已无页面调用**（剧场页 2026-10 起不再携带该参数）；**服务端契约保留**
  /// （`hg_server/docs/c03-content.md`，S0-3 已冻结字段），**勿按「无调用方」删除**。
  @GET('/api/user/content/dramas')
  Future<ApiEnvelope<PagedData<DramaCard>>> dramas({
    @Query('categoryId') int? categoryId,
    @Query('tagId') int? tagId,
    @Query('sort') String? sort,
    @Query('page') int? page,
    @Query('pageSize') int? pageSize,
  });

  /// 剧详情：`@OptionalAuth`。
  ///
  /// ⚠️ **绝不包含 `videoUrl`** —— 播放地址必须走 c05 的 `/play/episodes/:id`。
  /// ⚠️ `episodes` **只含 ONLINE 的集**；`totalEpisodes` 可能更大（增量集未过审），
  ///    渲染选集用**数组长度**。
  /// ⚠️ 未登录时 `isFavorite` 是 **`null`**（不是 `false`）。
  /// ⚠️ 剧不存在 / 未过审 / 已下架**统一 `20601`**（不区分三者）。
  @GET('/api/user/content/dramas/{id}')
  Future<ApiEnvelope<DramaDetail>> dramaDetail(@Path('id') int id);

  /// 榜单：**公开**，**不分页**，响应是**裸数组**（不是 `{list}`）。
  ///
  /// - `type` **必填**，取值 `hot` / `rising` / `newest` / `finished`；
  ///   缺失或非法 → `10001`（HTTP 400）
  /// - `limit` 可选，默认 20、上限 100，超出夹取
  /// - ⚠️ **不返回 `rank`** —— 名次由客户端按数组下标派生
  /// - 服务端有 5 分钟缓存，短时间内重复请求结果可以不变（**不是 bug**）
  /// - 榜单为空返回 `[]`
  @GET('/api/user/content/rankings')
  Future<ApiEnvelope<List<DramaCard>>> rankings(
    @Query('type') String type, {
    @Query('limit') int? limit,
  });
}
