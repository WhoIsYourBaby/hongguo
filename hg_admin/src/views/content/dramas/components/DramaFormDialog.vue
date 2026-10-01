<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import {
  createDrama,
  dramaFieldOfErrorCode,
  getDrama,
  updateDrama,
  type CreateDramaPayload,
  type DramaVo
} from "@/api/content";
import CategoryTagPicker from "../../_shared/CategoryTagPicker.vue";

/**
 * 建剧 / 编辑剧。
 *
 * ## ⚠️ 可编辑性矩阵（判据在服务端，这里只是**提前置灰**）
 *
 * 服务端 `assertDramaContentEditable` / `assertPriceLocked` /
 * `assertFreeCountEditable` 是三条判据的**合取**：
 *
 * | 组 | 字段 | 条件 |
 * |---|---|---|
 * | 内容 | 标题/封面/简介/分类/标签 | `auditStatus ∈ {DRAFT, REJECTED}` |
 * | 钱 | `episodePriceCoin` | 内容组 **且** `publishedAt === null`（否则 `20411`） |
 * | 钱 | `freeEpisodeCount` | 内容组 **且** `publishedAt === null`（否则 `20410`） |
 *
 * ⚠️ **「钱组能不能改」看的是 `publishedAt`（是否曾经上架过），
 * 不是 `shelfStatus === 'ONLINE'`。** 一部「上线过 → 下架」的剧
 * `shelfStatus` 回到 `OFFLINE`，但定价**永久锁死**，任何接口都改不回来。
 * 用 `shelfStatus` 判会给出一个「看起来能改、点了必失败」的输入框。
 *
 * ## ⚠️ 不可编辑时**不发**对应字段
 *
 * 服务端只要看见字段非 `undefined` 就走可编辑性校验 —— 无脑全量提交会让
 * 「只想改个标题」的 `PENDING` 剧直接吃 `20410`。所以下面按组挑字段发。
 */

const props = defineProps<{
  modelValue: boolean;
  /** `null` = 新建 */
  dramaId: number | null;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  saved: [];
}>();

const loading = ref(false);
const submitting = ref(false);
const formRef = ref();
/** 编辑时载入的原值，用于算可编辑性与回填 */
const origin = ref<DramaVo | null>(null);

const form = reactive<CreateDramaPayload & { tagIds: number[] }>({
  title: "",
  cover: "",
  description: "",
  categoryId: null as unknown as number,
  tagIds: [],
  episodePriceCoin: 8,
  freeEpisodeCount: 2
});

const isEdit = computed(() => props.dramaId !== null);

/** 内容组：仅 `DRAFT` / `REJECTED` 可改。新建时恒为真 */
const contentEditable = computed(() => {
  if (!isEdit.value) return true;
  const s = origin.value?.auditStatus;
  return s === "DRAFT" || s === "REJECTED";
});

/**
 * 钱组：内容组 **且** 从未上架过。
 * 新建的剧 `publishedAt` 必为 `null`，所以只看编辑态。
 */
const moneyEditable = computed(
  () => contentEditable.value && (origin.value?.publishedAt ?? null) === null
);

/** 整个表单没有任何可改字段时，提交按钮直接禁用 */
const nothingEditable = computed(() => isEdit.value && !contentEditable.value);

const rules = {
  title: [
    { required: true, message: "请输入标题", trigger: "blur" },
    { min: 1, max: 128, message: "长度需在 1–128 字符之间", trigger: "blur" }
  ]
};

watch(
  () => props.modelValue,
  async open => {
    if (!open) return;
    origin.value = null;
    Object.assign(form, {
      title: "",
      cover: "",
      description: "",
      categoryId: null as unknown as number,
      tagIds: [],
      episodePriceCoin: 8,
      freeEpisodeCount: 2
    });

    if (props.dramaId === null) return;

    loading.value = true;
    try {
      const res = await getDrama(props.dramaId);
      if (!res?.success || !res.data) {
        message(res?.message ?? "加载失败", { type: "error" });
        emit("update:modelValue", false);
        return;
      }
      const d = res.data;
      origin.value = d;
      Object.assign(form, {
        title: d.title,
        cover: d.cover ?? "",
        description: d.description ?? "",
        categoryId: (d.categoryId ?? null) as unknown as number,
        // ⚠️ `tagIds` **只有详情接口返回**，列表 VO 里没有
        tagIds: d.tagIds ?? [],
        episodePriceCoin: d.episodePriceCoin,
        freeEpisodeCount: d.freeEpisodeCount
      });
    } catch (e) {
      message(httpErrorMessage(e), { type: "error" });
      emit("update:modelValue", false);
    } finally {
      loading.value = false;
    }
  }
);

