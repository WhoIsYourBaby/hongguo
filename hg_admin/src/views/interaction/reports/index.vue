<script setup lang="ts">
import { computed, reactive, ref } from "vue";
import { ElMessageBox } from "element-plus";

import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import { fmtTime } from "@/utils/format";
import { usePagedList } from "@/hooks/usePagedList";
import { CAP, can } from "@/utils/capability";
import {
  handleReport,
  listReports,
  reportActionsOf,
  type HandleReportResultVo,
  type ListReportsQuery,
  type ReportVo
} from "@/api/interaction";
import type { ReportAction } from "@/api/enums";
import StatusTag from "../_shared/StatusTag.vue";
import {
  REPORT_ACTION,
  REPORT_STATUS,
  REPORT_TARGET_TYPE,
  toOptions
} from "../_shared/dict";

/**
 * 举报队列（`GET /reports` + `POST /reports/:id/handle`）。
 *
 * ## 三件必须做对的事（做错会「点了必报错」或「假成功」）
 *
 * 1. **动作按被举报目标类型过滤**（`reportActionsOf`）—— `COMMENT` 只能
 *    `HIDE_COMMENT`/`DELETE_COMMENT`/`REJECT`，`DRAMA` 只能
 *    `OFFLINE_DRAMA`/`REJECT`，`EPISODE` 只能 `OFFLINE_EPISODE`/`REJECT`。
 *    给错组合服务端回 `21403`。
 * 2. **`OFFLINE_DRAMA`（下架整部剧）仅超管** —— 用 `CAP.reportOfflineDrama`
 *    （`content:offline`）**单独**过滤，**不能**用 `CAP.interactionManage`：
 *    `ADMIN` 也有 `interaction:manage`，借它就会显示一个点了必 `20102` 的动作。
 * 3. **`remark` 必填** —— 服务端空则 `10001`，前端前置拦住（少一次往返，
 *    也避免运营以为「点了没反应」）。
 *
 * ## ⚠️ 「已处理」的举报再次处置 = **幂等成功**
 *
 * 契约 §六 `21402` 明确修正过：`21402` **只**表示举报不存在；已处理的举报
 * 再处置返回 `alreadyHandled: true` + `handledReports: 0`，**不是错误**。
 * 所以这里**不按 `status` 禁用「处置」按钮** —— 二次提交要给的是
 * 「该举报已处理」的**提示**，而不是 error toast（那会把幂等成功说成失败）。
 *
 * ## ⚠️ 列表顺序由服务端定
 *
 * `ORDER BY created_at ASC`（等得最久的排最前，契约 5.6）。前端**不重排**，
 * 也不给「已等待」列 `sortable` —— 那会让运营以为能改口径。
 */

const { loading, list, total, query, fetchList, onSearch, onReset } =
  usePagedList<ReportVo, ListReportsQuery>({
    fetcher: listReports,
    /**
     * ⚠️ 默认**不筛状态**（看全部）。队列的语义是「待处理」，但已处理的举报
     * 同样要能复查、也要能再次处置（幂等）—— 默认只看 `PENDING` 的话，
     * 刚处置完的那条会立刻从列表里消失，运营没法确认结果。
     * 想只看待办，用上面的状态下拉。
     */
    initialQuery: {
      page: 1,
      pageSize: 20,
      status: undefined,
      targetType: undefined
    },
    fallbackMessage: "加载举报队列失败",
    // 刷新（F5）后回到原来的页码与筛选
    syncQueryToUrl: true
  });

// ────────────────────────── 处置弹层 ──────────────────────────

const dialogVisible = ref(false);
const submitting = ref(false);
const current = ref<ReportVo | null>(null);

const form = reactive<{ action: ReportAction | ""; remark: string }>({
  action: "",
  remark: ""
});

/**
 * 本次可选的动作 = **目标类型的矩阵行** ∩ **当前账号的权限**。
 *
 * `OFFLINE_DRAMA` 的权限判据是 `CAP.reportOfflineDrama`（`content:offline`，
 * 仅超管），**不是** `CAP.interactionManage` —— 见文件头第 2 条。
 */
const availableActions = computed<ReportAction[]>(() => {
  const row = current.value;
  if (!row) return [];
  return reportActionsOf(row.targetType).filter(
    action => action !== "OFFLINE_DRAMA" || can("reportOfflineDrama")
  );
});

/** `DRAMA` 举报 + 非超管时，可用动作只剩 `REJECT` —— 如实告诉运营为什么 */
const offlineDramaBlocked = computed(
  () => current.value?.targetType === "DRAMA" && !can("reportOfflineDrama")
);

