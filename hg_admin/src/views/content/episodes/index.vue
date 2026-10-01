<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { ElMessageBox } from "element-plus";
import { message } from "@/utils/message";
import { fmtTime, fmtDurationMs, fmtBytes } from "@/utils/format";
import { usePagedList } from "@/hooks/usePagedList";
import { CAP } from "@/utils/capability";
import {
  createEpisode,
  deleteEpisode,
  getDrama,
  listEpisodes,
  type DramaVo,
  type EpisodeVo,
  type ListEpisodesQuery
} from "@/api/content";
import type { AuditStatus } from "@/api/enums";
import StatusTag from "../_shared/StatusTag.vue";
import { AUDIT_STATUS, toOptions } from "../_shared/dict";
import EpisodeEditDialog from "./components/EpisodeEditDialog.vue";
import EpisodeReorderDialog from "./components/EpisodeReorderDialog.vue";
import EpisodeUploadWizard from "./components/EpisodeUploadWizard.vue";

/**
 * 剧集管理（隐藏路由 `/content/dramas/:id/episodes`）。
 *
 * ⚠️ **`keepAlive: false`**（见 `async-routes.ts`）—— 列表按路由 `name` 缓存，
 * 同一个 `name` 配不同 `:id` 会互相污染，切剧时看到上一部剧的集。
 *
 * ⚠️ **「删除」与「重排」的可用性来自服务端规则，不是权限**：
 * · 删集：**播出过的集删不掉**（`approvedAt !== null` → `20413`）。
 *   这里用 `approvedAt` **提前置灰**，不让创作者点一次错一次。
 * · 重排：只在剧 `DRAFT` / `REJECTED` 时允许（剧审核中会 `20410`）。
 */

const route = useRoute();
const router = useRouter();

/** 路由参数是字符串，**必须转数字** —— 服务端 `ParseIntPipe` 会拒掉 `"abc"` */
const dramaId = computed(() => Number(route.params.id));

const drama = ref<DramaVo | null>(null);
const dramaAuditStatus = computed<AuditStatus | undefined>(
  () => drama.value?.auditStatus
);
/** 重排只在剧可编辑时允许 —— 与 `assertDramaContentEditable` 一致 */
const reorderable = computed(
  () =>
    drama.value?.auditStatus === "DRAFT" ||
    drama.value?.auditStatus === "REJECTED"
);

const { loading, list, total, query, fetchList, onSearch, onReset } =
  usePagedList<EpisodeVo, ListEpisodesQuery>({
    fetcher: q => listEpisodes(dramaId.value, q),
    initialQuery: { page: 1, pageSize: 20, auditStatus: undefined },
    fallbackMessage: "加载剧集失败",
    // 同剧库：刷新后保持页码与筛选（`:id` 在 path 上，不冲突）
    syncQueryToUrl: true,
    numberKeys: ["page", "pageSize"]
  });

async function loadDrama() {
  const res = await getDrama(dramaId.value);
  if (res?.success && res.data) {
    drama.value = res.data;
  } else {
    message(res?.message ?? "剧不存在或无权访问", { type: "error" });
    router.replace("/content/dramas");
  }
}

onMounted(async () => {
  await loadDrama();
  fetchList();
});

// ────────────────────────── 新增 ──────────────────────────

const creating = ref(false);
async function onCreate() {
  creating.value = true;
  try {
    const res = await createEpisode(dramaId.value, {});
    if (!res?.success) {
      message(`${res?.message ?? "新增失败"}（${res?.code}）`, {
        type: "error"
      });
      return;
    }
    message(`已新增第 ${res.data?.epNo} 集`, { type: "success" });
    fetchList();
    loadDrama(); // 总集数变了
  } finally {
    creating.value = false;
  }
}

// ────────────────────────── 编辑 / 删除 ──────────────────────────

const editVisible = ref(false);
const editing = ref<EpisodeVo | null>(null);

function openEdit(row: EpisodeVo) {
  editing.value = row;
  editVisible.value = true;
}

/** 播出过的集不可删 —— 用 `approvedAt` 提前判定，对应服务端 `20413` */
function deletable(row: EpisodeVo): boolean {
  return row.approvedAt === null;
}

async function onDelete(row: EpisodeVo) {
  try {
    await ElMessageBox.confirm(
      `确定删除第 ${row.epNo} 集${row.title ? `「${row.title}」` : ""}吗？此操作不可撤销。`,
      "删除确认",
      { type: "warning", confirmButtonText: "删除", cancelButtonText: "取消" }
    );
  } catch {
    return;
  }
  const res = await deleteEpisode(row.id);
  if (!res?.success) {
    message(`${res?.message ?? "删除失败"}（${res?.code}）`, { type: "error" });
    return;
  }
  message("已删除", { type: "success" });
  fetchList();
  loadDrama();
}

// ────────────────────────── 重排 ──────────────────────────

const reorderVisible = ref(false);

// ────────────────────────── 上传切片 ──────────────────────────

const uploadVisible = ref(false);
/** 正在上传哪一集（`null` = 向导没打开） */
const uploading = ref<EpisodeVo | null>(null);

