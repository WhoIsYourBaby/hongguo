<script setup lang="ts">
import { ref, reactive } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import { fmtTime } from "@/utils/format";
import { usePagedList } from "@/hooks/usePagedList";
import { CAP } from "@/utils/capability";
import {
  createCategory,
  deleteCategory,
  listCategories,
  updateCategory,
  type CategoryVo,
  type CreateCategoryPayload,
  type ListTaxonomyQuery
} from "@/api/taxonomy";
import type { EnabledStatus } from "@/api/enums";
import StatusTag from "../_shared/StatusTag.vue";
import { toOptions, ENABLED_STATUS } from "../_shared/dict";

/**
 * 分类管理。
 *
 * ⚠️ **两件事在 UI 上要说清楚**（都是 `b03` 的业务规则，不解释的话运营会以为坏了）：
 *
 * 1. **被引用的分类删不掉**（`20408`）—— 服务端提前给了 `dramaCount`，
 *    所以 `> 0` 时删除按钮**直接置灰**，而不是让运营点一次失败一次。
 * 2. **删不掉的正确出路是「禁用」** —— 已上线剧的 `categoryId` 不可编辑，
 *    引用**不会随时间消失**。禁用的 tooltip 里要写明这一点。
 */

const { loading, list, total, query, fetchList, onSearch, onReset } =
  usePagedList<CategoryVo, ListTaxonomyQuery>({
    fetcher: listCategories,
    initialQuery: { page: 1, pageSize: 20, keyword: "", status: undefined }
  });

// ────────────────────────── 新增 / 编辑 ──────────────────────────

const dialogVisible = ref(false);
const submitting = ref(false);
/** `null` = 新增 */
const editing = ref<CategoryVo | null>(null);
const form = reactive<CreateCategoryPayload>({ name: "", icon: "", sort: 0 });
const formRef = ref();

const rules = {
  name: [
    { required: true, message: "请输入分类名称", trigger: "blur" },
    { min: 1, max: 32, message: "长度需在 1–32 字符之间", trigger: "blur" }
  ]
};

function openCreate() {
  editing.value = null;
  Object.assign(form, { name: "", icon: "", sort: 0 });
  dialogVisible.value = true;
}

function openEdit(row: CategoryVo) {
  editing.value = row;
  Object.assign(form, {
    name: row.name,
    icon: row.icon ?? "",
    sort: row.sort
  });
  dialogVisible.value = true;
}

async function onSubmit() {
  await formRef.value?.validate();
  submitting.value = true;
  try {
    const payload: CreateCategoryPayload = {
      name: form.name,
      icon: form.icon || undefined,
      sort: form.sort
    };

    const res = editing.value
      ? await updateCategory(editing.value.id, payload)
      : await createCategory(payload);

    if (!res?.success) {
      // ⚠️ `20419`（重名）能唯一确定是 `name` 字段，标到输入框上；
      //    其余一律用服务端文案 —— 硬猜字段会让提示标在错误的位置
      const msg = `${res?.message ?? "保存失败"}（${res?.code}）`;
      message(msg, { type: "error" });
      return;
    }

    message(editing.value ? "已保存" : "已创建", { type: "success" });
    dialogVisible.value = false;
    fetchList();
  } catch (e) {
    message(httpErrorMessage(e), { type: "error" });
  } finally {
    submitting.value = false;
  }
}

// ────────────────────────── 启用 / 禁用 ──────────────────────────

async function toggleStatus(row: CategoryVo) {
  const next: EnabledStatus = row.status === "ENABLED" ? "DISABLED" : "ENABLED";
  const res = await updateCategory(row.id, { status: next });
  if (!res?.success) {
    message(`${res?.message ?? "操作失败"}（${res?.code}）`, { type: "error" });
    return;
  }
  message(next === "ENABLED" ? "已启用" : "已禁用", { type: "success" });
  fetchList();
}

// ────────────────────────── 删除 ──────────────────────────

