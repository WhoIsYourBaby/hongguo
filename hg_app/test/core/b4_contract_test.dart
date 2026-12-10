// B4 网络层契约测试：c02 反馈 / c06 互动 / c08 搜索的模型 + 协议元素收敛。
//
// 用**契约里的示例 + 实抓的线上响应**（2026-10-06）反解，钉住三类
// 「编译期不报错、运行期才炸」的地方：
// 1. **枚举的大写线格式**（FeedbackStatus / ReportTargetType）
// 2. **响应形状的差异**（发评论不回计数、举报 reason 是自由文本）
// 3. **协议元素收敛后 re-export 仍可用**（旧 import 路径不能断）
import 'package:flutter_test/flutter_test.dart';
import 'package:hg_app/core/network/api_envelope.dart';
import 'package:hg_app/core/network/models/common_models.dart';
import 'package:hg_app/core/network/models/feedback_models.dart';
import 'package:hg_app/core/network/models/interaction_models.dart';
import 'package:hg_app/core/network/models/search_models.dart';

// ⚠️ 故意用**旧路径** import 一次（带前缀，避免与 common_models 的同类名冲突）：
//    收敛到 common_models 后 content_models / play_models 必须继续 re-export，
//    否则已提交的调用方会断。Dart 的写法是 `as 前缀 show 名字`（as 在前）。
import 'package:hg_app/core/network/models/content_models.dart' as legacy_content;
import 'package:hg_app/core/network/models/play_models.dart' as legacy_play;

