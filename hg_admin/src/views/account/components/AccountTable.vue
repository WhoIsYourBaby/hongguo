<script setup lang="ts">
import { ref, reactive, computed, onMounted } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { message } from "@/utils/message";

import AccountFormDialog from "./AccountFormDialog.vue";
import ResetPasswordDialog from "./ResetPasswordDialog.vue";
import CreatorStatsDialog from "./CreatorStatsDialog.vue";
import {
  accountApi,
  type AccountKind,
  type AccountVo,
  type AccountStatus
} from "@/api/admin-account";

/**
 * 账号列表。创作者与管理员共用 —— 两者除「统计」入口外完全同构。
 *
 * 复制两份的话，将来改一处必然漏另一处。而这两个页面管的是**凭据**，
 * 漏改的后果不是「样式不一致」。
 */
const props = defineProps<{ kind: AccountKind }>();

const isCreator = computed(() => props.kind === "creator");
const api = computed(() => accountApi[props.kind]);
const label = computed(() => (isCreator.value ? "创作者" : "管理员"));

const loading = ref(false);
const list = ref<AccountVo[]>([]);

const query = reactive({
  keyword: "",
  status: undefined as AccountStatus | undefined,
  page: 1,
  pageSize: 20
});
const total = ref(0);

const formVisible = ref(false);
const formRow = ref<AccountVo | null>(null);
const pwdVisible = ref(false);
const pwdRow = ref<AccountVo | null>(null);
const statsVisible = ref(false);
const statsRow = ref<AccountVo | null>(null);

async function fetchList() {
  loading.value = true;
  try {
    const res = await api.value.list({
      page: query.page,
      pageSize: query.pageSize,
      keyword: query.keyword || undefined,
      status: query.status
    });

    if (res?.success && res.data) {
      list.value = res.data.list;
      total.value = res.data.total;
      /**
       * ⚠️ **服务端返回的是 `page`，不是 `currentPage`。**
       *
       * 模板既有的页面（`views/system/user/utils/hook.tsx`）读的是
       * `data.currentPage` —— 那是照着 mock 的响应抄的。
       * 照抄到这里，分页器会永远停在第一页，而且**不报任何错**。
       */
      query.page = res.data.page;
      query.pageSize = res.data.pageSize;
    } else {
      // 业务失败（20102 无权限 / 20303 等）—— 服务端 message 可直接展示
      list.value = [];
      total.value = 0;
      message(res?.message || "加载失败", { type: "error" });
    }
  } catch (error: any) {
    // ⚠️ 框架级失败走 HTTP 错误，不进上面的分支，必须接住
    list.value = [];
    total.value = 0;
    message(httpErrorMessage(error), { type: "error" });
  } finally {
    loading.value = false;
  }
}

/** 把 HTTP 层错误也转成可读文案 —— 否则表现为「点了没反应」 */
function httpErrorMessage(error: any): string {
  const body = error?.response?.data;
  if (body?.message) return `${body.message}（${body.code}）`;
  const status = error?.response?.status;
  if (status) return `请求失败（HTTP ${status}）`;
  return "无法连接服务器，请确认后端已启动";
}

function onSearch() {
  query.page = 1; // 换了筛选条件要回到第一页，否则可能停在空页
  fetchList();
}

function onReset() {
  query.keyword = "";
  query.status = undefined;
  onSearch();
}

function openCreate() {
  formRow.value = null;
  formVisible.value = true;
}

function openEdit(row: AccountVo) {
  formRow.value = row;
  formVisible.value = true;
}

function openResetPassword(row: AccountVo) {
  pwdRow.value = row;
  pwdVisible.value = true;
}

function openStats(row: AccountVo) {
  statsRow.value = row;
  statsVisible.value = true;
}

/**
 * 禁用 / 启用。
 *
 * ⚠️ **是「禁用」不是「删除」** —— 服务端不存在物理删除后台账号的操作
 * （`drama.creatorId` 是外键，删了作品归属就悬空）。文案上也不要说「删除」。
 */
