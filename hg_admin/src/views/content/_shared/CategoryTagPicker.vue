<script setup lang="ts">
import { onMounted, ref } from "vue";
import { listCategories, listTags } from "@/api/taxonomy";

/**
 * 分类 + 标签选择器（建剧 / 编辑剧用）。
 *
 * ## 为什么单独抽一个组件
 *
 * 建剧弹窗和编辑弹窗都要它，而且**两处必须给出同样的候选集** ——
 * 各写各的必然出现「新建时能看到某个分类、编辑时看不到」。
 *
 * ## ⚠️ 三个容易做错的地方
 *
 * 1. **只列 `ENABLED` 的。** 禁用分类/标签不该出现在新的选择里
 *    （已有引用不受影响 —— 服务端不校验启用状态，只校验存在性）。
 * 2. **分页要拉满。** 分类/标签接口是分页的，默认 20 条。只拉第一页会让
 *    第 21 个分类**静默消失**。这里按 `pageSize: 100` 拉（服务端上限就是 100），
 *    并在真到 100 条时给出提示 —— 静默截断比报错更难查。
 * 3. **`v-model` 对 `tagIds` 是「整体替换」语义**，服务端也是。所以清空标签
 *    要传 `[]` 而不是 `undefined`（后者是「不动标签」）。这个区别由父组件负责，
 *    本组件只管把选中的数组交出去。
 */

const props = defineProps<{
  /** `null` = 未选择（服务端 `categoryId` 可空） */
  categoryId: number | null;
  tagIds: number[];
  disabled?: boolean;
}>();

const emit = defineEmits<{
  "update:categoryId": [value: number | null];
  "update:tagIds": [value: number[]];
}>();

const categories = ref<Array<{ id: number; name: string }>>([]);
const tags = ref<Array<{ id: number; name: string }>>([]);
const loading = ref(false);
/** 拉满 100 条时的提示 —— 静默截断会让运营以为分类丢了 */
const truncated = ref(false);

onMounted(async () => {
  loading.value = true;
  try {
    const [catRes, tagRes] = await Promise.all([
      listCategories({ page: 1, pageSize: 100, status: "ENABLED" }),
      listTags({ page: 1, pageSize: 100, status: "ENABLED" })
    ]);
    if (catRes?.success && catRes.data) {
      categories.value = catRes.data.list.map(c => ({
        id: c.id,
        name: c.name
      }));
      if (catRes.data.total > catRes.data.list.length) truncated.value = true;
    }
    if (tagRes?.success && tagRes.data) {
      tags.value = tagRes.data.list.map(t => ({ id: t.id, name: t.name }));
      if (tagRes.data.total > tagRes.data.list.length) truncated.value = true;
    }
  } finally {
    loading.value = false;
  }
});

function onCategoryChange(v: number | null) {
  emit("update:categoryId", v ?? null);
}

function onTagsChange(v: number[]) {
  emit("update:tagIds", v ?? []);
}
</script>

<template>
  <div v-loading="loading">
    <el-form-item label="分类" prop="categoryId">
      <el-select
        :model-value="props.categoryId"
        placeholder="请选择分类"
        clearable
        filterable
        :disabled="disabled"
        class="w-full"
        @update:model-value="onCategoryChange"
      >
        <el-option
          v-for="c in categories"
          :key="c.id"
          :label="c.name"
          :value="c.id"
        />
      </el-select>
    </el-form-item>

    <el-form-item label="标签" prop="tagIds">
      <el-select
        :model-value="props.tagIds"
        multiple
        filterable
        clearable
        collapse-tags
        collapse-tags-tooltip
        :disabled="disabled"
        placeholder="可多选"
        class="w-full"
        @update:model-value="onTagsChange"
      >
        <el-option
          v-for="t in tags"
          :key="t.id"
          :label="t.name"
          :value="t.id"
        />
      </el-select>
      <div v-if="truncated" class="mt-1 text-xs text-orange-500">
        ⚠️ 分类或标签超过 100 条，本列表只显示了前 100 条
      </div>
    </el-form-item>
  </div>
</template>
