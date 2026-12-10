<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { fmtTime } from "@/utils/format";
import { usePagedList } from "@/hooks/usePagedList";
import { CAP } from "@/utils/capability";
import { listDramas, type DramaVo, type ListDramasQuery } from "@/api/content";
import { listCategories, type CategoryVo } from "@/api/taxonomy";
import type { AuditStatus, FinishStatus, ShelfStatus } from "@/api/enums";
import StatusTag from "../_shared/StatusTag.vue";
import {
  AUDIT_STATUS,
  FINISH_STATUS,
  SHELF_STATUS,
  toOptions
} from "../_shared/dict";
import DramaFormDialog from "./components/DramaFormDialog.vue";
import DramaOpsDropdown from "./components/DramaOpsDropdown.vue";

/**
 * 剧库。
 *
 * ⚠️ **列表默认排序由服务端决定**（`sort DESC, createdAt DESC`，与 C 端口径一致）。
 * 前端**不要再排一次** —— 运营看到的顺序必须和用户看到的是同一个。
 *
 * ⚠️ **这里没有「删除」入口，而且不该有**（产品口径 2026-10，见
 * `hg_server/docs/b03-content.md` 5.9）：剧**任何状态都不允许删除**，
 * 服务端 `DELETE /dramas/:id` 保留路由但恒定返回 `20424`。
 * 要处置一部剧只能**下架**（`PUT /dramas/:id/shelf`）。
 *
 * ⚠️ **误建的草稿剧从此没有清理途径**（产品已知并接受）——
 * 不要顺手加「归档 / 隐藏草稿剧」之类的旁路，那等于把删除改个名字绕回来。
 */

const router = useRouter();

const { loading, list, total, query, fetchList, onSearch, onReset } =
  usePagedList<DramaVo, ListDramasQuery>({
    fetcher: listDramas,
    initialQuery: {
      page: 1,
      pageSize: 20,
      keyword: "",
      auditStatus: undefined,
      shelfStatus: undefined,
      finishStatus: undefined,
      categoryId: undefined
    },
    // 刷新（F5）后回到原来的页码与筛选 —— 运营在几十页的剧库里翻到第 7 页，
    // 按一下 F5 就回第 1 页是真实的痛点
    syncQueryToUrl: true,
    // ⚠️ `categoryId` 的默认值是 `undefined`，推断不出该转数字 —— 必须显式列出，
    //    否则刷新后分类选择框「值还在但选不中」（数字 id vs 字符串）
    numberKeys: ["page", "pageSize", "categoryId"]
  });

// 分类筛选项（**不过滤 `status`**：已禁用的分类下仍可能有剧，得能筛出来）
const categories = ref<CategoryVo[]>([]);
onMounted(async () => {
  const res = await listCategories({ page: 1, pageSize: 100 });
  if (res?.success && res.data) categories.value = res.data.list;
});

function categoryName(id: number | null): string {
  if (id === null) return "—";
  return categories.value.find(c => c.id === id)?.name ?? `#${id}`;
}

const dialogVisible = ref(false);
const editingId = ref<number | null>(null);

function openCreate() {
  editingId.value = null;
  dialogVisible.value = true;
}
function openEdit(row: DramaVo) {
  editingId.value = row.id;
  dialogVisible.value = true;
}

function openEpisodes(row: DramaVo) {
  router.push(`/content/dramas/${row.id}/episodes`);
}

/**
 * ⚠️ **这里曾经有 `deletable()` 与 `onDelete()`，随「剧不允许删除」一并摘掉。**
 * 服务端恒定返回 `20424`，前端留一个必失败的入口只会让运营点一次错一次。
 */
</script>

