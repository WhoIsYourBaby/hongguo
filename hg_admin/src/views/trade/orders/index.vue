<script setup lang="ts">
import { computed, watch } from "vue";
import { useRouter } from "vue-router";
import { fmtTime } from "@/utils/format";
import { usePagedList } from "@/hooks/usePagedList";
import { can } from "@/utils/capability";
import {
  listCoinOrders,
  listVipOrders,
  type CoinOrderVo,
  type ListOrdersQuery,
  type OrderKind,
  type VipOrderVo
} from "@/api/trade";
import { dictOf, toOptions } from "@/views/content/_shared/dict";
import { ORDER_STATUS, PAY_CHANNEL } from "../_shared/dict";
import { fmtYuan } from "../_shared/format";

/**
 * 订单查询（`/trade/orders`）—— **VIP / 金币两个口径**。
 *
 * ## ⚠️ 本页是**只读**的，不要加任何写入口
 *
 * 订单是只读凭证（`b06-trade` §一）：**不退款、不取消、不补单、不改状态**。
 * 产品口径是「后台暂不支持退款」，所以这里连「退款」按钮都不该出现 ——
 * 不是省事，是服务端根本没有对应路由（`admin-trade-order.controller.ts`
 * 里一条 POST/PUT/DELETE 都没有）。行点击只进详情。
 *
 * ## ⚠️ 两个口径共用一个 `usePagedList`（同 `audit/queue`）
 *
 * 分流键是 `query.kind`，**不是**外部的另一个 ref：它同时是 tab 的值和
 * 请求参数。另建一个 `kind = ref()` 会让「选中的 tab」与「发出去的口径」
 * 变成两个东西 —— `audit/queue` 踩过：表头换了、数据还是另一口径的。
 *
 * 也不用两个 `usePagedList` 实例：本页开了 `syncQueryToUrl`，两个实例会同时
 * 往 URL 里写 `page`/`pageSize`，互相覆盖。
 */

const router = useRouter();

/**
 * 区块权限：`CAP.tradeOrders`（服务端权限串 `order:read`）。
 *
 * 路由 `meta.roles` 已经拦了一道，这里是**区块级**的第二道：没有权限时
 * 不发请求、也不渲染一个空表格，而是给出可读提示。
 * ⚠️ 前端权限不是安全边界，服务端才是（`b06` 三条查询都是 ADMIN+）。
 */
const canRead = can("tradeOrders");

/** 订单查询。`kind` 是唯一的分流键，同时驱动 tab */
interface OrdersQuery extends ListOrdersQuery {
  kind: OrderKind;
}

const { loading, list, total, query, fetchList, onSearch, onReset } =
  usePagedList<VipOrderVo | CoinOrderVo, OrdersQuery>({
    /**
     * ⚠️ 分流读 **`q.kind`**（请求参数本身）。两个 api 函数打的是两条
     * 不同的服务端路由（`/vip-orders` vs `/coin-orders`），所以这里
     * 选函数**确实**构成分流 —— 前提是选函数用的值与发出去的值是同一个。
     */
    fetcher: q => (q.kind === "vip" ? listVipOrders(q) : listCoinOrders(q)),
    /**
     * ⚠️ 所有筛选键都要在 `initialQuery` 里出现 —— `onReset()` 按它还原，
     * 而 `syncQueryToUrl` 也只认这里声明过的键（URL 上随便挂个 `?foo=1`
     * 不会被塞进请求）。
     */
    initialQuery: {
      page: 1,
      pageSize: 20,
      kind: "vip",
      status: undefined,
      payChannel: undefined,
      orderNo: undefined,
      userKeyword: undefined,
      startDate: "",
      endDate: ""
    },
    fallbackMessage: "加载订单失败",
    syncQueryToUrl: true,
    numberKeys: ["page", "pageSize"],
    // 没权限就不发请求（服务端会 20102，弹一个运营看不懂的错）
    immediate: canRead
  });

/** 切口径：**回第 1 页再拉** —— 否则第 2 个 tab 会从一个它没有的页码开始 */
watch(
  () => query.kind,
  () => {
    query.page = 1;
    fetchList();
  }
);

const isVip = computed(() => query.kind === "vip");

/**
 * 日期区间 ↔ `startDate` / `endDate`。
 *
 * ⚠️ 契约要的是**两个独立参数**（`yyyy-MM-dd`），而 `el-date-picker` 的
 * daterange 是成对的 `[start, end]` —— 用双向 computed 把两者对起来，
 * **不另建 ref**：另建一份就会有两个事实来源，`onReset()` 把 query 清空后
 * 那个 ref 还留着旧区间。
 *
 * ⚠️ 清空（`clearable`）时两个键**必须一起清**：只清一半会让请求按半开区间筛，
 * 而界面看起来「根本没筛日期」。
 *
 * ⚠️ 传出去的是 `yyyy-MM-dd`，**不要自己补 `23:59:59`** —— 服务端对
 * 「落在 UTC 零点的 endDate」会自动补到当天 `23:59:59.999`（`b06` §5.3），
 * 前端补时分秒反而会把边界判错。
 */
const dateRange = computed({
  get: (): [string, string] | null =>
    query.startDate && query.endDate ? [query.startDate, query.endDate] : null,
  set: (v: [string, string] | null) => {
    query.startDate = v?.[0] ?? "";
    query.endDate = v?.[1] ?? "";
  }
});

/**
 * URL 上只有**一半**区间（手改地址栏 / 旧书签）→ 整体丢弃。
 * 否则会出现「界面空着、请求却在按时间筛」这种查不出错的状态。
 * （正常流程不会产生半开区间：同步 URL 时两个键是一起写的。）
 */
