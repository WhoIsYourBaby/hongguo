<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ElMessageBox } from "element-plus";
import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import { fmtTime } from "@/utils/format";
import { usePagedList } from "@/hooks/usePagedList";
import { can } from "@/utils/capability";
import {
  listCoinPlans,
  listVipPlans,
  updateCoinPlanStatus,
  updateVipPlanStatus,
  type CoinPlanVo,
  type ListPlansQuery,
  type PlanKind,
  type VipPlanVo
} from "@/api/trade";
import { ENABLED_STATUS, toOptions } from "@/views/content/_shared/dict";
import StatusTag from "@/views/content/_shared/StatusTag.vue";
import { fmtYuan } from "../_shared/format";
import { nextStatus } from "../_shared/plan-form";
import PlanCreateDialog from "./components/PlanCreateDialog.vue";

/**
 * 套餐与档位（`/trade/plans`）—— 读 ADMIN+，**新增与启停仅超管**。
 *
 * ## 本期范围：新增 + 启停，**没有编辑**
 *
 * 编辑（改价 / 改天数）被需求方明确排除在本期之外：
 * 页面上**不出现**「编辑」按钮，`api/trade.ts` 也不导出任何 update 函数。
 * 服务端那两条编辑接口（`PUT /vip-plans/:id`、`PUT /coin-plans/:id`）仍在，
 * 下一期要做得先补 API 函数与弹窗的编辑态。
 *
 * 因此本页的写入口只有两个：**工具栏的新增** 与 **操作列的启停**。
 *
 * ## 权限：读和写是两个口径，别合并
 *
 * · `CAP.tradePlans`（`roles` 逃生口，`SUPER_ADMIN + ADMIN`）= **读**，
 *   决定整页显不显示。服务端的读口径就是 `ADMIN+`（`b06` §二 逐行标注）。
 * · `CAP.tradePlanWrite`（`perms: ['plan:write']`，超管通过通配符获得）
 *   = **写**，只管工具栏按钮、操作列与新增弹窗。
 *
 * ADMIN 打开本页**照常看得见全量列表**（含已停用项），只是没有任何写入口。
 * 不要为了「省事」把整页对 ADMIN 藏掉 —— 那会让他连对账都做不了。
 *
 * ## ⚠️ 为什么必须有这一页：套餐只能停用、不能删除（`b06` §5.1）
 *
 * `vip_order.planId` 是外键，删套餐会让历史订单答不出「当时买的是什么」。
 * 契约里**根本没有** DELETE 路由，所以本页也不提供删除入口
 * （`DELETE /vip-plans/:id` → 404 + `10002`，`21302` 定义但不可达）。
 * 停用过的套餐必须仍然可见（服务端不带 `status` 时返回全部，含
 * `DISABLED`）—— 运营要靠这一页确认「哪个套餐已经停用、不要再报了」。
 *
 * ## ⚠️ 两个口径共用一个 `usePagedList`（同 `orders/index.vue`）
 *
 * 分流键是 `query.kind`，它同时是 tab 的值和请求参数 —— tab 与请求
 * 必须是同一个值（`audit/queue` 踩过「表头换了、数据没换」那个坑）。
 * 也不用两个实例：本页开了 `syncQueryToUrl`，两个实例会互相覆盖
 * `page`/`pageSize`。
 */

const canRead = can("tradePlans");
/** 写能力：`plan:write`（仅超管）。前端只是别造死按钮，边界在服务端 */
const canWrite = can("tradePlanWrite");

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

// ────────────────────────── 新增（唯一的创建入口）──────────────────────────

const dialogVisible = ref(false);

function openCreate() {
  dialogVisible.value = true;
}

/**
 * 新增成功后的刷新。
 *
 * ⚠️ 要清掉状态筛选并回到第 1 页：新建的默认是 `ENABLED`，
 * 而运营可能把筛选停在 `DISABLED` —— 不清理的话表现是「提示已创建，
 * 列表里找不到」。**不做**「跳到最后一页」：新行按 `sort asc, id asc`
 * 排在末尾，与 `banners` / `categories` 等既有页面保持一致即可。
 */
