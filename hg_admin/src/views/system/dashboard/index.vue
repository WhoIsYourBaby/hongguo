<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { ElMessageBox } from "element-plus";
import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import { can } from "@/utils/capability";
import {
  getStatsOverview,
  getStatsTop,
  getStatsTrend,
  rebuildCounts,
  type RebuildCountsVo,
  type RebuildScope,
  type StatsOverviewVo,
  type TopListVo,
  type TopMetric,
  type TrendMetric,
  type TrendPointVo
} from "@/api/admin-system";
import {
  TREND_METRICS,
  TOP_METRICS,
  metricOption,
  overviewValueText,
  scopeHint,
  topValueText
} from "../_shared/dict";
import TrendChart from "../_shared/TrendChart.vue";

/**
 * 数据看板 —— 三角色共用，**范围由服务端收敛**。
 *
 * ⚠️ **页面挂在首页 `/welcome`**（`src/router/modules/home.ts`）：原来的
 * `/system/dashboard` 路由已于 2026-10-13 删除，看板内容直接做成首页。
 * 源码留在 `views/system/` 是为了复用 `_shared/` 的字典与趋势图组件。
 *
 * ## ⚠️ `null` 是「这个角色看不到」，不是 0
 *
 * `ADMIN` 拿到的用户 / 会员 / 收入 / 付费率字段是 `null`，创作者只拿得到
 * 自己作品的 `my*` 指标。页面把 `null` 渲染成 `—` 并标注「当前角色不可见」；
 * 用 `?? 0` 会变成「收入是 0」，运营会当真（`b08` §5.5 约束 2）。
 *
 * ## ⚠️ 收入类指标的入口要**按能力项隐藏**，而不是发出去等 `20102`
 *
 * `trend?metric=user|revenue|unlock`、`top?metric=revenue` 是资金视角
 * （`stats:revenue`，仅超管）；`comment` 是全站非资金视角（`stats:review`，ADMIN+）。
 * 下拉里留一个点了必报错的选项，运营只会以为是 bug。
 *
 * ## ⚠️ 「重算计数」是**唯一会写库**的看板操作
 *
 * 它把冗余计数改回与明细一致，**只改不一致的行** —— 库里本来就一致时返回全 0，
 * 这是**正常结果**。要二次确认，且只有超管（`system:manage`）看得见入口。
 */

// 能力项：与服务端 permissions.ts 的权限串一一对应（见 utils/capability.ts）
const canGlobal = can("statsGlobal"); // stats:revenue → 全站含资金（超管）
const canAudit = can("statsAudit"); // stats:review → 全站非资金（ADMIN+）
const canRebuild = can("systemRebuild"); // system:manage → 仅超管

const loading = ref(false);
const overview = ref<StatsOverviewVo | null>(null);

// ── 概览 ──

async function loadOverview() {
  loading.value = true;
  try {
    const res = await getStatsOverview();
    if (res?.success && res.data) {
      overview.value = res.data;
      return;
    }
    message(res?.message ?? "加载看板概览失败", { type: "error" });
  } catch (e) {
    message(httpErrorMessage(e), { type: "error" });
  } finally {
    loading.value = false;
  }
}

interface Card {
  label: string;
  value: string;
  hint: string;
}

/** `null` → 标注「当前角色不可见」；`undefined`（还没拉到）→ 只是 `—` */
function hintOf(base: string, raw: number | null): string {
  return raw === null ? `${base}｜当前角色不可见` : base;
}

const contentCards = computed<Card[]>(() => {
  const s = overview.value;
  return [
    {
      label: "在架剧",
      value: overviewValueText(s?.dramaOnline ?? null),
      hint: hintOf("上架状态为 ONLINE 的剧", s?.dramaOnline ?? null)
    },
    {
      label: "总集数",
      value: overviewValueText(s?.episodeTotal ?? null),
      hint: hintOf("全站剧集总数", s?.episodeTotal ?? null)
    },
    {
      label: "可见评论数",
      value: overviewValueText(s?.commentTotal ?? null),
      hint: hintOf("只数可见（NORMAL）评论", s?.commentTotal ?? null)
    },
    {
      label: "今日播放用户",
      value: overviewValueText(s?.playToday ?? null),
      hint: hintOf("当天有观看行为的去重用户数", s?.playToday ?? null)
    },
    {
      label: "累计播放",
      value: overviewValueText(s?.playTotal ?? null),
      hint: hintOf("全部剧的播放次数之和", s?.playTotal ?? null)
    }
  ];
});

