<script setup lang="ts">
import { ref } from "vue";
import { ElMessageBox } from "element-plus";

import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import { fmtTime } from "@/utils/format";
import { usePagedList } from "@/hooks/usePagedList";
import { CAP } from "@/utils/capability";
import {
  deleteComment,
  listComments,
  updateCommentStatus,
  type AdminCommentVo,
  type CommentStatusVo,
  type ListCommentsQuery
} from "@/api/interaction";
import StatusTag from "../_shared/StatusTag.vue";
import { COMMENT_STATUS, toOptions } from "../_shared/dict";

/**
 * 评论管理（`GET /comments` + `PUT /comments/:id/status` + `DELETE /comments/:id`）。
 *
 * ## 三个状态、三个动作
 *
 * | 动作 | 接口 | 状态转移 | 计数 delta |
 * |---|---|---|---|
 * | 隐藏 | `PUT {status:"HIDDEN"}` | `NORMAL → HIDDEN` | **-1** |
 * | 恢复 | `PUT {status:"NORMAL"}` | `HIDDEN → NORMAL`，其次 `DELETED → NORMAL` | **+1** |
 * | 删除 | `DELETE`（软删） | `NORMAL → DELETED` | **-1** |
 * | 删除 | 同上 | `HIDDEN → DELETED` | **0**（隐藏时已扣过） |
 *
 * ⚠️ **`DELETED → HIDDEN` 是不存在的转移**：服务端直接抛 `21401`
 * （「评论已删除，不能隐藏」）—— 所以「隐藏」只给 `NORMAL` 的评论显示。
 *
 * ⚠️ 文案里**不要把 delta 说成「必定 -1」**：`HIDDEN → DELETED` 是 0，
 * 说错会让运营以为计数被吞了。真正的口径是「可见（`NORMAL`）评论数」。
 *
 * ## ⚠️ 计数由服务端按**转移**维护，前端不要自己加减
 *
 * 服务端用条件写（`updateMany where status = from`）+ 按转移给 delta，
 * 所以并发 / 重复点击 / 隐藏后再删 都不会双扣。响应里的 `changed: false`
 * 就是「幂等命中（当前已是目标态）」——**不是失败**，提示要如实说。
 */

const { loading, list, total, query, fetchList, onSearch, onReset } =
  usePagedList<AdminCommentVo, ListCommentsQuery>({
    fetcher: listComments,
    initialQuery: {
      page: 1,
      pageSize: 20,
      dramaId: undefined,
      episodeId: undefined,
      userId: undefined,
      status: undefined
    },
    fallbackMessage: "加载评论失败",
    // 刷新（F5）后回到原来的页码与筛选
    syncQueryToUrl: true,
    // ⚠️ 这三个 id 的默认值是 `undefined`，推断不出该转数字 —— 必须显式列出，
    //    否则刷新后输入框「值还在但请求里是字符串」（数字键 vs 字符串）
    numberKeys: ["page", "pageSize", "dramaId", "episodeId", "userId"]
  });

/**
 * 统一的接口调用：**两类失败都要接**。
 *
 * 业务失败是 HTTP 200（判 `success`），框架失败（400/429/5xx）是真的抛异常 ——
 * 只接一类会让另一类静默（表现为「点了没反应」）。
 */
async function call<T>(
  fn: () => Promise<
    { success?: boolean; message?: string; code?: number; data?: T } | undefined
  >,
  fallback: string
): Promise<{ ok: boolean; data?: T; code?: number }> {
  try {
    const res = await fn();
    if (!res?.success) {
      message(`${res?.message ?? fallback}（${res?.code}）`, { type: "error" });
      return { ok: false, code: res?.code };
    }
    return { ok: true, data: res.data, code: res?.code };
  } catch (e) {
    message(httpErrorMessage(e), { type: "error" });
    return { ok: false };
  }
}

/**
 * 幂等命中的统一提示。
 *
 * ⚠️ 用 `warning` 而不是 `error`：`changed === false` 表示「当前已经是目标状态」，
 * 服务端**成功返回**了 —— 报成错误会让运营以为操作失败而反复点击。
 */
function notifyChanged(
  data: CommentStatusVo | undefined,
  target: "HIDDEN" | "NORMAL" | "DELETED"
) {
  if (data?.changed === false) {
    const label = COMMENT_STATUS[target].label;
    message(`该评论已是「${label}」状态，未重复扣减计数（幂等）`, {
      type: "warning"
    });
    return;
  }
  if (target === "HIDDEN") {
    message("已隐藏：评论对用户不可见，评论数 -1", { type: "success" });
  } else if (target === "NORMAL") {
    message("已恢复：评论重新可见，评论数 +1", { type: "success" });
  } else {
    message("已删除（软删）：保留证据链，点赞关系已清理", { type: "success" });
  }
}

/** 隐藏 / 恢复。⚠️ `21401` = 评论不存在或状态不允许这条转移 → 刷新列表 */
async function setStatus(row: AdminCommentVo, status: "NORMAL" | "HIDDEN") {
  const r = await call<CommentStatusVo>(
    () => updateCommentStatus(row.id, status),
    status === "HIDDEN" ? "隐藏失败" : "恢复失败"
  );
  if (!r.ok) {
    if (r.code === 21401) fetchList();
    return;
  }
  notifyChanged(r.data, status);
  fetchList();
}

/**
 * 删除（软删）。**二次确认** —— 它不可从界面一键还原（要手工走「恢复」）。
 */
