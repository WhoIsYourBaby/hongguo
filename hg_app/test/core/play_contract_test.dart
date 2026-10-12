// c05-play 模型契约测试：用**实抓的线上响应**（2026-10-05，`:3200`）反解模型。
//
// 钉住三处「编译期不报错、运行期才炸」的地方：
// 1. `ApiEnvelope<CursorData<PlayHistoryItem>>` 的双层泛型嵌套
// 2. **付费墙是 `code:0` 的业务状态**，模型必须能把它和「错误」区分开
// 3. `playUrl` / `expiresAt` 的**显式 null** 语义（可播时非空、不可播时为 null）
import 'package:flutter_test/flutter_test.dart';
import 'package:hg_app/core/network/api_envelope.dart';
import 'package:hg_app/core/network/models/play_models.dart';

void main() {
  group('EpisodeCredential（可播的免费集）', () {
    final json = {
      'episodeId': 7279,
      'epNo': 1,
      'durationMs': 49680,
      'playUrl': 'http://localhost:3200/api/user/play/playlist/7279?token=eyJ',
      'expiresAt':
          DateTime.now().add(const Duration(minutes: 5)).toUtc().toIso8601String(),
      'canPlay': true,
      'nextEpisodeId': 7280,
      'paywall': null,
    };

    test('解出凭证；可播时 playUrl/expiresAt 非空、paywall 为 null', () {
      final c = EpisodeCredential.fromJson(json);
      expect(c.episodeId, 7279);
      expect(c.epNo, 1);
      expect(c.canPlay, isTrue);
      expect(c.playUrl, contains('/playlist/7279?token='));
      expect(c.paywall, isNull);
      expect(c.nextEpisodeId, 7280); // 与能否播放无关，照常给
      expect(c.hasUsableTicket, isTrue);
      expect(c.isTicketExpired, isFalse);
    });

    test('凭证过期 → hasUsableTicket 为 false（要重新取，不能自己拼）', () {
      final c = EpisodeCredential.fromJson({
        ...json,
        'expiresAt':
            DateTime.now().subtract(const Duration(minutes: 1)).toUtc().toIso8601String(),
      });
      expect(c.isTicketExpired, isTrue);
      expect(c.hasUsableTicket, isFalse);
    });

    test('expiresAt 缺失时保守判为「已过期」', () {
      final c = EpisodeCredential.fromJson({...json, 'expiresAt': null});
      expect(c.isTicketExpired, isTrue);
      expect(c.hasUsableTicket, isFalse);
    });
  });

  group('EpisodeCredential（付费集 · 付费墙）', () {
    final json = {
      'episodeId': 7280,
      'epNo': 2,
      'durationMs': 49680,
      'playUrl': null,
      'expiresAt': null,
      'canPlay': false,
      'nextEpisodeId': null,
      'paywall': {
        'dramaId': 4485,
        'dramaTitle': '你好少年',
        'priceCoin': 38,
        'coinBalance': 0,
        'vipPlan': {'id': 1, 'name': '会员月卡', 'days': 30, 'priceCents': 10000},
      },
    };

    test('付费墙是 **code:0 的业务状态**，不是错误 —— 信封仍 unwrap 成功', () {
      final env = ApiEnvelope<EpisodeCredential>.fromJson(
        {'code': 0, 'message': 'success', 'data': json},
        (j) => EpisodeCredential.fromJson(j! as Map<String, dynamic>),
      );
      final c = env.unwrap(); // ← 不抛异常，这正是「付费墙不弹 toast」的基础
      expect(c.canPlay, isFalse);
      expect(c.playUrl, isNull); // 显式 null，不是省略
      expect(c.expiresAt, isNull);
      expect(c.hasUsableTicket, isFalse);
    });

    test('paywall 解出价格/余额/会员套餐；priceCoin 是金币不是分', () {
      final c = EpisodeCredential.fromJson(json);
      final p = c.paywall!;
      expect(p.dramaTitle, '你好少年');
      expect(p.priceCoin, 38);
      expect(p.coinBalance, 0);
      expect(p.canAfford, isFalse); // 0 < 38
      expect(p.vipPlan!.name, '会员月卡');
      expect(p.vipPlan!.days, 30);
      expect(p.vipPlan!.priceCents, 10000); // 分
      // 价格系数：10000 分 = 100 元
      expect(p.vipPlan!.priceCents / 100, 100);
    });

    test('余额够时 canAfford 为 true', () {
      // ⚠️ 展开时必须显式标类型：`...rawMap as Map` 会得到 Map<dynamic,dynamic>，
      //    生成的 fromJson 按 Map<String,dynamic> 转型会在运行时失败。
      final paywall = Map<String, dynamic>.from(
        json['paywall']! as Map<String, dynamic>,
      )..['coinBalance'] = 100;
      final c = EpisodeCredential.fromJson({...json, 'paywall': paywall});
      expect(c.paywall!.canAfford, isTrue);
    });

    test('⚠️ paywall 解出会员价字段（老响应缺字段时为 null，不报错）', () {
      // 会员：`priceCoin` 是**实付价**（折后 13），原价 15 另给
      final withMember = Paywall.fromJson({
        'dramaId': 4485,
        'dramaTitle': '你好少年',
        'priceCoin': 13,
        'originalPriceCoin': 15,
        'vipPriceCoin': 13,
        'vipDiscount': 9,
        'isVip': true,
        'coinBalance': 100,
        'vipPlan': null,
      });
      expect(withMember.priceCoin, 13);
      expect(withMember.originalPriceCoin, 15);
      expect(withMember.vipPriceCoin, 13);
      expect(withMember.vipDiscount, 9);
      // ⚠️ 「会员撞墙是正常状态」的判据 —— 客户端据此不推「开通VIP」
      expect(withMember.isVip, isTrue);
      // 会员已享优惠：实付 < 原价 → 展示「原价 Y」对比；不再给「会员价」引导
      expect(withMember.hasMemberDiscount, isTrue);
      expect(withMember.memberPriceHint, isNull);

      // 非会员：实付 = 原价，`vipPriceCoin` 更便宜 → 会员价引导
      final nonMember = Paywall.fromJson({
        'dramaId': 4485,
        'dramaTitle': '你好少年',
        'priceCoin': 15,
        'originalPriceCoin': 15,
        'vipPriceCoin': 13,
        'vipDiscount': 9,
        'isVip': false,
        'coinBalance': 100,
        'vipPlan': null,
      });
      expect(nonMember.isVip, isFalse);
      expect(nonMember.hasMemberDiscount, isFalse);
      expect(nonMember.memberPriceHint, 13);

      // ⚠️ 老服务端不返回会员价字段 → 全部为 null，不抛异常；`isVip` 回落 false
      final legacy = Paywall.fromJson({
        'dramaId': 4485,
        'dramaTitle': '你好少年',
        'priceCoin': 15,
        'coinBalance': 100,
        'vipPlan': null,
      });
      expect(legacy.originalPriceCoin, isNull);
      expect(legacy.vipPriceCoin, isNull);
      expect(legacy.vipDiscount, isNull);
      expect(legacy.isVip, isFalse);
      expect(legacy.hasMemberDiscount, isFalse);
      expect(legacy.memberPriceHint, isNull);

      // ⚠️ 0 折剧：会员价 0 == **该剧对会员免费**（不是「没有会员价」）——
      //    `memberPriceHint` 如实给 0，由 `memberPriceText` 写成「会员免费」
      final zeroDiscount = Paywall.fromJson({
        'dramaId': 4485,
        'dramaTitle': '你好少年',
        'priceCoin': 38,
        'originalPriceCoin': 38,
        'vipPriceCoin': 0,
        'vipDiscount': 0,
        'isVip': false,
        'coinBalance': 100,
        'vipPlan': null,
      });
      expect(zeroDiscount.memberPriceHint, 0);
      expect(zeroDiscount.hasMemberDiscount, isFalse);
    });
  });

  group('观看历史（游标分页 {list,nextCursor,hasMore}）', () {
    final raw = {
      'list': [
        {
          'dramaId': 4485,
          'dramaTitle': '你好少年',
          'cover': 'https://cos/x.jpg?q-signature=abc',
          'episodeId': 7279,
          'epNo': 1,
          'progressMs': 12345,
          'durationMs': 49680,
          'updatedAt': '2026-10-05T15:29:31.117Z',
        },
      ],
      'nextCursor': null,
      'hasMore': false,
    };

    test('双层泛型能解：ApiEnvelope<CursorData<PlayHistoryItem>>', () {
      final env = ApiEnvelope<CursorData<PlayHistoryItem>>.fromJson(
        {'code': 0, 'message': 'success', 'data': raw},
        (j) => CursorData<PlayHistoryItem>.fromJson(
          j! as Map<String, dynamic>,
          (e) => PlayHistoryItem.fromJson(e! as Map<String, dynamic>),
        ),
      );
      final page = env.unwrap();
      expect(page.hasMore, isFalse);
      expect(page.nextCursor, isNull); // null = 到底了
      final item = page.list.single;
      expect(item.dramaId, 4485);
      expect(item.epNo, 1);
      expect(item.cover, startsWith('https://'));
    });

    test('进度比例与「已看完」判定（0.9 同服务端口径）', () {
      final half = PlayHistoryItem.fromJson({
        'dramaId': 1,
        'dramaTitle': 'x',
        'episodeId': 1,
        'epNo': 1,
        'progressMs': 24840,
        'durationMs': 49680,
      });
      expect(half.progressRatio, closeTo(0.5, 0.001));
      expect(half.isFinished, isFalse);

      final done = PlayHistoryItem.fromJson({
        'dramaId': 1,
        'dramaTitle': 'x',
        'episodeId': 1,
        'epNo': 1,
        'progressMs': 48000,
        'durationMs': 49680,
      });
      expect(done.isFinished, isTrue);
    });

    test('durationMs 为 0 时不除零（返回 0 而不是 NaN）', () {
      final item = PlayHistoryItem.fromJson({
        'dramaId': 1,
        'dramaTitle': 'x',
        'episodeId': 1,
        'epNo': 1,
        'progressMs': 100,
        'durationMs': 0,
      });
      expect(item.progressRatio, 0);
      expect(item.progressRatio.isNaN, isFalse);
    });

    test('空历史是 list:[] + nextCursor:null + hasMore:false', () {
      final page = CursorData<PlayHistoryItem>.fromJson(const {
        'list': [],
        'nextCursor': null,
        'hasMore': false,
      }, (e) => PlayHistoryItem.fromJson(e! as Map<String, dynamic>));
      expect(page.list, isEmpty);
      expect(page.hasMore, isFalse);
    });
  });

  group('写接口响应（{ok:true}）与上报请求', () {
    test('OkResult 解出 ok（幂等删除也走它）', () {
      final r = OkResult.fromJson(const {'ok': true});
      expect(r.ok, isTrue);
    });

    test('ReportProgressRequest 的字段名与契约一致', () {
      final req = const ReportProgressRequest(
        dramaId: 4485,
        episodeId: 7279,
        progressMs: 12345,
        durationMs: 49680,
      ).toJson();
      expect(req.keys.toSet(), {'dramaId', 'episodeId', 'progressMs', 'durationMs'});
      expect(req['durationMs'], 49680); // 必须 > 0，否则服务端 10001
    });
  });
}