const auditCards = computed<Card[]>(() => {
  const s = overview.value;
  return [
    {
      label: "待审剧",
      value: overviewValueText(s?.pendingDramaAudit ?? null),
      hint: hintOf("auditStatus = PENDING 的剧", s?.pendingDramaAudit ?? null)
    },
    {
      label: "待审集",
      value: overviewValueText(s?.pendingEpisodeAudit ?? null),
      hint: hintOf("auditStatus = PENDING 的集", s?.pendingEpisodeAudit ?? null)
    },
    {
      label: "今日审核量",
      value: overviewValueText(s?.auditToday ?? null),
      hint: hintOf("今日审核记录条数（通过 + 驳回）", s?.auditToday ?? null)
    },
    {
      label: "待处理举报",
      value: overviewValueText(s?.pendingReports ?? null),
      hint: hintOf("status = PENDING 的举报", s?.pendingReports ?? null)
    }
  ];
});

const moneyCards = computed<Card[]>(() => {
  const s = overview.value;
  return [
    {
      label: "用户总数",
      value: overviewValueText(s?.userTotal ?? null),
      hint: hintOf("C 端注册用户", s?.userTotal ?? null)
    },
    {
      label: "今日新增用户",
      value: overviewValueText(s?.userToday ?? null),
      hint: hintOf("按注册时间统计", s?.userToday ?? null)
    },
    {
      label: "有效会员数",
      value: overviewValueText(s?.vipCount ?? null),
      hint: hintOf("会员到期时间 > 当前时间", s?.vipCount ?? null)
    },
    {
      label: "VIP 累计收入",
      value: overviewValueText(s?.vipRevenueCents ?? null, "cent"),
      hint: hintOf("已支付订单，按支付时间", s?.vipRevenueCents ?? null)
    },
    {
      label: "金币累计收入",
      value: overviewValueText(s?.coinRevenueCents ?? null, "cent"),
      hint: hintOf("已支付订单，按支付时间", s?.coinRevenueCents ?? null)
    },
    {
      label: "金币消耗",
      value: overviewValueText(s?.coinConsumed ?? null),
      hint: hintOf("单位：金币（解锁支出）", s?.coinConsumed ?? null)
    },
    {
      label: "累计解锁",
      value: overviewValueText(s?.unlockTotal ?? null),
      hint: hintOf("单位：笔", s?.unlockTotal ?? null)
    },
    {
      label: "付费率",
      value: overviewValueText(s?.payRate ?? null, "rate"),
      hint: hintOf("付费用户数 ÷ 总用户数", s?.payRate ?? null)
    }
  ];
});

const ownCards = computed<Card[]>(() => {
  const s = overview.value;
  return [
    {
      label: "我的作品数",
      value: overviewValueText(s?.myDramaCount ?? null),
      hint: "我名下的剧"
    },
    {
      label: "总收藏",
      value: overviewValueText(s?.myFavoriteTotal ?? null),
      hint: "我名下剧的收藏合计"
    },
    {
      label: "总点赞",
      value: overviewValueText(s?.myLikeTotal ?? null),
      hint: "我名下集数的点赞合计"
    }
  ];
});

/** 该角色有没有「用户与资金」这一组卡片 */
const showMoneyCards = computed(() =>
  moneyCards.value.some(card => !card.value.includes("—"))
);

// ── 趋势 ──

/** 指标可见性：`play` 人人可见；`comment` 需 ADMIN+；其余是资金视角（仅超管） */
const trendOptions = computed(() =>
  TREND_METRICS.filter(m => {
    if (m.value === "play") return true;
    if (m.value === "comment") return canAudit || canGlobal;
    return canGlobal;
  })
);

const trendMetric = ref<TrendMetric>("play");
const trendDays = ref(30);
const trendPoints = ref<TrendPointVo[]>([]);
const trendLoading = ref(false);

async function loadTrend() {
  trendLoading.value = true;
  try {
    const res = await getStatsTrend({
      metric: trendMetric.value,
      days: trendDays.value
    });
    if (res?.success && Array.isArray(res.data)) {
      trendPoints.value = res.data;
      return;
    }
    message(res?.message ?? "加载趋势失败", { type: "error" });
  } catch (e) {
    message(httpErrorMessage(e), { type: "error" });
  } finally {
    trendLoading.value = false;
  }
}

// 指标 / 天数一变就重拉（不点「查询」也能看到结果，看板本来就不是表单页）
watch([trendMetric, trendDays], loadTrend);

// ── Top 榜 ──

const topOptions = computed(() =>
  TOP_METRICS.filter(m => (m.value === "revenue" ? canGlobal : true))
);

const topMetric = ref<TopMetric>("play");
const topLimit = ref(10);
const top = ref<TopListVo | null>(null);
const topLoading = ref(false);

