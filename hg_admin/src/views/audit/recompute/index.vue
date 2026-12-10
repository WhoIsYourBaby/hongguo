<script setup lang="ts">
import { ref } from "vue";
import { ElMessageBox } from "element-plus";
import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import { fmtTime } from "@/utils/format";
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
 * ## ⚠️⚠️ 它**会**把剧推上线 —— 而且那是不可逆的
 *
 * 服务端传的是 **`allowPublish: true`**（`admin-audit.service.ts` 的
 * `recompute`，注释解释过为什么从最初的 `false` 改成 `true`：传 `false`
 * 会让「集全部过审、剧却被改成 `DRAFT`」这种脏数据**修不回来**）。
 *
 * ⚠️ **`admin-audit.controller.ts` 的 JSDoc 至今还写着 `false`，那是过期注释。**
 * 本页曾经照抄它、把「不会推上线」写进了文案 —— **方向正好说反**，
 * 而这个错误的方向恰好是「把不可逆的副作用说小了」。
 *
 * 上线时**会写 `publishedAt`**（`?? new Date()`，已有值不刷新），
 * 而 `publishedAt` 一落库，**定价与免费集数就永久锁死**（`b03-content` 5.1）。
 * 所以 `run()` 必须给确认框，且文案要如实说「可能上线并锁死定价」。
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
  /**
   * ⚠️ **必须二次确认。** 这不是「礼貌性」的确认框：
   *
   * 服务端传 `allowPublish: true`，所以「集全部过审、剧却在下面」的剧会被
   * **直接推上线并写入 `publishedAt`** —— 而 `publishedAt` 一落库，
   * 定价与免费集数就**永久锁死**，没有回退路径。
   *
   * 文案要**如实说这件事**，不能含糊成「确定要重算吗」：超管需要知道
   * 自己可能正在触发一个不可逆操作，而不是一次普通的状态刷新。
   */
  try {
    await ElMessageBox.confirm(
      `将对 ${ids.length} 部剧重算状态。<br/><br/>` +
        `⚠️ 其中「<b>全部剧集已过审、剧本身却还在草稿/被驳回</b>」的剧会被` +
        `<b>直接上线</b>，并写入上架时间 —— 上架时间一旦落库，` +
        `<b>定价与免费集数将永久锁死，无法回退</b>。<br/><br/>` +
        `确定继续吗？`,
      "确认重算",
      {
        // ⚠️ 用 `dangerouslyUseHTMLString` 是为了让上面那几句加粗生效。
        //    **不是全仓唯一一处**（模板自带的 `system/user`、`system/role`、
        //    `utils/message.ts` 等处也在用）—— 先前的注释这么写是错的。
        //    这里唯一需要留意的是：插值只有 `${ids.length}`（数字），
        //    没有任何用户可控字符串进入 HTML，所以没有 XSS 面
        dangerouslyUseHTMLString: true,
        type: "warning",
        confirmButtonText: "确认重算",
        cancelButtonText: "取消"
      }
    );
  } catch {
    return;
  }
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
        ⚠️ <b>它会把符合条件的剧推上线</b>：「全部剧集已过审、剧本身却还在
        草稿/被驳回」的剧会被直接上线，并写入上架时间。
        <b>上架时间一旦落库，定价与免费集数就永久锁死</b>，没有回退路径。
        <br />
        已上线（<code>publishedAt</code>
        非空）且过审的剧<b>不受影响</b>，早退不处理。
        <br />
        ⚠️ 但注意：一部 <code>APPROVED</code> + <code>OFFLINE</code> 却
        <b><code>publishedAt</code> 为空</b
        >的剧（正常流程走不出来，只有人工改库会造成）， <b>会被重新上架</b> ——
        早退条件要求「上架时间非空」，它不满足。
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
              {{ row.publishedAt ? fmtTime(row.publishedAt) : "从未上架" }}
            </span>
          </template>
        </el-table-column>
      </el-table>
    </template>
  </div>
</template>