function onCreated() {
  query.status = undefined;
  query.page = 1;
  fetchList();
}

// ────────────────────────── 启用 / 停用 ──────────────────────────

/** 正在启停的行 id（防连点：第二次点击会用同一个 `row.status` 再发一次） */
const togglingId = ref<number | null>(null);

/**
 * 启用 / 停用。**两条路径不一样**：
 *
 * · VIP  → `PUT /vip-plans/:id/status`（服务端有独立的启停路由）
 * · 金币 → `PUT /coin-plans/:id` 带 `{status}`（没有 `/status` 路由）
 *
 * ⚠️ 不要把 VIP 也改成「PUT /vip-plans/:id 带 status」—— `UpdateVipPlanDto`
 * 没有该字段，`whitelist: true` 会把它剥掉，接口回成功而**那一行没变**。
 */
async function onToggleStatus(row: VipPlanVo | CoinPlanVo) {
  const next = nextStatus(row.status);
  const verb = next === "ENABLED" ? "启用" : "停用";

  try {
    await ElMessageBox.confirm(
      `确定${verb}「${row.name}」吗？\n` +
        (next === "DISABLED"
          ? "停用后 C 端不再展示它，但已购用户的权益不受影响，历史订单也能继续追溯到它。"
          : "启用后 C 端会立刻能看到并购买它。"),
      `${verb}确认`,
      { type: "warning", confirmButtonText: verb, cancelButtonText: "取消" }
    );
  } catch {
    return; // 用户取消
  }

  togglingId.value = row.id;
  try {
    const res = isVip.value
      ? await updateVipPlanStatus(row.id, next)
      : await updateCoinPlanStatus(row.id, next);

    if (!res?.success) {
      message(`${res?.message ?? `${verb}失败`}（${res?.code}）`, {
        type: "error"
      });
      return;
    }
    message(`已${verb}`, { type: "success" });
    fetchList();
  } catch (e) {
    // ⚠️ 框架级失败（400/429/5xx）不走 res.success 分支；不接会「点了没反应」
    message(httpErrorMessage(e), { type: "error" });
  } finally {
    togglingId.value = null;
  }
}
</script>

<template>
  <div class="p-4">
    <el-alert type="info" :closable="false" class="mb-3">
      套餐<b>只能停用、不能删除</b> —— 历史订单要能追溯「用户当时买的是什么」。
      <template v-if="canWrite">
        本页可<b>新增</b>与<b>启停</b>；<b>改价 / 改天数暂未开放</b
        >，需要时请联系开发。
      </template>
      <template v-else> 新增 / 启停<b>仅超级管理员</b>可用。 </template>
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

      <div class="mb-3 flex justify-end">
        <!-- ⚠️ 用 `v-if="canWrite"` 而不是 `v-perms`：本页要同时藏掉整列
             操作按钮，`can()` 一处判断更好审；且 `v-perms` 是 mounted 钩子。 -->
        <el-button v-if="canWrite" type="primary" @click="openCreate">
          新增{{ isVip ? "VIP 套餐" : "金币档位" }}
        </el-button>
      </div>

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

        <!-- ⚠️ 本期**不做编辑**：这一列只有启停按钮。
             服务端的 `PUT /vip-plans/:id` / `PUT /coin-plans/:id`（编辑语义）
             刻意不接 —— 加「编辑」按钮之前先回去读范围。 -->
        <el-table-column v-if="canWrite" label="操作" width="120" fixed="right">
          <template #default="{ row }">
            <el-button
              link
              :type="row.status === 'ENABLED' ? 'warning' : 'success'"
              :loading="togglingId === row.id"
              @click="onToggleStatus(row)"
            >
              {{ row.status === "ENABLED" ? "停用" : "启用" }}
            </el-button>
          </template>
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

    <PlanCreateDialog
      v-model="dialogVisible"
      :kind="query.kind"
      @saved="onCreated"
    />
  </div>
</template>
