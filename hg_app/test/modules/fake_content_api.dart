// 本批次（B1）widget 测试共用的假 ContentApi 与数据夹具。
//
// ⚠️ 文件名**不带 `_test`** —— 它不是用例，只被 `*_test.dart` import。
import 'dart:async';

import 'package:hg_app/core/network/api_envelope.dart';
import 'package:hg_app/core/network/content_api.dart';
import 'package:hg_app/core/network/models/content_models.dart';

/// 成功信封。
ApiEnvelope<T> ok<T>(T data) =>
    ApiEnvelope<T>(code: 0, message: 'success', data: data);

/// 页码分页夹具。
PagedData<T> pageOf<T>(
  List<T> list, {
  int total = -1,
  int page = 1,
  int pageSize = 20,
}) => PagedData<T>(
  list: list,
  total: total < 0 ? list.length : total,
  page: page,
  pageSize: pageSize,
);

/// `implements ContentApi` 的假实现：**只回放预设结果，不发任何真实请求**。
///
/// 每个方法都留了可注入的 handler；`dramas` / `rankings` 还会记录调用参数，
/// 供「筛选是否回到第 1 页」「四个 Tab 是否各自独立请求」这类断言使用。
class FakeContentApi implements ContentApi {
  FakeContentApi({
    this.onCategories,
    this.onTags,
    this.onDramas,
    this.onDetail,
    this.onRankings,
  });

  final Future<ApiEnvelope<List<CategoryItem>>> Function()? onCategories;
  final Future<ApiEnvelope<List<TagItem>>> Function()? onTags;

  final Future<ApiEnvelope<PagedData<DramaCard>>> Function(
    int? categoryId,
    int? tagId,
    String? sort,
    int page,
    int pageSize,
  )?
  onDramas;

  final Future<ApiEnvelope<DramaDetail>> Function(int id)? onDetail;

  final Future<ApiEnvelope<List<DramaCard>>> Function(String type, int? limit)?
  onRankings;

  /// `dramas` 的调用记录（顺序即调用顺序）。
  final dramaCalls = <DramaCall>[];

  /// `rankings` 的调用记录（type 列表）。
  final rankingCalls = <String>[];

  @override
  Future<ApiEnvelope<List<CategoryItem>>> categories() =>
      onCategories?.call() ?? Future.value(ok(const <CategoryItem>[]));

  @override
  Future<ApiEnvelope<List<TagItem>>> tags() =>
      onTags?.call() ?? Future.value(ok(const <TagItem>[]));

  @override
  Future<ApiEnvelope<PagedData<DramaCard>>> dramas({
    int? categoryId,
    int? tagId,
    String? sort,
    int? page,
    int? pageSize,
  }) {
    final call = DramaCall(
      categoryId: categoryId,
      tagId: tagId,
      sort: sort,
      page: page ?? 1,
      pageSize: pageSize ?? 20,
    );
    dramaCalls.add(call);
    final handler = onDramas;
    if (handler == null) {
      return Future.value(ok(pageOf(const <DramaCard>[])));
    }
    return handler(
      call.categoryId,
      call.tagId,
      call.sort,
      call.page,
      call.pageSize,
    );
  }

  @override
  Future<ApiEnvelope<DramaDetail>> dramaDetail(int id) =>
      onDetail?.call(id) ?? Future.error(StateError('未预设 onDetail'));

  @override
  Future<ApiEnvelope<List<DramaCard>>> rankings(String type, {int? limit}) {
    rankingCalls.add(type);
    final handler = onRankings;
    if (handler == null) return Future.value(ok(const <DramaCard>[]));
    return handler(type, limit);
  }
}

/// 一次 `dramas` 调用的参数快照。
class DramaCall {
  const DramaCall({
    required this.categoryId,
    required this.tagId,
    required this.sort,
    required this.page,
    required this.pageSize,
  });

  final int? categoryId;
  final int? tagId;
  final String? sort;
  final int page;
  final int pageSize;

  @override
  String toString() =>
      'DramaCall(categoryId: $categoryId, tagId: $tagId, sort: $sort, '
      'page: $page, pageSize: $pageSize)';
}

/// 剧卡片夹具（字段与 `/dramas` 响应逐字段一致）。
DramaCard cardFixture({
  int id = 4485,
  String title = '你好少年',
  String? cover,
  String? categoryName = '逆袭',
  int totalEpisodes = 2,
  int freeEpisodeCount = 1,
  int playCount = 32,
  int favoriteCount = 0,
  FinishStatus? finishStatus = FinishStatus.ongoing,
}) => DramaCard(
  id: id,
  title: title,
  cover: cover,
  categoryName: categoryName,
  totalEpisodes: totalEpisodes,
  freeEpisodeCount: freeEpisodeCount,
  playCount: playCount,
  favoriteCount: favoriteCount,
  finishStatus: finishStatus,
);

/// 剧集夹具。
EpisodeItem epFixture({
  required int id,
  required int epNo,
  String? title,
  int durationMs = 49680,
  bool isFree = false,
  bool canPlay = false,
  int likeCount = 0,
  int commentCount = 0,
  bool? isLiked,
}) => EpisodeItem(
  id: id,
  epNo: epNo,
  title: title,
  durationMs: durationMs,
  isFree: isFree,
  canPlay: canPlay,
  likeCount: likeCount,
  commentCount: commentCount,
  isLiked: isLiked,
);

/// 剧详情夹具。
///
/// ⚠️ 默认值刻意造出「`totalEpisodes`(9) 大于 `episodes.length`(2)」——
/// 用来守住「集数一律以 `episodes` 数组为准」这条契约。
DramaDetail detailFixture({
  int id = 4485,
  String title = '你好少年',
  String? cover,
  String? description = '阿斌学习不好，很早就辍学了',
  int? categoryId = 2,
  String? categoryName = '逆袭',
  List<DramaTagRef> tags = const [DramaTagRef(id: 232, name: 'Tag1')],
  int totalEpisodes = 9,
  int freeEpisodeCount = 1,
  int episodePriceCoin = 38,
  FinishStatus? finishStatus = FinishStatus.ongoing,
  int playCount = 32,
  int favoriteCount = 320,
  bool? isFavorite,
  int? resumeEpisodeId,
  int? resumeProgressMs,
  List<EpisodeItem>? episodes,
}) => DramaDetail(
  id: id,
  title: title,
  cover: cover,
  description: description,
  categoryId: categoryId,
  categoryName: categoryName,
  tags: tags,
  totalEpisodes: totalEpisodes,
  freeEpisodeCount: freeEpisodeCount,
  episodePriceCoin: episodePriceCoin,
  finishStatus: finishStatus,
  playCount: playCount,
  favoriteCount: favoriteCount,
  isFavorite: isFavorite,
  resumeEpisodeId: resumeEpisodeId,
  resumeProgressMs: resumeProgressMs,
  episodes:
      episodes ??
      [epFixture(id: 7279, epNo: 1, isFree: true, canPlay: true), epFixture(id: 7280, epNo: 2)],
);