async function loadTop() {
  topLoading.value = true;
  try {
    const res = await getStatsTop({
      metric: topMetric.value,
      limit: topLimit.value
    });
    if (res?.success && res.data) {
      top.value = res.data;
      return;
    }
    message(res?.message ?? "加载榜单失败", { type: "error" });
  } catch (e) {
    message(httpErrorMessage(e), { type: "error" });
  } finally {
    topLoading.value = false;
  }
}

watch([topMetric, topLimit], loadTop);

// ── 重算计数（仅超管，唯一会写库） ──

const rebuildScope = ref<RebuildScope>("all");
const rebuilding = ref(false);
const rebuildResult = ref<RebuildCountsVo | null>(null);

async function doRebuild() {
  try {
    await ElMessageBox.confirm(
      "重算会把冗余计数（剧的收藏数 / 评论数、集的点赞数 / 评论数）改回与明细一致。\n" +
        "只会修改**与明细不一致**的行 —— 库里本来一致时返回全 0，那是正常结果。\n" +
        "该操作会写审计日志（REBUILD_COUNTS）。确认执行？",
      "确认重算冗余计数",
      {
        type: "warning",
        confirmButtonText: "确认重算",
        cancelButtonText: "取消"
      }
    );
  } catch {
    return;
  }

  rebuilding.value = true;
  try {
    const res = await rebuildCounts(rebuildScope.value);
    if (res?.success && res.data) {
      rebuildResult.value = res.data;
      message("重算完成", { type: "success" });
      // 计数变了，概览与榜单都该跟着刷新
      await Promise.all([loadOverview(), loadTop()]);
      return;
    }
    message(res?.message ?? "重算失败", { type: "error" });
  } catch (e) {
    message(httpErrorMessage(e), { type: "error" });
  } finally {
    rebuilding.value = false;
  }
}

const trendMoney = computed(() => trendMetric.value === "revenue");

onMounted(() => {
  loadOverview();
  loadTrend();
  loadTop();
});
</script>

