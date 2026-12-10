<script setup lang="ts">
import { ref, reactive, computed, watch } from "vue";
import { ElMessageBox } from "element-plus";
import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import { fmtTime } from "@/utils/format";
import { usePagedList } from "@/hooks/usePagedList";
import { CAP } from "@/utils/capability";
import {
  createBanner,
  deleteBanner,
  listBanners,
  updateBanner,
  type BannerVo,
  type CreateBannerPayload,
  type ListBannersQuery
} from "@/api/banner";
import type { BannerPosition, EnabledStatus, LinkType } from "@/api/enums";
import StatusTag from "../_shared/StatusTag.vue";
import {
  BANNER_POSITION,
  ENABLED_STATUS,
  LINK_TYPE,
  toOptions
} from "../_shared/dict";

/**
 * 运营位管理。
 *
 * ⚠️ **`linkType` 与 `linkValue` 是一对**，服务端会校验一致性（`20421`）：
 * · `NONE`  → `linkValue` 必须为空
 * · `DRAMA` → 必须是**存在**的剧 id
 * · `URL`   → 必须是 `http(s)://`
 *
 * 表单要**联动**（选 `NONE` 就清空输入框），别让运营填完了才被告知不合法。
 *
 * ⚠️ 反过来，服务端对「`linkType` 改成 `NONE`」有特判：**会自动清空 `linkValue`**。
 * 所以「把带链接的 banner 改成纯图片」只传 `linkType` 一个字段就行 ——
 * 这也是为什么编辑时**不预填旧的 `linkValue` 到 `NONE` 场景里**。
 */

const { loading, list, total, query, fetchList, onSearch, onReset } =
  usePagedList<BannerVo, ListBannersQuery>({
    fetcher: listBanners,
    initialQuery: {
      page: 1,
      pageSize: 20,
      position: undefined,
      status: undefined,
      linkType: undefined
    }
  });

// ────────────────────────── 新增 / 编辑 ──────────────────────────

interface FormState {
  title: string;
  image: string;
  position: BannerPosition;
  linkType: LinkType;
  linkValue: string;
  sort: number;
  status: EnabledStatus;
  /** `el-date-picker` 用 `Date`，提交时转 ISO 字符串 */
  range: [Date, Date] | null;
}

const dialogVisible = ref(false);
const submitting = ref(false);
const editing = ref<BannerVo | null>(null);
const formRef = ref();

const form = reactive<FormState>({
  title: "",
  image: "",
  position: "HOME",
  linkType: "NONE",
  linkValue: "",
  sort: 0,
  status: "ENABLED",
  range: null
});

const isNone = computed(() => form.linkType === "NONE");

/** ⚠️ 联动：切到 `NONE` 时**清空并禁用**输入框，避免提交一个自相矛盾的组合 */
watch(
  () => form.linkType,
  v => {
    if (v === "NONE") form.linkValue = "";
  }
);

const linkPlaceholder = computed(() => {
  switch (form.linkType) {
    case "DRAMA":
      return "输入剧 id（数字），服务端会校验该剧是否存在";
    case "URL":
      return "https://example.com/activity";
    default:
      return "";
  }
});

const rules = {
  title: [
    { required: true, message: "请输入标题", trigger: "blur" },
    { min: 1, max: 128, message: "长度需在 1–128 字符之间", trigger: "blur" }
  ],
  image: [{ required: true, message: "请输入图片路径", trigger: "blur" }]
};

function openCreate() {
  editing.value = null;
  Object.assign(form, {
    title: "",
    image: "",
    position: "HOME" as BannerPosition,
    linkType: "NONE" as LinkType,
    linkValue: "",
    sort: 0,
    status: "ENABLED" as EnabledStatus,
    range: null
  });
  dialogVisible.value = true;
}