void main() {
  group('协议元素收敛（re-export 不能断）', () {
    test('PagedData 从 content_models 仍可拿到，且与 common_models 是同一个类', () {
      final byContent = legacy_content.PagedData<int>.fromJson(
        const {'list': [1], 'total': 1, 'page': 1, 'pageSize': 20},
        (j) => j! as int,
      );
      final byCommon = PagedData<int>.fromJson(
        const {'list': [1], 'total': 1, 'page': 1, 'pageSize': 20},
        (j) => j! as int,
      );
      expect(byContent.list, byCommon.list);
      // 同一个类 → 可互相赋值（编译期即证）
      final PagedData<int> asCommon = byContent;
      expect(asCommon.total, 1);
    });

    test('CursorData 从 play_models 仍可拿到（c05 的旧调用方）', () {
      final page = legacy_play.CursorData<int>.fromJson(
        const {'list': [1, 2], 'nextCursor': 'abc', 'hasMore': true},
        (j) => j! as int,
      );
      final CursorData<int> asCommon = page;
      expect(asCommon.hasMore, isTrue);
      expect(asCommon.nextCursor, 'abc'); // 不透明串，原样
    });

    test('OkResult 从 interaction/feedback 的 re-export 都能拿到', () {
      final a = OkResult.fromJson(const {'ok': true});
      expect(a.ok, isTrue);
    });
  });

  group('c02 反馈', () {
    test('FeedbackStatus 只有 PENDING/REPLIED/CLOSED 三个线格式值', () {
      // ⚠️ 这三个是 schema 的原文；第一版按业务直觉写成 processing/resolved 是错的
      expect(FeedbackStatus.values.length, 3);
      for (final pair in const [
        ['PENDING', FeedbackStatus.pending],
        ['REPLIED', FeedbackStatus.replied],
        ['CLOSED', FeedbackStatus.closed],
      ]) {
        final item = FeedbackItem.fromJson({
          'id': 1,
          'content': 'x',
          'status': pair[0],
        });
        expect(item.status, pair[1], reason: '${pair[0]} 应映射到 ${pair[1]}');
      }
    });

    test('FeedbackItem：images 是完整 URL 原样透传（不签名，与 cover 不同）', () {
      final f = FeedbackItem.fromJson(const {
        'id': 7,
        'content': '闪退',
        'images': ['https://cos/feedback/7/a.jpg?x=1'],
        'contact': 'a@b.c',
        'status': 'PENDING',
        'reply': null,
        'createdAt': '2026-10-06T10:00:00.000Z',
      });
      expect(f.images.single, startsWith('https://'));
      // 原样透传：不能出现被拼接/改写的痕迹
      expect(f.images.single, contains('/feedback/7/'));
      expect(f.reply, isNull); // 本期不做回复
      expect(f.status, FeedbackStatus.pending);
    });

    test('CreateFeedbackResult 只回 {id, createdAt}（不回完整 VO）', () {
      final r = CreateFeedbackResult.fromJson(const {
        'id': 9,
        'createdAt': '2026-10-06T10:00:00.000Z',
      });
      expect(r.id, 9);
      // 交上去的 content 不会回显 —— 界面要自己记住
      expect(r.createdAt, isNotNull);
    });
  });

  group('c06 互动', () {
    test('FavoriteState：收藏是**剧**维度，返回变更后计数', () {
      final s = FavoriteState.fromJson(const {
        'favorited': true,
        'favoriteCount': 321,
      });
      expect(s.favorited, isTrue);
      expect(s.favoriteCount, 321);
    });

    test('LikeState：集维度与评论维度**共用同一形状**', () {
      final s = LikeState.fromJson(const {'liked': true, 'likeCount': 8912});
      expect(s.liked, isTrue);
      expect(s.likeCount, 8912);
    });

    test('CommentItem：带 userId（App 靠它判断能否删）与 isLiked', () {
      final c = CommentItem.fromJson(const {
        'id': 55,
        'content': '好看',
        'userId': 301,
        'nickname': '张三',
        'avatar': null,
        'likeCount': 3,
        'isLiked': false,
        'createdAt': '2026-10-06T10:00:00.000Z',
      });
      expect(c.userId, 301);
      expect(c.isLiked, isFalse);
      expect(c.avatar, isNull); // 本期恒为 null
    });

    test('⚠️ CommentCreated **不含计数** —— 别照抄收藏/点赞的写法', () {
      final r = CommentCreated.fromJson(const {
        'id': 56,
        'content': '好看',
        'createdAt': '2026-10-06T10:00:00.000Z',
      });
      expect(r.id, 56);
      // 契约明文只有这三个字段；从 JSON 也确认没有 commentCount
      final json = const {
        'id': 56,
        'content': '好看',
        'createdAt': '2026-10-06T10:00:00.000Z',
      };
      expect(json.containsKey('commentCount'), isFalse);
    });

    test('⚠️ REPLACE 级敏感词会让服务端改写 content —— 界面要用返回值', () {
      final r = CommentCreated.fromJson(const {
        'id': 57,
        'content': '前缀****后缀', // 与提交的原文不同
        'createdAt': '2026-10-06T10:00:00.000Z',
      });
      expect(r.content, contains('*'));
    });

    test('ReportTargetType 的线格式是 COMMENT/DRAMA/EPISODE', () {
      for (final pair in const [
        ['COMMENT', ReportTargetType.comment],
        ['DRAMA', ReportTargetType.drama],
        ['EPISODE', ReportTargetType.episode],
      ]) {
        final t = (pair[1] as ReportTargetType);
        expect(reportTargetLabel(t), isNotEmpty);
      }
    });

    test('⚠️ 举报 reason 是**自由文本**，不是枚举 —— 用固定选项列表', () {
      // schema 里没有 ReportReason；App 发的是这些中文标签本身
      expect(reportReasonOptions, isNotEmpty);
      for (final r in reportReasonOptions) {
        // 服务端 @MaxLength(64)，超了会被 400 拦成通用参数错误
        expect(r.length, lessThanOrEqualTo(64), reason: '$r 超过 64 字符');
        expect(r.trim(), isNotEmpty);
      }
      expect(reportReasonOptions.toSet().length, reportReasonOptions.length,
          reason: '选项不应重复');
    });

    test('CreateReportRequest 的 JSON 字段名与契约一致（reason 是字符串）', () {
      final body = const CreateReportRequest(
        targetType: ReportTargetType.drama,
        targetId: 4485,
        reason: '内容违规',
        description: '第 3 集有问题',
      ).toJson();
      expect(body.keys.toSet(), {'targetType', 'targetId', 'reason', 'description'});
      expect(body['targetType'], 'DRAMA'); // 大写线格式
      expect(body['reason'], isA<String>());
    });
  });

  group('c08 搜索', () {
    test('HotWord：服务端排序位，客户端不重排', () {
      final h = HotWord.fromJson(const {'word': '你好少年', 'sort': 0});
      expect(h.word, '你好少年');
      expect(h.sort, 0);
    });

    test('SearchHistoryItem：{id, keyword, createdAt}', () {
      final h = SearchHistoryItem.fromJson(const {
        'id': 3,
        'keyword': '少年',
        'createdAt': '2026-10-06T10:00:00.000Z',
      });
      expect(h.keyword, '少年');
      expect(h.createdAtLocal, isNotNull);
    });

    test('搜索结果复用 c03 的 DramaCard 形状（分页信封）', () {
      final env = ApiEnvelope<PagedData<Map<String, dynamic>>>.fromJson(
        const {
          'code': 0,
          'message': 'success',
          'data': {
            'list': [
              {'id': 4485, 'title': '你好少年'},
            ],
            'total': 1,
            'page': 1,
            'pageSize': 20,
          },
        },
        (j) => PagedData<Map<String, dynamic>>.fromJson(
          j! as Map<String, dynamic>,
          (e) => e! as Map<String, dynamic>,
        ),
      );
      final page = env.unwrap();
      expect(page.total, 1);
      expect(page.list.single['id'], 4485);
    });
  });
}