<template>
  <div v-loading="loading" class="p-4">
    <el-alert type="info" :closable="false" class="mb-3">
      当前数据范围：<b>{{ scopeHint(overview?.scope) || "加载中…" }}</b
      >。 显示 <b>—</b> 的卡片表示<b>当前角色不可见</b>（不是 0）——
      资金与用户数据只对超级管理员开放。
    </el-alert>

    <!-- ── 概览 ── -->
    <div class="mb-2 font-medium">内容与互动</div>
    <el-row :gutter="12" class="mb-4">
      <el-col
        v-for="c in contentCards"
        :key="c.label"
        :xs="24"
        :sm="12"
        :md="6"
        class="mb-3"
      >
        <el-card shadow="never" class="h-full">
          <div class="text-sm text-gray-500">{{ c.label }}</div>
          <div class="mt-1 text-2xl font-medium">{{ c.value }}</div>
          <div class="mt-1 text-xs text-gray-400">{{ c.hint }}</div>
        </el-card>
      </el-col>
    </el-row>

    <template v-if="auditCards.some(c => c.value !== '—')">
      <div class="mb-2 font-medium">审核与举报</div>
      <el-row :gutter="12" class="mb-4">
        <el-col
          v-for="c in auditCards"
          :key="c.label"
          :xs="24"
          :sm="12"
          :md="6"
          class="mb-3"
        >
          <el-card shadow="never" class="h-full">
            <div class="text-sm text-gray-500">{{ c.label }}</div>
            <div class="mt-1 text-2xl font-medium">{{ c.value }}</div>
            <div class="mt-1 text-xs text-gray-400">{{ c.hint }}</div>
          </el-card>
        </el-col>
      </el-row>
    </template>

    <template v-if="showMoneyCards">
      <div class="mb-2 font-medium">用户与资金（仅超管可见）</div>
      <el-row :gutter="12" class="mb-4">
        <el-col
          v-for="c in moneyCards"
          :key="c.label"
          :xs="24"
          :sm="12"
          :md="6"
          class="mb-3"
        >
          <el-card shadow="never" class="h-full">
            <div class="text-sm text-gray-500">{{ c.label }}</div>
            <div class="mt-1 text-2xl font-medium">{{ c.value }}</div>
            <div class="mt-1 text-xs text-gray-400">{{ c.hint }}</div>
          </el-card>
        </el-col>
      </el-row>
    </template>

    <template v-if="ownCards.some(c => c.value !== '—')">
      <div class="mb-2 font-medium">我的作品</div>
      <el-row :gutter="12" class="mb-4">
        <el-col
          v-for="c in ownCards"
          :key="c.label"
          :xs="24"
          :sm="12"
          :md="6"
          class="mb-3"
        >
          <el-card shadow="never" class="h-full">
            <div class="text-sm text-gray-500">{{ c.label }}</div>
            <div class="mt-1 text-2xl font-medium">{{ c.value }}</div>
            <div class="mt-1 text-xs text-gray-400">{{ c.hint }}</div>
          </el-card>
        </el-col>
      </el-row>
    </template>

    <!-- ── 趋势 ── -->
    <el-card shadow="never" class="mb-4">
      <div class="mb-3 flex flex-wrap items-center gap-2">
        <span class="font-medium">趋势曲线</span>
        <el-select v-model="trendMetric" class="ml-auto w-[210px]">
          <el-option
            v-for="m in trendOptions"
            :key="m.value"
            :label="m.label"
            :value="m.value"
          />
        </el-select>
        <el-select v-model="trendDays" class="w-[120px]">
          <el-option :value="7" label="近 7 天" />
          <el-option :value="30" label="近 30 天" />
          <el-option :value="90" label="近 90 天" />
        </el-select>
      </div>
      <div class="mb-2 text-xs text-gray-400">
        {{ metricOption(TREND_METRICS, trendMetric)?.hint }}
      </div>
      <div v-loading="trendLoading">
        <TrendChart :points="trendPoints" :money="trendMoney" />
      </div>
      <div class="mt-1 text-xs text-gray-400">
        按 Asia/Shanghai 日历日分桶；没有数据的日期服务端返回 0（不跳过），
        所以折线不会把不相邻的日期连起来。
      </div>
    </el-card>

    <!-- ── Top 榜 ── -->
    <el-card shadow="never" class="mb-4">
      <div class="mb-3 flex flex-wrap items-center gap-2">
        <span class="font-medium">Top 榜单</span>
        <el-select v-model="topMetric" class="ml-auto w-[150px]">
          <el-option
            v-for="m in topOptions"
            :key="m.value"
            :label="m.label"
            :value="m.value"
          />
        </el-select>
        <el-select v-model="topLimit" class="w-[110px]">
          <el-option :value="10" label="前 10" />
          <el-option :value="20" label="前 20" />
          <el-option :value="50" label="前 50" />
        </el-select>
      </div>
      <div class="mb-2 text-xs text-gray-400">
        {{ metricOption(TOP_METRICS, topMetric)?.hint }}
      </div>

      <el-table v-loading="topLoading" :data="top?.list ?? []" border stripe>
        <el-table-column prop="rank" label="#" width="60" />
        <el-table-column label="剧名" min-width="220" show-overflow-tooltip>
          <template #default="{ row }">
            <span>{{ row.title }}</span>
            <span class="ml-1 text-xs text-gray-400">#{{ row.dramaId }}</span>
          </template>
        </el-table-column>
        <el-table-column label="创作者" min-width="150" show-overflow-tooltip>
          <template #default="{ row }">
            {{ row.creatorNickname }}
            <span class="ml-1 text-xs text-gray-400">#{{ row.creatorId }}</span>
          </template>
        </el-table-column>
        <el-table-column label="数值" width="140" align="right">
          <template #default="{ row }">
            {{ topValueText(top?.unit ?? "count", row.value) }}
          </template>
        </el-table-column>
        <template #empty>
          <span class="text-gray-400">暂无榜单数据</span>
        </template>
      </el-table>
      <div class="mt-1 text-xs text-gray-400">
        榜单不按上架状态过滤（历史成绩也是成绩）；要看上下架状态请去内容管理。
      </div>
    </el-card>

    <!-- ── 重算计数（仅超管） ── -->
    <el-card v-if="canRebuild" shadow="never">
      <div class="mb-3 font-medium">冗余计数重算（兜底对账）</div>
      <div class="mb-3 text-xs text-gray-400">
        计数列（收藏数 / 点赞数 / 评论数）平时由各业务接口原子维护；
        异常中断会造成漂移。这里按明细重算一次：<b>只修改与明细不一致的行</b>，
        库里本来就一致时返回全 0（正常结果）。重算<b>不会</b>刷新数据的
        `updated_at`（对账不是业务变更）。
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <el-select v-model="rebuildScope" class="w-[160px]">
          <el-option value="all" label="全部" />
          <el-option value="drama" label="仅剧级计数" />
          <el-option value="episode" label="仅集级计数" />
          <el-option value="comment" label="仅评论点赞数" />
        </el-select>
        <el-button type="warning" :loading="rebuilding" @click="doRebuild">
          执行重算
        </el-button>
        <span v-if="rebuildResult" class="text-xs text-gray-500">
          上次结果：剧 {{ rebuildResult.dramaFixed }} 行 · 集
          {{ rebuildResult.episodeFixed }} 行 · 评论
          {{ rebuildResult.commentFixed }} 行 · 耗时
          {{ rebuildResult.elapsedMs }}ms
        </span>
      </div>
    </el-card>
  </div>
</template>
