<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { fmtTime, fmtDurationMs } from "@/utils/format";
import { usePagedList } from "@/hooks/usePagedList";
import {
  listDramaQueue,
  listEpisodeQueue,
  type DramaQueueVo,
  type EpisodeQueueVo
} from "@/api/audit";
import type { PageQuery } from "@/api/types";
import type {
  QueueDramaQuery,
  QueueEpisodeQuery,
  QueueLevel
} from "@/api/audit";
import StatusTag from "@/views/content/_shared/StatusTag.vue";

/**
 * 待审队列。
 *
 * ## ⚠️ 两个 tab 共用**一个** `usePagedList`，不是两个
 *
 * 直觉上「按剧」「按集」是两个列表，该各建一个 `usePagedList`。但它是
 * **绑定 URL query 的**（`syncQueryToUrl: true`，刷新后能回到原页）——
 * 两个实例会同时往 query 里写 `page`/`pageSize`，**互相覆盖**，
 * 刷新后落在哪个 tab 的第几页全看谁后写。
 *
 * 所以这里只有一个实例，`level` 进 query，切 tab = 改 `level` + 重新拉。
 * 服务端本来就是同一条 `GET /queue` 靠 `level` 分流，前端这样反而更贴。
 *
 * ## ⚠️ 列表顺序是服务端定的
 *
 * **按等待时长升序**（先提交的先审，`b04-audit` 6.6）。前端**不要重排** ——
 * 「已等待 X 小时」这一列的全部意义就是让审核员看到积压，打乱顺序就白给了。
 *
 * 等待时长也用服务端算好的 `waitHours`，**不要拿 `submittedAt` 自己减**：
 * 那样会随本地时钟漂移，而且服务端用的是 `updatedAt` 不是 `createdAt`
 * （增量集可能建好几天后才提交，用建集时间算会严重虚高）。
 */

const router = useRouter();

/**
 * ⚠️⚠️ **`query.level` 是唯一事实来源**，不要再建一个 `level` ref。
 *
 * 这里踩过一个坑：原先是 `const level = ref("drama")` 绑 tab，而请求发的
 * 是 `query.level`（`initialQuery` 里写死 `"drama"`、**之后再没人写过它**）。
 * 两个 API 函数打的是**同一条 URL、同一份 `params`** —— 所以「选函数」
 * 根本不构成分流，切换 tab 只换了渲染的列，**请求仍然是 `level=drama`**。
 *
 * 后果很直观但很难自查：点「按集」后表头是按集的列、数据却是 `DramaQueueVo[]`，
 * 于是「第 undefined 集」「切片数空」；反向 F5 打开 `?level=episode` 时
 * tab 又显示成「按剧」。**tab 绑 ref、请求发 query，两者必须是一个东西。**
 */
/** 队列查询。`level` 是唯一的分流键，服务端同一条路由靠它改口径 */
interface QueueQuery extends PageQuery {
  level: QueueLevel;
}

const { loading, list, total, query, fetchList, onSearch, onReset } =
  usePagedList<DramaQueueVo | EpisodeQueueVo, QueueQuery>({
    /**
     * ⚠️ 分流读 **`q.level`**（请求参数本身），不是外部的某个 ref ——
     * 这样「发出去的参数」与「选中的分支」永远是同一个值。
     *
     * ⚠️ 两侧各自断言成自己那半：两个 fetcher 的参数类型不同
     * （`QueueDramaQuery` vs `QueueEpisodeQuery`），断言成联合会让两边
     * 都编译不过（各自只接受自己那半）。返回类型自然是二者的联合。
     */
    fetcher: q =>
      q.level === "drama"
        ? listDramaQueue(q as QueueDramaQuery)
        : listEpisodeQueue(q as QueueEpisodeQuery),
    initialQuery: { page: 1, pageSize: 20, level: "drama" },
    fallbackMessage: "加载待审队列失败",
    syncQueryToUrl: true,
    numberKeys: ["page", "pageSize"]
  });

// 切 tab：回到第 1 页再拉 —— 否则第 2 个 tab 会从一个它没有的页码开始
watch(
  () => query.level,
  () => {
    query.page = 1;
    fetchList();
  }
);

const isDrama = computed(() => query.level === "drama");

function openDetail(row: DramaQueueVo | EpisodeQueueVo) {
  const id = isDrama.value
    ? (row as DramaQueueVo).dramaId
    : (row as EpisodeQueueVo).dramaId;
  router.push(`/audit/dramas/${id}`);
}

