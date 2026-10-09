<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import { fmtTime } from "@/utils/format";
import { can } from "@/utils/capability";
import { dictOf } from "@/views/content/_shared/dict";
import { getOrderDetail, type TradeOrderDetailVo } from "@/api/trade";
import { ORDER_STATUS, ORDER_TYPE, PAY_CHANNEL } from "../_shared/dict";
import { fmtYuan } from "../_shared/format";

/**
 * 订单详情（`/trade/orders/:orderNo`）—— **纯只读**。
 *
 * ## ⚠️ 核心语义：这里是**下单时的快照**
 *
 * `amountCents` / `days` / `coinAmount` 都是下单那一刻写进订单行的
 * （`b06-trade` §5.2）。所以：
 *
 * - **改套餐价格后，老订单显示的仍是当时的价** —— 这是对账正确的表现，
 *   不是「数据没刷新」。页面要把这层意思说给运营，否则会被当成 bug 报上来。
 * - 详情里显示 `planName` / `planId` 是**追溯锚点**（§5.1：套餐只能停用、
 *   不能删，就是为了让历史订单答得出「当时买的是什么」）。
 *
 * ## ⚠️ 这条路由不区分订单类型
 *
 * 服务端按订单号前缀（`V` / `C`）决定查哪张表，然后回 `orderType` 判别字段，
 * 且**不适用的字段显式给 `null`**。所以 VIP 的「天数 / 生效区间」与金币的
 * 「到账金币」是互斥的两组，这里按 `orderType` 分支渲染。
 *
 * ## ⚠️ 两类失败要分开（同 `audit/dramas/detail.vue`）
 *
 * - **业务失败**（`21303` 订单不存在）→ 服务端说清了原因，退回列表
 * - **网络 / 框架级失败** → 只提示，**留在原页**（断个网不该把人踢走）
 */

const route = useRoute();
const router = useRouter();

/** 订单号是字符串（`V20260928153012A1B2`），**不要** `Number()` */
const orderNo = String(route.params.orderNo ?? "");

const canRead = can("tradeOrders");
const loading = ref(false);
const detail = ref<TradeOrderDetailVo | null>(null);

async function load() {
  if (!canRead) return;
  loading.value = true;
  try {
    const res = await getOrderDetail(orderNo);
    if (res?.success && res.data) {
      detail.value = res.data;
      return;
    }
    // 业务失败（HTTP 200 + code 21303）：文案用服务端的，然后回列表
    message(res?.message ?? "订单不存在", { type: "error" });
    router.replace("/trade/orders");
  } catch (e) {
    // 框架级失败（网络断开 / 404 / 500）—— 只提示，不跳走
    message(httpErrorMessage(e), { type: "error" });
  } finally {
    loading.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div v-loading="loading" class="p-4">
    <el-page-header class="mb-3" @back="router.push('/trade/orders')">
      <template #content>
        <span class="font-medium">{{ detail?.orderNo ?? "订单详情" }}</span>
        <el-tag
          v-if="detail"
          :type="dictOf(ORDER_TYPE, detail.orderType).type"
          size="small"
          class="ml-2"
        >
          {{ dictOf(ORDER_TYPE, detail.orderType).label }}
        </el-tag>
        <el-tag
          v-if="detail"
          :type="dictOf(ORDER_STATUS, detail.status).type"
          size="small"
          class="ml-2"
        >
          {{ dictOf(ORDER_STATUS, detail.status).label }}
        </el-tag>
      </template>
    </el-page-header>

    <template v-if="canRead">
      <template v-if="detail">
        <el-alert type="info" :closable="false" class="mb-3">
          金额与天数 / 金币数是<b>下单时的快照</b>：套餐后来改价、改档位
          <b>都不会改变这张订单</b>。这是对账口径（b06 §5.2），不是数据没刷新。
        </el-alert>

        <el-descriptions :column="3" border>
          <el-descriptions-item label="订单号">
            {{ detail.orderNo }}
          </el-descriptions-item>
          <el-descriptions-item label="订单类型">
            {{ dictOf(ORDER_TYPE, detail.orderType).label }}
          </el-descriptions-item>
          <el-descriptions-item label="状态">
            <el-tag
              :type="dictOf(ORDER_STATUS, detail.status).type"
              size="small"
            >
              {{ dictOf(ORDER_STATUS, detail.status).label }}
            </el-tag>
          </el-descriptions-item>

          <el-descriptions-item label="下单用户">
            {{ detail.userNickname }}
            <span class="ml-1 text-xs text-gray-400">#{{ detail.userId }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="套餐 / 档位">
            {{ detail.planName }}
            <span class="ml-1 text-xs text-gray-400">#{{ detail.planId }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="支付渠道">
            {{ dictOf(PAY_CHANNEL, detail.payChannel).label }}
          </el-descriptions-item>

          <!-- ⚠️ 金额快照。**唯一**的金额来源，不要拿套餐当前价来「校正」它 -->
          <el-descriptions-item label="支付金额（快照）">
            <span class="font-medium">{{ fmtYuan(detail.amountCents) }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="下单时间">
            {{ fmtTime(detail.createdAt) }}
          </el-descriptions-item>
          <el-descriptions-item label="支付时间">
            <span :class="detail.paidAt ? '' : 'text-gray-400'">
              {{ detail.paidAt ? fmtTime(detail.paidAt) : "未支付" }}
            </span>
          </el-descriptions-item>

          <!-- ── VIP 专属：天数 / 生效区间。金币订单这三个字段是 null ── -->
          <template v-if="detail.orderType === 'VIP'">
            <el-descriptions-item label="会员天数（快照）">
              {{ detail.days != null ? `${detail.days} 天` : "—" }}
            </el-descriptions-item>
            <el-descriptions-item label="权益生效">
              <span :class="detail.startAt ? '' : 'text-gray-400'">
                {{ detail.startAt ? fmtTime(detail.startAt) : "—" }}
              </span>
            </el-descriptions-item>
            <el-descriptions-item label="权益到期">
              <span :class="detail.endAt ? '' : 'text-gray-400'">
                {{ detail.endAt ? fmtTime(detail.endAt) : "—" }}
              </span>
            </el-descriptions-item>
          </template>

          <!-- ── 金币专属 ── -->
          <template v-else>
            <el-descriptions-item label="到账金币（快照）">
              {{ detail.coinAmount != null ? detail.coinAmount : "—" }}
            </el-descriptions-item>
          </template>
        </el-descriptions>
      </template>

      <el-empty v-else-if="!loading" description="没有取到订单数据" />
    </template>

    <el-alert
      v-else
      type="warning"
      :closable="false"
      title="无权限查看订单详情"
      description="订单查询需要 order:read 权限。若你确实需要，请联系超级管理员。"
    />
  </div>
</template>
