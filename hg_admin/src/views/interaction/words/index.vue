<script setup lang="ts">
import { computed, ref } from "vue";
import { ElMessageBox } from "element-plus";

import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import { fmtTime } from "@/utils/format";
import { usePagedList } from "@/hooks/usePagedList";
import { CAP } from "@/utils/capability";
import {
  createSensitiveWords,
  deleteSensitiveWord,
  listSensitiveWords,
  parseSensitiveWords,
  type ListSensitiveWordsQuery,
  type SensitiveWordVo
} from "@/api/interaction";
import type { SensitiveWordLevel } from "@/api/enums";
import StatusTag from "../_shared/StatusTag.vue";
import { SENSITIVE_WORD_LEVEL, toOptions } from "../_shared/dict";

/**
 * 屏蔽词库（`GET/POST/DELETE /sensitive-words`）。
 *
 * ## 三件必须做对的事
 *
 * 1. **批量导入的重复词不是错误**（契约 5.8）：服务端 `createMany({skipDuplicates: true})`，
 *    重复词进 `skipped`，返回 `{inserted, skipped}` —— 批量导入**永远不会抛 `21404`**。
 *    界面要如实提示「跳过 N 个已存在的词」，而不是报错。
 * 2. **空词表才是错误**（`21405`）：`inserted === 0 && skipped === 0` 时前端
 *    先拦住，别让运营点一次错一次。
 * 3. **不需要任何前端缓存失效**（契约 5.7）：服务端增删后自己调
 *    `SensitiveWordService.invalidate()` 刷新 C 端的过滤缓存（60 秒兜底）。
 *    这里**不要**再加「刷新词库」之类的请求 —— 加了也是白加，还会让人以为
 *    缓存是前端管的。
 *
 * ## ⚠️ 误伤防范（契约 5.9）
 *
 * `REPLACE` 打码、`BLOCK` 直接拒发。**短词（1–2 字）默认用 `REPLACE`** ——
 * 太宽泛的词（比如「死」）用 `BLOCK` 会把「我笑死了」整条拒掉。
 * 新增时的默认级别是 `REPLACE`，与契约一致。
 */

const { loading, list, total, query, fetchList, onSearch, onReset } =
  usePagedList<SensitiveWordVo, ListSensitiveWordsQuery>({
    fetcher: listSensitiveWords,
    initialQuery: { page: 1, pageSize: 20, keyword: "", level: undefined },
    fallbackMessage: "加载屏蔽词库失败",
    syncQueryToUrl: true
  });

// ────────────────────────── 批量导入 ──────────────────────────

const importVisible = ref(false);
const submitting = ref(false);
const importText = ref("");
/** 缺省 `REPLACE` —— 短词默认替换而不是拒绝，减少误伤（契约 5.9） */
const importLevel = ref<SensitiveWordLevel>("REPLACE");

/**
 * 预览词表：与提交时用的是**同一个** `parseSensitiveWords`（api 层，与服务端
 * DTO 的 `WORD_SEPARATORS` 对齐）—— 预览说 N 个、实际提交 N 个，不会漂移。
 */
const previewWords = computed(() => parseSensitiveWords(importText.value));

function openImport() {
  importText.value = "";
  importLevel.value = "REPLACE";
  importVisible.value = true;
}

async function submitImport() {
  const words = previewWords.value;
  // ⚠️ 空词表是 `21405`（唯一的真错误）—— 前置拦住
  if (words.length === 0) {
    message("请至少输入一个屏蔽词（支持逗号、换行、分号、顿号分隔）", {
      type: "warning"
    });
    return;
  }

  submitting.value = true;
  try {
    const res = await createSensitiveWords({
      words,
      level: importLevel.value
    });
    // ⚠️ 业务失败也是 HTTP 200，必须判 `success`
    if (!res?.success) {
      message(`${res?.message ?? "导入失败"}（${res?.code}）`, {
        type: "error"
      });
      return;
    }
    const inserted = res.data?.inserted ?? 0;
    const skipped = res.data?.skipped ?? 0;
    if (inserted === 0) {
      /**
       * ⚠️ **不是错误**：整批词都已存在。用 `warning` 提示而不是 error，
       * 也不弹「失败」—— 契约明确说 21404 在批量导入里不抛。
       */
      message(`没有新增：${skipped} 个词都已存在（重复词跳过，不是错误）`, {
        type: "warning"
      });
    } else {
      message(
        skipped > 0
          ? `已导入 ${inserted} 个新词，跳过 ${skipped} 个已存在的词`
          : `已导入 ${inserted} 个新词`,
        { type: "success" }
      );
    }
    importVisible.value = false;
    // 服务端已刷新过滤缓存，前端只需刷新列表
    fetchList();
  } catch (e) {
    message(httpErrorMessage(e), { type: "error" });
  } finally {
    submitting.value = false;
  }
}

// ────────────────────────── 删除 ──────────────────────────