if (Boolean(query.startDate) !== Boolean(query.endDate)) {
  query.startDate = "";
  query.endDate = "";
}

const STATUS_OPTIONS = toOptions(ORDER_STATUS);
const CHANNEL_OPTIONS = toOptions(PAY_CHANNEL);

function openDetail(row: VipOrderVo | CoinOrderVo) {
  router.push(`/trade/orders/${row.orderNo}`);
}
</script>

<template>
  <div class="p-4">
    <el-alert type="info" :closable="false" class="mb-3">
      订单是<b>只读凭证</b>：后台只做查询与对账，
      <b>暂不支持退款 / 取消 / 补单 / 改状态</b>。
    </el-alert>

    <template v-if="canRead">
      <el-tabs v-model="query.kind" class="mb-2">
        <el-tab-pane label="VIP 会员订单" name="vip" />
        <el-tab-pane label="金币充值订单" name="coin" />
      </el-tabs>

      <el-form :inline="true" @submit.prevent>
        <el-form-item label="状态">
          <el-select
            v-model="query.status"
            placeholder="全部"
            clearable
            class="w-[130px]"
          >
            <el-option
              v-for="o in STATUS_OPTIONS"
              :key="o.value"
              :label="o.label"
              :value="o.value"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="支付渠道">
          <!--
            ⚠️ MVP 只有「模拟支付」一个选项，但**筛选器要留着**：
                接真支付后靠它一键排除 mock 订单核对真实收入（b06 §5.3）
          -->
          <el-select
            v-model="query.payChannel"
            placeholder="全部"
            clearable
            class="w-[130px]"
          >
            <el-option
              v-for="o in CHANNEL_OPTIONS"
              :key="o.value"
              :label="o.label"
              :value="o.value"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="订单号">
          <!-- 精确匹配（服务端不是 contains），客诉时粘贴整串定位 -->
          <el-input
            v-model="query.orderNo"
            placeholder="精确匹配，粘贴整串"
            clearable
            class="w-[200px]"
            @keyup.enter="onSearch"
          />
        </el-form-item>
        <el-form-item label="用户">
          <el-input
            v-model="query.userKeyword"
            placeholder="用户名或昵称"
            clearable
            class="w-[160px]"
            @keyup.enter="onSearch"
          />
        </el-form-item>
        <el-form-item label="下单时间">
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
          <el-button type="primary" :loading="loading" @click="onSearch">
            查询
          </el-button>
          <el-button @click="onReset">重置</el-button>
        </el-form-item>
      </el-form>

      <el-table
        v-loading="loading"
        :data="list"
        border
        stripe
        row-key="orderNo"
        @row-click="openDetail"
      >
        <el-table-column
          prop="orderNo"
          label="订单号"
          min-width="190"
          show-overflow-tooltip
        />
        <el-table-column label="下单用户" min-width="150" show-overflow-tooltip>
          <template #default="{ row }">
            <span>{{ row.userNickname }}</span>
            <span class="ml-1 text-xs text-gray-400">#{{ row.userId }}</span>
          </template>
        </el-table-column>
        <el-table-column
          prop="planName"
          label="套餐"
          min-width="130"
          show-overflow-tooltip
        />

        <!-- ── 金额：**下单时的快照**（改套餐不影响历史订单）── -->
        <el-table-column label="金额" width="110" align="right">
          <template #default="{ row }">{{ fmtYuan(row.amountCents) }}</template>
        </el-table-column>

        <!-- ── 两个口径各自的专属列 ── -->
        <el-table-column v-if="isVip" label="天数" width="80" align="right">
          <template #default="{ row }">{{ row.days }} 天</template>
        </el-table-column>
        <el-table-column v-else label="到账金币" width="100" align="right">
          <template #default="{ row }">{{ row.coinAmount }}</template>
        </el-table-column>

        <el-table-column label="状态" width="90">
          <template #default="{ row }">
            <!-- ⚠️ 走 `dictOf` 而不是直接索引：服务端加了新状态、前端字典没跟上时
                 直接索引会抛异常整页白屏，dictOf 会显示原始值 -->
            <el-tag :type="dictOf(ORDER_STATUS, row.status).type" size="small">
              {{ dictOf(ORDER_STATUS, row.status).label }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="渠道" width="100">
          <template #default="{ row }">
            {{ dictOf(PAY_CHANNEL, row.payChannel).label }}
          </template>
        </el-table-column>
        <el-table-column label="支付时间" width="170">
          <template #default="{ row }">
            <span :class="row.paidAt ? '' : 'text-gray-400'">
              {{ row.paidAt ? fmtTime(row.paidAt) : "未支付" }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="下单时间" width="170">
          <template #default="{ row }">{{ fmtTime(row.createdAt) }}</template>
        </el-table-column>

        <el-table-column label="操作" width="90" fixed="right">
          <template #default="{ row }">
            <el-button link type="primary" @click.stop="openDetail(row)">
              详情
            </el-button>
          </template>
        </el-table-column>

        <template #empty>
          <span class="text-gray-400">
            没有符合条件的{{ isVip ? "VIP 会员" : "金币充值" }}订单
          </span>
        </template>
      </el-table>

      <el-pagination
        v-model:current-page="query.page"
        v-model:page-size="query.pageSize"
        class="mt-4 justify-end"
        :total="total"
        :page-sizes="[10, 20, 50, 100]"
        layout="total, sizes, prev, pager, next"
        @current-change="fetchList"
        @size-change="onSearch"
      />
    </template>

    <el-alert
      v-else
      type="warning"
      :closable="false"
      title="无权限查看订单"
      description="订单查询需要 order:read 权限。若你确实需要，请联系超级管理员。"
    />
  </div>
</template>