function openEdit(row: BannerVo) {
  editing.value = row;
  Object.assign(form, {
    title: row.title,
    image: row.image,
    position: row.position,
    linkType: row.linkType,
    linkValue: row.linkValue ?? "",
    sort: row.sort,
    status: row.status,
    range:
      row.startAt && row.endAt
        ? ([new Date(row.startAt), new Date(row.endAt)] as [Date, Date])
        : null
  });
  dialogVisible.value = true;
}

async function onSubmit() {
  await formRef.value?.validate();
  submitting.value = true;
  try {
    const payload: CreateBannerPayload = {
      title: form.title,
      image: form.image,
      position: form.position,
      linkType: form.linkType,
      // ⚠️ `NONE` 时不传 —— 传空串会被服务端判成「填了跳转值」（20421）
      linkValue: isNone.value ? undefined : form.linkValue || undefined,
      sort: form.sort,
      status: form.status,
      startAt: form.range?.[0]?.toISOString(),
      endAt: form.range?.[1]?.toISOString()
    };

    const res = editing.value
      ? await updateBanner(editing.value.id, payload)
      : await createBanner(payload);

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

async function toggleStatus(row: BannerVo) {
  const next: EnabledStatus = row.status === "ENABLED" ? "DISABLED" : "ENABLED";
  const res = await updateBanner(row.id, { status: next });
  if (!res?.success) {
    message(`${res?.message ?? "操作失败"}（${res?.code}）`, { type: "error" });
    return;
  }
  message(next === "ENABLED" ? "已启用" : "已禁用", { type: "success" });
  fetchList();
}

async function onDelete(row: BannerVo) {
  try {
    await ElMessageBox.confirm(
      `确定删除运营位「${row.title}」吗？`,
      "删除确认",
      {
        type: "warning",
        confirmButtonText: "删除",
        cancelButtonText: "取消"
      }
    );
  } catch {
    return;
  }
  const res = await deleteBanner(row.id);
  if (!res?.success) {
    message(`${res?.message ?? "删除失败"}（${res?.code}）`, { type: "error" });
    return;
  }
  message("已删除", { type: "success" });
  fetchList();
}

/** 时间窗展示：两边都空 = 长期有效 */
function fmtWindow(row: BannerVo): string {
  if (!row.startAt && !row.endAt) return "长期有效";
  return `${row.startAt ? fmtTime(row.startAt) : "立即"} ~ ${
    row.endAt ? fmtTime(row.endAt) : "长期"
  }`;
}
</script>

<template>
  <div class="p-4">
    <el-form :inline="true" @submit.prevent>
      <el-form-item label="位置">
        <el-select
          v-model="query.position"
          placeholder="全部"
          clearable
          class="w-[140px]"
        >
          <el-option
            v-for="o in toOptions(BANNER_POSITION)"
            :key="o.value"
            :label="o.label"
            :value="o.value"
          />
        </el-select>
      </el-form-item>
      <el-form-item label="跳转">
        <el-select
          v-model="query.linkType"
          placeholder="全部"
          clearable
          class="w-[140px]"
        >
          <el-option
            v-for="o in toOptions(LINK_TYPE)"
            :key="o.value"
            :label="o.label"
            :value="o.value"
          />
        </el-select>
      </el-form-item>
      <el-form-item label="状态">
        <el-select
          v-model="query.status"
          placeholder="全部"
          clearable
          class="w-[120px]"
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
        v-perms="CAP.bannerWrite.perms"
        type="primary"
        @click="openCreate"
      >
        新增运营位
      </el-button>
    </div>

    <el-table v-loading="loading" :data="list" border stripe>
      <el-table-column prop="id" label="ID" width="70" />
      <el-table-column prop="title" label="标题" min-width="160" />
      <el-table-column label="位置" width="90">
        <template #default="{ row }">
          <StatusTag kind="bannerPosition" :value="row.position" />
        </template>
      </el-table-column>
      <el-table-column label="跳转" width="100">
        <template #default="{ row }">
          <StatusTag kind="linkType" :value="row.linkType" />
        </template>
      </el-table-column>
      <el-table-column label="跳转值" min-width="160">
        <template #default="{ row }">
          <span class="text-xs">{{ row.linkValue || "—" }}</span>
        </template>
      </el-table-column>
      <el-table-column prop="sort" label="排序" width="80" />
      <el-table-column label="投放窗口" min-width="260">
        <template #default="{ row }">
          <span class="text-xs">{{ fmtWindow(row) }}</span>
        </template>
      </el-table-column>
      <el-table-column label="状态" width="90">
        <template #default="{ row }">
          <StatusTag kind="enabled" :value="row.status" />
        </template>
      </el-table-column>

      <el-table-column label="操作" width="160" fixed="right">
        <template #default="{ row }">
          <el-button
            v-perms="CAP.bannerWrite.perms"
            link
            type="primary"
            @click="openEdit(row)"
          >
            编辑
          </el-button>
          <el-button
            v-perms="CAP.bannerWrite.perms"
            link
            type="warning"
            @click="toggleStatus(row)"
          >
            {{ row.status === "ENABLED" ? "禁用" : "启用" }}
          </el-button>
          <el-button
            v-perms="CAP.bannerWrite.perms"
            link
            type="danger"
            @click="onDelete(row)"
          >
            删除
          </el-button>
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
      :title="editing ? '编辑运营位' : '新增运营位'"
      width="560px"
      destroy-on-close
    >
      <el-form ref="formRef" :model="form" :rules="rules" label-width="90px">
        <el-form-item label="标题" prop="title">
          <el-input v-model="form.title" maxlength="128" show-word-limit />
        </el-form-item>

        <el-form-item label="图片" prop="image">
          <el-input
            v-model="form.image"
            placeholder="桶内路径，如 banner/new-year.jpg"
          />
          <div class="mt-1 text-xs text-gray-400">
            ⚠️ 必须是桶内 `banner/` 目录下的文件，服务端会**真的去问 COS
            这个对象在不在**；外域地址会被拒。
          </div>
        </el-form-item>

        <el-form-item label="位置" prop="position">
          <el-select v-model="form.position" class="w-full">
            <el-option
              v-for="o in toOptions(BANNER_POSITION)"
              :key="o.value"
              :label="o.label"
              :value="o.value"
            />
          </el-select>
        </el-form-item>

        <el-form-item label="跳转类型" prop="linkType">
          <el-select v-model="form.linkType" class="w-full">
            <el-option
              v-for="o in toOptions(LINK_TYPE)"
              :key="o.value"
              :label="o.label"
              :value="o.value"
            />
          </el-select>
        </el-form-item>

        <!-- ⚠️ `NONE` 时禁用并清空 —— 让自相矛盾的组合**填不出来**，
             而不是等提交后被 20421 打回来 -->
        <el-form-item v-if="!isNone" label="跳转值" prop="linkValue">
          <el-input
            v-model="form.linkValue"
            :placeholder="linkPlaceholder"
            maxlength="512"
          />
        </el-form-item>

        <el-form-item label="投放窗口">
          <el-date-picker
            v-model="form.range"
            type="datetimerange"
            range-separator="至"
            start-placeholder="立即生效"
            end-placeholder="长期有效"
            class="w-full"
          />
          <div class="mt-1 text-xs text-gray-400">
            留空 = 立即生效且长期有效；结束时间必须晚于开始时间。
          </div>
        </el-form-item>

        <el-form-item label="排序" prop="sort">
          <el-input-number v-model="form.sort" :min="-9999" :max="9999" />
          <span class="ml-2 text-xs text-gray-400">数字小的排在前面</span>
        </el-form-item>

        <el-form-item label="状态" prop="status">
          <el-radio-group v-model="form.status">
            <el-radio value="ENABLED">启用</el-radio>
            <el-radio value="DISABLED">禁用</el-radio>
          </el-radio-group>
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