function openUpload(row: EpisodeVo) {
  uploading.value = row;
  uploadVisible.value = true;
}

function onUploaded() {
  fetchList();
  loadDrama();
}

function onReordered() {
  fetchList();
}
</script>

<template>
  <div class="p-4">
    <el-page-header class="mb-3" @back="router.push('/content/dramas')">
      <template #content>
        <span class="font-medium">
          {{ drama?.title ?? "加载中…" }}
        </span>
        <StatusTag
          v-if="drama"
          kind="audit"
          :value="drama.auditStatus"
          class="ml-2"
        />
        <StatusTag
          v-if="drama"
          kind="shelf"
          :value="drama.shelfStatus"
          class="ml-1"
        />
        <span v-if="drama" class="ml-2 text-xs text-gray-400">
          共 {{ drama.totalEpisodes }} 集 · 前
          {{ drama.freeEpisodeCount }} 集免费 · 单集
          {{ drama.episodePriceCoin }} 金币
        </span>
      </template>
    </el-page-header>

    <el-alert
      v-if="drama && !reorderable"
      type="info"
      :closable="false"
      show-icon
      class="mb-3"
    >
      <template #title>当前状态不可调整顺序</template>
      重排只在<strong>草稿</strong>与<strong>已驳回</strong>时可用；审核中与已通过的剧
      需先撤回。上传切片仍然可用。
    </el-alert>

    <el-form :inline="true" @submit.prevent>
      <el-form-item label="审核状态">
        <el-select
          v-model="query.auditStatus"
          placeholder="全部"
          clearable
          class="w-[140px]"
        >
          <el-option
            v-for="o in toOptions(AUDIT_STATUS)"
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

    <div class="mb-3 flex justify-end gap-2">
      <el-button
        v-perms="CAP.episodeWrite.perms"
        :loading="creating"
        @click="onCreate"
      >
        新增一集
      </el-button>
      <el-button
        v-perms="CAP.episodeWrite.perms"
        :disabled="!reorderable"
        @click="reorderVisible = true"
      >
        调整顺序
      </el-button>
    </div>

    <el-table v-loading="loading" :data="list" border stripe>
      <el-table-column prop="epNo" label="集号" width="70" />
      <el-table-column label="标题" min-width="160">
        <template #default="{ row }">
          {{ row.title || `第 ${row.epNo} 集` }}
        </template>
      </el-table-column>
      <el-table-column label="免费" width="80">
        <template #default="{ row }">
          <el-tag
            :type="row.isFree ? 'success' : 'info'"
            size="small"
            disable-transitions
          >
            {{ row.isFree ? "免费" : "付费" }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="时长" width="90">
        <template #default="{ row }">{{
          fmtDurationMs(row.durationMs)
        }}</template>
      </el-table-column>
      <el-table-column label="体积" width="100">
        <template #default="{ row }">{{ fmtBytes(row.videoSize) }}</template>
      </el-table-column>
      <el-table-column prop="segmentCount" label="切片" width="70" />
      <el-table-column label="切片状态" width="100">
        <template #default="{ row }">
          <StatusTag kind="media" :value="row.mediaStatus" />
        </template>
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
      <el-table-column prop="playCount" label="播放" width="80" />
      <el-table-column label="播出过" width="170">
        <template #default="{ row }">
          <!-- ⚠️ `approvedAt` 是「这一集播出过、不能删」的唯一载体 -->
          <span :class="row.approvedAt ? '' : 'text-gray-400'">
            {{ row.approvedAt ? fmtTime(row.approvedAt) : "从未" }}
          </span>
        </template>
      </el-table-column>

      <el-table-column label="操作" width="140" fixed="right">
        <template #default="{ row }">
          <el-button
            v-perms="CAP.episodeUpload.perms"
            link
            type="primary"
            @click="openUpload(row)"
          >
            上传
          </el-button>
          <el-button
            v-perms="CAP.episodeWrite.perms"
            link
            type="primary"
            @click="openEdit(row)"
          >
            编辑
          </el-button>
          <el-tooltip
            :disabled="deletable(row)"
            content="该集已经审核通过并播出过，不能删除"
            placement="top"
          >
            <span>
              <el-button
                v-perms="CAP.episodeWrite.perms"
                link
                type="danger"
                :disabled="!deletable(row)"
                @click="onDelete(row)"
              >
                删除
              </el-button>
            </span>
          </el-tooltip>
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

    <EpisodeEditDialog
      v-model="editVisible"
      :episode="editing"
      :drama-audit-status="dramaAuditStatus"
      @saved="fetchList"
    />

    <EpisodeUploadWizard
      v-if="uploading"
      v-model="uploadVisible"
      :episode-id="uploading.id"
      :media-status="uploading.mediaStatus"
      @uploaded="onUploaded"
    />

    <EpisodeReorderDialog
      v-if="drama"
      v-model="reorderVisible"
      :drama-id="dramaId"
      :free-episode-count="drama.freeEpisodeCount"
      @saved="onReordered"
    />
  </div>
</template>