async function onSubmit() {
  await formRef.value?.validate();
  submitting.value = true;
  try {
    const payload: CreateDramaPayload = { title: form.title };

    // ⚠️ 按组挑字段：不可编辑的组**一个字段都不发**
    if (contentEditable.value) {
      payload.cover = form.cover || "";
      payload.description = form.description || undefined;
      payload.categoryId = form.categoryId ?? undefined;
      payload.tagIds = form.tagIds;
    }
    if (moneyEditable.value) {
      payload.episodePriceCoin = form.episodePriceCoin;
      payload.freeEpisodeCount = form.freeEpisodeCount;
    }

    const res = isEdit.value
      ? await updateDrama(props.dramaId as number, payload)
      : await createDrama(payload);

    if (!res?.success) {
      const field = dramaFieldOfErrorCode(res?.code);
      message(
        `${res?.message ?? "保存失败"}（${res?.code}）` +
          (field ? ` —— 见「${field}」` : ""),
        { type: "error" }
      );
      return;
    }
    message(isEdit.value ? "已保存" : "已创建", { type: "success" });
    emit("update:modelValue", false);
    emit("saved");
  } catch (e) {
    message(httpErrorMessage(e), { type: "error" });
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <el-dialog
    :model-value="props.modelValue"
    :title="isEdit ? '编辑剧' : '新建剧'"
    width="640px"
    destroy-on-close
    @update:model-value="emit('update:modelValue', $event)"
  >
    <el-alert
      v-if="nothingEditable"
      type="warning"
      :closable="false"
      show-icon
      class="mb-3"
    >
      <template #title>
        当前状态（{{ origin?.auditStatus }}）不允许修改内容
      </template>
      审核中与已通过的剧全字段锁定。如需修改请先<strong>撤回审核</strong>。
    </el-alert>

    <el-alert
      v-else-if="contentEditable && !moneyEditable"
      type="warning"
      :closable="false"
      show-icon
      class="mb-3"
    >
      <template #title>定价与免费集数已永久锁定</template>
      这部剧<strong>曾经上架过</strong>，定价与免费集数不能再改
      （免费集数如需调整，只能由超管在剧库列表操作）。其余字段仍可编辑。
    </el-alert>

    <el-form
      ref="formRef"
      v-loading="loading"
      :model="form"
      :rules="rules"
      label-width="100px"
    >
      <el-form-item label="标题" prop="title">
        <el-input
          v-model="form.title"
          maxlength="128"
          show-word-limit
          :disabled="!contentEditable"
        />
      </el-form-item>

      <el-form-item label="封面" prop="cover">
        <el-input
          v-model="form.cover"
          placeholder="桶内路径，如 cover/42/abc.jpg；也可留空先建草稿"
          maxlength="512"
          :disabled="!contentEditable"
        />
        <div class="mt-1 text-xs text-gray-400">
          提交审核时<strong>必填</strong>（否则
          <code>20403</code>）；服务端会真的去问 COS 这个对象在不在。
        </div>
      </el-form-item>

      <el-form-item label="简介" prop="description">
        <el-input
          v-model="form.description"
          type="textarea"
          :rows="3"
          maxlength="2000"
          show-word-limit
          :disabled="!contentEditable"
        />
      </el-form-item>

      <CategoryTagPicker
        v-model:category-id="form.categoryId"
        v-model:tag-ids="form.tagIds"
        :disabled="!contentEditable"
      />

      <el-form-item label="单集售价" prop="episodePriceCoin">
        <el-input-number
          v-model="form.episodePriceCoin"
          :min="1"
          :disabled="!moneyEditable"
        />
        <span class="ml-2 text-xs text-gray-400">金币</span>
      </el-form-item>

      <el-form-item label="免费集数" prop="freeEpisodeCount">
        <el-input-number
          v-model="form.freeEpisodeCount"
          :min="0"
          :disabled="!moneyEditable"
        />
        <span class="ml-2 text-xs text-gray-400">
          前 N 集免费试看，不能超过现有总集数（{{
            origin?.totalEpisodes ?? "—"
          }}）
        </span>
      </el-form-item>

      <!-- 编辑态给一段只读上下文，省得运营为了看状态再回去列表 -->
      <el-descriptions v-if="isEdit && origin" :column="2" border size="small">
        <el-descriptions-item label="审核状态">
          {{ origin.auditStatus }}
        </el-descriptions-item>
        <el-descriptions-item label="上架状态">
          {{ origin.shelfStatus }}
        </el-descriptions-item>
        <el-descriptions-item label="总集数">
          {{ origin.totalEpisodes }}
        </el-descriptions-item>
        <el-descriptions-item label="是否曾上架">
          {{ origin.publishedAt ? "是（钱组已锁）" : "否" }}
        </el-descriptions-item>
      </el-descriptions>
    </el-form>

    <template #footer>
      <el-button @click="emit('update:modelValue', false)">取消</el-button>
      <el-button
        type="primary"
        :loading="submitting"
        :disabled="nothingEditable"
        @click="onSubmit"
      >
        确定
      </el-button>
    </template>
  </el-dialog>
</template>