async function removeWord(row: SensitiveWordVo) {
  try {
    await ElMessageBox.confirm(
      `删除屏蔽词「${row.word}」？删除后服务端会立即刷新 C 端的过滤缓存，` +
        `该词马上不再生效（不需要前端做任何缓存失效）。` +
        `如果是被误伤正常评论的词，删除正是正确操作；` +
        `但删除后它对应的违规内容也不再被拦截，请确认。`,
      "删除确认",
      { type: "warning", confirmButtonText: "删除", cancelButtonText: "取消" }
    );
  } catch {
    return;
  }

  try {
    const res = await deleteSensitiveWord(row.id);
    if (!res?.success) {
      message(`${res?.message ?? "删除失败"}（${res?.code}）`, {
        type: "error"
      });
      return;
    }
    // 服务端删除是幂等的（删不到也成功）
    message(`已删除「${row.word}」`, { type: "success" });
    fetchList();
  } catch (e) {
    message(httpErrorMessage(e), { type: "error" });
  }
}
</script>

<template>
  <div class="p-4">
    <el-alert type="info" :closable="false" class="mb-3">
      <template #title>
        <b>替换</b
        >级别命中后把词打码（如「我笑*了」），<b>拦截</b>级别直接拒发。
        短词（1–2 字）建议用「替换」—— 太宽泛的词用「拦截」会误伤正常评论。
        导入时重复词会被<b>自动跳过</b>（提示跳过数，不是错误）；
        增删后服务端自己刷新过滤缓存，<b>无需前端做任何缓存失效</b>。
      </template>
    </el-alert>

    <el-form :inline="true" @submit.prevent>
      <el-form-item label="词">
        <el-input
          v-model="query.keyword"
          placeholder="模糊匹配"
          clearable
          class="w-[180px]"
          @keyup.enter="onSearch"
        />
      </el-form-item>
      <el-form-item label="级别">
        <el-select
          v-model="query.level"
          placeholder="全部"
          clearable
          class="w-[140px]"
        >
          <el-option
            v-for="o in toOptions(SENSITIVE_WORD_LEVEL)"
            :key="o.value"
            :label="o.label"
            :value="o.value"
          />
        </el-select>
      </el-form-item>
      <el-form-item>
        <el-button type="primary" :loading="loading" @click="onSearch">
          查询
        </el-button>
        <el-button @click="onReset">重置</el-button>
      </el-form-item>
    </el-form>

    <div class="mb-3 flex justify-end">
      <el-button
        v-perms="CAP.interactionManage.perms"
        type="primary"
        @click="openImport"
      >
        批量导入
      </el-button>
    </div>

    <el-table v-loading="loading" :data="list" border stripe row-key="id">
      <el-table-column prop="id" label="ID" width="80" />
      <el-table-column
        prop="word"
        label="屏蔽词"
        min-width="200"
        show-overflow-tooltip
      />
      <el-table-column label="级别" width="120">
        <template #default="{ row }">
          <StatusTag kind="wordLevel" :value="row.level" />
        </template>
      </el-table-column>
      <el-table-column label="创建时间" width="180">
        <template #default="{ row }">{{ fmtTime(row.createdAt) }}</template>
      </el-table-column>
      <el-table-column label="操作" width="100" fixed="right">
        <template #default="{ row }">
          <el-button
            v-perms="CAP.interactionManage.perms"
            link
            type="danger"
            @click="removeWord(row)"
          >
            删除
          </el-button>
        </template>
      </el-table-column>

      <template #empty>
        <span class="text-gray-400">词库为空，或没有匹配的词</span>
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

    <!-- ────────────────────────── 批量导入弹层 ────────────────────────── -->
    <el-dialog v-model="importVisible" title="批量导入屏蔽词" width="560px">
      <el-form label-position="top">
        <el-form-item>
          <template #label>
            <span>词表</span>
            <span class="ml-2 text-xs text-gray-400">
              逗号、换行、分号、顿号都认（从 Excel / 微信 / 记事本直接粘）
            </span>
          </template>
          <el-input
            v-model="importText"
            type="textarea"
            :rows="6"
            :placeholder="'加微信\n代购,刷单\n私聊我'"
          />
          <div class="mt-1 text-xs">
            <span v-if="previewWords.length > 0" class="text-gray-500">
              将导入
              <b>{{ previewWords.length }}</b>
              个词（已按分隔符切分、去空白、去重）
            </span>
            <span v-else-if="importText.trim()" class="text-orange-500">
              没有解析出任何词，请检查分隔符
            </span>
            <span v-else class="text-gray-400"
              >粘贴后这里会显示将导入的词数</span
            >
          </div>
        </el-form-item>

        <el-form-item>
          <template #label>
            <span>级别</span>
            <span class="ml-2 text-xs text-gray-400">
              整批同一级别；短词建议「替换」，减少误伤
            </span>
          </template>
          <el-radio-group v-model="importLevel">
            <el-radio value="REPLACE">
              {{ SENSITIVE_WORD_LEVEL.REPLACE.label }}（打码）
            </el-radio>
            <el-radio value="BLOCK">
              {{ SENSITIVE_WORD_LEVEL.BLOCK.label }}（直接拒发）
            </el-radio>
          </el-radio-group>
        </el-form-item>
      </el-form>

      <template #footer>
        <el-button @click="importVisible = false">取消</el-button>
        <el-button
          type="primary"
          :loading="submitting"
          :disabled="previewWords.length === 0"
          @click="submitImport"
        >
          导入 {{ previewWords.length }} 个词
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>
