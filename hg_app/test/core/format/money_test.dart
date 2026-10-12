// 「会员价」文案唯一实现的单测 —— 剧详情「单集解锁」、选集面板说明行、
// 付费墙价格行三处共用（`memberPriceText`）。
//
// 硬线：`vipPriceCoin == 0` 表示**该剧对会员免费**（剧级 0 折），
// 必须写「会员免费」，**绝不允许**出现「会员 0 金币 / 会员价 0 金币」。
import 'package:flutter_test/flutter_test.dart';
import 'package:hg_app/core/format/money.dart';

void main() {
  group('memberPriceText（三处 UI 共用的会员价文案）', () {
    test('⚠️ 0 金币 = 该剧对会员免费 → 「会员免费」', () {
      expect(memberPriceText(0), '会员免费');
      // 付费墙用的是「会员价」这个称谓，免费这一种情况同样收敛成同一句话
      expect(memberPriceText(0, prefix: '会员价'), '会员免费');
    });

    test('负数（服务端异常）也按免费处理，绝不印出「会员 -1 金币」', () {
      expect(memberPriceText(-1), '会员免费');
    });

    test('非零：保留各处既有称谓', () {
      expect(memberPriceText(13), '会员 13 金币');
      expect(memberPriceText(34, prefix: '会员价'), '会员价 34 金币');
    });
  });
}
