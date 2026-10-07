// 推荐流的 §九 字段解析测试（**纯 Dart，不用 pump**）。
//
// 契约：`hg_server/docs/c04-feed.md` §九 —— feed 条目自带**计数与互动态**，
// 否则首页永远显示「未点赞 / 未收藏 / 无数字」。
//
// 重点钉住两条语义差别（这正是最容易写错的地方）：
//   ① **计数**（`favoriteCount`/`likeCount`/`commentCount`）恒为整数 ——
//      **已知的 0 要显示**，不能被当成「没有数据」藏起来；
//   ② **`isFavorite`/`isLiked` 是三态** —— 缺字段/`null` = 未知（未登录），
//      **绝不能被压成 `false`**（那会让用户明明赞过却显示未赞、想取消要点两下）。
import 'package:flutter_test/flutter_test.dart';
import 'package:hg_app/modules/feed/feed_models.dart';

void main() {
  group('FeedItem.fromJson · c04 §九', () {
    test('⚠️ 5 个字段都能解析（计数 + 两个三态布尔）', () {
      final item = FeedItem.fromJson(const <String, dynamic>{
        'id': 4485,
        'title': '你好少年',
        'favoriteCount': 321,
        'likeCount': 8912,
        'commentCount': 12,
        'isFavorite': true,
        'isLiked': false,
      });

      expect(item.favoriteCount, 321);
      expect(item.likeCount, 8912);
      expect(item.commentCount, 12);
      expect(item.isFavorite, isTrue);
      expect(item.isLiked, isFalse);
    });

    test('⚠️ 计数是「已知的 0」→ 保持 0（不是 null、不是缺省隐藏）', () {
      final item = FeedItem.fromJson(const <String, dynamic>{
        'id': 1,
        'title': 'A',
        'favoriteCount': 0,
        'likeCount': 0,
        'commentCount': 0,
        'isFavorite': false,
        'isLiked': false,
      });

      expect(item.favoriteCount, 0);
      expect(item.likeCount, 0);
      expect(item.commentCount, 0);
      // `false` 是**已知的未收藏/未点赞**，与 null（未知）不同
      expect(item.isFavorite, isFalse);
      expect(item.isLiked, isFalse);
    });

    test('⚠️ 缺字段/显式 null 时：计数回落 0，两个布尔必须是 null（未知）', () {
      final item = FeedItem.fromJson(const <String, dynamic>{
        'id': 1,
        'title': 'A',
      });

      expect(item.favoriteCount, 0);
      expect(item.likeCount, 0);
      expect(item.commentCount, 0);
      expect(item.isFavorite, isNull, reason: '缺字段 = 未知，**不得**当 false');
      expect(item.isLiked, isNull);

      final explicitNull = FeedItem.fromJson(const <String, dynamic>{
        'id': 1,
        'title': 'A',
        'isFavorite': null,
        'isLiked': null,
      });
      expect(explicitNull.isFavorite, isNull);
      expect(explicitNull.isLiked, isNull);
    });

    test('⚠️ 布尔给了别的类型（脏数据）也算未知，不猜', () {
      final item = FeedItem.fromJson(const <String, dynamic>{
        'id': 1,
        'title': 'A',
        'isFavorite': 'true',
        'isLiked': 1,
      });

      expect(item.isFavorite, isNull);
      expect(item.isLiked, isNull);
    });

    test('数字型计数给了字符串也能解析（服务端历史行为）', () {
      final item = FeedItem.fromJson(const <String, dynamic>{
        'id': 1,
        'title': 'A',
        'favoriteCount': '12',
        'likeCount': '3',
      });

      expect(item.favoriteCount, 12);
      expect(item.likeCount, 3);
    });

    test('原有 12 个字段不受影响（少一个多一个都是漂移）', () {
      final item = FeedItem.fromJson(const <String, dynamic>{
        'id': 4485,
        'title': '你好少年',
        'cover': 'https://cdn.test/a.jpg',
        'categoryName': '逆袭',
        'totalEpisodes': 9,
        'freeEpisodeCount': 1,
        'finishStatus': 'FINISHED',
        'description': '简介',
        'resumeEpisodeId': 7280,
        'resumeProgressMs': 1000,
        'firstEpisodeId': 7279,
        'reason': '热门',
      });

      expect(item.id, 4485);
      expect(item.title, '你好少年');
      expect(item.cover, 'https://cdn.test/a.jpg');
      expect(item.categoryName, '逆袭');
      expect(item.totalEpisodes, 9);
      expect(item.freeEpisodeCount, 1);
      expect(item.isFinished, isTrue);
      expect(item.description, '简介');
      expect(item.resumeEpisodeId, 7280, reason: '续播字段照样解析（契约不变）');
      expect(item.resumeProgressMs, 1000);
      expect(item.firstEpisodeId, 7279);
      expect(item.reason, '热门');
      // ⚠️ 起播集只认 firstEpisodeId —— 推荐流不消费观看记录（产品口径，2026-10）
      expect(item.startEpisodeId, 7279);
    });
  });
}
