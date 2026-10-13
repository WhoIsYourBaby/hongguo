<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import { can } from "@/utils/capability";
import { getTradeStats, type TradeStatsVo } from "@/api/trade";
import { fmtYuan } from "../_shared/format";

/**
 * 收入概览（`/trade/stats`）。
 *
 * ## ⚠️ 三个金额字段单位是**分**，另两个不是钱
 *
 * `vipRevenueCents` / `coinRevenueCents` / `arpu` → `fmtYuan()` 分转元；
 * 而 `coinConsumed` 是**金币数**、`unlockCount` 是**集数** —— 一起当钱渲染
 * 会得到「消耗了 ¥42.00」这种胡话。卡片上把单位写清楚。
 *
 * ## ⚠️ 口径（`b06` §5.4）不看会算错
 *
 * - 收入两项按 **`paidAt`** 统计（不是 `createdAt`）—— 用户可能今天下单明天付款
 * - `coinConsumed` 来自 `coin_ledger` 的 `UNLOCK` 流水（不是 `episode_unlock`）
 * - `arpu` = 区间总收入 ÷ 区间**去重付费用户数**（同一人既买会员又充金币只算一个），
 *   向下取整、单位仍是分 —— 所以展示同样要 ÷100
 *
 * ## ⚠️ 本页不分页、也不把筛选写进 URL
 *
 * 它是「看一眼」的看板：用 `usePagedList` 是错的（那个 hook 管的是列表 + 分页），
 * 筛选也不需要在刷新后恢复。
 */

const canRead = can("tradeStats");
const loading = ref(false);
const stats = ref<TradeStatsVo | null>(null);

/**
 * 日期区间。服务端只接受 `startDate` / `endDate` 两个独立参数（`yyyy-MM-dd`）。
 *
 * ⚠️ 传 `yyyy-MM-dd` 即可，**不要自己补 `23:59:59`** —— 服务端对落在 UTC 零点的
 * `endDate` 会补到当天 `23:59:59.999`（`b06` §5.3/§5.4），前端补了反而错。
 */
const dateRange = ref<[string, string] | null>(null);

async function load() {
  if (!canRead) return;
  loading.value = true;
  try {
    const res = await getTradeStats({
      startDate: dateRange.value?.[0],
      endDate: dateRange.value?.[1]
    });
    if (res?.success && res.data) {
      stats.value = res.data;
      return;
    }
    // 业务失败：文案用服务端的
    message(res?.message ?? "加载收入概览失败", { type: "error" });
  } catch (e) {
    // ⚠️ 框架级失败（400/429/5xx）不进 `res.success` 分支，必须单独接住
    message(httpErrorMessage(e), { type: "error" });
  } finally {
    loading.value = false;
  }
}

/** 重置 = 清掉区间看全量（不是清成 0） */
function onReset() {
  dateRange.value = null;
  load();
}

onMounted(load);

/**
 * 7 个字段。`s` 为 `null`（还没拉到 / 拉失败）时显示 `—`，
 * **不要显示 `0`** —— 「0 单」和「没数据」是两件事，财务看到 0 会当真。
 */
const cards = computed(() => {
  const s = stats.value;
  return [
    {
      label: "VIP 收入",
      value: s ? fmtYuan(s.vipRevenueCents) : "—",
      hint: "已支付（PAID）且 paidAt 在区间内"
    },
    { label: "VIP 订单数", value: s?.vipOrderCount ?? "—", hint: "同上口径" },
    {
      label: "金币收入",
      value: s ? fmtYuan(s.coinRevenueCents) : "—",
      hint: "已支付（PAID）且 paidAt 在区间内"
    },
    { label: "金币订单数", value: s?.coinOrderCount ?? "—", hint: "同上口径" },
    {
      label: "金币消耗",
      value: s?.coinConsumed ?? "—",
      hint: "单位：金币（来自金币流水的解锁支出）"
    },
    {
      label: "解锁集数",
      value: s?.unlockCount ?? "—",
      hint: "单位：集（含 VIP 权益放行与金币解锁）"
    },
    {
      label: "ARPU",
      value: s ? fmtYuan(s.arpu) : "—",
      hint: "区间总收入 ÷ 区间去重付费用户数"
    }
  ];
});
</script>

<template>
  <div v-loading="loading" class="p-4">
    <template v-if="canRead">
      <el-form :inline="true" @submit.prevent>
        <el-form-item label="统计区间">
          <el-date-picker
            v-model="dateRange"
            type="daterange"
            value-format="YYYY-MM-DD"
            range-separator="至"
            start-placeholder="开始日期"
            end-placeholder="结束日期"
            class="w-[260px]"
          />
        </el-form-item>
        <el-form-item>
          <el-button type="primary" :loading="loading" @click="load">
            查询
          </el-button>
          <el-button @click="onReset">重置（全量）</el-button>
        </el-form-item>
      </el-form>

      <el-alert type="info" :closable="false" class="mb-3">
        金额已由<b>分</b>换算为<b>元</b>展示（服务端只给整数分）。
        收入按<b>支付时间</b>统计，不是下单时间。
      </el-alert>

      <el-row :gutter="12">
        <el-col
          v-for="c in cards"
          :key="c.label"
          :xs="24"
          :sm="12"
          :md="6"
          class="mb-3"
        >
          <el-card shadow="never" class="h-full">
            <div class="text-sm text-gray-500">{{ c.label }}</div>
            <div class="mt-1 text-2xl font-medium">{{ c.value }}</div>
            <div class="mt-1 text-xs text-gray-400">{{ c.hint }}</div>
          </el-card>
        </el-col>
      </el-row>
    </template>

    <el-alert
      v-else
      type="warning"
      :closable="false"
      title="无权限查看收入概览"
      description="收入概览是资金聚合，需要 stats:revenue 权限（仅超级管理员）。若你确实需要，请联系超级管理员。"
    />
  </div>
</template>
