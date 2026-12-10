<script setup lang="ts">
import { computed } from "vue";
import type { DramaVo } from "@/api/content";
import { availabilityOf, useDramaOps } from "../../_shared/useDramaOps";

/**
 * 剧的状态流转操作（列表行内的下拉菜单）。
 *
 * ## ⚠️ 三种「不可用」要分开表达
 *
 * | 原因 | 表现 |
 * |---|---|
 * | **没权限** | **整项不渲染**（`v-if="ops.can(...)"`）—— 运营不该看见自己永远点不了的东西 |
 * | **状态不允许** | 渲染但**置灰 + tooltip 说明卡在哪一条** |
 * | 可用 | 可点 |
 *
 * 把「没权限」也做成置灰是常见的偷懒，但那样 ADMIN 会看到一个永远灰着的
 * 「调整免费集数」，而正确答案是**他根本不该知道有这个操作**。
 *
 * ## ⚠️⚠️ 这里**不能用 `v-perms`**
 *
 * `el-dropdown-item` 的根是 **Fragment**，而 Vue 的 `mounted` 指令钩子只在
 * `mountElement` 里触发 —— 加在这上面的 `v-perms` 是**彻底的空操作**，
 * 没权限的项照样渲染、照样可点、点了必 `20102`。
 * 详见 `utils/capability.ts` 里那段说明。
 */

const props = defineProps<{ drama: DramaVo }>();
const emit = defineEmits<{ changed: [] }>();

const ops = useDramaOps(() => emit("changed"));

const avail = computed(() => availabilityOf(props.drama));

/**
 * ⚠️ `el-dropdown-item` **没有 `disabled` 的原生 tooltip** ——
 * 所以不可用时用 `disabled` 属性，原因挂在 `title` 上（浏览器原生 tooltip）。
 * 不这么做的话运营只会看到一个灰项、不知道为什么。
 */
function hint(a: { ok: boolean; reason: string }): string {
  return a.ok ? "" : a.reason;
}
</script>

<template>
  <el-dropdown trigger="click" @command="c => c()">
    <el-button link type="primary">
      状态操作<el-icon class="ml-1"><i-ep-arrow-down /></el-icon>
    </el-button>
    <template #dropdown>
      <el-dropdown-menu>
        <!-- 提交：草稿/已驳回可用 -->
        <el-dropdown-item
          v-if="ops.can('dramaSubmit')"
          :disabled="!avail.submit.ok"
          :title="hint(avail.submit)"
          :command="() => ops.submit(props.drama)"
        >
          提交审核
        </el-dropdown-item>

        <!-- 撤回 -->
        <el-dropdown-item
          v-if="ops.can('dramaWithdraw')"
          :disabled="!avail.withdraw.ok"
          :title="hint(avail.withdraw)"
          :command="() => ops.withdraw(props.drama)"
        >
          撤回审核
        </el-dropdown-item>

        <el-dropdown-item
          v-if="ops.can('dramaFinish')"
          divided
          :command="() => ops.toggleFinish(props.drama)"
        >
          {{
            props.drama.finishStatus === "FINISHED" ? "改回连载中" : "标记完结"
          }}
        </el-dropdown-item>

        <!-- 加权：ADMIN + 超管（运营配置类权限） -->
        <el-dropdown-item
          v-if="ops.can('dramaSort')"
          :command="() => ops.setSort(props.drama)"
        >
          调整推荐加权
        </el-dropdown-item>

        <!-- 上下架：**仅超管** -->
        <el-dropdown-item
          v-if="ops.can('dramaShelf')"
          :disabled="!avail.shelf.ok"
          :title="hint(avail.shelf)"
          :command="
            () =>
              ops.setShelf(
                props.drama,
                props.drama.shelfStatus === 'ONLINE' ? 'OFFLINE' : 'ONLINE'
              )
          "
        >
          {{ props.drama.shelfStatus === "ONLINE" ? "下架" : "上架" }}
        </el-dropdown-item>

        <!-- 免费集数：**仅超管**，且是一个**有意的能力缺口** ——
             服务端没有对应的权限串，所以这里用 roles 逃生口（见 capability.ts） -->
        <el-dropdown-item
          v-if="ops.can('dramaFreeEpisodes')"
          :command="() => ops.setFreeEpisodes(props.drama)"
        >
          调整免费集数
        </el-dropdown-item>
      </el-dropdown-menu>
    </template>
  </el-dropdown>
</template>
