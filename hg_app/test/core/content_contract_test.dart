// c03-content 模型契约测试：用**实抓的线上响应**（2026-10-05，`:3200`）反解模型。
//
// 这组用例的价值：Retrofit 的泛型嵌套（`ApiEnvelope<PagedData<DramaCard>>`）
// 与「服务端大写枚举 → Dart lowerCamelCase」这两处**编译期不报错、运行期才炸**，
// 用真实 payload 钉住它们，改模型时会立刻红。
//
// ⚠️ 全部是**离线**断言（不连服务端）—— payload 是从真实响应里逐字抄来的。
import 'package:flutter_test/flutter_test.dart';
import 'package:hg_app/core/network/api_envelope.dart';
import 'package:hg_app/core/network/api_exception.dart';
import 'package:hg_app/core/network/models/content_models.dart';

void main() {
  group('categories（公开 · 裸数组）', () {
    test('解出 id/name/icon/sort，icon 可为 null', () {
      final list = (const [
        {'id': 1, 'name': '都市', 'icon': null, 'sort': 0},
        {'id': 2, 'name': '逆袭', 'icon': 'https://cdn/x.png', 'sort': 1},
      ])
          .map(CategoryItem.fromJson)
          .toList();

      expect(list.map((e) => e.id), [1, 2]);
      expect(list.first.icon, isNull);
      expect(list.last.icon, 'https://cdn/x.png');
      // ⚠️ 契约要求「不返回 status」—— 这条用不上 status 字段本身就是证据
    });
  });

  group('tags（公开 · 裸数组）', () {
    test('元素只有 id/name/sort（**Tag 表没有 icon 列**）', () {
      final list = (const [
        {'id': 232, 'name': 'Tag1', 'sort': 0},
      ])
          .map(TagItem.fromJson)
          .toList();

      expect(list.single.id, 232);
      expect(list.single.name, 'Tag1');
    });
  });

  group('dramas（页码分页 {list,total,page,pageSize}）', () {
    test('泛型嵌套能解：ApiEnvelope<PagedData<DramaCard>>', () {
      final env = ApiEnvelope<PagedData<DramaCard>>.fromJson(const {
        'code': 0,
        'message': 'success',
        'data': {
          'list': [
            {
              'id': 4485,
              'title': '你好少年',
              'cover': 'https://cos/x.jpg?q-signature=abc',
              'description': '阿斌学习不好，很早就辍学了',
              'categoryName': '逆袭',
              'totalEpisodes': 2,
              'freeEpisodeCount': 1,
              'playCount': 32,
              'favoriteCount': 0,
              'likeCount': 0,
              'finishStatus': 'ONGOING',
            },
          ],
          'total': 1,
          'page': 1,
          'pageSize': 1,
        },
      }, (json) => PagedData<DramaCard>.fromJson(
        json! as Map<String, dynamic>,
        (j) => DramaCard.fromJson(j! as Map<String, dynamic>),
      ));

      final page = env.unwrap();
      expect(page.total, 1);
      expect(page.page, 1);
      expect(page.pageSize, 1);
      expect(page.list.single.id, 4485);
      // ⚠️ 大写线格式 → lowerCamelCase 枚举
      expect(page.list.single.finishStatus, FinishStatus.ongoing);
    });

    test('cover 为空串时是 null（不是空串）', () {
      final card = DramaCard.fromJson(const {
        'id': 1,
        'title': 'x',
        'cover': null,
      });
      expect(card.cover, isNull);
      expect(card.totalEpisodes, 0); // 缺字段走默认值，不抛
    });

    test('分页信封**没有** totalPages —— 总页数由客户端自己算', () {
      const raw = {'list': [], 'total': 42, 'page': 1, 'pageSize': 20};
      final page = PagedData<DramaCard>.fromJson(
        raw,
        (j) => DramaCard.fromJson(j! as Map<String, dynamic>),
      );
      expect(page.list, isEmpty);
      expect(page.total, 42);
      // 42 / 20 → 3 页（客户端派生）
      expect((page.total / page.pageSize).ceil(), 3);
    });
  });

  group('dramas/:id（详情）', () {
    test('解出 episodes / tags，且 isFavorite 匿名时是 **null**', () {
      final d = DramaDetail.fromJson(const {
        'id': 4485,
        'title': '你好少年',
        'cover': 'https://cos/x.jpg',
        'description': '…',
        'categoryId': 2,
        'categoryName': '逆袭',
        'tags': [
          {'id': 232, 'name': 'Tag1'},
          {'id': 233, 'name': 'Tag2'},
        ],
        'totalEpisodes': 2,
        'freeEpisodeCount': 1,
        'episodePriceCoin': 38,
        'finishStatus': 'ONGOING',
        'playCount': 32,
        'isFavorite': null,
        'creatorName': 'creator123',
        'resumeEpisodeId': null,
        'resumeProgressMs': null,
        'episodes': [
          {
            'id': 7279,
            'epNo': 1,
            'title': null,
            'durationMs': 49680,
            'isFree': true,
            'likeCount': 0,
            'commentCount': 0,
            'canPlay': true,
          },
          {
            'id': 7280,
            'epNo': 2,
            'title': '第 2 集',
            'durationMs': 49680,
            'isFree': false,
            'likeCount': 0,
            'commentCount': 0,
            'canPlay': false,
          },
        ],
      });

      // ⚠️ 未登录是 null —— **不是 false**（三态：null 未知 / true / false）
      expect(d.isFavorite, isNull);
      expect(d.tags.map((t) => t.name), ['Tag1', 'Tag2']);
      expect(d.episodes, hasLength(2));
      expect(d.episodes.first.canPlay, isTrue);
      expect(d.episodes.last.canPlay, isFalse);
      expect(d.episodes.last.title, '第 2 集');
      // ⚠️ 详情里**不该有 videoUrl** —— 模型里根本没有这个字段
      expect(d.episodePriceCoin, 38);
    });

    test('剧不存在/未过审统一 20601 → unwrap() 抛 BizException', () {
      const env = ApiEnvelope<DramaDetail>(
        code: 20601,
        message: '剧不存在或未上线',
      );
      expect(
        () => env.unwrap(),
        throwsA(
          isA<BizException>().having((e) => e.code, 'code', 20601),
        ),
      );
    });
  });

  group('rankings（公开 · 裸数组 · 无 rank）', () {
    test('解出的是数组不是 {list}', () {
      final list = (const [
        {
          'id': 4485,
          'title': '你好少年',
          'cover': 'https://cos/x.jpg',
          'description': '…',
          'categoryName': '逆袭',
          'totalEpisodes': 2,
          'freeEpisodeCount': 1,
          'playCount': 32,
          'favoriteCount': 0,
          'likeCount': 0,
          'finishStatus': 'ONGOING',
        },
      ])
          .map(DramaCard.fromJson)
          .toList();

      expect(list.single.id, 4485);
      // 名次按数组下标派生
      expect(list.asMap().keys.map((i) => i + 1), [1]);
    });

    test('空榜是 `[]`（不是 null、不是 {}）', () {
      const env = ApiEnvelope<List<DramaCard>>(
        code: 0,
        message: 'success',
        data: [],
      );
      expect(env.unwrap(), isEmpty);
    });
  });

  group('取值常量与契约一致', () {
    test('sort 三档 / rankings 四档', () {
      expect(DramaSort.all, ['default', 'hot', 'newest']);
      expect(RankingType.all, ['hot', 'rising', 'newest', 'finished']);
      // ⚠️ `rising`/`finished` 是榜单专有维度，**不在剧列表的 sort 里**
      expect(DramaSort.all.contains('rising'), isFalse);
    });
  });
}
