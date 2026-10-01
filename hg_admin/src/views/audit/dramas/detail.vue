<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import { fmtTime, fmtDurationMs } from "@/utils/format";
import {
  getAuditDrama,
  type AuditDramaDetailVo,
  type AuditEpisodeVo
} from "@/api/audit";
import StatusTag from "@/views/content/_shared/StatusTag.vue";
import { useReview } from "../_shared/review";
import RejectDialog from "../_shared/RejectDialog.vue";

/**
 * 待审详情。
 *
 * ## ⚠️ 审核员「只审不改」（`b04-audit` 九）
 *
 * 本页**没有任何字段编辑** —— 不是为了省事，是职责分离：审核员能改内容的话，
 * 「自己改、自己审」就成立了，审核制度形同虚设。运营要改就走剧库页
 * （那里是 `SUPER_ADMIN + CREATOR` 的地盘，审核员进不去）。
 *
 * ## ⚠️ 界面上是「整剧决策」，底层是「批量集操作」
 *
 * 审核单元是**集**不是剧（`ReviewDto` 里根本没有 `dramaId`）。所以：
 * - 点「通过」时提交的是**该剧全部待审集的 id**，不是剧 id
 * - 剧的状态由服务端从集状态**派生**，客户端不指定
 *
 * 「通过该剧」和「通过其中 3 集」在本页是**同一个操作**，只是选中集不同。
 *
 * ## ⚠️ 这里不签预览地址
 *
 * 服务端刻意不在详情里返回 `playUrl`：一次签 N 个 token 会让它们**同时
 * 开始计时**（5 分钟），而审核员可能只看其中一集。预览走
 * `GET /episodes/:id/preview` 按需签（批 6 接入播放器）。
 */

const route = useRoute();
const router = useRouter();

const dramaId = Number(route.params.id);
const detail = ref<AuditDramaDetailVo | null>(null);
const loading = ref(false);
const submitting = ref(false);

/** 选中的集 id。**只可能包含待审的集** —— `:selectable` 挡住了其余的 */
const selected = ref<number[]>([]);

/**
 * 「真能审的集」= `PENDING` **且** `READY`。
 *
 * ⚠️ **必须与服务的 `pendingCount` 同口径**（`admin-audit.service.ts` 明写
 * 「只数真能审的」）。只判 `PENDING` 会出两种错：
 *
 * 1. 同屏「待审 N 集」（服务端给的，含 READY 条件）与「全选待审（M）」（这里算的）
 *    是两个数，审核员会以为漏了
 * 2. 更糟的是**点了必失败**：通过时只要 target 里有一集非 `READY`，
 *    服务端整批抛 `20504`（不是跳过那一集）
 *
 * 那种集审不了，得先让创作者重新上传。
 */
function reviewable(e: AuditEpisodeVo): boolean {
  return e.auditStatus === "PENDING" && e.mediaStatus === "READY";
}

const pendingEpisodes = computed(
  () => detail.value?.episodes.filter(reviewable) ?? []
);

/**
 * ⚠️ 非 `PENDING` 的集服务端是**跳过**（进 `skipped`）而不是报错 ——
 * 选错不会失败，只会让「已被他人处理」的数字虚高，反而更难查。提前拦住。
 */
function selectable(row: AuditEpisodeVo): boolean {
  return reviewable(row);
}

/**
 * ⚠️ **两类失败要分开**（同 `episodes/index.vue`）：
 * - 业务失败（剧不存在 `20505`）→ 服务端明确说了，退回队列
 * - 网络失败 → 只提示、**留在原页**，别让审核员断个网就被踢走
 */
async function load() {
  loading.value = true;
  try {
    const res = await getAuditDrama(dramaId);
    if (res?.success && res.data) {
      detail.value = res.data;
      return;
    }
    message(res?.message ?? "该剧不存在或无权审核", { type: "error" });
    router.replace("/audit/queue");
  } catch (e) {
    message(httpErrorMessage(e), { type: "error" });
  } finally {
    loading.value = false;
  }
}

onMounted(load);

const tableRef = ref();

/** 一键选中全部待审集 —— 这就是「整剧通过」的入口 */
function selectAllPending() {
  tableRef.value?.clearSelection();
  for (const e of pendingEpisodes.value) {
    tableRef.value?.toggleRowSelection(e, true);
  }
}

const rejectVisible = ref(false);

const { submit } = useReview(() => {
  // 成功后清空选中并重拉 —— 重拉是必须的：被审掉的集状态变了，
  // 而且**可能有别人刚审过的集**（`skipped` 的那部分）
  selected.value = [];
  tableRef.value?.clearSelection();
  load();
});

async function doReview(action: "approve" | "reject", remark?: string) {
  if (!selected.value.length) {
    message("请先选中要审核的集", { type: "warning" });
    return;
  }
  // ⚠️ 驳回**先开对话框**要理由 —— 这里不能先置 `submitting`，
  //    否则对话框还开着、按钮已经在转圈了
  if (action === "reject" && remark === undefined) {
    rejectVisible.value = true;
    return;
  }
  submitting.value = true;
  try {
    await submit(selected.value, action, remark);
  } finally {
    submitting.value = false;
  }
}

/** 对话框确认：理由拿到了，走真正的提交 */
function onRejectConfirm(remark: string) {
  doReview("reject", remark);
}
</script>

