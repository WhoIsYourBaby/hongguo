// 付费墙**公共提醒卡**的组件测试 —— 播放页与推荐流共用同一份实现，
// 所以这里守的是"两个调用方都会踩"的那几条：
//   ① key 全部由 `keyPrefix` 派生（调用方靠前缀保住既有测试断点）；
//   ② **一次点击即解锁**（产品口径 2026-10：去掉二次确认）—— 点一下必须真的发解锁；
//   ③ 余额不足（价格 > 余额，或服务端 21001）→ 解锁按钮变充值引导 + 说明，**不产生扣费**；
//   ④ `vipPlan == null` **或** `paywall.isVip == true`（已是会员）→ 开通按钮**整块不出现**（不留空块）；
//   ⑤ `busy`（processing）→ 动作禁用 + 进度指示；
//   ⑥ **卡片没有关闭出口**（产品口径 2026-10：「暂不解锁，返回播放」已整体移除）。
//
// ⚠️ **卡片里没有「会员行」，也没有「承诺一句话」**（2026-10 产品口径，组件已无这两块）：
//    - 原 `-vip-line`（`会员 X 元 / N 天 · 期内通看…`）与 `Text(unlockPromise)` 都已移除，
//      `vipPlan` 现在**只**决定「开通VIP」按钮出不出现；`unlockPromise` 入参**卡内不渲染**。
//    - 因此这里**不再**断言会员价格 / 会员权益 / 承诺文案 —— 那三条是**恒真或必假**的死断言
//      （组件里根本没有对应节点，`findsNothing` 测不出任何回归）。
//    - ⚠️ 规格 `specs/play_paywall_sheet.yaml` 的卡内顺序里仍列着这两项，**以组件为准**；
//      要对齐请改规格，别把这两块再加回组件。
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/core/format/money.dart';
import 'package:hg_app/core/network/models/play_models.dart';
import 'package:hg_app/core/widgets/paywall/paywall_notice.dart';

