<script setup lang="ts">
import { ref, watch } from "vue";
import { message } from "@/utils/message";

import {
  getCreatorStats,
  type AccountVo,
  type CreatorStats
} from "@/api/admin-account";

/**
 * 创作者作品统计。
 *
 * ⚠️ **刻意不做图表。**
 *
 * 前四个桶**不是同一维度**：`onlineCount` 看 `shelfStatus`，
 * `pendingCount` / `rejectedCount` 看 `auditStatus`。三者之和不等于
 * `dramaCount` —— 一部已过审但已下架的剧不属于任何一个桶。
 * 画成饼图会显示一个「加起来不到 100%」的错图，比不画更糟。
 * （口径见 `hg_server/docs/b02-account.md` §二）
 */
const props = defineProps<{
  visible: boolean;
  row: AccountVo | null;
}>();

const emit = defineEmits<{
  (e: "update:visible", v: boolean): void;
}>();

const loading = ref(false);
const stats = ref<CreatorStats | null>(null);

watch(
  () => props.visible,
  async v => {
    if (!v || !props.row) return;
    loading.value = true;
    stats.value = null;
    try {
      const res = await getCreatorStats(props.row.id);
      if (res?.success && res.data) {
        stats.value = res.data;
      } else {
        message(res?.message || "加载统计失败", { type: "error" });
      }
    } catch (error: any) {
      message(httpErrorMessage(error), { type: "error" });
    } finally {
      loading.value = false;
    }
  }
);

function httpErrorMessage(error: any): string {
  const body = error?.response?.data;
  if (body?.message) return `${body.message}（${body.code}）`;
  const status = error?.response?.status;
  if (status) return `请求失败（HTTP ${status}）`;
  return "无法连接服务器，请确认后端已启动";
}

/** 字节数 → 人类可读。服务端给的是 BigInt 转出来的 Number */
function fmtSize(bytes: number): string {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i === 0 ? 0 : 2)} ${units[i]}`;
}
</script>

<template>
  <el-dialog
    :model-value="visible"
    :title="`作品统计 · ${row?.nickname ?? ''}`"
    width="560px"
    @update:model-value="emit('update:visible', $event)"
  >
    <div v-loading="loading" class="min-h-[180px]">
      <template v-if="stats">
        <el-row :gutter="12">
          <el-col :span="6">
            <el-statistic title="作品总数" :value="stats.dramaCount" />
          </el-col>
          <el-col :span="6">
            <el-statistic title="在线" :value="stats.onlineCount" />
          </el-col>
          <el-col :span="6">
            <el-statistic title="待审核" :value="stats.pendingCount" />
          </el-col>
          <el-col :span="6">
            <el-statistic title="已驳回" :value="stats.rejectedCount" />
          </el-col>
        </el-row>

        <el-divider />

        <el-row :gutter="12">
          <el-col :span="8">
            <el-statistic title="总集数" :value="stats.totalEpisodes" />
          </el-col>
          <el-col :span="8">
            <el-statistic title="总播放量" :value="stats.totalPlayCount" />
          </el-col>
          <el-col :span="8">
            <!--
              `el-statistic` 的 value 只接受 number|Dayjs，而字节数要格式化成
              「12.34 MB」这种字符串，所以这一项用普通文本而不是 el-statistic。
            -->
            <div class="el-statistic">
              <div class="el-statistic__head">占用存储</div>
              <div class="el-statistic__content">
                {{ fmtSize(stats.totalVideoSize) }}
              </div>
            </div>
          </el-col>
        </el-row>

        <!--
          ⚠️ 这段说明不能删：看到「在线 + 待审 + 驳回 < 总数」的人
          第一反应是「数据错了」，不解释就会变成一条工单。
        -->
        <el-alert type="info" :closable="false" class="mt-4">
          <div class="text-xs leading-5">
            「在线」按上架状态统计，与「待审核 / 已驳回」不是同一维度 ——
            三者之和<strong>不等于</strong>作品总数（例如已过审但已下架的剧
            不属于任何一个桶）。<br />
            播放量为<strong>剧级</strong>汇总。
          </div>
        </el-alert>
      </template>
      <el-empty v-else-if="!loading" description="暂无数据" />
    </div>

    <template #footer>
      <el-button @click="emit('update:visible', false)">关闭</el-button>
    </template>
  </el-dialog>
</template>
