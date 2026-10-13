<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useDark, useECharts } from "@pureadmin/utils";
import type { TrendPointVo } from "@/api/admin-system";

/**
 * 趋势折线图（b08 看板）。
 *
 * ## ⚠️ 数据点**已经补过零**，本组件不要再筛
 *
 * 服务端对无数据的日期返回 `value: 0`（而不是跳过），所以数组长度恒等于
 * 请求的 `days`。前端若「把 0 过滤掉」，折线会把 9 月 1 日和 9 月 5 日
 * 直接连起来 —— 图形是错的，且不报错（`b08` §5.7 的同一条坑）。
 *
 * ## ⚠️ `money` 只影响**展示**：分 → 元
 *
 * 服务端给的是整数分（`revenue` 指标）。图表里换算成元，
 * tooltip 才不会被 5～6 位数压垮。
 */
const props = defineProps<{
  points: TrendPointVo[];
  /** 值的单位是不是「分」 */
  money?: boolean;
}>();

const { isDark } = useDark();
const theme = computed(() => (isDark.value ? "dark" : "light"));

const chartRef = ref();
const { setOptions } = useECharts(chartRef, {
  theme,
  renderer: "svg"
});

function render() {
  setOptions({
    tooltip: { trigger: "axis" },
    grid: { top: 24, left: 8, right: 16, bottom: 8, containLabel: true },
    xAxis: {
      type: "category",
      boundaryGap: false,
      data: props.points.map(p => p.date)
    },
    yAxis: { type: "value" },
    series: [
      {
        name: props.money ? "收入（元）" : "值",
        type: "line",
        smooth: true,
        symbol: "none",
        areaStyle: { opacity: 0.12 },
        data: props.points.map(p =>
          props.money ? Math.round(p.value) / 100 : p.value
        )
      }
    ]
  });
}

// `deep`：调用方通常是整体替换数组，但补零逻辑若改成原地改值也能跟上
watch(() => props.points, render, { deep: true, immediate: true });
</script>

<template>
  <div ref="chartRef" style="width: 100%; height: 280px" />
</template>