void main() {
  tearDown(Get.reset);

  final paywall = Paywall(
    dramaId: 4485,
    dramaTitle: '你好少年',
    priceCoin: 38,
    coinBalance: 100,
    vipPlan: const VipPlanBrief(
      id: 1,
      name: '会员月卡',
      days: 30,
      priceCents: 10000,
    ),
  );

  Future<void> pumpNotice(
    WidgetTester tester,
    Widget notice, {
    Size surface = const Size(400, 800),
  }) async {
    tester.view.physicalSize = surface * 3;
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      GetMaterialApp(
        home: Scaffold(backgroundColor: Colors.black, body: Center(child: notice)),
      ),
    );
  }

  test('formatYuanPlain：分 → 元，固定两位小数（不带 ¥）', () {
    expect(formatYuanPlain(0), '0.00');
    expect(formatYuanPlain(1), '0.01');
    expect(formatYuanPlain(99), '0.99');
    expect(formatYuanPlain(100), '1.00');
    expect(formatYuanPlain(10000), '100.00');
  });

  testWidgets('key 全部由 keyPrefix 派生；价格/余额来自服务端', (tester) async {
    await pumpNotice(
      tester,
      PaywallNotice(
        paywall: paywall,
        epNo: 2,
        keyPrefix: 'demo-paywall',
        onUnlock: () {},
        onVip: () {},
        onRecharge: () {},
      ),
    );

    expect(find.byKey(const Key('demo-paywall-notice')), findsOneWidget);
    expect(find.byKey(const Key('demo-paywall-vip')), findsOneWidget);
    expect(find.byKey(const Key('demo-paywall-unlock')), findsOneWidget);
    // ⚠️ 卡内**没有**关闭出口（2026-10 移除「暂不解锁，返回播放」，组件已无 `onClose` 入参）
    expect(find.byKey(const Key('demo-paywall-not-now')), findsNothing);
    expect(find.textContaining('暂不解锁'), findsNothing);
    // ⚠️ 动作行最多两枚：**没有独立的「去充值」按钮**，金币动作就挂在 `-unlock` 上
    expect(find.byKey(const Key('demo-paywall-recharge')), findsNothing);
    expect(
      find.descendant(
        of: find.byKey(const Key('demo-paywall-unlock')),
        matching: find.text('38 金币解锁'),
      ),
      findsOneWidget,
      reason: '余额够（100 ≥ 38）→ 同一枚按钮显示价格，而不是「去充值」',
    );
    // 上下文与金额都是**服务端字段**直出，客户端不改价
    expect(
      tester.widget<Text>(find.byKey(const Key('demo-paywall-context'))).data,
      '你好少年 · 第 2 集',
    );
    expect(
      tester.widget<Text>(find.byKey(const Key('demo-paywall-amount'))).data,
      '单集 38 金币 · 当前余额 100 金币',
    );
    // ⚠️ 2026-10：卡内**已无会员行**（`会员 100.00 元 / 30 天 · 期内通看…` 整行移除），
    //    所以这里不再断言 `100.00 元` / 「观看不消耗金币」/「不用一集集解锁」——
    //    那三条已随会员行一起消失，断言它们只会在「把会员行加回来」时才变绿，
    //    对当前实现是恒假的死断言。`vipPlan` 的作用只剩「开通VIP」按钮出不出现（见上面那枚 key）。
  });

  testWidgets('⚠️ **一次点击即解锁**（产品口径 2026-10：不弹二次确认）', (tester) async {
    var unlocks = 0;
    await pumpNotice(
      tester,
      PaywallNotice(
        paywall: paywall,
        keyPrefix: 'demo-paywall',
        onUnlock: () => unlocks += 1,
      ),
    );

    await tester.tap(find.byKey(const Key('demo-paywall-unlock')));
    await tester.pumpAndSettle();

    // 点一次就真的发解锁：不许再出现确认弹层（组件里已无 confirm 相关代码）
    expect(unlocks, 1);
    expect(find.byType(AlertDialog), findsNothing);
    expect(find.text('确认解锁'), findsNothing);
  });

  testWidgets('⚠️ 余额不足：解锁按钮变充值引导，且**不产生扣费**', (tester) async {
    var unlocks = 0;
    var recharges = 0;
    await pumpNotice(
      tester,
      PaywallNotice(
        paywall: Paywall(
          dramaId: 4485,
          dramaTitle: '你好少年',
          priceCoin: 38,
          coinBalance: 5,
        ),
        keyPrefix: 'demo-paywall',
        onUnlock: () => unlocks += 1,
        onRecharge: () => recharges += 1,
      ),
    );

    expect(find.byKey(const Key('demo-paywall-short-note')), findsOneWidget);
    expect(find.textContaining('还差 33 金币'), findsOneWidget);
    // 会员套餐为空 → 开通按钮不出现
    // （⚠️ 卡内已无会员行，故不再断言 `-vip-line` —— 那是恒真的死断言）
    expect(find.byKey(const Key('demo-paywall-vip')), findsNothing);
    // ⚠️ 余额不足**不再出现两枚「去充值」**：只有金币动作那一枚（挂在 `-unlock` 上）
    expect(find.byKey(const Key('demo-paywall-recharge')), findsNothing);
    expect(find.text('去充值'), findsOneWidget);

    await tester.tap(find.byKey(const Key('demo-paywall-unlock')));
    await tester.pumpAndSettle();
    expect(unlocks, 0, reason: '余额不足时不许走解锁');
    expect(recharges, 1);
  });

  testWidgets('processing：动作禁用 + 进度指示（卡内已无关闭出口）', (tester) async {
    var unlocks = 0;
    await pumpNotice(
      tester,
      PaywallNotice(
        paywall: paywall,
        keyPrefix: 'demo-paywall',
        busy: true,
        onUnlock: () => unlocks += 1,
      ),
    );

    expect(find.byKey(const Key('demo-paywall-processing')), findsOneWidget);
    await tester.tap(find.byKey(const Key('demo-paywall-unlock')));
    // ⚠️ 这里不能 `pumpAndSettle`：在途时进度指示是**无限动画**，永远 settle 不了
    await tester.pump();
    expect(unlocks, 0, reason: '在途期间不得重复下单/重复扣费');
    // 卡内没有关闭出口 → 不存在「在途时能否关闭」这条路径
    expect(find.byKey(const Key('demo-paywall-not-now')), findsNothing);
  });

  testWidgets('失败态：卡片保留 + 「重试解锁」可用', (tester) async {
    var retries = 0;
    await pumpNotice(
      tester,
      PaywallNotice(
        paywall: paywall,
        keyPrefix: 'demo-paywall',
        errorMessage: '解锁失败，请稍后重试',
        onUnlock: () {},
        onRetryUnlock: () => retries += 1,
      ),
    );

    expect(find.byKey(const Key('demo-paywall-error')), findsOneWidget);
    expect(find.text('解锁失败，请稍后重试'), findsOneWidget);
    await tester.tap(find.byKey(const Key('demo-paywall-retry')));
    await tester.pumpAndSettle();
    expect(retries, 1);
  });

  testWidgets('⚠️ 内容超限：卡高被限制在 66% 屏高、信息区在卡内滚动，但动作行**常驻**', (tester) async {
    // ⚠️ 必须真的把内容撑过上限，否则这条断言是空的（内容没到限高时
    //    「≤ cap + 0.5」恒真，删掉 ConstrainedBox 也照样绿）。
    //    ⚠️ 2026-10 改法：撑高的主力原来是「会员行 + 承诺一句话」，那两块已从卡内移除，
    //       现改为**很长的失败说明**（卡内唯一不设行数上限的一块）。
    //       注意 `insufficient: true` 会**整块吞掉失败说明**（`showError = errorMessage != null && !insufficient`）
    //       —— 那正是上一版调长 `errorMessage` 却毫无变化的原因；这里改用「本地余额不足」
    //       （`coinBalance < priceCoin` → `cannotAfford`）来同时拿到失败说明与充值引导。
    var recharges = 0;
    await pumpNotice(
      tester,
      PaywallNotice(
        paywall: Paywall(
          dramaId: 4485,
          dramaTitle: '你好少年',
          priceCoin: 38,
          coinBalance: 5,
        ),
        keyPrefix: 'demo-paywall',
        errorMessage: '很长的失败说明文案' * 20,
        onUnlock: () {},
        onRecharge: () => recharges += 1,
        onRetryUnlock: () {},
      ),
      surface: const Size(320, 480),
    );

    final cap = 480 * 0.66;
    // ① 可见高度被限制在 66% 屏高
    final limit = tester.getSize(find.byKey(const Key('demo-paywall-limit')));
    expect(limit.height, lessThanOrEqualTo(cap + 0.5), reason: '卡高不得超过 66% 屏高');
    // ② 内容**确实**超过上限并被做成可滚（这条是①有意义的前提：
    //    内容没到限高时「≤ cap」恒真，删掉 ConstrainedBox 也照样绿）
    final scrollable = tester.state<ScrollableState>(
      find.descendant(
        of: find.byKey(const Key('demo-paywall-notice')),
        matching: find.byType(Scrollable),
      ),
    );
    expect(
      scrollable.position.maxScrollExtent,
      greaterThan(0),
      reason: '超出部分必须在卡内可滚，不是被裁掉',
    );
    // ③ 动作行**常驻**：不需要滚动就能点到（卡内唯一的去向不许被滚出视野）
    final action = tester.getRect(find.byKey(const Key('demo-paywall-unlock')));
    expect(action.bottom, lessThanOrEqualTo(480 + 0.5), reason: '动作行必须在屏内');
    await tester.tap(find.byKey(const Key('demo-paywall-unlock')));
    await tester.pump();
    expect(recharges, 1, reason: '常驻的动作可点（卡片显隐由调用方决定）');
  });

  testWidgets('⚠️ 服务端说余额不足但本地余额够：文案与按钮**不得自相矛盾**', (tester) async {
    var unlocks = 0;
    var recharges = 0;
    await pumpNotice(
      tester,
      PaywallNotice(
        paywall: paywall, // priceCoin 38 / coinBalance 100 → 本地「够付」
        keyPrefix: 'demo-paywall',
        insufficient: true, // 服务端 21001
        onUnlock: () => unlocks += 1,
        onRecharge: () => recharges += 1,
      ),
    );

    // ① 不许出现「还差 0 金币」这种算不出来的差额
    expect(find.textContaining('还差 0 金币'), findsNothing);
    expect(find.byKey(const Key('demo-paywall-short-note')), findsOneWidget);
    // ② 动作行**两枚**：开通会员 + 去充值（后者由同一枚金币按钮承担），不重复出现
    expect(find.byKey(const Key('demo-paywall-vip')), findsOneWidget);
    expect(find.byKey(const Key('demo-paywall-recharge')), findsNothing);
    expect(find.text('去充值'), findsOneWidget);
    // ③ 按钮与说明同源：一律走充值，不发解锁
    await tester.tap(find.byKey(const Key('demo-paywall-unlock')));
    await tester.pumpAndSettle();
    expect(unlocks, 0);
    expect(recharges, 1);
  });

  testWidgets('⚠️ 余额不足 + 在途：文案是「处理中…」（动作是充值，不是解锁）', (tester) async {
    await pumpNotice(
      tester,
      PaywallNotice(
        paywall: Paywall(
          dramaId: 4485,
          dramaTitle: '你好少年',
          priceCoin: 38,
          coinBalance: 5,
        ),
        keyPrefix: 'demo-paywall',
        busy: true,
        onUnlock: () {},
        onRecharge: () {},
      ),
    );

    // 在途时不得 `pumpAndSettle`（进度指示是无限动画）
    expect(find.text('处理中…'), findsOneWidget);
    expect(find.text('解锁中…'), findsNothing);
    expect(find.byKey(const Key('demo-paywall-recharge')), findsNothing);
  });

  testWidgets('⚠️ paywall == null：不显示价格/解锁，但保留「去充值」这唯一去向', (tester) async {
    await pumpNotice(
      tester,
      PaywallNotice(keyPrefix: 'demo-paywall', onRecharge: () {}),
    );

    // 没有 paywall 就没有上下文/价格/会员/解锁
    expect(find.byKey(const Key('demo-paywall-context')), findsNothing);
    expect(find.byKey(const Key('demo-paywall-amount')), findsNothing);
    expect(find.byKey(const Key('demo-paywall-vip')), findsNothing);
    expect(find.byKey(const Key('demo-paywall-unlock')), findsNothing);
    // ⚠️ 但卡片**不能变成没有任何动作**：此时「去充值」是唯一去向，且只有一枚
    expect(find.byKey(const Key('demo-paywall-recharge')), findsOneWidget);
    expect(find.text('去充值'), findsOneWidget);
    // 2026-10：卡内不再有任何形式的关闭出口
    expect(find.byKey(const Key('demo-paywall-not-now')), findsNothing);
  });

  testWidgets('⚠️ 会员折后价：展示「会员价 13 金币 · 原价 15 金币」', (tester) async {
    await pumpNotice(
      tester,
      PaywallNotice(
        paywall: Paywall(
          dramaId: 4485,
          dramaTitle: '你好少年',
          // `priceCoin` 是**当前用户实付价**：会员拿到的是折后 13，原价 15 只用于对比
          priceCoin: 13,
          originalPriceCoin: 15,
          vipPriceCoin: 13,
          vipDiscount: 9,
          // ⚠️ 会员撞墙是**正常状态**（折后价 13 > 0）—— 服务端 `isVip` 告诉客户端
          isVip: true,
          coinBalance: 100,
          vipPlan: const VipPlanBrief(
            id: 1,
            name: '会员月卡',
            days: 30,
            priceCents: 10000,
          ),
        ),
        epNo: 2,
        keyPrefix: 'member-paywall',
        onUnlock: () {},
        onVip: () {},
        onRecharge: () {},
      ),
    );

    expect(find.textContaining('原价 15 金币'), findsOneWidget);
    expect(find.textContaining('13 金币解锁'), findsOneWidget);
    // ⚠️ **已是会员时不得再推「开通VIP」**（点进去只会看到「续费」，回来照样被拦）
    expect(find.byKey(const Key('member-paywall-vip')), findsNothing);
    // ⚠️ 解锁按钮仍用服务端下发的**实付价** `priceCoin`，客户端不自己算折后价
    expect(
      tester.widget<Text>(find.byKey(const Key('member-paywall-amount'))).data,
      '会员价 13 金币 · 原价 15 金币 · 余额 100 金币',
    );
    expect(
      find.descendant(
        of: find.byKey(const Key('member-paywall-unlock')),
        matching: find.text('13 金币解锁'),
      ),
      findsOneWidget,
    );
  });

  testWidgets('⚠️ 非会员（isVip=false）：有可用套餐就出现「开通VIP」入口', (tester) async {
    await pumpNotice(
      tester,
      PaywallNotice(
        paywall: Paywall(
          dramaId: 4485,
          dramaTitle: '你好少年',
          priceCoin: 15,
          originalPriceCoin: 15,
          vipPriceCoin: 13,
          vipDiscount: 9,
          isVip: false,
          coinBalance: 100,
          vipPlan: const VipPlanBrief(
            id: 1,
            name: '会员月卡',
            days: 30,
            priceCents: 10000,
          ),
        ),
        keyPrefix: 'guest-paywall',
        onUnlock: () {},
        onVip: () {},
      ),
    );

    expect(find.byKey(const Key('guest-paywall-vip')), findsOneWidget);
    expect(find.text('15 金币解锁'), findsOneWidget);
  });

  testWidgets('⚠️ 老服务端不下发 isVip：按 false 处理，退回旧行为（照常展示开通入口）', (tester) async {
    final legacy = Paywall.fromJson({
      'dramaId': 4485,
      'dramaTitle': '你好少年',
      'priceCoin': 15,
      'coinBalance': 100,
      'vipPlan': {
        'id': 1,
        'name': '会员月卡',
        'days': 30,
        'priceCents': 10000,
      },
    });
    expect(legacy.isVip, isFalse);

    await pumpNotice(
      tester,
      PaywallNotice(
        paywall: legacy,
        keyPrefix: 'legacy-paywall',
        onUnlock: () {},
        onVip: () {},
      ),
    );

    expect(find.byKey(const Key('legacy-paywall-vip')), findsOneWidget);
  });

  testWidgets('⚠️ 非会员：展示「单集 X 金币 · 会员价 Y 金币」引导（服务端下发，不自己算）', (tester) async {
    await pumpNotice(
      tester,
      PaywallNotice(
        paywall: Paywall(
          dramaId: 4485,
          dramaTitle: '你好少年',
          // 非会员实付 = 原价 15；`vipPriceCoin` 更便宜 → 会员价引导
          priceCoin: 15,
          originalPriceCoin: 15,
          vipPriceCoin: 13,
          vipDiscount: 9,
          coinBalance: 100,
        ),
        keyPrefix: 'demo-paywall',
        onUnlock: () {},
      ),
    );

    expect(
      tester.widget<Text>(find.byKey(const Key('demo-paywall-amount'))).data,
      '单集 15 金币 · 会员价 13 金币 · 余额 100 金币',
    );
    expect(find.text('15 金币解锁'), findsOneWidget);
  });

  testWidgets('⚠️ 非会员 + 0 折剧（vipPriceCoin=0）：写「会员免费」，不印「会员价 0 金币」', (tester) async {
    await pumpNotice(
      tester,
      PaywallNotice(
        paywall: Paywall(
          dramaId: 4485,
          dramaTitle: '你好少年',
          // 剧级 0 折：会员价 0 == 对会员免费（**不是**「花 0 金币买一集」）
          priceCoin: 38,
          originalPriceCoin: 38,
          vipPriceCoin: 0,
          vipDiscount: 0,
          coinBalance: 100,
        ),
        keyPrefix: 'free-vip-paywall',
        onUnlock: () {},
      ),
    );

    expect(
      tester.widget<Text>(find.byKey(const Key('free-vip-paywall-amount'))).data,
      '单集 38 金币 · 会员免费 · 余额 100 金币',
    );
    expect(find.textContaining('会员价 0 金币'), findsNothing);
    // 解锁按钮仍按**非会员原价**（免费只对会员成立）
    expect(find.text('38 金币解锁'), findsOneWidget);
  });

  testWidgets('⚠️ 老服务端缺会员价字段（null）：退回原文案，不报错', (tester) async {
    await pumpNotice(
      tester,
      PaywallNotice(
        paywall: Paywall(
          dramaId: 4485,
          dramaTitle: '你好少年',
          priceCoin: 15,
          coinBalance: 100,
        ),
        keyPrefix: 'demo-paywall',
        onUnlock: () {},
      ),
    );

    expect(
      tester.widget<Text>(find.byKey(const Key('demo-paywall-amount'))).data,
      '单集 15 金币 · 当前余额 100 金币',
    );
    expect(find.textContaining('会员价'), findsNothing);
    expect(find.textContaining('原价'), findsNothing);
  });
}
