<script setup lang="ts">
import { computed } from "vue";
import {
  COMMENT_STATUS,
  REPORT_STATUS,
  REPORT_TARGET_TYPE,
  SENSITIVE_WORD_LEVEL,
  dictOf,
  type DictItem
} from "./dict";

/**
 * 状态标签（本模块版）。
 *
 * ⚠️ 没有复用 `views/content/_shared/StatusTag.vue`：那个组件的 `kind` 是
 * **编译期联合**（`"audit" | "shelf" | ...`），要加本模块的四种就要改它的
 * 类型定义 —— 那是内容模块的公共件，改它等于让别人的页面跟着回归。
 *
 * ⚠️ 用 `dictOf` 而不是 `dict[value]`：服务端加了新枚举成员而前端字典没跟上时，
 * 直接索引会抛异常、整页白屏；这里显示原始值。
 */
const props = defineProps<{
  kind: "commentStatus" | "reportStatus" | "reportTarget" | "wordLevel";
  value: string | null | undefined;
}>();

const DICTS = {
  commentStatus: COMMENT_STATUS,
  reportStatus: REPORT_STATUS,
  reportTarget: REPORT_TARGET_TYPE,
  wordLevel: SENSITIVE_WORD_LEVEL
} as const;

const item = computed<DictItem>(() =>
  props.value == null
    ? { label: "—", type: "info" }
    : dictOf(DICTS[props.kind], props.value)
);
</script>

<template>
  <el-tag :type="item.type" size="small" disable-transitions>
    {{ item.label }}
  </el-tag>
</template>
