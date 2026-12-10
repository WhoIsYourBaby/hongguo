<script setup lang="ts">
import { computed, ref } from "vue";
import { usePagedList } from "@/hooks/usePagedList";
import { can } from "@/utils/capability";
import { fmtTime } from "@/utils/format";
import {
  listOperationLogs,
  type ListLogsQuery,
  type OperationLogVo
} from "@/api/admin-system";

/**
 * 操作日志（`/system/logs`）—— **只读审计凭证**。
 *
 * ## ⚠️ 没有删除 / 修改，也不要有
 *
 * 服务端刻意不提供 `DELETE` / `PUT`（`b08` §5.3）：能删日志的审计等于没有审计。
 * 所以本页**不加任何写入口**，连「清空筛选」都只是筛选。
 * 需要归档时由 DBA 在库层面按合规流程处理。
 *
 * ## ⚠️ 日志里的 `detail` 是**变更前后**的对比，不是请求体
 *
 * 高危操作（改配置、调金币、上下架…）的日志由各模块 Service 显式写，
 * `detail` 形如 `{ key, before, after, changed }`。所以这里不做字段级渲染
 * （结构随 `action` 而定），原样 JSON 展示，避免「按错误的字段名渲染成空白」。
 *
 * ## ⚠️ 排序由服务端钉死（`createdAt DESC, id DESC`），列上不要加 `sortable`
 *
 * `sortable="custom"` 不写 `@sort-change` 就是个点了没反应的假按钮；
 * 而服务端本来就只按这一个次序返回。
 */

const canRead = can("systemLogs");

const { loading, list, total, query, fetchList, onSearch, onReset } =
  usePagedList<OperationLogVo, ListLogsQuery>({
    fetcher: listOperationLogs,
    initialQuery: {
      page: 1,
      pageSize: 20,
      adminUserId: undefined,
      action: undefined,
      targetType: undefined,
      targetId: undefined,
      startDate: "",
      endDate: ""
    },
    fallbackMessage: "加载操作日志失败",
    syncQueryToUrl: true,
    numberKeys: ["page", "pageSize", "adminUserId", "targetId"],
    // 没权限就不发请求（服务端会 20102，弹一个运营看不懂的错）
    immediate: canRead
  });

/**
 * 日期区间 ↔ `startDate` / `endDate`。
 *
 * ⚠️ 清空时两个键**必须一起清**：只清一半会按半开区间筛，
 * 而界面看起来「根本没筛日期」。
 */
const dateRange = computed({
  get: (): [string, string] | null =>
    query.startDate && query.endDate ? [query.startDate, query.endDate] : null,
  set: (v: [string, string] | null) => {
    query.startDate = v?.[0] ?? "";
    query.endDate = v?.[1] ?? "";
  }
});

// ── 明细弹窗 ──

const detailVisible = ref(false);
const detailRow = ref<OperationLogVo | null>(null);

function openDetail(row: OperationLogVo) {
  detailRow.value = row;
  detailVisible.value = true;
}

function detailText(value: unknown): string {
  if (value === null || value === undefined) return "—";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    // 循环引用等极端情况不要白屏
    return String(value);
  }
}
</script>

<template>
  <div class="p-4">
    <template v-if="canRead">
      <el-alert type="info" :closable="false" class="mb-3">
        审计日志<b>只读</b>：服务端没有删除 / 修改接口，后台也不提供「清空」。
        高危操作（改配置、审核、下架、调金币）的明细里带<b>变更前后</b>的对比。
      </el-alert>

      <el-form :inline="true" @submit.prevent>
        <el-form-item label="操作人 ID">
          <el-input-number
            v-model="query.adminUserId"
            :min="1"
            :controls="false"
            placeholder="精确"
            class="w-[110px]"
          />
        </el-form-item>
        <el-form-item label="动作码">
          <el-input
            v-model="query.action"
            placeholder="如 UPDATE_CONFIG"
            clearable
            class="w-[190px]"
            @keyup.enter="onSearch"
          />
        </el-form-item>
        <el-form-item label="目标类型">
          <el-input
            v-model="query.targetType"
            placeholder="如 sys_config"
            clearable
            class="w-[160px]"
            @keyup.enter="onSearch"
          />
        </el-form-item>
        <el-form-item label="目标 ID">
          <el-input-number
            v-model="query.targetId"
            :min="1"
            :controls="false"
            placeholder="精确"
            class="w-[110px]"
          />
        </el-form-item>
        <el-form-item label="操作时间">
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

      <el-table v-loading="loading" :data="list" border stripe row-key="id">
        <el-table-column label="时间" width="170">
          <template #default="{ row }">{{ fmtTime(row.createdAt) }}</template>
        </el-table-column>

        <el-table-column label="操作人" min-width="150" show-overflow-tooltip>
          <template #default="{ row }">
            <span>{{ row.adminNickname || row.adminUsername || "—" }}</span>
            <span class="ml-1 text-xs text-gray-400"
              >#{{ row.adminUserId }}</span
            >
          </template>
        </el-table-column>

        <el-table-column label="动作" width="190" show-overflow-tooltip>
          <template #default="{ row }">
            <el-tag size="small" type="info">{{ row.action }}</el-tag>
          </template>
        </el-table-column>

        <el-table-column label="目标" min-width="150" show-overflow-tooltip>
          <template #default="{ row }">
            <span>{{ row.targetType }}</span>
            <span
              v-if="row.targetId !== null"
              class="ml-1 text-xs text-gray-400"
            >
              #{{ row.targetId }}
            </span>
          </template>
        </el-table-column>

        <el-table-column label="IP" width="140">
          <template #default="{ row }">
            <span class="text-xs">{{ row.ip ?? "—" }}</span>
          </template>
        </el-table-column>

        <el-table-column label="操作" width="90" fixed="right">
          <template #default="{ row }">
            <el-button link type="primary" @click="openDetail(row)">
              明细
            </el-button>
          </template>
        </el-table-column>

        <template #empty>
          <span class="text-gray-400">没有符合条件的操作日志</span>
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
      title="无权限查看操作日志"
      description="操作日志需要 system:manage 权限（仅超级管理员）。若你确实需要，请联系超级管理员。"
    />

    <el-dialog v-model="detailVisible" title="审计明细" width="640px">
      <div v-if="detailRow" class="text-sm">
        <div class="mb-2">
          <b>{{ detailRow.action }}</b>
          <span class="ml-2 text-gray-400">
            {{ detailRow.targetType }}
            <template v-if="detailRow.targetId !== null">
              #{{ detailRow.targetId }}
            </template>
          </span>
        </div>
        <div class="mb-3 text-xs text-gray-500">
          {{ fmtTime(detailRow.createdAt) }} · 操作人
          {{ detailRow.adminNickname || detailRow.adminUsername }}（#{{
            detailRow.adminUserId
          }}） · IP {{ detailRow.ip ?? "—" }}
        </div>
        <pre
          class="max-h-[380px] overflow-auto rounded bg-gray-50 p-3 text-xs leading-5 dark:bg-gray-800"
          >{{ detailText(detailRow.detail) }}</pre
        >
      </div>
    </el-dialog>
  </div>
</template>
