<script setup lang="ts">
import { computed, ref, watch } from "vue";

import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import { fmtTime, fmtYuan } from "@/utils/format";
import { usePagedList } from "@/hooks/usePagedList";
import {
  getUserDetail,
  listUserLedger,
  listUserOrders,
  listUserUnlocks,
  type AdminUserDetailVo,
  type AdminUserLedgerVo,
  type AdminUserOrderVo,
  type AdminUserUnlockVo
} from "@/api/admin-user";
import {
  dictOf,
  LEDGER_TYPE,
  ORDER_STATUS,
  ORDER_TYPE,
  UNLOCK_TYPE
} from "../_shared/dict";

/**
 * 用户详情抽屉（`GET /users/:id` + 三个只读子列表）。
 *
 * ## ⚠️ 为什么是抽屉而不是隐藏路由
 *
 * 详情离开 `:id` 没有意义，做成子路由就必须付 `keepAlive: false` +
 * `activePath` 那套代价（见 `router/async-routes.ts` 的注释）。抽屉不消耗路由，
 * 关掉即回到原筛选与页码 —— 客诉场景下运营要连着看几个人。
 *
 * ## ⚠️⚠️ 抽屉里的三个列表**绝不能开 `syncQueryToUrl`**
 *
 * 外层列表页开了它（把 `page` / `pageSize` 写进 URL）。抽屉里的列表若也开，
 * **翻抽屉里「订单」的第 2 页会把 URL 上的外层页码改成 2** —— 关掉抽屉后，
 * 外层列表就跳到了第 2 页。三个子列表都用默认（关），并且这里没有
 * `usePagedList` 的 URL 同步。
 *
 * ## ⚠️ 三个列表**懒加载**：切到那个 tab 才发第一次请求
 *
 * 一个用户可能一条订单都没有，而运营多数时候只看概览。四个请求全发会
 * 让打开抽屉变慢，且对空数据毫无收益。
 *
 * ## ⚠️ 空态文案要分清楚「没有」和「正常为空」
 *
 * 解锁记录**天然可能为空** —— VIP 观看不写 `episode_unlock`。所以文案是
 * 「该用户暂无金币解锁记录」，**不是**「该用户没有观看记录」。
 */

const props = defineProps<{
  /** `v-model:visible` */
  visible: boolean;
  userId: number | null;
}>();

const emit = defineEmits<{ "update:visible": [boolean] }>();

const drawerVisible = computed({
  get: () => props.visible,
  set: (v: boolean) => emit("update:visible", v)
});

/** 当前 tab：`overview` / `orders` / `unlocks` / `ledger` */
const activeTab = ref("overview");

// ────────────────────────── 概览 ──────────────────────────

const detailLoading = ref(false);
const detail = ref<AdminUserDetailVo | null>(null);

async function fetchDetail() {
  const id = props.userId;
  if (id == null) return;
  detailLoading.value = true;
  // ⚠️ 每次打开都清空上一个用户的数据：否则网络慢时先看到的是**上一个人**的
  //    余额与订单数，而标题已经换成了新用户 —— 极容易误判（尤其封禁操作前）。
  detail.value = null;
  try {
    const res = await getUserDetail(id);
    if (res?.success && res.data) {
      detail.value = res.data;
    } else {
      message(res?.message || "加载用户详情失败", { type: "error" });
      // `21202` 用户不存在（可能已被他人改动）→ 关掉抽屉让外层刷新
      if (res?.code === 21202) drawerVisible.value = false;
    }
  } catch (error: unknown) {
    // ⚠️ 框架级失败（400/429/5xx）不进上面的分支，必须单独接住
    message(httpErrorMessage(error), { type: "error" });
  } finally {
    detailLoading.value = false;
  }
}

// ────────────────────────── 三个只读子列表 ──────────────────────────
//
// ⚠️ 三个都用 `immediate: false` + 默认（不写 URL）。`userId` 只在 props 里，
//    所以 fetcher 用闭包读它 —— 切换用户时整体重建（见下面 watch 里的重载）。

const userOrders = usePagedList<
  AdminUserOrderVo,
  { page: number; pageSize: number }
>({
  fetcher: q => listUserOrders(props.userId as number, q),
  initialQuery: { page: 1, pageSize: 10 },
  fallbackMessage: "加载订单失败",
  immediate: false
});

