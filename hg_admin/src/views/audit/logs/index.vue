<script setup lang="ts">
import { fmtTime } from "@/utils/format";
import { usePagedList } from "@/hooks/usePagedList";
import {
  listAuditLogs,
  type AuditLogVo,
  type ListAuditLogsQuery
} from "@/api/audit";
import { AUDIT_STATUS, toOptions } from "@/views/content/_shared/dict";

/**
 * 审核记录。
 *
 * ## ⚠️ 粒度是**集**，不是剧
 *
 * 一次「整剧通过」会产生 **N 条**记录（该剧 N 个集各一条）。
 * 看到同一部剧连着刷屏是**正常的**，不是重复写入 —— 别去「修」它。
 *
 * ## ⚠️ `action` 是字符串，不是 `AuditStatus`
 *
 * 这张表（`drama_audit_log`）也记 `PENDING` 这类**状态迁移**，
 * 所以返回值比筛选项宽。筛选项只有 `APPROVED` / `REJECTED` 两个值
 * （服务端 `action` 参数就是 `AuditStatus`），但**渲染不能假设只有这两个**
 * —— 用 `dictOf` 那套（`StatusTag` 内部就是这么做的），未知值显示原文。
 */

const { loading, list, total, query, fetchList, onSearch, onReset } =
  usePagedList<AuditLogVo, ListAuditLogsQuery>({
    fetcher: listAuditLogs,
    initialQuery: {
      page: 1,
      pageSize: 20,
      dramaId: undefined,
      auditorId: undefined,
      action: undefined
    },
    fallbackMessage: "加载审核记录失败",
    syncQueryToUrl: true,
    numberKeys: ["page", "pageSize", "dramaId", "auditorId"]
  });

/** 只筛「通过 / 驳回」两个真值 —— 服务端 `action` 参数就是 `AuditStatus` */
const ACTION_OPTIONS = toOptions(AUDIT_STATUS).filter(o =>
  ["APPROVED", "REJECTED"].includes(o.value)
);
</script>

<template>
  <div class="p-4">
    <el-form :inline="true" @submit.prevent>
      <el-form-item label="剧 ID">
        <el-input
          v-model.number="query.dramaId"
          placeholder="按剧筛选"
          clearable
          class="w-[140px]"
          @keyup.enter="onSearch"
        />
      </el-form-item>
      <el-form-item label="审核员 ID">
        <el-input
          v-model.number="query.auditorId"
          placeholder="按审核员筛选"
          clearable
          class="w-[140px]"
          @keyup.enter="onSearch"
        />
      </el-form-item>
      <el-form-item label="动作">
        <el-select
          v-model="query.action"
          placeholder="全部"
          clearable
          class="w-[130px]"
        >
          <el-option
            v-for="o in ACTION_OPTIONS"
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

    <el-table v-loading="loading" :data="list" border stripe>
      <el-table-column prop="id" label="ID" width="80" />
      <el-table-column label="时间" width="170">
        <template #default="{ row }">{{ fmtTime(row.createdAt) }}</template>
      </el-table-column>
      <el-table-column
        prop="dramaTitle"
        label="剧名"
        min-width="160"
        show-overflow-tooltip
      />
      <el-table-column label="剧 ID" width="80">
        <template #default="{ row }">
          <el-button
            link
            type="primary"
            @click="$router.push(`/audit/dramas/${row.dramaId}`)"
          >
            {{ row.dramaId }}
          </el-button>
        </template>
      </el-table-column>
      <el-table-column label="集 ID" width="90">
        <template #default="{ row }">
          <!-- 整剧级的记录这里是 null（本模块的审核都是逐集的） -->
          <span :class="row.episodeId ? '' : 'text-gray-400'">
            {{ row.episodeId ?? "—" }}
          </span>
        </template>
      </el-table-column>
      <el-table-column prop="auditorName" label="审核员" width="130" />
      <el-table-column label="动作" width="100">
        <template #default="{ row }">
          <!-- ⚠️ 不走 StatusTag：`action` 可能是 `PENDING` 之类
               不在 `AuditStatus` 字典里的迁移值，这里要显示原文而不是「未知」 -->
          <el-tag
            :type="
              row.action === 'APPROVED'
                ? 'success'
                : row.action === 'REJECTED'
                  ? 'danger'
                  : 'info'
            "
            size="small"
          >
            {{ row.action }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="理由" min-width="200" show-overflow-tooltip>
        <template #default="{ row }">
          <span :class="row.remark ? 'text-red-500' : 'text-gray-400'">
            {{ row.remark || "—" }}
          </span>
        </template>
      </el-table-column>

      <template #empty>
        <span class="text-gray-400">没有审核记录</span>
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
  </div>
</template>
