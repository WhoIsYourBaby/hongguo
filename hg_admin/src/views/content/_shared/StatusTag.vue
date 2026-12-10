<script setup lang="ts">
import { computed } from "vue";
import {
  AUDIT_STATUS,
  BANNER_POSITION,
  ENABLED_STATUS,
  FINISH_STATUS,
  LINK_TYPE,
  MEDIA_STATUS,
  SHELF_STATUS,
  dictOf,
  type DictItem
} from "./dict";

/**
 * 状态标签。把「枚举值 → 中文 + 颜色」这件事收在一处。
 *
 * ⚠️ 用 `dictOf` 而不是直接索引 —— 服务端加了新枚举成员而前端字典没跟上时，
 * 直接索引会抛异常、**整页白屏**；这里会显示原始值。
 */
const props = defineProps<{
  kind:
    | "audit"
    | "shelf"
    | "finish"
    | "media"
    | "enabled"
    | "bannerPosition"
    | "linkType";
  value: string | null | undefined;
}>();

const DICTS = {
  audit: AUDIT_STATUS,
  shelf: SHELF_STATUS,
  finish: FINISH_STATUS,
  media: MEDIA_STATUS,
  enabled: ENABLED_STATUS,
  bannerPosition: BANNER_POSITION,
  linkType: LINK_TYPE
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