const userUnlocks = usePagedList<
  AdminUserUnlockVo,
  { page: number; pageSize: number }
>({
  fetcher: q => listUserUnlocks(props.userId as number, q),
  initialQuery: { page: 1, pageSize: 10 },
  fallbackMessage: "加载解锁记录失败",
  immediate: false
});

const userLedger = usePagedList<
  AdminUserLedgerVo,
  { page: number; pageSize: number }
>({
  fetcher: q => listUserLedger(props.userId as number, q),
  initialQuery: { page: 1, pageSize: 10 },
  fallbackMessage: "加载金币流水失败",
  immediate: false
});

/** 已加载过的 tab —— 切回去不重复请求（数据在同一用户内是稳定的） */
const loadedTabs = ref<Set<string>>(new Set());

function loadTab(tab: string) {
  if (loadedTabs.value.has(tab)) return;
  loadedTabs.value.add(tab);
  if (tab === "orders") userOrders.onSearch();
  else if (tab === "unlocks") userUnlocks.onSearch();
  else if (tab === "ledger") userLedger.onSearch();
}

watch(activeTab, tab => {
  if (tab !== "overview") loadTab(tab);
});

// 打开 / 换用户：重置 tab 与已加载标记，拉概览
watch(
  () => [props.visible, props.userId] as const,
  ([visible]) => {
    if (!visible) return;
    activeTab.value = "overview";
    loadedTabs.value = new Set();
    fetchDetail();
  },
  { immediate: true }
);

/** 金币流水行的金额展示：正数带 `+`，让「入账 / 出账」一眼可分 */
function fmtCoinChange(change: number): string {
  return change > 0 ? `+${change}` : String(change);
}
</script>