/**
 * ⚠️ **不要在这里手写 `query.level = "drama"`** —— `onReset()` 内部已经
 * `fetchList()` 一次，而它同时会把 `query` 还原成 `initialQuery`
 * （含 `level: "drama"`），level 变化又让上面的 watch 再拉一次。
 *
 * ⚠️ **那两次与「手不手写」无关**，是 `onReset` 自身的结构决定的；手写只会
 * 更糟（可能三次）。实测：在「按集」上点重置会发出 **3** 个相同请求
 * （onReset 内 1 + watch 1 + 布局按 `fullPath` 重挂载 1）。
 *
 * 重复请求本身无害（结果一致、有 `reqSeq` 兜住写回顺序），但**别在此基础上
 * 再加**——要优化就得先动 `onReset` 的结构或布局的 `:key`。
 */
function onResetTab() {
  onReset();
}
</script>

<template>
  <div class="p-4">
    <el-tabs v-model="query.level" class="mb-2">
      <el-tab-pane label="按剧（首次上架）" name="drama" />
      <el-tab-pane label="按集（增量集）" name="episode" />
    </el-tabs>

    <el-alert type="info" :closable="false" class="mb-3">
      <template v-if="isDrama">
        这些剧整体待审。点任意一行看它的全部剧集，通过与否是<b>整剧一次决策</b>。
      </template>
      <template v-else>
        已上线剧追加的新集。这些剧本身已经过审，这里只审新增的集。
      </template>
    </el-alert>

    <div class="mb-3 flex justify-end">
      <el-button :loading="loading" @click="fetchList">刷新</el-button>
      <el-button @click="onResetTab">重置</el-button>
    </div>

    <el-table
      v-loading="loading"
      :data="list"
      border
      stripe
      :row-key="isDrama ? 'dramaId' : 'episodeId'"
      @row-click="openDetail"
    >
      <!-- ── 按剧 ── -->
      <template v-if="isDrama">
        <el-table-column prop="dramaId" label="ID" width="70" />
        <el-table-column label="封面" width="90">
          <template #default="{ row }">
            <el-image
              v-if="row.cover"
              :src="row.cover"
              fit="cover"
              class="h-[54px] w-[40px] rounded"
              preview-teleported
              :preview-src-list="[row.cover]"
            />
            <span v-else class="text-gray-400">—</span>
          </template>
        </el-table-column>
        <el-table-column
          prop="title"
          label="剧名"
          min-width="180"
          show-overflow-tooltip
        />
        <el-table-column
          prop="creatorName"
          label="创作者"
          width="140"
          show-overflow-tooltip
        />
        <el-table-column label="待审集数" width="100" align="right">
          <template #default="{ row }">
            <el-tag type="warning" size="small">{{ row.pendingCount }}</el-tag>
          </template>
        </el-table-column>
      </template>

      <!-- ── 按集 ── -->
      <template v-else>
        <el-table-column prop="episodeId" label="集ID" width="80" />
        <el-table-column
          prop="dramaTitle"
          label="剧名"
          min-width="160"
          show-overflow-tooltip
        />
        <el-table-column label="集号" width="80">
          <template #default="{ row }">第 {{ row.epNo }} 集</template>
        </el-table-column>
        <el-table-column label="标题" min-width="140" show-overflow-tooltip>
          <template #default="{ row }">
            <span :class="row.title ? '' : 'text-gray-400'">
              {{ row.title || "—" }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="时长" width="100">
          <template #default="{ row }">{{
            fmtDurationMs(row.durationMs)
          }}</template>
        </el-table-column>
        <el-table-column prop="segmentCount" label="切片数" width="90" />
        <el-table-column label="切片" width="90">
          <template #default="{ row }">
            <StatusTag kind="media" :value="row.mediaStatus" />
          </template>
        </el-table-column>
      </template>

      <!-- ── 两 tab 共有：等待时长是队列的核心信息 ── -->
      <el-table-column label="最早提交" width="170">
        <template #default="{ row }">{{ fmtTime(row.submittedAt) }}</template>
      </el-table-column>
      <!--
        ⚠️ **不给 `sortable`**：顺序是服务端定的（按等待时长升序，先提交的先审）。
           做成可排会让审核员以为能改口径，而实际上 `sortable="custom"` 需要
           `@sort-change` 处理器配合，不写就是个点了没反应的假按钮。
      -->
      <el-table-column label="已等待" width="110">
        <template #default="{ row }">
          <!-- ⚠️ 超过 24 小时标红：这是积压的信号，别让它淹没在表格里 -->
          <el-tag
            :type="
              row.waitHours >= 24
                ? 'danger'
                : row.waitHours >= 8
                  ? 'warning'
                  : 'info'
            "
            size="small"
          >
            {{ row.waitHours.toFixed(1) }} 小时
          </el-tag>
        </template>
      </el-table-column>

      <el-table-column label="操作" width="100" fixed="right">
        <template #default="{ row }">
          <el-button link type="primary" @click.stop="openDetail(row)">
            去审核
          </el-button>
        </template>
      </el-table-column>

      <template #empty>
        <span class="text-gray-400">
          {{ isDrama ? "没有待审的剧" : "没有待审的增量集" }}
        </span>
      </template>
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
  </div>
</template>
