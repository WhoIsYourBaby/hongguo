<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { ElMessageBox } from "element-plus";
import { message } from "@/utils/message";
import { fmtTime, fmtDurationMs, fmtBytes } from "@/utils/format";
import { httpErrorMessage } from "@/utils/http-error";
import { usePagedList } from "@/hooks/usePagedList";
import { CAP } from "@/utils/capability";
import { memberPriceCoin } from "@/utils/member-price";
import {
  createEpisode,
  deleteEpisode,
  getDrama,
  listEpisodes,
  submitEpisodes,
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
 * · 删集：**已过审（`auditStatus = 'APPROVED'`）或播出过（`approvedAt` 非空）
 *   的集删不掉** → `20413`。这里用**同一组判据**提前置灰，不让创作者点一次错一次。
 *   ⚠️ 两个判据都要留（见 b03-content 5.12 链①）：只看 `approvedAt` 会放过
 *   「已过审但 `approvedAt` 尚未落库」的集；只看 `auditStatus` 会放过被举报
 *   下架（`REJECTED`）但播出过的集 —— 那是会销毁举报处置证据的路径。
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
/** 增量集提交的前提：剧已通过且在架（见 `onSubmitEpisodes` 的说明） */
const canSubmitEpisodes = computed(
  () =>
    drama.value?.auditStatus === "APPROVED" &&
    drama.value?.shelfStatus === "ONLINE"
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

/**
 * ⚠️ **两类失败要分开处理**，混在一起会做错事：
 *
 * - **业务失败** = 服务端明确说「没有 / 无权」→ 跳回列表（留在这里没意义）
 * - **网络失败** → 只提示，**留在原页**。断个网就把运营踢回列表，
 *   而且 `router.replace` 之后连重试的机会都没有了
 *
 * 另外这个函数在 `onMounted` 里 `await` 在 `fetchList()` **之前**：
 * 它若抛出，剧集列表**根本不会加载**，还会留下未处理的 rejection。
 */
async function loadDrama() {
  try {
    const res = await getDrama(dramaId.value);
    if (res?.success && res.data) {
      drama.value = res.data;
      return;
    }
    message(res?.message ?? "剧不存在或无权访问", { type: "error" });
    router.replace("/content/dramas");
  } catch (e) {
    message(httpErrorMessage(e), { type: "error" });
  }
}

onMounted(async () => {
  // `loadDrama` 自己吞掉异常，但这里仍然分开写 —— 顺序是**有意的**：
  // 先拿到剧（决定 `canSubmitEpisodes` 等门控），再拉列表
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
  } catch (e) {
    message(httpErrorMessage(e), { type: "error" });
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

/**
 * 已过审或播出过的集不可删 —— 与服务端链① 的两条判据**逐字对齐**
 * （`approvedAt !== null || auditStatus === 'APPROVED'` → `20413`）。
 *
 * ⚠️ 这是**行级**判据，所以要放在 `:disabled` 上而不是 `v-perms`（权限）上。
 */
function deletable(row: EpisodeVo): boolean {
  return row.approvedAt === null && row.auditStatus !== "APPROVED";
}

/**
 * 只有切片就绪（`READY`）的集能勾选批量提交。
 *
 * ⚠️ **不做这条会一行拖垮整批**：服务端对 target 里**任一**
 * `mediaStatus !== 'READY'` 是整批抛 `20414`（`admin-content.service.ts`），
 * 而不是跳过那一行。判据就在行数据里（同表「切片」列展示的就是它），
 * 与同表 `deletable()` 对删除的提前置灰保持一致。
 *
 * ⚠️ 已知瑕疵（element-plus 内部行为，**不是本页的 bug**）：
 * 当**整表一行都不可勾**时（例如新建的剧一集都没传切片），点表头全选会让
 * 复选框显示成「已勾」但实际什么都没选中 —— `_toggleAllSelection` 会先无条件
 * `isAllSelected = true`，随后因 `selectable` 一行都加不进去，而
 * `updateAllSelected()` 要等 data 变化才回正。**仅视觉**：
 * 「提交增量集」按钮绑的是 `selected.length`，仍然正确置灰。
 */
function selectable(row: EpisodeVo): boolean {
  return row.mediaStatus === "READY";
}

/**
 * 「重置」= 清筛选 + **重拉剧**。
 *
 * ⚠️ 重拉剧是这按钮的一半职责：`loadDrama` 网络失败时会留在原页
 * （不跳转是有意的），`drama` 为 null 会让「提交增量集」「调整顺序」永久置灰。
 */
function onReload() {
  onReset();
  loadDrama();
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
  try {
    const res = await deleteEpisode(row.id);
    if (!res?.success) {
      message(`${res?.message ?? "删除失败"}（${res?.code}）`, {
        type: "error"
      });
      return;
    }
    message("已删除", { type: "success" });
    fetchList();
    loadDrama();
  } catch (e) {
    message(httpErrorMessage(e), { type: "error" });
  }
}

// ────────────────────────── 重排 ──────────────────────────

const reorderVisible = ref(false);

// ────────────────────────── 批量提交审核（增量集）──────────────────────────

const selected = ref<EpisodeVo[]>([]);
const submitting = ref(false);

/**
 * ⚠️ **这个接口只用于「已上架剧的增量集」** —— 服务端要求
 * `drama.auditStatus = APPROVED` **且** `drama.shelfStatus = ONLINE`
 * （否则 `20410`「剧必须处于在架状态才能提交增量集」）。
 *
 * 理由是审核队列：增量集提交后是 `PENDING`，而「全局待审增量集」队列
 * 只捞在架剧的集（见 `b04-audit`）。
 *
 * ⚠️ **所以草稿剧不该用它** —— 整部剧的首次送审走**剧级**的
 * `POST /dramas/:id/submit`（它会级联把集推上去）。
 * 按钮在剧未上架时置灰，正是为了不让人在这里绕远路。
 *
 * ⚠️ **幂等**：已是 `PENDING` / `APPROVED` 的集进 `skipped` 而不是报错。
 * 所以「N 集已跳过」要**提示**而不是当失败。
 *
 * ⚠️ 归属校验是**整体**的：任一 id 不属于调用者可操作的剧就整体拒绝
 * （`20416`），不存在「部分成功」。**id 可以跨剧**（批量提交多部剧的增量集）。
 */
async function onSubmitEpisodes() {
  const ids = selected.value.map(e => e.id);
  if (ids.length === 0) return;
  submitting.value = true;
  try {
    const res = await submitEpisodes(ids);
    if (!res?.success) {
      message(`${res?.message ?? "提交失败"}（${res?.code}）`, {
        type: "error"
      });
      return;
    }
    const { processed = 0, skipped = 0 } = res.data ?? {};
    message(
      skipped > 0
        ? `已提交 ${processed} 集，${skipped} 集已跳过（此前已提交或已通过）`
        : `已提交 ${processed} 集`,
      { type: skipped > 0 ? "warning" : "success" }
    );
    selected.value = [];
    fetchList();
  } catch (e) {
    // ⚠️ 业务失败是 HTTP 200（上面判 `success`），**网络/框架失败才是真抛**
    message(httpErrorMessage(e), { type: "error" });
  } finally {
    submitting.value = false;
  }
}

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
          {{ drama.episodePriceCoin }} 金币 · 会员
          {{ memberPriceCoin(drama.episodePriceCoin, drama.vipDiscount) }} 金币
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
        <!--
          ⚠️ 这里**顺带重拉剧**，不是多余的。`loadDrama` 网络失败时会**留在原页**
             （这是有意的，见其注释），此时 `drama` 为 null，
             `canSubmitEpisodes` / `reorderable` 会一直是 false ——
             没有这个重试口，运营得整页刷新才能恢复。
        -->
        <el-button @click="onReload">重置</el-button>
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
      <!--
        ⚠️ 「提交增量集」只对**已上架**的剧有意义 —— 草稿剧的首次送审走
           剧级 `submit`（会级联）。置灰并说明，避免运营在这里绕远路。
      -->
      <el-tooltip
        :disabled="canSubmitEpisodes"
        content="只有已上架的剧才能提交增量集；整部剧首次送审请在剧库点「提交审核」"
        placement="top"
      >
        <span>
          <el-button
            v-perms="CAP.dramaSubmit.perms"
            type="primary"
            :loading="submitting"
            :disabled="!canSubmitEpisodes || selected.length === 0"
            @click="onSubmitEpisodes"
          >
            提交增量集{{ selected.length ? `（${selected.length}）` : "" }}
          </el-button>
        </span>
      </el-tooltip>
    </div>

    <el-table
      v-loading="loading"
      :data="list"
      border
      stripe
      @selection-change="(rows: EpisodeVo[]) => (selected = rows)"
    >
      <!-- ⚠️ `:selectable` —— 没传切片的集不许勾，否则整批 20414（见 `selectable` 注释） -->
      <el-table-column type="selection" width="46" :selectable="selectable" />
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
            content="该集已审核通过，不能删除"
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
