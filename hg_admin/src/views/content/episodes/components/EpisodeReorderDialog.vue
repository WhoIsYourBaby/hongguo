<script setup lang="ts">
import { computed, ref, watch } from "vue";
import draggable from "vuedraggable/src/vuedraggable";
import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import { listEpisodes, reorderEpisodes, type EpisodeVo } from "@/api/content";

/**
 * 剧集重排（拖拽）。
 *
 * ## ⚠️ 三条硬约束
 *
 * 1. **必须提交「本剧全部剧集的一个排列」**。服务端校验长度、去重、归属 ——
 *    少一个就是 `20410`。所以这里**不做分页**：一次拉满，拉不满就拒绝保存
 *    （静默提交一个残缺的排列会让其余集永久留在 `epNo` 偏移区间里）。
 * 2. **只在 `DRAFT` / `REJECTED` 可重排**（服务端 `assertDramaContentEditable`）。
 * 3. **重排会改变 `isFree`** —— `isFree` 由 `epNo` 与 `freeEpisodeCount` 派生。
 *    所以下面**实时预览**新的免费窗口，否则运营以为只是换个顺序，
 *    实际把第 5 集拖到第 1 集就把它变成免费了。
 */

const props = defineProps<{
  modelValue: boolean;
  dramaId: number;
  /** 用于预览免费窗口 */
  freeEpisodeCount: number;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  saved: [];
}>();

/** 服务端 `pageSize` 上限是 100 */
const PAGE_SIZE = 100;

const loading = ref(false);
const submitting = ref(false);
const list = ref<EpisodeVo[]>([]);
/** 拉不满 100 条时的总集数 —— 有值就意味着**不能重排** */
const overflowTotal = ref<number | null>(null);

const canSave = computed(
  () => !loading.value && !submitting.value && overflowTotal.value === null
);

watch(
  () => props.modelValue,
  async open => {
    if (!open) return;
    list.value = [];
    overflowTotal.value = null;
    loading.value = true;
    try {
      const res = await listEpisodes(props.dramaId, {
        page: 1,
        pageSize: PAGE_SIZE
      });
      if (!res?.success || !res.data) {
        message(res?.message ?? "加载剧集失败", { type: "error" });
        emit("update:modelValue", false);
        return;
      }
      list.value = [...res.data.list].sort((a, b) => a.epNo - b.epNo);
      if (res.data.total > res.data.list.length) {
        overflowTotal.value = res.data.total;
      }
    } catch (e) {
      message(httpErrorMessage(e), { type: "error" });
      emit("update:modelValue", false);
    } finally {
      loading.value = false;
    }
  }
);

/** 拖后的新集号（从 1 开始）—— 仅用于预览，真正落库由服务端写 */
function previewEpNo(index: number): number {
  return index + 1;
}
function willBeFree(index: number): boolean {
  return index < props.freeEpisodeCount;
}

async function onSave() {
  if (!canSave.value) return;
  submitting.value = true;
  try {
    const res = await reorderEpisodes(
      props.dramaId,
      list.value.map(e => e.id)
    );
    if (!res?.success) {
      message(`${res?.message ?? "重排失败"}（${res?.code}）`, {
        type: "error"
      });
      return;
    }
    message("已重排", { type: "success" });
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
    title="调整剧集顺序"
    width="560px"
    destroy-on-close
    @update:model-value="emit('update:modelValue', $event)"
  >
    <el-alert
      v-if="overflowTotal !== null"
      type="error"
      :closable="false"
      show-icon
      class="mb-3"
    >
      <template #title>剧集数超过 {{ PAGE_SIZE }}，无法在此重排</template>
      重排接口要求提交<strong>全部剧集</strong>的一个排列，而本页一次最多取
      {{ PAGE_SIZE }} 条（共 {{ overflowTotal }} 条）。提交残缺的排列会让其余集
      永久错位，所以这里直接拒绝。
    </el-alert>

    <el-alert v-else type="info" :closable="false" show-icon class="mb-3">
      <template #title>拖拽调整顺序</template>
      集号会按新顺序<strong>重新编号</strong>；前
      <strong>{{ props.freeEpisodeCount }}</strong>
      集为免费试看 —— 拖动会同时改变哪些集免费（右侧为预览）。
    </el-alert>

    <div v-loading="loading">
      <draggable
        v-model="list"
        item-key="id"
        handle=".drag-handle"
        :animation="180"
        ghost-class="opacity-40"
        class="max-h-[420px] overflow-y-auto pr-1"
      >
        <template #item="{ element, index }">
          <div
            class="mb-2 flex items-center gap-3 rounded border border-gray-200 bg-white px-3 py-2 dark:border-gray-700 dark:bg-gray-800"
          >
            <span
              class="drag-handle cursor-move text-gray-400 select-none"
              title="拖动排序"
            >
              ⠿
            </span>
            <span class="w-16 shrink-0 text-xs text-gray-500">
              {{ element.epNo }} → {{ previewEpNo(index) }}
            </span>
            <span class="min-w-0 flex-1 truncate">
              {{ element.title || `第 ${element.epNo} 集` }}
            </span>
            <el-tag
              v-if="willBeFree(index)"
              type="success"
              size="small"
              disable-transitions
            >
              免费
            </el-tag>
            <el-tag
              v-if="!element.videoUrl"
              type="info"
              size="small"
              disable-transitions
            >
              未上传
            </el-tag>
          </div>
        </template>
      </draggable>

      <el-empty v-if="!loading && list.length === 0" description="还没有剧集" />
    </div>

    <template #footer>
      <el-button @click="emit('update:modelValue', false)">取消</el-button>
      <el-button
        type="primary"
        :loading="submitting"
        :disabled="!canSave"
        @click="onSave"
      >
        保存顺序
      </el-button>
    </template>
  </el-dialog>
</template>