<template>
  <el-drawer
    v-model="drawerVisible"
    :title="detail ? `用户详情 · ${detail.nickname}` : '用户详情'"
    size="62%"
    destroy-on-close
  >
    <div v-loading="detailLoading" class="min-h-[200px]">
      <template v-if="detail">
        <!-- ────────────────────────── 概览 ────────────────────────── -->
        <el-descriptions :column="3" border size="small" class="mb-3">
          <el-descriptions-item label="ID">{{
            detail.id
          }}</el-descriptions-item>
          <el-descriptions-item label="用户名">
            {{ detail.username }}
          </el-descriptions-item>
          <el-descriptions-item label="昵称">
            {{ detail.nickname }}
          </el-descriptions-item>

          <el-descriptions-item label="账号状态">
            <el-tag
              :type="detail.status === 'ACTIVE' ? 'success' : 'danger'"
              size="small"
            >
              {{ detail.status === "ACTIVE" ? "正常" : "已封禁" }}
            </el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="会员">
            <!--
              ⚠️ 只信服务端的 `isVip`。用 `vipExpireAt` 自己推会把
                 「开通过但已过期」的用户显示成会员（b05 §5.6）。
            -->
            <el-tag v-if="detail.isVip" type="warning" size="small"
              >会员</el-tag
            >
            <span v-else class="text-gray-400">非会员</span>
          </el-descriptions-item>
          <el-descriptions-item label="会员到期">
            {{ detail.vipExpireAt ? fmtTime(detail.vipExpireAt) : "从未开通" }}
          </el-descriptions-item>

          <el-descriptions-item label="金币余额">
            <span class="font-medium">{{ detail.coinBalance }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="累计充值">
            {{ detail.totalRecharged }}
          </el-descriptions-item>
          <el-descriptions-item label="累计消耗">
            {{ detail.totalConsumed }}
          </el-descriptions-item>

          <el-descriptions-item label="注册时间">
            {{ fmtTime(detail.createdAt) }}
          </el-descriptions-item>
          <el-descriptions-item label="最后登录">
            {{ fmtTime(detail.lastLoginAt) }}
          </el-descriptions-item>
          <el-descriptions-item label="邀请码">
            <span v-if="detail.inviteCode">{{ detail.inviteCode }}</span>
            <span v-else class="text-gray-400">—</span>
            <span v-if="detail.invitedBy" class="ml-2 text-xs text-gray-400">
              （邀请人 #{{ detail.invitedBy }}）
            </span>
          </el-descriptions-item>
        </el-descriptions>

        <!--
          ⚠️ 这四个是**聚合计数**，点进去是下面三个 tab（解锁/历史/收藏没有独立 tab
              —— 它们不是客诉处置的必需项，MVP 只给数）。
          ⚠️ `balance ≠ totalRecharged - totalConsumed`（补偿/退款会打破），
             所以这里**不做**对账等式的展示。
        -->
        <el-row :gutter="12" class="mb-4">
          <el-col :span="6">
            <el-statistic title="订单数" :value="detail.orderCount" />
          </el-col>
          <el-col :span="6">
            <el-statistic title="解锁记录" :value="detail.unlockCount" />
          </el-col>
          <el-col :span="6">
            <el-statistic title="收藏" :value="detail.favoriteCount" />
          </el-col>
          <el-col :span="6">
            <el-statistic title="观看历史" :value="detail.historyCount" />
          </el-col>
        </el-row>

        <el-alert type="info" :closable="false" class="mb-3">
          <template #title>
            本页为<b>只读</b>。封禁 / 解封请回到列表用操作列；
            <b>补偿（金币 / 会员）尚未开放</b>，属于阶段 2。
          </template>
        </el-alert>

        <!-- ────────────────────────── 三个只读分区 ────────────────────────── -->
        <el-tabs v-model="activeTab">
          <el-tab-pane label="订单" name="orders">
            <el-table
              v-loading="userOrders.loading.value"
              :data="userOrders.list.value"
              border
              size="small"
              row-key="orderNo"
            >
              <el-table-column
                label="订单号"
                min-width="200"
                show-overflow-tooltip
              >
                <template #default="{ row }">{{ row.orderNo }}</template>
              </el-table-column>
              <el-table-column label="类型" width="90">
                <template #default="{ row }">
                  <el-tag
                    :type="dictOf(ORDER_TYPE, row.orderType).type"
                    size="small"
                  >
                    {{ dictOf(ORDER_TYPE, row.orderType).label }}
                  </el-tag>
                </template>
              </el-table-column>
              <el-table-column
                label="套餐"
                min-width="120"
                show-overflow-tooltip
              >
                <template #default="{ row }">{{ row.planName }}</template>
              </el-table-column>
              <el-table-column label="金额" width="100">
                <template #default="{ row }">{{
                  fmtYuan(row.amountCents)
                }}</template>
              </el-table-column>
              <el-table-column label="状态" width="90">
                <template #default="{ row }">
                  <el-tag
                    :type="dictOf(ORDER_STATUS, row.status).type"
                    size="small"
                  >
                    {{ dictOf(ORDER_STATUS, row.status).label }}
                  </el-tag>
                </template>
              </el-table-column>
              <!--
                ⚠️ **类型专属字段**：`days`/`coinAmount` 对另一种订单是 `null`。
                    必须按 `orderType` 分支，否则金币单那行会显示「null 天」。
              -->
              <el-table-column label="内容" width="120">
                <template #default="{ row }">
                  <span v-if="row.orderType === 'VIP'">
                    {{ row.days }} 天
                  </span>
                  <span v-else>{{ row.coinAmount }} 金币</span>
                </template>
              </el-table-column>
              <el-table-column label="下单时间" width="160">
                <template #default="{ row }">{{
                  fmtTime(row.createdAt)
                }}</template>
              </el-table-column>
              <el-table-column label="支付时间" width="160">
                <template #default="{ row }">{{
                  fmtTime(row.paidAt)
                }}</template>
              </el-table-column>
              <template #empty>
                <span class="text-gray-400">该用户暂无订单</span>
              </template>
            </el-table>
            <el-pagination
              v-model:current-page="userOrders.query.page"
              v-model:page-size="userOrders.query.pageSize"
              class="mt-2 justify-end"
              small
              :total="userOrders.total.value"
              :page-sizes="[10, 20, 50]"
              layout="total, sizes, prev, pager, next"
              @current-change="userOrders.fetchList"
              @size-change="userOrders.onSearch"
            />
          </el-tab-pane>

          <el-tab-pane label="解锁记录" name="unlocks">
            <el-table
              v-loading="userUnlocks.loading.value"
              :data="userUnlocks.list.value"
              border
              size="small"
              row-key="id"
            >
              <el-table-column label="剧" min-width="180" show-overflow-tooltip>
                <template #default="{ row }">
                  {{ row.dramaTitle }}
                  <span class="text-xs text-gray-400">#{{ row.dramaId }}</span>
                </template>
              </el-table-column>
              <el-table-column label="集" width="80">
                <template #default="{ row }">第 {{ row.epNo }} 集</template>
              </el-table-column>
              <el-table-column label="方式" width="110">
                <template #default="{ row }">
                  <el-tag
                    :type="dictOf(UNLOCK_TYPE, row.unlockType).type"
                    size="small"
                  >
                    {{ dictOf(UNLOCK_TYPE, row.unlockType).label }}
                  </el-tag>
                </template>
              </el-table-column>
              <el-table-column label="花费金币" width="100">
                <template #default="{ row }">{{ row.coinCost }}</template>
              </el-table-column>
              <el-table-column label="解锁时间" width="160">
                <template #default="{ row }">{{
                  fmtTime(row.createdAt)
                }}</template>
              </el-table-column>
              <template #empty>
                <!--
                  ⚠️ 文案是「金币解锁记录」不是「观看记录」：
                     VIP 观看**不写** episode_unlock，会员用户这里为空是正常的。
                -->
                <span class="text-gray-400">
                  该用户暂无金币解锁记录（会员观看不记录在此表）
                </span>
              </template>
            </el-table>
            <el-pagination
              v-model:current-page="userUnlocks.query.page"
              v-model:page-size="userUnlocks.query.pageSize"
              class="mt-2 justify-end"
              small
              :total="userUnlocks.total.value"
              :page-sizes="[10, 20, 50]"
              layout="total, sizes, prev, pager, next"
              @current-change="userUnlocks.fetchList"
              @size-change="userUnlocks.onSearch"
            />
          </el-tab-pane>

          <el-tab-pane label="金币流水" name="ledger">
            <el-table
              v-loading="userLedger.loading.value"
              :data="userLedger.list.value"
              border
              size="small"
              row-key="id"
            >
              <el-table-column label="变动" width="100">
                <template #default="{ row }">
                  <span
                    :class="row.change > 0 ? 'text-green-600' : 'text-red-500'"
                  >
                    {{ fmtCoinChange(row.change) }}
                  </span>
                </template>
              </el-table-column>
              <el-table-column label="变动后余额" width="110">
                <template #default="{ row }">{{ row.balanceAfter }}</template>
              </el-table-column>
              <el-table-column label="类型" width="120">
                <template #default="{ row }">
                  <el-tag
                    :type="dictOf(LEDGER_TYPE, row.type).type"
                    size="small"
                  >
                    {{ dictOf(LEDGER_TYPE, row.type).label }}
                  </el-tag>
                </template>
              </el-table-column>
              <el-table-column label="来源" min-width="130">
                <template #default="{ row }">
                  <span v-if="row.refType">
                    {{ row.refType }} #{{ row.refId }}
                  </span>
                  <span v-else class="text-gray-400">—</span>
                </template>
              </el-table-column>
              <!--
                ⚠️ `remark` 是**补偿理由**，且用户在 App 的金币明细里看得到 ——
                    运营写什么用户就看到什么，这一列必须展示。
              -->
              <el-table-column
                label="备注"
                min-width="180"
                show-overflow-tooltip
              >
                <template #default="{ row }">
                  <span v-if="row.remark">{{ row.remark }}</span>
                  <span v-else class="text-gray-400">—</span>
                </template>
              </el-table-column>
              <el-table-column label="时间" width="160">
                <template #default="{ row }">{{
                  fmtTime(row.createdAt)
                }}</template>
              </el-table-column>
              <template #empty>
                <span class="text-gray-400">该用户暂无金币流水</span>
              </template>
            </el-table>
            <el-pagination
              v-model:current-page="userLedger.query.page"
              v-model:page-size="userLedger.query.pageSize"
              class="mt-2 justify-end"
              small
              :total="userLedger.total.value"
              :page-sizes="[10, 20, 50]"
              layout="total, sizes, prev, pager, next"
              @current-change="userLedger.fetchList"
              @size-change="userLedger.onSearch"
            />
          </el-tab-pane>
        </el-tabs>
      </template>

      <el-empty v-else-if="!detailLoading" description="未能加载该用户" />
    </div>
  </el-drawer>
</template>
