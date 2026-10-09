<script setup lang="ts">
import { computed, watch } from "vue";
import { fmtTime } from "@/utils/format";
import { usePagedList } from "@/hooks/usePagedList";
import { can } from "@/utils/capability";
import {
  listCoinPlans,
  listVipPlans,
  type CoinPlanVo,
  type ListPlansQuery,
  type PlanKind,
  type VipPlanVo
} from "@/api/trade";
import { ENABLED_STATUS, toOptions } from "@/views/content/_shared/dict";
import StatusTag from "@/views/content/_shared/StatusTag.vue";
import { fmtYuan } from "../_shared/format";

/**
 * 套餐与档位（`/trade/plans`）—— **只读**。
 *
 * ## ⚠️ 一个写入口都没有，这是产品口径
 *
 * 服务端确实有 5 条写接口（新增 / 编辑 / 启停），但**仅超管**，本批不做管理页。
 * 所以这里**不出现**「新增 / 编辑 / 启用 / 停用」任何按钮 ——
 * 不是漏了，是这一批的范围。要加之前先补按钮级能力（`CAP.tradePlanWrite`）。
 *
 * ## ⚠️ 为什么必须有这一页：套餐只能停用、不能删除（`b06` §5.1）
 *
 * `vip_order.planId` 是外键，删套餐会让历史订单答不出「当时买的是什么」。
 * 于是**停用过的套餐必须仍然可见**（服务端不带 `status` 时返回全部，含
 * `DISABLED`）—— 运营要靠这一页确认「哪个套餐已经停用、不要再报了」。
 * 「只返回启用项」是 C 端口径，不是这里。
 *
 * ## ⚠️ 两个口径共用一个 `usePagedList`（同 `orders/index.vue`）
 *
 * 分流键是 `query.kind`，它同时是 tab 的值和请求参数 —— tab 与请求
 * 必须是同一个值（`audit/queue` 踩过「表头换了、数据没换」那个坑）。
 * 也不用两个实例：本页开了 `syncQueryToUrl`，两个实例会互相覆盖
 * `page`/`pageSize`。
 */

/**
 * 区块权限：`CAP.tradePlans`。
 *
 * ⚠️ 这一条是 `roles` **逃生口**（`SUPER_ADMIN` + `ADMIN`）：服务端两条
 * 套餐列表是逐方法的 `@RequireRole`，而 `permissions.ts` 里**没有「读套餐」的
 * 权限串**（`plan:write` 是写、且仅超管）。**不要借用 `plan:write`** ——
 * 那会让 ADMIN 连写入口一起看见，而服务端会拒（`20102`）。
 */
const canRead = can("tradePlans");

/** 套餐查询。`kind` 是分流键，同时驱动 tab */
interface PlansQuery extends ListPlansQuery {
  kind: PlanKind;
}

const { loading, list, total, query, fetchList, onSearch, onReset } =
  usePagedList<VipPlanVo | CoinPlanVo, PlansQuery>({
    fetcher: q => (q.kind === "vip" ? listVipPlans(q) : listCoinPlans(q)),
    initialQuery: {
      page: 1,
      pageSize: 20,
      kind: "vip",
      // 默认**不筛**状态 = 服务端返回全部（含 DISABLED），这是运营最需要看的口径
      status: undefined
    },
    fallbackMessage: "加载套餐失败",
    syncQueryToUrl: true,
    numberKeys: ["page", "pageSize"],
    immediate: canRead
  });

/** 切口径：回第 1 页再拉（第 2 个 tab 不该从第 1 个 tab 的页码开始） */
watch(
  () => query.kind,
  () => {
    query.page = 1;
    fetchList();
  }
);

const isVip = computed(() => query.kind === "vip");

const STATUS_OPTIONS = toOptions(ENABLED_STATUS);
</script>

<template>
  <div class="p-4">
    <el-alert type="info" :closable="false" class="mb-3">
      套餐<b>只能停用、不能删除</b> —— 历史订单要能追溯「用户当时买的是什么」。
      本页为<b>只读</b>，新增 / 改价 / 启停由超级管理员在后续版本提供。
    </el-alert>

    <template v-if="canRead">
      <el-tabs v-model="query.kind" class="mb-2">
        <el-tab-pane label="VIP 会员套餐" name="vip" />
        <el-tab-pane label="金币档位" name="coin" />
      </el-tabs>

      <el-form :inline="true" @submit.prevent>
        <el-form-item label="状态">
          <!-- 默认「全部」—— 停用过的套餐必须看得见，否则没法确认它已下线 -->
          <el-select
            v-model="query.status"
            placeholder="全部（含已停用）"
            clearable
            class="w-[170px]"
          >
            <el-option
              v-for="o in STATUS_OPTIONS"
              :key="o.value"
              :label="o.label"
              :value="o.value"
            />
          </el-select>
        </el-form-item>
        <el-form-item>
          <el-button type="primary" :loading="loading" @click="onSearch">
            查询
          </el-button>
          <el-button @click="onReset">重置</el-button>
        </el-form-item>
      </el-form>

      <el-table v-loading="loading" :data="list" border stripe row-key="id">
        <el-table-column prop="id" label="ID" width="70" />
        <el-table-column
          prop="name"
          label="名称"
          min-width="160"
          show-overflow-tooltip
        />

        <!-- ── 两个口径各自的专属列 ── -->
        <el-table-column v-if="isVip" label="时长" width="90" align="right">
          <template #default="{ row }">{{ row.days }} 天</template>
        </el-table-column>
        <template v-else>
          <el-table-column
            prop="coinAmount"
            label="到账金币"
            width="100"
            align="right"
          />
          <el-table-column label="赠送" width="90" align="right">
            <template #default="{ row }">
              <span :class="row.bonusCoin ? '' : 'text-gray-400'">
                {{ row.bonusCoin ? `+${row.bonusCoin}` : "—" }}
              </span>
            </template>
          </el-table-column>
        </template>

        <el-table-column label="价格" width="110" align="right">
          <template #default="{ row }">{{ fmtYuan(row.priceCents) }}</template>
        </el-table-column>
        <el-table-column
          prop="sort"
          label="展示排序"
          width="90"
          align="right"
        />
        <el-table-column label="状态" width="100">
          <template #default="{ row }">
            <!-- 复用内容模块的状态标签：`enabled` = ENABLED/DISABLED，
                 同一状态全站一套文案，别在这里再抄一份 -->
            <StatusTag kind="enabled" :value="row.status" />
          </template>
        </el-table-column>
        <el-table-column label="创建时间" width="170">
          <template #default="{ row }">{{ fmtTime(row.createdAt) }}</template>
        </el-table-column>

        <template #empty>
          <span class="text-gray-400">
            没有{{ isVip ? "VIP 会员套餐" : "金币档位" }}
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
      title="无权限查看套餐"
      description="套餐列表对 ADMIN 及以上角色开放。若你确实需要，请联系超级管理员。"
    />
  </div>
</template>