async function removeComment(row: AdminCommentVo) {
  try {
    await ElMessageBox.confirm(
      `删除评论 #${row.id}「${preview(row.content)}」？这是软删（DELETED，保留证据链）：` +
        `评论数按状态转移扣减、该评论的点赞关系一并清理。误删可以用「恢复」手工救回，` +
        `但恢复会让评论重新对用户可见 —— 明确要求删除的合规场景请慎用。`,
      "删除确认",
      { type: "warning", confirmButtonText: "删除", cancelButtonText: "取消" }
    );
  } catch {
    return;
  }
  const r = await call<CommentStatusVo>(
    () => deleteComment(row.id),
    "删除失败"
  );
  if (!r.ok) {
    if (r.code === 21401) fetchList();
    return;
  }
  notifyChanged(r.data, "DELETED");
  fetchList();
}

/** 打开删除确认时用不到的行内容预览（长度截断，避免弹层被长评论撑爆） */
const PREVIEW_MAX = 40;
function preview(content: string): string {
  return content.length > PREVIEW_MAX
    ? `${content.slice(0, PREVIEW_MAX)}…`
    : content;
}
</script>

<template>
  <div class="p-4">
    <el-alert type="info" :closable="false" class="mb-3">
      <template #title>
        评论区<b>不走先审后发</b>（产品决策）：评论发布即对用户可见，违规内容靠
        <b>屏蔽词过滤 + 用户举报 + 在这里处置</b>。处置<b>优先用「隐藏」</b>——
        它保留证据链且可恢复；「删除」是为明确要求删除的合规场景准备的。
        列表<b>包含</b>已隐藏 / 已删除的评论（证据链），用户端只看得到正常评论。
      </template>
    </el-alert>

    <el-form :inline="true" @submit.prevent>
      <el-form-item label="剧ID">
        <el-input-number
          v-model="query.dramaId"
          :min="1"
          :controls="false"
          placeholder="全部"
          class="w-[110px]"
        />
      </el-form-item>
      <el-form-item label="集ID">
        <el-input-number
          v-model="query.episodeId"
          :min="1"
          :controls="false"
          placeholder="全部"
          class="w-[110px]"
        />
      </el-form-item>
      <el-form-item label="用户ID">
        <el-input-number
          v-model="query.userId"
          :min="1"
          :controls="false"
          placeholder="全部"
          class="w-[110px]"
        />
      </el-form-item>
      <el-form-item label="状态">
        <el-select
          v-model="query.status"
          placeholder="全部"
          clearable
          class="w-[130px]"
        >
          <el-option
            v-for="o in toOptions(COMMENT_STATUS)"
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

      <el-table-column label="评论内容" min-width="240">
        <template #default="{ row }">
          <div class="line-clamp-2" :title="row.content">
            {{ row.content }}
          </div>
        </template>
      </el-table-column>

      <el-table-column label="所属剧 / 集" min-width="180">
        <template #default="{ row }">
          <div>{{ row.dramaTitle }}</div>
          <div class="text-xs text-gray-400">
            剧 #{{ row.dramaId }} · 第 {{ row.epNo }} 集
            <span v-if="row.episodeTitle">《{{ row.episodeTitle }}》</span>
            · 集 #{{ row.episodeId }}
          </div>
        </template>
      </el-table-column>

      <el-table-column label="用户" width="140" show-overflow-tooltip>
        <template #default="{ row }">
          {{ row.nickname || "—" }}
          <span class="text-xs text-gray-400">#{{ row.userId }}</span>
        </template>
      </el-table-column>

      <el-table-column prop="likeCount" label="点赞" width="70" align="right" />

      <el-table-column label="状态" width="100">
        <template #default="{ row }">
          <StatusTag kind="commentStatus" :value="row.status" />
        </template>
      </el-table-column>

      <el-table-column label="发布时间" width="170">
        <template #default="{ row }">{{ fmtTime(row.createdAt) }}</template>
      </el-table-column>

      <el-table-column label="操作" width="190" fixed="right">
        <template #default="{ row }">
          <!--
            ⚠️ 「隐藏」只给 NORMAL：`DELETED → HIDDEN` 不在契约的 delta 表里，
               服务端会抛 21401 —— 显示出来就是一个点了必失败的入口。
               反之 HIDDEN 行显示「隐藏」是幂等命中，没必要给入口。
          -->
          <el-button
            v-if="row.status === 'NORMAL'"
            v-perms="CAP.interactionManage.perms"
            link
            type="primary"
            @click="setStatus(row, 'HIDDEN')"
          >
            隐藏
          </el-button>

          <!-- 恢复同时覆盖 HIDDEN → NORMAL 与 DELETED → NORMAL（服务端两条都认） -->
          <el-button
            v-if="row.status !== 'NORMAL'"
            v-perms="CAP.interactionManage.perms"
            link
            type="success"
            @click="setStatus(row, 'NORMAL')"
          >
            恢复
          </el-button>

          <el-button
            v-if="row.status !== 'DELETED'"
            v-perms="CAP.interactionManage.perms"
            link
            type="danger"
            @click="removeComment(row)"
          >
            删除
          </el-button>

          <span v-if="row.status === 'DELETED'" class="text-xs text-gray-400">
            已软删
          </span>
        </template>
      </el-table-column>

      <template #empty>
        <span class="text-gray-400">没有符合条件的评论</span>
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
