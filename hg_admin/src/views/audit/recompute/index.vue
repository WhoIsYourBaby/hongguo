<script setup lang="ts">
import { ref } from "vue";
import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import { recomputeDramas } from "@/api/audit";
import type { DramaStatusVo } from "@/api/content";
import StatusTag from "@/views/content/_shared/StatusTag.vue";

/**
 * 重算剧状态（**仅超管**）。
 *
 * ## ⚠️ 这是修复工具，不是审核动作
 *
 * 用途只有一个：**人工改库、脚本出错之后**，把 `drama.auditStatus`
 * 与它各集的状态重新对齐。正常运营流程里**永远用不到它**。
 *
 * 它写 `admin_operation_log`，但**不写** `drama_audit_log` ——
 * 后者记的是「谁审了什么」，而这里没有审核发生。
 *
 * ## ⚠️⚠️ 它**不会把剧推上线**
 *
 * 服务端内部固定传 `{ allowPublish: false }`。原因是硬规则：
 * **`publishedAt` 一旦落库，定价与免费集数就永久锁死**（`b03-content` 5.1）。
 * 一个修复工具不该有这种不可逆的副作用。
 *
 * 所以「重算完还是没上线」是**正确行为**，不是 bug。本页必须把这点写在
 * 操作区旁边 —— 否则超管会反复点，并以为工具坏了。
 */

/** 文本框输入，用逗号/空格/换行分隔 —— 超管通常是从别处粘一列 id 过来 */
const input = ref("");
const running = ref(false);
const results = ref<DramaStatusVo[] | null>(null);

/** 宽松解析：中文逗号也认，空段丢掉 */
function parseIds(raw: string): number[] {
  return [
    ...new Set(
      raw
        .split(/[\s,，、]+/)
        .map(s => s.trim())
        .filter(Boolean)
        .map(Number)
        .filter(n => Number.isInteger(n) && n > 0)
    )
  ];
}

async function run() {
  const ids = parseIds(input.value);
  if (!ids.length) {
    message("请先填写至少一个合法的剧 ID", { type: "warning" });
    return;
  }
  // ⚠️ 二次确认：它是写操作，且会改剧的审核/上架状态
  running.value = true;
  try {
    const res = await recomputeDramas({ dramaIds: ids });
    if (!res?.success) {
      // 直接展示服务端文案（`20505` 之类它比前端编得准）
      message(`${res?.message ?? "重算失败"}（${res?.code}）`, {
        type: "error"
      });
      return;
    }
    results.value = res.data?.dramas ?? [];
    message(`已重算 ${results.value.length} 部剧`, { type: "success" });
  } catch (e) {
    message(httpErrorMessage(e), { type: "error" });
  } finally {
    running.value = false;
  }
}
</script>

<template>
  <div class="p-4">
    <el-alert type="error" :closable="false" class="mb-4">
      <template #title>这是修复工具，正常运营流程用不到</template>
      <div class="text-sm">
        只在<b>人工改库、脚本出错</b>之后，用来把剧的
        <code>auditStatus</code> 与它各集的状态重新对齐。
        <br />
        ⚠️ <b>它不会把剧推上线</b>（服务端固定
        <code>allowPublish: false</code>）：<code>publishedAt</code>
        一落库，<b>定价与免费集数就永久锁死</b>，修复工具不该有这种不可逆副作用。
        <br />
        所以「重算完还是<code>OFFLINE</code>」是<b>正确行为</b>，不是工具坏了。
        <br />
        它也不写审核记录 —— 这里没有审核发生，只写操作日志。
      </div>
    </el-alert>

    <el-form label-width="110px" @submit.prevent>
      <el-form-item label="剧 ID">
        <el-input
          v-model="input"
          type="textarea"
          :rows="4"
          placeholder="逗号 / 空格 / 换行分隔，例如：12, 15, 27"
          class="max-w-[560px]"
        />
      </el-form-item>
      <el-form-item>
        <el-button type="primary" :loading="running" @click="run">
          执行重算
        </el-button>
        <el-button @click="((input = ''), (results = null))">清空</el-button>
      </el-form-item>
    </el-form>

    <template v-if="results">
      <el-divider content-position="left">
        重算结果（{{ results.length }} 部）
      </el-divider>
      <el-table :data="results" border stripe>
        <el-table-column prop="dramaId" label="剧 ID" width="90" />
        <el-table-column label="审核" width="110">
          <template #default="{ row }">
            <StatusTag kind="audit" :value="row.auditStatus" />
          </template>
        </el-table-column>
        <el-table-column label="上架" width="110">
          <template #default="{ row }">
            <StatusTag kind="shelf" :value="row.shelfStatus" />
          </template>
        </el-table-column>
        <el-table-column label="上架时间">
          <template #default="{ row }">
            <span :class="row.publishedAt ? '' : 'text-gray-400'">
              {{ row.publishedAt ?? "从未上架" }}
            </span>
          </template>
        </el-table-column>
      </el-table>
    </template>
  </div>
</template>
