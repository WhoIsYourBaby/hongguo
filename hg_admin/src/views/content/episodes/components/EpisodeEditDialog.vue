<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import { updateEpisode, type EpisodeVo } from "@/api/content";
import type { AuditStatus } from "@/api/enums";

/**
 * 编辑单集 —— **只有标题**。
 *
 * ⚠️ 服务端 `UpdateEpisodeDto` 里就只有一个 `title`：
 * · `videoUrl` 由 `s01-upload` 的 `complete` **独占**写入（换片走上传流程）
 * · `isFree` 由 `drama.freeEpisodeCount` **派生**
 * · `epNo` 由**重排**调整
 *
 * ⚠️ 可编辑性是**两条的合取**（`assertEpisodeEditable`）：
 * 剧不在 `PENDING` **且** 该集 `auditStatus ∈ {DRAFT, REJECTED}`。
 * 注意前半条 —— 「剧在审核中」时**所有集**都锁，哪怕某集自己还是草稿。
 */

const props = defineProps<{
  modelValue: boolean;
  episode: EpisodeVo | null;
  /** 所属剧的审核状态 —— 剧在 `PENDING` 时全部集锁定 */
  dramaAuditStatus: AuditStatus | undefined;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  saved: [];
}>();

const submitting = ref(false);
const formRef = ref();
const form = reactive({ title: "" });

const editable = computed(() => {
  if (!props.episode) return false;
  if (props.dramaAuditStatus === "PENDING") return false;
  return (
    props.episode.auditStatus === "DRAFT" ||
    props.episode.auditStatus === "REJECTED"
  );
});

/** 不可编辑的原因 —— 直接说清楚卡在哪一条，别让创作者猜 */
const blockedReason = computed(() => {
  if (props.dramaAuditStatus === "PENDING")
    return "剧正在审核中，全部剧集被锁定，请先撤回";
  const s = props.episode?.auditStatus;
  if (s) return `当前状态（${s}）不允许修改该集，请先撤回审核`;
  return "";
});

const rules = {
  title: [
    { required: true, message: "请输入单集标题", trigger: "blur" },
    { min: 1, max: 128, message: "长度需在 1–128 字符之间", trigger: "blur" }
  ]
};

watch(
  () => props.modelValue,
  open => {
    if (!open) return;
    form.title = props.episode?.title ?? "";
  }
);

async function onSubmit() {
  if (!props.episode) return;
  await formRef.value?.validate();
  submitting.value = true;
  try {
    const res = await updateEpisode(props.episode.id, { title: form.title });
    if (!res?.success) {
      message(`${res?.message ?? "保存失败"}（${res?.code}）`, {
        type: "error"
      });
      return;
    }
    message("已保存", { type: "success" });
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
    title="编辑剧集"
    width="460px"
    destroy-on-close
    @update:model-value="emit('update:modelValue', $event)"
  >
    <el-alert
      v-if="!editable"
      type="warning"
      :closable="false"
      show-icon
      class="mb-3"
    >
      <template #title>该集当前不可编辑</template>
      {{ blockedReason }}
    </el-alert>

    <el-form ref="formRef" :model="form" :rules="rules" label-width="80px">
      <el-form-item label="集号">
        <span class="text-gray-500">
          第 {{ props.episode?.epNo }} 集
          <span class="ml-2 text-xs"> （由「调整顺序」决定，不能直接改） </span>
        </span>
      </el-form-item>
      <el-form-item label="标题" prop="title">
        <el-input
          v-model="form.title"
          maxlength="128"
          show-word-limit
          :disabled="!editable"
        />
      </el-form-item>
    </el-form>

    <template #footer>
      <el-button @click="emit('update:modelValue', false)">取消</el-button>
      <el-button
        type="primary"
        :loading="submitting"
        :disabled="!editable"
        @click="onSubmit"
      >
        确定
      </el-button>
    </template>
  </el-dialog>
</template>