<template>
  <div v-loading="loading" class="p-4">
    <el-page-header class="mb-3" @back="router.push('/audit/queue')">
      <template #content>
        <span class="font-medium">{{ detail?.title ?? "待审详情" }}</span>
        <StatusTag
          v-if="detail"
          kind="audit"
          :value="detail.auditStatus"
          class="ml-2"
        />
      </template>
    </el-page-header>

    <template v-if="detail">
      <!-- ── 剧信息：**全部只读**（审核员只审不改）── -->
      <el-descriptions :column="4" border class="mb-4">
        <el-descriptions-item label="剧 ID">
          {{ detail.dramaId }}
        </el-descriptions-item>
        <el-descriptions-item label="创作者">
          {{ detail.creatorName }}
        </el-descriptions-item>
        <el-descriptions-item label="分类">
          <!-- ⚠️ 详情 VO 里**没有** categoryId/分类名 —— 服务端没返回。
               不硬编一个「—」冒充，直接说明取不到，免得审核员以为「没分类」 -->
          <span class="text-gray-400">详情不带分类字段</span>
        </el-descriptions-item>
        <el-descriptions-item label="上架时间">
          <!-- ⚠️ 它同时是「是否曾经上架过」的载体，也是钱组锁死的标志 -->
          <span :class="detail.publishedAt ? '' : 'text-gray-400'">
            {{ detail.publishedAt ? fmtTime(detail.publishedAt) : "从未上架" }}
          </span>
        </el-descriptions-item>
        <el-descriptions-item label="定价">
          {{ detail.episodePriceCoin }} 金币/集
        </el-descriptions-item>
        <el-descriptions-item label="免费集数">
          {{ detail.freeEpisodeCount }}
        </el-descriptions-item>
        <el-descriptions-item label="待审">
          <el-tag type="warning" size="small">
            {{ detail.pendingCount }} 集
          </el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="总集数">
          {{ detail.episodes.length }}
        </el-descriptions-item>
        <el-descriptions-item label="简介" :span="4">
          <span :class="detail.description ? '' : 'text-gray-400'">
            {{ detail.description || "（无）" }}
          </span>
        </el-descriptions-item>
      </el-descriptions>

      <!-- ── 操作条 ── -->
      <div class="mb-3 flex items-center gap-2">
        <el-button @click="selectAllPending">
          全选待审（{{ pendingEpisodes.length }}）
        </el-button>
        <div class="flex-1" />
        <span class="text-sm text-gray-500">
          已选 {{ selected.length }} 集
        </span>
        <el-button
          type="success"
          :disabled="!selected.length"
          :loading="submitting"
          @click="doReview('approve')"
        >
          通过
        </el-button>
        <el-button
          type="danger"
          :disabled="!selected.length"
          :loading="submitting"
          @click="doReview('reject')"
        >
          驳回
        </el-button>
      </div>

      <!--
        ⚠️ 「整剧决策」的提示要显眼：审核员容易以为自己在审单集，
           而实际上通过之后这部剧可能整体上线（派生）
      -->
      <el-alert type="warning" :closable="false" class="mb-3">
        审核单元是<b>集</b>。选中该剧全部待审集再通过 = 整剧通过；
        剧的上下架状态由服务端从集状态<b>派生</b>，不在这里指定。
      </el-alert>

      <el-table
        ref="tableRef"
        :data="detail.episodes"
        border
        stripe
        row-key="episodeId"
        @selection-change="rows => (selected = rows.map(r => r.episodeId))"
      >
        <el-table-column type="selection" width="46" :selectable="selectable" />
        <el-table-column label="集号" width="90">
          <template #default="{ row }">第 {{ row.epNo }} 集</template>
        </el-table-column>
        <el-table-column
          prop="title"
          label="标题"
          min-width="150"
          show-overflow-tooltip
        >
          <template #default="{ row }">
            <span :class="row.title ? '' : 'text-gray-400'">
              {{ row.title || "—" }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="时长" width="100">
          <template #default="{ row }">
            {{ fmtDurationMs(row.durationMs) }}
          </template>
        </el-table-column>
        <el-table-column prop="segmentCount" label="切片数" width="90" />
        <el-table-column label="切片" width="90">
          <template #default="{ row }">
            <StatusTag kind="media" :value="row.mediaStatus" />
          </template>
        </el-table-column>
        <el-table-column label="加密" width="70">
          <template #default="{ row }">
            <el-tag v-if="row.encrypted" type="warning" size="small">
              加密
            </el-tag>
            <span v-else class="text-gray-400">—</span>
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
        <el-table-column label="驳回理由" min-width="180" show-overflow-tooltip>
          <template #default="{ row }">
            <span :class="row.auditRemark ? 'text-red-500' : 'text-gray-400'">
              {{ row.auditRemark || "—" }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="通过时间" width="170">
          <template #default="{ row }">
            <span :class="row.approvedAt ? '' : 'text-gray-400'">
              {{ row.approvedAt ? fmtTime(row.approvedAt) : "—" }}
            </span>
          </template>
        </el-table-column>
      </el-table>
    </template>

    <RejectDialog
      v-model="rejectVisible"
      :count="selected.length"
      @confirm="onRejectConfirm"
    />
  </div>
</template>