<template>
  <div class="p-4">
    <el-form :inline="true" @submit.prevent>
      <el-form-item label="标题">
        <el-input
          v-model="query.keyword"
          placeholder="剧名关键词"
          clearable
          class="w-[180px]"
          @keyup.enter="onSearch"
        />
      </el-form-item>
      <el-form-item label="分类">
        <el-select
          v-model="query.categoryId"
          placeholder="全部"
          clearable
          filterable
          class="w-[150px]"
        >
          <el-option
            v-for="c in categories"
            :key="c.id"
            :label="c.name"
            :value="c.id"
          />
        </el-select>
      </el-form-item>
      <el-form-item label="审核">
        <el-select
          v-model="query.auditStatus"
          placeholder="全部"
          clearable
          class="w-[130px]"
        >
          <el-option
            v-for="o in toOptions(AUDIT_STATUS)"
            :key="o.value"
            :label="o.label"
            :value="o.value"
          />
        </el-select>
      </el-form-item>
      <el-form-item label="上架">
        <el-select
          v-model="query.shelfStatus"
          placeholder="全部"
          clearable
          class="w-[120px]"
        >
          <el-option
            v-for="o in toOptions(SHELF_STATUS)"
            :key="o.value"
            :label="o.label"
            :value="o.value"
          />
        </el-select>
      </el-form-item>
      <el-form-item label="连载">
        <el-select
          v-model="query.finishStatus"
          placeholder="全部"
          clearable
          class="w-[120px]"
        >
          <el-option
            v-for="o in toOptions(FINISH_STATUS)"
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
      <el-button
        v-perms="CAP.dramaCreate.perms"
        type="primary"
        @click="openCreate"
      >
        新建剧
      </el-button>
    </div>

    <el-table v-loading="loading" :data="list" border stripe>
      <el-table-column prop="id" label="ID" width="70" />
      <el-table-column label="标题" min-width="180" show-overflow-tooltip>
        <template #default="{ row }">
          <span>{{ row.title }}</span>
          <el-tag
            v-if="row.auditRemark"
            type="danger"
            size="small"
            class="ml-1"
            :title="row.auditRemark"
          >
            驳回
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="分类" width="110">
        <template #default="{ row }">{{
          categoryName(row.categoryId)
        }}</template>
      </el-table-column>

      <el-table-column label="审核" width="90">
        <template #default="{ row }">
          <StatusTag kind="audit" :value="row.auditStatus" />
        </template>
      </el-table-column>
      <el-table-column label="上架" width="90">
        <template #default="{ row }">
          <StatusTag kind="shelf" :value="row.shelfStatus" />
        </template>
      </el-table-column>
      <el-table-column label="连载" width="90">
        <template #default="{ row }">
          <StatusTag kind="finish" :value="row.finishStatus" />
        </template>
      </el-table-column>

      <el-table-column prop="totalEpisodes" label="集数" width="70" />
      <el-table-column prop="freeEpisodeCount" label="免费" width="70" />
      <el-table-column prop="episodePriceCoin" label="单价" width="70" />
      <el-table-column label="会员折扣" width="100">
        <template #default="{ row }">
          {{ row.vipDiscount === 0 ? "0折(免费)" : `${row.vipDiscount}折` }}
        </template>
      </el-table-column>
      <el-table-column prop="playCount" label="播放" width="80" />
      <el-table-column prop="sort" label="加权" width="70" />

      <el-table-column label="上架时间" width="170">
        <template #default="{ row }">
          <!-- ⚠️ `publishedAt` 是「是否曾经上架过」的唯一载体，也是钱组锁死的标志 -->
          <span :class="row.publishedAt ? '' : 'text-gray-400'">
            {{ row.publishedAt ? fmtTime(row.publishedAt) : "从未上架" }}
          </span>
        </template>
      </el-table-column>
      <el-table-column label="创建时间" width="170">
        <template #default="{ row }">{{ fmtTime(row.createdAt) }}</template>
      </el-table-column>

      <el-table-column label="操作" width="240" fixed="right">
        <template #default="{ row }">
          <el-button
            v-perms="CAP.dramaUpdate.perms"
            link
            type="primary"
            @click="openEdit(row)"
          >
            编辑
          </el-button>
          <el-button link type="primary" @click="openEpisodes(row)">
            剧集
          </el-button>

          <DramaOpsDropdown :drama="row" @changed="fetchList" />

          <!--
            ⚠️ **这里没有「删除」，也不要加回来。** 剧任何状态都不允许删除
               （服务端恒定 `20424`，见 b03-content 5.9）—— 处置一部剧只能**下架**，
               入口在 `DramaOpsDropdown` 里（`CAP.dramaShelf`）。
          -->
        </template>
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

    <DramaFormDialog
      v-model="dialogVisible"
      :drama-id="editingId"
      @saved="fetchList"
    />
  </div>
</template>