async function onDelete(row: CategoryVo) {
  try {
    await ElMessageBox.confirm(
      `确定删除分类「${row.name}」吗？此操作不可撤销。`,
      "删除确认",
      { type: "warning", confirmButtonText: "删除", cancelButtonText: "取消" }
    );
  } catch {
    return; // 用户取消
  }

  const res = await deleteCategory(row.id);
  if (!res?.success) {
    // `20408` —— 服务端的 message 已经写明「仍有 N 部剧，如需下线请改为禁用」
    message(`${res?.message ?? "删除失败"}（${res?.code}）`, { type: "error" });
    return;
  }
  message("已删除", { type: "success" });
  fetchList();
}
</script>

<template>
  <div class="p-4">
    <!-- 筛选 -->
    <el-form :inline="true" @submit.prevent>
      <el-form-item label="名称">
        <el-input
          v-model="query.keyword"
          placeholder="分类名称"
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
          <el-option
            v-for="o in toOptions(ENABLED_STATUS)"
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
        v-perms="CAP.categoryWrite.perms"
        type="primary"
        @click="openCreate"
      >
        新增分类
      </el-button>
    </div>

    <el-table v-loading="loading" :data="list" border stripe>
      <el-table-column prop="id" label="ID" width="70" />
      <el-table-column prop="name" label="名称" min-width="140" />
      <el-table-column prop="sort" label="排序" width="90" />
      <el-table-column label="引用剧数" width="110">
        <template #default="{ row }">
          <span :class="row.dramaCount > 0 ? 'text-orange-500' : ''">
            {{ row.dramaCount }}
          </span>
        </template>
      </el-table-column>
      <el-table-column label="状态" width="90">
        <template #default="{ row }">
          <StatusTag kind="enabled" :value="row.status" />
        </template>
      </el-table-column>
      <el-table-column label="创建时间" width="170">
        <template #default="{ row }">{{ fmtTime(row.createdAt) }}</template>
      </el-table-column>

      <el-table-column label="操作" width="200" fixed="right">
        <template #default="{ row }">
          <el-button
            v-perms="CAP.categoryWrite.perms"
            link
            type="primary"
            @click="openEdit(row)"
          >
            编辑
          </el-button>

          <el-button
            v-perms="CAP.categoryWrite.perms"
            link
            type="warning"
            @click="toggleStatus(row)"
          >
            {{ row.status === "ENABLED" ? "禁用" : "启用" }}
          </el-button>

          <!--
            ⚠️ 被引用时**置灰而不是隐藏** —— 隐藏会让运营以为「这个分类没有删除功能」，
               而置灰 + tooltip 能告诉他「为什么不能删、该怎么替代」。
               抄 `AccountTable.vue` 的「el-tooltip 包 span 包 el-button」形态：
               `v-perms` 做的是 removeChild，直接加在 el-button 上在 v-for 里是安全的，
               但 tooltip 需要 span 才能承载 disabled 的 button。
          -->
          <el-tooltip
            :disabled="row.dramaCount === 0"
            content="该分类下仍有剧，无法删除；如需下线请改为「禁用」"
            placement="top"
          >
            <span>
              <el-button
                v-perms="CAP.categoryWrite.perms"
                link
                type="danger"
                :disabled="row.dramaCount > 0"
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

    <!-- 新增 / 编辑 -->
    <el-dialog
      v-model="dialogVisible"
      :title="editing ? '编辑分类' : '新增分类'"
      width="480px"
      destroy-on-close
    >
      <el-form ref="formRef" :model="form" :rules="rules" label-width="80px">
        <el-form-item label="名称" prop="name">
          <el-input v-model="form.name" maxlength="32" show-word-limit />
        </el-form-item>
        <el-form-item label="图标" prop="icon">
          <el-input v-model="form.icon" placeholder="可选" maxlength="512" />
        </el-form-item>
        <el-form-item label="排序" prop="sort">
          <!-- ⚠️ 本表的 sort 是**展示位**（小的在前），与 drama.sort 的加权方向相反 -->
          <el-input-number v-model="form.sort" :min="-9999" :max="9999" />
          <span class="ml-2 text-xs text-gray-400">数字小的排在前面</span>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="submitting" @click="onSubmit">
          确定
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>
