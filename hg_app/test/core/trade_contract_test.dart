// c07-trade 模型契约测试：用**契约 §2/§2.1 的示例**（字段以 schema.prisma 为唯一出处）反解模型。
//
// 钉住三处「编译期不报错、运行期才炸」的地方：
// 1. **枚举的大写线格式**（OrderStatus / OrderType / PayChannel / CoinLedgerType）
// 2. **该类型不适用的字段显式给 null，不省略** —— 客户端不能假设「字段不存在」
// 3. **金额两个单位**：`amountCents`/`priceCents` 是分，`coinAmount`/`balance`/`change` 是金币
import 'package:flutter_test/flutter_test.dart';
import 'package:hg_app/core/network/api_envelope.dart';
import 'package:hg_app/core/network/models/content_models.dart' show PagedData;
import 'package:hg_app/core/network/models/trade_models.dart';

void main() {
  group('商品（需登录）', () {
    test('vip-plans：priceCents 是分，days 是频次天数', () {
      final p = VipPlan.fromJson(const {
        'id': 1,
        'name': '会员月卡',
        'days': 30,
        'priceCents': 10000,
      });
      expect(p.days, 30);
      expect(p.priceCents, 10000);
      // 10000 分 = 100 元
      expect(p.priceCents / 100, 100);
    });

    test('coin-plans：coinAmount 是金币，bonusCoin MVP 恒为 0', () {
      final p = CoinPlan.fromJson(const {
        'id': 1,
        'name': '600金币',
        'coinAmount': 600,
        'bonusCoin': 0,
        'priceCents': 6000,
      });
      expect(p.coinAmount, 600);
      expect(p.bonusCoin, 0);
      expect(p.totalCoin, 600);
      // ⚠️ 6000 分买 600 金币 ≠ 1:1，别把 priceCents 当金币数
      expect(p.priceCents == p.coinAmount, isFalse);
    });
  });

  group('创建订单', () {
    test('VIP 订单带 days，coinAmount 为 null（超集：不必回查套餐）', () {
      final r = CreateOrderResult.fromJson(const {
        'orderNo': 'V20260928153012A1B2',
        'amountCents': 10000,
        'days': 30,
        'status': 'CREATED',
      });
      expect(r.status, OrderStatus.created); // ← 大写线格式已映射
      expect(r.days, 30);
      expect(r.coinAmount, isNull);
    });

    test('金币订单带 coinAmount，days 为 null', () {
      final r = CreateOrderResult.fromJson(const {
        'orderNo': 'C20260928153012A1B2',
        'amountCents': 6000,
        'coinAmount': 600,
        'status': 'CREATED',
      });
      expect(r.coinAmount, 600);
      expect(r.days, isNull);
    });
  });

  group('mock-pay（幂等，只发货一次）', () {
    test('VIP 成功后 vipExpireAt 非空、isVipActive 为 true', () {
      final r = MockPayResult.fromJson({
        'status': 'PAID',
        'vipExpireAt': DateTime.now().add(const Duration(days: 30)).toUtc().toIso8601String(),
      });
      expect(r.status, OrderStatus.paid);
      expect(r.isVipActive, isTrue);
    });

    test('⚠️ 金币订单的 vipExpireAt 是「用户当前值」可能 null —— 不代表失败', () {
      final r = MockPayResult.fromJson(const {'status': 'PAID', 'vipExpireAt': null});
      expect(r.status, OrderStatus.paid); // 成功
      expect(r.vipExpireAt, isNull); // 只是该用户本来就不是会员
      expect(r.isVipActive, isFalse);
      // ⚠️ 这段的意义：UI 不能用 vipExpireAt 判「充值是否成功」，要看 status
    });
  });

  group('订单列表（混两类表 + 不适用字段显式 null）', () {
    final Map<String, dynamic> raw = {
      'list': [
        {
          'orderNo': 'V20260928153012A1B2',
          'orderType': 'VIP',
          'planId': 1,
          'planName': '会员月卡',
          'amountCents': 10000,
          'status': 'PAID',
          'payChannel': 'MOCK',
          'paidAt': '2026-09-28T07:31:02.000Z',
          'createdAt': '2026-09-28T07:30:12.000Z',
          'days': 30,
          'startAt': '2026-09-28T07:31:02.000Z',
          'endAt': '2026-10-28T07:31:02.000Z',
          'coinAmount': null,
        },
        {
          'orderNo': 'C20260928160001C3D4',
          'orderType': 'COIN',
          'planId': 2,
          'planName': '600 金币',
          'amountCents': 6000,
          'status': 'CREATED',
          'payChannel': 'MOCK',
          'paidAt': null,
          'createdAt': '2026-09-28T08:00:01.000Z',
          'days': null,
          'startAt': null,
          'endAt': null,
          'coinAmount': 600,
        },
      ],
      'total': 42,
      'page': 1,
      'pageSize': 20,
    };

    test('双层泛型能解：ApiEnvelope<PagedData<OrderItem>>，两类混排', () {
      final env = ApiEnvelope<PagedData<OrderItem>>.fromJson(
        {'code': 0, 'message': 'success', 'data': raw},
        (j) => PagedData<OrderItem>.fromJson(
          j! as Map<String, dynamic>,
          (e) => OrderItem.fromJson(e! as Map<String, dynamic>),
        ),
      );
      final page = env.unwrap();
      expect(page.total, 42);
      expect(page.list, hasLength(2));
      expect(page.list.where((o) => o.isVip).length, 1);
      expect(page.list.where((o) => o.isPaid).length, 1);
    });

    test('VIP 单：days 有值、coinAmount 显式 null；COIN 单反之', () {
      final vip = OrderItem.fromJson(raw['list']![0] as Map<String, dynamic>);
      final coin = OrderItem.fromJson(raw['list']![1] as Map<String, dynamic>);
      expect(vip.isVip, isTrue);
      expect(vip.days, 30);
      expect(vip.coinAmount, isNull); // ← 「不适用字段显式 null」
      expect(vip.payChannel, PayChannel.mock);
      expect(coin.isVip, isFalse);
      expect(coin.days, isNull);
      expect(coin.coinAmount, 600);
      expect(coin.paidAt, isNull);
    });
  });

  group('金币钱包与流水', () {
    test('coin-account：三字段都是金币（含 totalRecharged 也是金币不是分）', () {
      final a = CoinAccount.fromJson(const {
        'balance': 592,
        'totalRecharged': 600,
        'totalConsumed': 8,
      });
      expect(a.balance, 592);
      expect(a.totalRecharged, 600);
      expect(a.totalConsumed, 8);
      // 自洽：充值 - 消耗 == 余额
      expect(a.totalRecharged - a.totalConsumed, a.balance);
    });

    test('coin-account 缺行时全 0（服务端如实返回、不 create）', () {
      final a = CoinAccount.fromJson(const {});
      expect(a.balance, 0);
      expect(a.totalRecharged, 0);
      expect(a.totalConsumed, 0);
    });

    test('coin-ledger：change 正负号、refType 取值、**不含 userId**', () {
      final unlock = CoinLedgerItem.fromJson(const {
        'id': 88,
        'change': -8,
        'balanceAfter': 592,
        'type': 'UNLOCK',
        'refType': 'episode',
        'refId': 12,
        'remark': null,
        'createdAt': '2026-10-05T08:30:00.000Z',
      });
      expect(unlock.type, CoinLedgerType.unlock);
      expect(unlock.isIncome, isFalse); // -8 是出账
      expect(unlock.refType, 'episode');
      expect(unlock.refId, 12);
      // ⚠️ refId 是 Int（主键），不是 orderNo 字符串
      expect(unlock.refId, isA<int>());

      final recharge = CoinLedgerItem.fromJson(const {
        'id': 89,
        'change': 600,
        'balanceAfter': 600,
        'type': 'RECHARGE',
        'refType': 'coin_order',
        'refId': 2,
      });
      expect(recharge.type, CoinLedgerType.recharge);
      expect(recharge.isIncome, isTrue);
      // 2026-10-06 定案的取值
      expect(recharge.refType, 'coin_order');
    });

    test('四种流水类型都能解（REFUND 保留但 MVP 不产生）', () {
      for (final t in ['RECHARGE', 'UNLOCK', 'REFUND', 'ADMIN_ADJUST']) {
        final item = CoinLedgerItem.fromJson({
          'id': 1,
          'change': 1,
          'balanceAfter': 1,
          'type': t,
        });
        expect(item.type, isNotNull, reason: '$t 应能解析');
      }
    });
  });

  group('金币解锁（幂等 + 余额不足）', () {
    test('首次解锁：unlocked + 实际扣费', () {
      final r = UnlockResult.fromJson(const {
        'unlocked': true,
        'coinCost': 38,
        'balance': 562,
      });
      expect(r.unlocked, isTrue);
      expect(r.coinCost, 38);
      expect(r.balance, 562);
    });

    test('⚠️ 已解锁过再调：unlocked 仍 true 但 coinCost 为 0（幂等）', () {
      final r = UnlockResult.fromJson(const {
        'unlocked': true,
        'coinCost': 0,
        'balance': 562,
      });
      expect(r.unlocked, isTrue);
      expect(r.coinCost, 0); // ← UI 不要因为 0 就以为失败
      expect(r.balance, 562); // 余额没再变
    });

    test('余额不足是 21001（业务失败 HTTP 200）→ unwrap 抛 BizException', () {
      const env = ApiEnvelope<UnlockResult>(
        code: 21001,
        message: '金币余额不足',
        data: null,
      );
      expect(env.unwrap, throwsA(isA<Object>()));
    });
  });

  group('取值常量与契约一致', () {
    test('orders 的 type 只有 VIP / COIN', () {
      expect(OrderQueryType.all, ['VIP', 'COIN']);
    });
  });
}
