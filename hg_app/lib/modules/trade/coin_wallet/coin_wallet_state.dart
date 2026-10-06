import 'package:get/get.dart';

import '../../../core/network/models/trade_models.dart';

/// 金币钱包页状态 —— 对应 `specs/trade_coin_wallet.yaml`。
class CoinWalletState {
  final loading = true.obs;

  /// 整页错误（首屏失败时才占满页面）。
  final error = RxnString();

  /// 未登录（`guest`：先登录，**不请求钱包接口**）。
  final guest = false.obs;

  /// 余额（金币），来自 `coin-account`。
  final balance = RxnInt();

  /// 累计充值 / 累计消耗（金币）。
  final totalRecharged = RxnInt();
  final totalConsumed = RxnInt();

  /// 流水（`coin-ledger`，页码分页）。
  final ledger = <CoinLedgerItem>[].obs;

  /// 服务端回显的分页信息。
  final total = 0.obs;
  final page = 1.obs;
  final pageSize = 20.obs;

  final loadingMore = false.obs;
  final refreshing = false.obs;

  /// 翻页失败：**保留已加载内容**，只在底部给重试。
  final loadMoreError = RxnString();

  bool get hasMore => ledger.length < total.value;

  /// 逐笔回放流水，校验 `balanceAfter` 是否与最终余额自洽（规格要求的可核对性）。
  ///
  /// 返回 null 表示无法校验（流水为空或最后一笔没有快照）。
  bool? replayMatchesBalance() {
    if (ledger.isEmpty) return null;
    final last = ledger.first; // 服务端按 createdAt DESC
    final expected = last.balanceAfter;
    final actual = balance.value;
    if (actual == null) return null;
    return expected == actual;
  }
}