function openHandle(row: ReportVo) {
  current.value = row;
  form.remark = "";
  /**
   * 预选第一个可用动作：单选组留空会让「确认处置」变成一次点了没反应的点击。
   * 默认值来自**过滤后**的列表，所以 `DRAMA` 举报对 `ADMIN` 会预选 `REJECT`。
   */
  form.action = availableActions.value[0] ?? "";
  dialogVisible.value = true;
}

/** 破坏性 / 不可逆的动作要二次确认；隐藏与驳回不必（前者可恢复，后者不动内容） */
const DESTRUCTIVE_ACTIONS: ReportAction[] = [
  "DELETE_COMMENT",
  "OFFLINE_DRAMA",
  "OFFLINE_EPISODE"
];

async function confirmIfNeeded(action: ReportAction): Promise<boolean> {
  if (!DESTRUCTIVE_ACTIONS.includes(action)) return true;
  try {
    await ElMessageBox.confirm(
      `${REPORT_ACTION[action].effect}。确认按此处置举报 #${current.value?.id}？`,
      "处置确认",
      {
        type: "warning",
        confirmButtonText: "确认处置",
        cancelButtonText: "取消"
      }
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * 把处置结果翻成**如实**的提示。
 *
 * ⚠️ `alreadyHandled` 是幂等命中（重复处置），**不是失败**；
 * `handledReports` 是本次一并结案的同目标举报数（契约 5.5 的一次处置多条）。
 * 两者可以同时成立（处置后同目标又产生了新的 `PENDING`）。
 */
function notifyOutcome(data?: HandleReportResultVo) {
  if (!data) {
    message("已提交处置", { type: "success" });
    return;
  }
  if (data.alreadyHandled) {
    message(
      data.handledReports > 0
        ? `该举报已处理过；本次一并结案了同目标新产生的 ${data.handledReports} 条待处理举报`
        : "该举报已处理，本次未重复处置（幂等，非错误）",
      { type: "warning" }
    );
    return;
  }
  const suffix = data.contentChanged
    ? ""
    : "（内容此前已是目标状态，未重复变更）";
  message(`已处置 ${data.handledReports} 条举报${suffix}`, { type: "success" });
}

async function submitHandle() {
  const row = current.value;
  if (!row || !form.action) return;

  // ⚠️ `remark` 必填且非空 —— 服务端 `@MinLength(1)`，空则 `10001`（HTTP 400）。
  //    这里前置拦住：参数校验类失败是框架级错误，提示不如自己给的直白。
  const remark = form.remark.trim();
  if (!remark) {
    message("处置备注必填：请写明「为什么这么处理」", { type: "warning" });
    return;
  }

  if (!(await confirmIfNeeded(form.action))) return;

  submitting.value = true;
  try {
    const res = await handleReport(row.id, { action: form.action, remark });
    // ⚠️ 业务失败也是 HTTP 200，必须判 `success`（漏判会静默无提示）
    if (!res?.success) {
      message(`${res?.message ?? "处置失败"}（${res?.code}）`, {
        type: "error"
      });
      // `21402` = 举报不存在（数据可能已被他人改动）→ 刷新列表
      if (res?.code === 21402) {
        dialogVisible.value = false;
        fetchList();
      }
      return;
    }
    dialogVisible.value = false;
    notifyOutcome(res.data);
    // 处置会连带改同目标的其他举报，列表状态必须重拉
    fetchList();
  } catch (e) {
    // ⚠️ 框架级失败（400/429/5xx）**不进**上面的分支，必须单独接住，
    //    否则表现为「点了没反应」
    message(httpErrorMessage(e), { type: "error" });
  } finally {
    submitting.value = false;
  }
}

/** 「已等待」标签的颜色分级：积压是举报通道最敏感的信号 */
function waitTagType(hours: number): "danger" | "warning" | "info" {
  if (hours >= 24) return "danger";
  if (hours >= 8) return "warning";
  return "info";
}

/** 处置弹层里的「被举报对象」摘要（`target` 可能为 `null`） */
function targetSummary(row: ReportVo): string {
  const t = row.target;
  if (!t) return `#${row.targetId}（目标已不存在）`;
  if (t.type === "COMMENT")
    return `评论 #${t.id}（${t.nickname || `#${t.userId}`}）`;
  if (t.type === "DRAMA") return `剧 #${t.id}《${t.title}》`;
  return `集 #${t.id}（${t.dramaTitle} 第 ${t.epNo} 集）`;
}

/**
 * 动作文案 / 说明的取值器。
 *
 * ⚠️ 写成函数而不是模板里直接 `REPORT_ACTION[form.action]`：`form.action` 的类型是
 * `ReportAction | ""`（空串 = 还没选），直接索引在 `vue-tsc` 下会报
 * 「`""` 不能作为索引类型」。函数把空串收口成 `—`。
 */
function actionLabel(action: ReportAction | ""): string {
  return action ? REPORT_ACTION[action].label : "—";
}

function actionEffect(action: ReportAction | ""): string {
  return action ? REPORT_ACTION[action].effect : "";
}
</script>

<template>
  <div class="p-4">
    <el-alert type="info" :closable="false" class="mb-3">
      <template #title>
        队列<b>按等待时长升序</b>（服务端排序，前端不重排，列上也不给排序）。同一目标
        （同一条评论 / 同一部剧 /
        同一集）的多条「待处理」举报会被<b>一次结案</b>。
        「下架整部剧」仅超级管理员可选；<b>已处理的举报再次提交是幂等成功</b>，
        页面会如实提示「该举报已处理」，不是错误。
      </template>
    </el-alert>

    <el-form :inline="true" @submit.prevent>
      <el-form-item label="状态">
        <el-select
          v-model="query.status"
          placeholder="全部"
          clearable
          class="w-[130px]"
        >
          <el-option
            v-for="o in toOptions(REPORT_STATUS)"
            :key="o.value"
            :label="o.label"
            :value="o.value"
          />
        </el-select>
      </el-form-item>
      <el-form-item label="目标类型">
        <el-select
          v-model="query.targetType"
          placeholder="全部"
          clearable
          class="w-[130px]"
        >
          <el-option
            v-for="o in toOptions(REPORT_TARGET_TYPE)"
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

    <el-table
      v-loading="loading"
      :data="list"
      border
      stripe
      row-key="id"
      class="mt-2"
    >
      <el-table-column prop="id" label="ID" width="70" />

      <el-table-column label="目标类型" width="100">
        <template #default="{ row }">
          <StatusTag kind="reportTarget" :value="row.targetType" />
        </template>
      </el-table-column>

      <!--
        ⚠️ `target` 可能是 `null`（多态 id 无外键，目标已被删除）——
           直接 `row.target.title` 会在整页白屏。三分支渲染。
      -->
      <el-table-column label="被举报目标" min-width="240">
        <template #default="{ row }">
          <span v-if="!row.target" class="text-gray-400">
            目标已不存在（#{{ row.targetId }}）—— 仍可结案，不能处置内容
          </span>
          <template v-else-if="row.target.type === 'COMMENT'">
            <div class="line-clamp-2">{{ row.target.content }}</div>
            <div class="text-xs text-gray-400">
              评论 #{{ row.target.id }} · 用户
              {{ row.target.nickname || `#${row.target.userId}` }}
            </div>
          </template>
          <template v-else-if="row.target.type === 'DRAMA'">
            <div>{{ row.target.title }}</div>
            <div class="text-xs text-gray-400">
              剧 #{{ row.target.id }} · {{ row.target.auditStatus }} /
              {{ row.target.shelfStatus }}
            </div>
          </template>
          <template v-else>
            <div>{{ row.target.dramaTitle }} · 第 {{ row.target.epNo }} 集</div>
            <div class="text-xs text-gray-400">
              集 #{{ row.target.id }} · {{ row.target.auditStatus }} /
              {{ row.target.shelfStatus }}
            </div>
          </template>
        </template>
      </el-table-column>

      <el-table-column label="举报原因" min-width="170">
        <template #default="{ row }">
          <div>{{ row.reason }}</div>
          <div
            v-if="row.description"
            class="truncate text-xs text-gray-400"
            :title="row.description ?? undefined"
          >
            {{ row.description }}
          </div>
        </template>
      </el-table-column>

      <el-table-column label="举报人" width="120" show-overflow-tooltip>
        <template #default="{ row }">
          {{ row.reporterNickname || `#${row.reporterId}` }}
        </template>
      </el-table-column>

      <el-table-column label="举报时间" width="170">
        <template #default="{ row }">{{ fmtTime(row.createdAt) }}</template>
      </el-table-column>

      <!--
        ⚠️ 时长用服务端算好的 `waitingHours`，**不要拿 createdAt 自己减**：
           那样会随本地时钟漂移，而且与列表排序口径（服务端 created_at ASC）不一致。
      -->
      <el-table-column label="已等待" width="110">
        <template #default="{ row }">
          <el-tag :type="waitTagType(row.waitingHours)" size="small">
            已等待 {{ row.waitingHours }} 小时
          </el-tag>
        </template>
      </el-table-column>

      <el-table-column label="状态" width="100">
        <template #default="{ row }">
          <StatusTag kind="reportStatus" :value="row.status" />
        </template>
      </el-table-column>

      <el-table-column label="处置记录" min-width="200">
        <template #default="{ row }">
          <template v-if="row.handlerId">
            <div>处理人：{{ row.handlerNickname || `#${row.handlerId}` }}</div>
            <div class="text-xs text-gray-400">
              {{ fmtTime(row.handledAt) }}
            </div>
            <div
              class="text-xs text-gray-500"
              :title="row.handleRemark ?? undefined"
            >
              {{ row.handleRemark }}
            </div>
          </template>
          <span v-else class="text-gray-400">—</span>
        </template>
      </el-table-column>

      <el-table-column label="操作" width="170" fixed="right">
        <template #default="{ row }">
          <!--
            ⚠️ **不按 status 禁用**：已处理的举报再次提交是幂等成功（契约 §六），
               运营需要能复查并重试。禁用这个按钮会把幂等路径藏起来。
          -->
          <el-button
            v-perms="CAP.interactionManage.perms"
            link
            type="primary"
            @click="openHandle(row)"
          >
            处置
          </el-button>
          <span v-if="row.status !== 'PENDING'" class="text-xs text-gray-400">
            已处理（可再次提交）
          </span>
        </template>
      </el-table-column>

      <template #empty>
        <span class="text-gray-400">没有符合条件的举报</span>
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

    <!-- ────────────────────────── 处置弹层 ────────────────────────── -->
    <el-dialog
      v-model="dialogVisible"
      :title="`处置举报 #${current?.id ?? ''}`"
      width="620px"
    >
      <template v-if="current">
        <el-descriptions :column="1" border size="small" class="mb-3">
          <el-descriptions-item label="被举报对象">
            <StatusTag kind="reportTarget" :value="current.targetType" />
            <span class="ml-2 text-gray-500">{{ targetSummary(current) }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="举报原因">
            {{ current.reason }}
            <span v-if="current.description" class="text-gray-400">
              · {{ current.description }}
            </span>
          </el-descriptions-item>
          <el-descriptions-item label="当前状态">
            <StatusTag kind="reportStatus" :value="current.status" />
            <span class="ml-2 text-xs text-gray-400">
              处置后同目标的其他「待处理」举报会一并结案
            </span>
          </el-descriptions-item>
        </el-descriptions>

        <el-form label-position="top">
          <el-form-item label="处置动作">
            <!-- 选项来自按目标类型过滤后的矩阵 —— 给错组合服务端回 21403 -->
            <el-radio-group v-model="form.action">
              <el-radio
                v-for="a in availableActions"
                :key="a"
                :value="a"
                class="mr-4"
              >
                {{ actionLabel(a) }}
              </el-radio>
            </el-radio-group>
            <div v-if="form.action" class="mt-1 text-xs text-gray-500">
              {{ actionEffect(form.action) }}
            </div>
            <!--
              ⚠️ 目标可能已被删除（多态 id 无外键）—— 服务端仍然允许结案，
                 但「隐藏 / 删除评论」这时不会改动任何内容，必须说清楚，
                 否则运营会以为已经把那条评论处置掉了（实际什么都没动）。
            -->
            <div v-if="!current.target" class="mt-1 text-xs text-orange-500">
              被举报目标已不存在：处置只会结案举报，不会改动任何内容。
            </div>
            <div
              v-if="offlineDramaBlocked"
              class="mt-1 text-xs text-orange-500"
            >
              「下架整部剧」仅超级管理员可执行，本账号只能「举报不成立」。
            </div>
          </el-form-item>

          <el-form-item>
            <template #label>
              <span>处置备注</span>
              <span class="ml-2 text-xs text-gray-400">
                必填。会记入举报处置记录（谁、何时、为什么），是最容易产生纠纷的环节
              </span>
            </template>
            <el-input
              v-model="form.remark"
              type="textarea"
              :rows="3"
              maxlength="512"
              show-word-limit
              placeholder="例如：评论含外链引流，已隐藏"
            />
          </el-form-item>
        </el-form>
      </template>

      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button
          type="primary"
          :loading="submitting"
          :disabled="!form.action || !form.remark.trim()"
          @click="submitHandle"
        >
          确认处置
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>
