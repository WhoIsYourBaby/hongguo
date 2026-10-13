<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import { can } from "@/utils/capability";
import { fmtTime, fmtYuan } from "@/utils/format";
import { usePagedList } from "@/hooks/usePagedList";
import {
  getIncomeOverview,
  listDramaIncome,
  type DramaIncomeVo,
  type IncomeOverviewVo,
  type ListDramaIncomeQuery
} from "@/api/income";

/**
 * 创作者收入（`/income`）—— **只读**：概览 + 按剧明细。
 *
 * ## ⚠️ 这一页「同一份代码，两种数据范围」
 *
 * 服务端按**角色**决定看谁的账：`CREATOR` 只拿到**自己名下剧**、
 * 超管拿到**全站**（明细里多一列「创作者」）。
 * ⚠️ `ADMIN` 在 2026-10-13 被移出本模块（「ADMIN 不看资金聚合」，
 * `stats:revenue`）—— 他进来会拿到 `20102`，菜单与路由也已同步收紧。
 * 前端**不参与**范围判定，也**不传** `creatorId` —— 传了服务端也会剥掉，
 * 而依赖「前端不发越权参数」本身就是错的假设（`b09` 5.4）。
 * 所以本页只做一件与范围有关的事：**用 `can("incomeAll")` 决定要不要显示「创作者」列**。
 *
 * ⚠️ 权限串是**两个**（`stats:own` 给 CREATOR、`stats:revenue` 给超管），
 * 而 `hasPerms` 对数组是 **AND** 语义 —— 所以是两条能力项取或，
 * 不能写成一条 `perms: ["stats:own", "stats:revenue"]`（那样谁都不满足）。
 *
 * ## ⚠️ 概览与明细是**两次请求**，但共用同一个日期区间
 *
 * 概览不走 `usePagedList`（它没有分页，`b06` 的收入概览页也是这么处理的）；
 * 明细走 hook 拿分页状态机。点「查询」时**两个都要重拉** ——
 * 只刷一个会出现「卡片是本月、表格是全量」这种自相矛盾的页面。
 *
 * ## ⚠️ 口径说明必须写在页面上，不能只写在文档里
 *
 * 这是**账面折算**数字（金币 × 平台单价），不是实收；且当前支付渠道是
 * `MOCK`（模拟支付）。不写清楚，创作者会把它当银行到账看。
 */

/** 全站视角（ADMIN / 超管）。CREATOR 为 false —— 明细里不显示「创作者」列 */
const canReadAll = can("incomeAll");
const canReadOwn = can("incomeOwn");
const canRead = canReadOwn || canReadAll;

// ────────────────────────── 概览（无分页） ──────────────────────────

const overviewLoading = ref(false);
const overview = ref<IncomeOverviewVo | null>(null);

/**
 * 日期区间。服务端只接受 `startDate` / `endDate` 两个独立参数（`yyyy-MM-dd`）。
 *
 * ⚠️ 传 `yyyy-MM-dd` 即可，**不要自己补 `23:59:59`** —— 服务端对落在 UTC 零点的
 * `endDate` 会补到当天 `23:59:59.999`（`b09` 5.6），前端补了反而错。
 */
const dateRange = ref<[string, string] | null>(null);

async function loadOverview() {
  if (!canRead) return;
  overviewLoading.value = true;
  try {
    const res = await getIncomeOverview({
      startDate: dateRange.value?.[0],
      endDate: dateRange.value?.[1]
    });
    if (res?.success && res.data) {
      overview.value = res.data;
      return;
    }
    // 业务失败：文案用服务端的
    message(res?.message ?? "加载收入概览失败", { type: "error" });
  } catch (e) {
    // ⚠️ 框架级失败（400/429/5xx）不进 `res.success` 分支，必须单独接住 ——
    //    只接一条会表现为「点了没反应」
    message(httpErrorMessage(e), { type: "error" });
  } finally {
    overviewLoading.value = false;
  }
}

// ────────────────────────── 按剧明细（分页） ──────────────────────────

const { loading, list, total, query, fetchList, onSearch, onReset } =
  usePagedList<DramaIncomeVo, ListDramaIncomeQuery>({
    fetcher: q => listDramaIncome(q),
    // `startDate` / `endDate` 必须在初始值里**声明**过：
    // `onReset()` 靠它把区间恢复成「未选」，hook 也只认声明过的键
    initialQuery: {
      page: 1,
      pageSize: 20,
      startDate: undefined,
      endDate: undefined
    },
    fallbackMessage: "加载按剧收入明细失败",
    // 与概览**一起**在 onMounted 里发起（见文件头：两次请求必须同区间）
    immediate: false
  });

/** 把日期选择器的值同步进列表的 query（明细的筛选维度就是它） */
function applyDateRange() {
  query.startDate = dateRange.value?.[0];
  query.endDate = dateRange.value?.[1];
}

/** 「查询」= 概览 + 明细一起重拉（从第 1 页） */
function onSearchAll() {
  applyDateRange();
  loadOverview();
  onSearch();
}

/** 「重置」= 清区间看全量（不是清成 0），同样两个都重拉 */
function onResetAll() {
  dateRange.value = null;
  applyDateRange();
  loadOverview();
  onReset();
}

onMounted(() => {
  if (!canRead) return;
  // 首次进入：区间未选 → 概览与明细都是全量口径
  loadOverview();
  fetchList();
});

/**
 * 5 张卡片。
 *
 * ⚠️ `null`（还没拉到 / 拉失败）显示 `—` 而**不是 `0`** ——
 * 「0 元」和「没数据」是两件事，创作者看到 0 会当真的。
 * ⚠️ 「累计」那张**不受区间影响**，标签必须写明，否则会被当成区间的另一种说法。
 */
