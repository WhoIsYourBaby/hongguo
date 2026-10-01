<script setup lang="ts">
import { ref, reactive } from "vue";
import { ElMessageBox } from "element-plus";
import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import { fmtTime } from "@/utils/format";
import { usePagedList } from "@/hooks/usePagedList";
import { CAP } from "@/utils/capability";
import {
  createTag,
  deleteTag,
  listTags,
  updateTag,
  type CreateTagPayload,
  type ListTaxonomyQuery,
  type TagVo
} from "@/api/taxonomy";
import type { EnabledStatus } from "@/api/enums";
import StatusTag from "../_shared/StatusTag.vue";
import { ENABLED_STATUS, toOptions } from "../_shared/dict";

/**
 * 标签管理。与分类同构，少一个 `icon`。
 *
 * ⚠️ **标签不能重名**是**服务端查的**（`20419`）——
 * `tag.name` 有 unique 约束但撞了是 `P2002`（500），所以服务端显式查重，
 * 前端只管把错误文案展示出来。
 */

const { loading, list, total, query, fetchList, onSearch, onReset } =
  usePagedList<TagVo, ListTaxonomyQuery>({
    fetcher: listTags,
    initialQuery: { page: 1, pageSize: 20, keyword: "", status: undefined }
  });

const dialogVisible = ref(false);
const submitting = ref(false);
const editing = ref<TagVo | null>(null);
const form = reactive<CreateTagPayload>({ name: "", sort: 0 });
const formRef = ref();

const rules = {
  name: [
    { required: true, message: "请输入标签名称", trigger: "blur" },
    { min: 1, max: 32, message: "长度需在 1–32 字符之间", trigger: "blur" }
  ]
};

function openCreate() {
  editing.value = null;
  Object.assign(form, { name: "", sort: 0 });
  dialogVisible.value = true;
}

function openEdit(row: TagVo) {
  editing.value = row;
  Object.assign(form, { name: row.name, sort: row.sort });
  dialogVisible.value = true;
}

async function onSubmit() {
  await formRef.value?.validate();
  submitting.value = true;
  try {
    const payload: CreateTagPayload = { name: form.name, sort: form.sort };
    const res = editing.value
      ? await updateTag(editing.value.id, payload)
      : await createTag(payload);

    if (!res?.success) {
      message(`${res?.message ?? "保存失败"}（${res?.code}）`, {
        type: "error"
      });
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

async function toggleStatus(row: TagVo) {
  const next: EnabledStatus = row.status === "ENABLED" ? "DISABLED" : "ENABLED";
  const res = await updateTag(row.id, { status: next });
  if (!res?.success) {
    message(`${res?.message ?? "操作失败"}（${res?.code}）`, { type: "error" });
    return;
  }
  message(next === "ENABLED" ? "已启用" : "已禁用", { type: "success" });
  fetchList();
}

async function onDelete(row: TagVo) {
  try {
    await ElMessageBox.confirm(`确定删除标签「${row.name}」吗？`, "删除确认", {
      type: "warning",
      confirmButtonText: "删除",
      cancelButtonText: "取消"
    });
  } catch {
    return;
  }
  const res = await deleteTag(row.id);
  if (!res?.success) {
    message(`${res?.message ?? "删除失败"}（${res?.code}）`, { type: "error" });
    return;
  }
  message("已删除", { type: "success" });
  fetchList();
}
</script>

<template>
  <div class="p-4">
    <el-form :inline="true" @submit.prevent>
      <el-form-item label="名称">
        <el-input
          v-model="query.keyword"
          placeholder="标签名称"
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
        v-perms="CAP.tagWrite.perms"
        type="primary"
        @click="openCreate"
      >
        新增标签
      </el-button>
    </div>

    <el-table v-loading="loading" :data="list" border stripe>
      <el-table-column prop="id" label="ID" width="70" />
      <el-table-column prop="name" label="名称" min-width="160" />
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
            v-perms="CAP.tagWrite.perms"
            link
            type="primary"
            @click="openEdit(row)"
          >
            编辑
          </el-button>
          <el-button
            v-perms="CAP.tagWrite.perms"
            link
            type="warning"
            @click="toggleStatus(row)"
          >
            {{ row.status === "ENABLED" ? "禁用" : "启用" }}
          </el-button>
          <el-tooltip
            :disabled="row.dramaCount === 0"
            content="该标签下仍有剧，无法删除；如需下线请改为「禁用」"
            placement="top"
          >
            <span>
              <el-button
                v-perms="CAP.tagWrite.perms"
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

    <el-dialog
      v-model="dialogVisible"
      :title="editing ? '编辑标签' : '新增标签'"
      width="440px"
      destroy-on-close
    >
      <el-form ref="formRef" :model="form" :rules="rules" label-width="80px">
        <el-form-item label="名称" prop="name">
          <el-input v-model="form.name" maxlength="32" show-word-limit />
        </el-form-item>
        <el-form-item label="排序" prop="sort">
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
