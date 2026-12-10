// B4-2 搜索页 widget 测试共用的**假 SearchApi**。
//
// ⚠️ 文件名**不带 `_test`** —— 它不是用例，只被 `search_view_test.dart` import。
//    与本仓库既有做法一致（`test/modules/fake_content_api.dart`）。
//
// 本文件**只回放预设结果，不发任何真实请求**；并记录调用参数，
// 用于断言「空词不产生请求」「翻页请求 page=2」「点热词直接搜索」这类契约。
import 'package:hg_app/core/network/api_envelope.dart';
import 'package:hg_app/core/network/models/content_models.dart';
import 'package:hg_app/core/network/models/search_models.dart';
import 'package:hg_app/core/network/search_api.dart';

/// 成功信封。
ApiEnvelope<T> ok<T>(T data) =>
    ApiEnvelope<T>(code: 0, message: 'success', data: data);

/// 页码分页夹具（`pageSize` 与页面默认一致：20）。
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

/// 剧卡片夹具（搜索结果复用 c03 的 `DramaCard`）。
DramaCard cardFixture({
  int id = 4485,
  String title = '你好少年',
  String? cover,
  String? categoryName = '逆袭',
  int totalEpisodes = 2,
  int freeEpisodeCount = 1,
  int playCount = 32,
  FinishStatus? finishStatus = FinishStatus.ongoing,
}) => DramaCard(
  id: id,
  title: title,
  cover: cover,
  categoryName: categoryName,
  totalEpisodes: totalEpisodes,
  freeEpisodeCount: freeEpisodeCount,
  playCount: playCount,
  finishStatus: finishStatus,
);

/// `search` 的调用记录。
class SearchCall {
  const SearchCall(this.q, this.page, this.pageSize);

  final String q;
  final int? page;
  final int? pageSize;

  @override
  String toString() => 'SearchCall($q, page=$page, pageSize=$pageSize)';
}

class FakeSearchApi implements SearchApi {
  FakeSearchApi({
    this.onSearch,
    this.onHot,
    this.onHistory,
    this.onClearHistory,
  });

  final Future<ApiEnvelope<PagedData<DramaCard>>> Function(
    String q,
    int? page,
    int? pageSize,
  )?
  onSearch;

  final Future<ApiEnvelope<List<HotWord>>> Function()? onHot;
  final Future<ApiEnvelope<List<SearchHistoryItem>>> Function()? onHistory;
  final Future<ApiEnvelope<OkResult>> Function()? onClearHistory;

  /// `search` 调用记录（顺序即调用顺序）。
  final searchCalls = <SearchCall>[];

  int hotCalls = 0;
  int historyCalls = 0;
  int clearCalls = 0;

  @override
  Future<ApiEnvelope<PagedData<DramaCard>>> search({
    required String q,
    int? page,
    int? pageSize,
  }) {
    searchCalls.add(SearchCall(q, page, pageSize));
    final handler = onSearch;
    if (handler == null) {
      return Future.value(ok(pageOf(const <DramaCard>[], page: page ?? 1)));
    }
    return handler(q, page, pageSize);
  }

  @override
  Future<ApiEnvelope<List<HotWord>>> hot() {
    hotCalls++;
    final handler = onHot;
    if (handler == null) return Future.value(ok(const <HotWord>[]));
    return handler();
  }

  @override
  Future<ApiEnvelope<List<SearchHistoryItem>>> history() {
    historyCalls++;
    final handler = onHistory;
    if (handler == null) return Future.value(ok(const <SearchHistoryItem>[]));
    return handler();
  }

  @override
  Future<ApiEnvelope<OkResult>> clearHistory() {
    clearCalls++;
    final handler = onClearHistory;
    if (handler == null) return Future.value(ok(const OkResult(ok: true)));
    return handler();
  }
}