async function toggleStatus(row: AccountVo) {
  const next: AccountStatus = row.status === "ACTIVE" ? "DISABLED" : "ACTIVE";
  const verb = next === "DISABLED" ? "禁用" : "启用";

  try {
    await ElMessageBox.confirm(
      next === "DISABLED"
        ? `禁用后该${label.value}将无法登录后台，但其已上线的作品保持可见可播。`
        : `确认启用「${row.nickname}」？`,
      `确认${verb}`,
      { type: "warning", confirmButtonText: `确认${verb}` }
    );
  } catch {
    return; // 用户取消
  }

  try {
    const res = await api.value.updateStatus(row.id, next);
    if (res?.success) {
      message(`已${verb}`, { type: "success" });
      fetchList();
    } else if (res?.code === 20303) {
      // 账号可能已被他人删除/改变，刷新列表让界面回到真实状态
      message(res.message || "账号不存在", { type: "error" });
      fetchList();
    } else {
      message(res?.message || `${verb}失败`, { type: "error" });
    }
  } catch (error: any) {
    message(httpErrorMessage(error), { type: "error" });
  }
}

/** 新增/编辑/重置密码成功后由子组件回调 */
function onMutated() {
  fetchList();
}

function fmtTime(v: string | null): string {
  if (!v) return "—";
  return String(v).replace("T", " ").slice(0, 19);
}

onMounted(fetchList);
defineExpose({ fetchList });
</script>

<template>
  <div class="p-4">
    <!-- 筛选 -->
    <el-form :inline="true" @submit.prevent>
      <el-form-item label="关键词">
        <el-input
          v-model="query.keyword"
          placeholder="用户名 / 昵称"
          clearable
          class="w-[200px]"
          @keyup.enter="onSearch"
        />
      </el-form-item>
      <el-form-item label="状态">
        <el-select
          v-model="query.status"
          placeholder="全部"
          clearable
          class="w-[140px]"
        >
          <el-option label="启用" value="ACTIVE" />
          <el-option label="禁用" value="DISABLED" />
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
      <!-- 整个页面已是超管专属，这里是双保险：权限串变了按钮会自己消失 -->
      <el-button
        v-perms="['account:manage']"
        type="primary"
        @click="openCreate"
      >
        新增{{ label }}
      </el-button>
    </div>

    <el-table v-loading="loading" :data="list" border stripe>
      <el-table-column prop="id" label="ID" width="70" />
      <el-table-column prop="username" label="用户名" min-width="140" />
      <el-table-column prop="nickname" label="昵称" min-width="140" />
      <el-table-column prop="remark" label="备注" min-width="140">
        <template #default="{ row }">{{ row.remark || "—" }}</template>
      </el-table-column>
      <el-table-column label="状态" width="100">
        <template #default="{ row }">
          <el-tag :type="row.status === 'ACTIVE' ? 'success' : 'danger'">
            {{ row.status === "ACTIVE" ? "启用" : "禁用" }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="创建时间" width="170">
        <template #default="{ row }">{{ fmtTime(row.createdAt) }}</template>
      </el-table-column>
      <el-table-column label="最后登录" width="170">
        <template #default="{ row }">{{ fmtTime(row.lastLoginAt) }}</template>
      </el-table-column>
      <el-table-column label="操作" width="290" fixed="right">
        <template #default="{ row }">
          <el-button link type="primary" @click="openEdit(row)">
            编辑
          </el-button>
          <el-button
            v-if="isCreator"
            link
            type="primary"
            @click="openStats(row)"
          >
            统计
          </el-button>
          <el-button link type="primary" @click="toggleStatus(row)">
            {{ row.status === "ACTIVE" ? "禁用" : "启用" }}
          </el-button>
          <!--
            ⚠️ 已禁用的账号不允许重置密码（服务端返回 20305）。
            前端提前置灰，省一次注定失败的往返，也让规则可见。
          -->
          <el-tooltip
            :disabled="row.status === 'ACTIVE'"
            content="请先启用该账号"
            placement="top"
          >
            <span>
              <el-button
                link
                type="primary"
                :disabled="row.status !== 'ACTIVE'"
                @click="openResetPassword(row)"
              >
                重置密码
              </el-button>
            </span>
          </el-tooltip>
        </template>
      </el-table-column>
      <template #empty>暂无数据</template>
    </el-table>

    <el-pagination
      v-model:current-page="query.page"
      v-model:page-size="query.pageSize"
      class="mt-4 justify-end"
      :total="total"
      :page-sizes="[10, 20, 50, 100]"
      layout="total, sizes, prev, pager, next, jumper"
      @current-change="fetchList"
      @size-change="onSearch"
    />

    <AccountFormDialog
      v-model:visible="formVisible"
      :kind="kind"
      :row="formRow"
      @success="onMutated"
    />
    <ResetPasswordDialog
      v-model:visible="pwdVisible"
      :kind="kind"
      :row="pwdRow"
      @success="onMutated"
    />
    <CreatorStatsDialog
      v-if="isCreator"
      v-model:visible="statsVisible"
      :row="statsRow"
    />
  </div>
</template>