const cards = computed(() => {
  const o = overview.value;
  return [
    {
      label: "区间收入",
      value: o ? fmtYuan(o.revenueCents) : "—",
      hint: "所选区间内的金币解锁折算"
    },
    {
      label: "累计收入",
      value: o ? fmtYuan(o.totalRevenueCents) : "—",
      hint: "不受区间影响的历史合计"
    },
    {
      label: "解锁笔数",
      value: o?.unlockCount ?? "—",
      hint: "单位：笔（同一人解锁两集算两笔）"
    },
    {
      label: "解锁人数",
      value: o?.payerCount ?? "—",
      hint: "单位：人（同一人解锁多集只算一个）"
    },
    {
      label: "有收入剧数",
      value: o?.dramaCount ?? "—",
      hint: "区间内产生过收入的剧"
    }
  ];
});

/** 金币单价会随运营配置变化，**回显服务端的值**，不要在页面上写死 10 */
const coinPerYuan = computed(() => overview.value?.coinPerYuan ?? null);

function shelfTagType(status: DramaIncomeVo["shelfStatus"]) {
  return status === "ONLINE" ? "success" : "info";
}

function shelfText(status: DramaIncomeVo["shelfStatus"]) {
  return status === "ONLINE" ? "已上架" : "已下架";
}
</script>

<template>
  <div class="p-4">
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
          <el-button type="primary" :loading="loading" @click="onSearchAll">
            查询
          </el-button>
          <el-button @click="onResetAll">重置（全量）</el-button>
        </el-form-item>
      </el-form>

      <el-alert type="info" :closable="false" class="mb-3">
        <template #title>
          <span v-if="canReadAll"
            >全站口径（你是管理员，看到所有创作者的收入）</span
          >
          <span v-else>个人口径（只统计你自己名下剧的收入）</span>
        </template>
        <div class="text-xs leading-5">
          收入 = 该剧「金币解锁」消耗的金币 × 平台金币单价折算<template
            v-if="coinPerYuan !== null"
          >
            （当前 1 元 = {{ coinPerYuan }} 金币）</template
          >，金额已由<b>分</b>换算为<b>元</b>。
          <br />
          这是<b>账面口径</b>：充值赠送的金币不回溯扣减；当前支付渠道为
          <b>MOCK（模拟支付）</b>，数字用于跑通口径、不能直接当对账依据。
          <br />
          剧<b>下架后历史收入仍然计入</b> ——
          解锁是永久有效的，收入不随上下架回退。
        </div>
      </el-alert>

      <el-row v-loading="overviewLoading" :gutter="12">
        <el-col
          v-for="c in cards"
          :key="c.label"
          :xs="24"
          :sm="12"
          :md="8"
          :lg="4"
          class="mb-3"
        >
          <el-card shadow="never" class="h-full">
            <div class="text-sm text-gray-500">{{ c.label }}</div>
            <div class="mt-1 text-2xl font-medium">{{ c.value }}</div>
            <div class="mt-1 text-xs text-gray-400">{{ c.hint }}</div>
          </el-card>
        </el-col>
      </el-row>

      <el-card shadow="never" class="mt-2">
        <template #header>
          <div class="flex items-center justify-between">
            <span>按剧明细</span>
            <span class="text-xs text-gray-400">按收入降序（服务端排序）</span>
          </div>
        </template>

        <el-table
          v-loading="loading"
          :data="list"
          row-key="dramaId"
          empty-text="所选区间内没有解锁收入"
          max-height="520"
        >
          <el-table-column label="剧集" min-width="220">
            <template #default="{ row }">
              <div class="flex items-center gap-2">
                <el-image
                  :src="row.cover"
                  fit="cover"
                  class="h-[53px] w-[40px] shrink-0 rounded bg-gray-100"
                />
                <div class="min-w-0">
                  <div class="truncate">{{ row.title }}</div>
                  <div class="text-xs text-gray-400">ID：{{ row.dramaId }}</div>
                </div>
              </div>
            </template>
          </el-table-column>

          <el-table-column
            v-if="canReadAll"
            label="创作者"
            min-width="140"
            show-overflow-tooltip
          >
            <template #default="{ row }">
              {{ row.creatorNickname }}
            </template>
          </el-table-column>

          <el-table-column label="上架状态" width="110">
            <template #default="{ row }">
              <el-tooltip
                content="收入与上架状态无关：已下架的剧，历史收入仍然计入"
                placement="top"
              >
                <el-tag :type="shelfTagType(row.shelfStatus)" size="small">
                  {{ shelfText(row.shelfStatus) }}
                </el-tag>
              </el-tooltip>
            </template>
          </el-table-column>

          <el-table-column label="解锁笔数" width="100" align="right">
            <template #default="{ row }">{{ row.unlockCount }}</template>
          </el-table-column>

          <el-table-column label="金币消耗" width="120" align="right">
            <template #default="{ row }">{{ row.coinCost }} 金币</template>
          </el-table-column>

          <el-table-column label="收入" width="120" align="right">
            <template #default="{ row }">
              <span class="font-medium">{{ fmtYuan(row.revenueCents) }}</span>
            </template>
          </el-table-column>

          <el-table-column label="最近解锁" width="180">
            <template #default="{ row }">{{
              fmtTime(row.lastUnlockAt)
            }}</template>
          </el-table-column>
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
      </el-card>
    </template>

    <el-alert
      v-else
      type="warning"
      :closable="false"
      title="无权限查看收入"
      description="收入页需要 stats:own（创作者本人）或 stats:revenue（超级管理员）权限。若你确实需要，请联系超级管理员。"
    />
  </div>
</template>
