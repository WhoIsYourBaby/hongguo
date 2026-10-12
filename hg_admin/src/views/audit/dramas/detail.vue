<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import { fmtTime, fmtDurationMs } from "@/utils/format";
import { memberPriceCoin } from "@/utils/member-price";
import {
  getAuditDrama,
  type AuditDramaDetailVo,
  type AuditEpisodeVo
} from "@/api/audit";
import StatusTag from "@/views/content/_shared/StatusTag.vue";
import { useReview } from "../_shared/review";
import RejectDialog from "../_shared/RejectDialog.vue";
import PreviewDialog from "../_shared/PreviewDialog.vue";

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

/** 选中的集 id。只可能包含 `PENDING` 的集 —— `:selectable` 挡住了其余的 */
const selected = ref<number[]>([]);

/**
 * 能不能勾选 = **只要还是 `PENDING`**。
 *
 * ⚠️⚠️ **这里刻意**不**加 `mediaStatus === 'READY'`。** 我第一版加了，
 * 那是个功能收窄：
 *
 * - 服务端只在 **通过** 时要求切片就绪（`if (approve)` → `20504`）；
 * - **驳回不要求** —— 「切片传坏了」恰恰是驳回的正当理由之一。
 *
 * 加了 `READY` 之后，那种集**连选都选不中**，审核员就没法驳回它了 ——
 * 只能干看着。所以判据放宽，改在**通过前**拦（见 `notReadySelected`）。
 */
function selectable(row: AuditEpisodeVo): boolean {
  return row.auditStatus === "PENDING";
}

/** 全部待审集（含切片未就绪的）—— 「全选待审」按它选 */
const pendingEpisodes = computed(
  () => detail.value?.episodes.filter(selectable) ?? []
);

/**
 * 选中的集里**切片没就绪**的那些 —— 它们能驳回、不能通过。
 *
 * ⚠️ 服务端对 target 里任一非 `READY` 的集是**整批**抛 `20504`，
 * 不是跳过那一集。所以必须在这里提前拦，把「哪几集不行」说出来。
 */
const notReadySelected = computed(() =>
  (detail.value?.episodes ?? []).filter(
    e => selected.value.includes(e.episodeId) && e.mediaStatus !== "READY"
  )
);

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

/**
 * 预览。
 *
 * ⚠️ 服务端只给 **`PENDING` + `READY`** 的集签（非待审 → `20503`，
 * 切片未就绪 → `20507`）—— 按钮照这个门控，否则点了必失败。
 * 已过审的集走正常播放，不该占用审核通道。
 */
const previewVisible = ref(false);
const previewEp = ref<AuditEpisodeVo | null>(null);

function openPreview(row: AuditEpisodeVo) {
  previewEp.value = row;
  previewVisible.value = true;
}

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
  /**
   * ⚠️ **通过前必须拦「切片未就绪」** —— 服务端对 target 里任一非 `READY`
   * 的集是**整批**抛 `20504`（不是跳过那一集），会让审核员以为是系统坏了。
   * 这里提前说明是哪几集、以及它们**仍然可以被驳回**。
   */
  if (action === "approve" && notReadySelected.value.length) {
    const nos = notReadySelected.value.map(e => `第 ${e.epNo} 集`).join("、");
    message(
      `${nos} 的切片尚未就绪，无法通过（可以先单独驳回它们，或取消勾选后再通过其余的）`,
      { type: "warning", duration: 6000 }
    );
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
        <el-descriptions-item label="会员折扣">
          {{ detail.vipDiscount }} 折（会员实付
          {{ memberPriceCoin(detail.episodePriceCoin, detail.vipDiscount) }}
          金币/集）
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
        <!--
          ⚠️ 「全选待审」的数是**全部 PENDING**，而服务端的 `pendingCount`
          只数 `PENDING && READY` —— 两者在多出「切片未就绪」的集时**不相等**。
          不说清楚审核员会以为按钮漏数了，所以这里显式点出来。
        -->
        <el-tooltip
          v-if="pendingEpisodes.length > detail.pendingCount"
          :content="`其中 ${pendingEpisodes.length - detail.pendingCount} 集切片未就绪：可以驳回，不能通过`"
          placement="top"
        >
          <el-tag type="warning" size="small" class="cursor-help">
            {{ pendingEpisodes.length - detail.pendingCount }} 集切片未就绪
          </el-tag>
        </el-tooltip>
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
        <el-table-column label="预览" width="80" fixed="right">
          <template #default="{ row }">
            <!--
              ⚠️ 用 v-if 而不是 disabled：服务端对非 PENDING/非 READY 的集
                 一律拒绝，「置灰但可点」只会让审核员点一次错一次。
                 不渲染则一眼看出这集没得看。
            -->
            <el-button
              v-if="
                row.auditStatus === 'PENDING' && row.mediaStatus === 'READY'
              "
              link
              type="primary"
              @click="openPreview(row)"
            >
              预览
            </el-button>
            <span v-else class="text-xs text-gray-400">—</span>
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

    <PreviewDialog
      v-model="previewVisible"
      :episode-id="previewEp?.episodeId ?? null"
      :ep-no="previewEp?.epNo ?? null"
    />
  </div>
</template>
