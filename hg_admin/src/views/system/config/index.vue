<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { ElMessageBox } from "element-plus";
import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import { can } from "@/utils/capability";
import { fmtTime } from "@/utils/format";
import {
  listConfigs,
  updateConfig,
  type ConfigItemVo
} from "@/api/admin-system";
import { configSourceOf, isEditableType } from "../_shared/dict";

/**
 * 系统配置（`/system/config`）—— `b08` 的 7 个平台参数。
 *
 * ## ⚠️ 这里是「改完全站立刻生效」的开关，不是展示页
 *
 * 服务端 `PUT /configs/:key` 落库后会**立即失效缓存**，所以保存完就生效
 * （不需要重启、没有「等 5 分钟」）。因此本页**每一项都单独保存 + 二次确认**，
 * 不提供「批量保存」：批量中途失败会留下「改了一半」的状态，而运营无法分辨
 * 哪几项已经生效。
 *
 * ## ⚠️ 三项是业务红线，改动前请读弹窗文案
 *
 * - `coin_per_yuan`（充值汇率）—— 上界 `1000` 是**经济体系红线**，不是随手填的
 * - `register_enabled` / `comment_enabled` —— **风控开关**：刷号攻击关注册、
 *   违规潮关评论。关掉后 C 端接口会真的拒绝（不是只藏入口）
 * - `default_free_episode_count` / `default_episode_price_coin` / `default_vip_discount`
 *   —— 只影响**新建剧**的默认值，不改已有剧
 *
 * ## ⚠️ `UNMANAGED` 行不可改
 *
 * 库里有、但不在后端 `CONFIG_SCHEMA` 里的遗留项（运维手改 / 历史遗留）
 * 会在列表里显示为「未登记（不可改）」：看得见是为了让漂移暴露，
 * 改它会返回 `21502`（这是**有意**的，见 `b08` §5.1「每个配置项都必须有消费方」）。
 */

const canManage = can("systemConfig");

const loading = ref(false);
const savingKey = ref<string | null>(null);
const items = ref<ConfigItemVo[]>([]);

/**
 * 只放**改动过**的项（`key → 新值`）。
 *
 * ⚠️ 不要把整表塞进一个对象再 `v-model`：那样「当前值」有两个事实来源，
 * 保存失败后界面会显示一个既不是库里值、也不是原值的中间态。
 */
const drafts = ref<Record<string, string | number | boolean>>({});

async function load() {
  if (!canManage) return;
  loading.value = true;
  try {
    const res = await listConfigs();
    if (res?.success && res.data) {
      items.value = res.data;
      drafts.value = {};
      return;
    }
    message(res?.message ?? "加载配置失败", { type: "error" });
  } catch (e) {
    // ⚠️ 框架级失败（400/429/5xx）不进 `res.success` 分支，必须单独接住
    message(httpErrorMessage(e), { type: "error" });
  } finally {
    loading.value = false;
  }
}

onMounted(load);

function draftValue(row: ConfigItemVo): string | number | boolean | null {
  return row.key in drafts.value ? drafts.value[row.key] : row.value;
}

function setDraft(row: ConfigItemVo, value: string | number | boolean) {
  drafts.value = { ...drafts.value, [row.key]: value };
}

function clearDraft(key: string) {
  const next = { ...drafts.value };
  delete next[key];
  drafts.value = next;
}

function isDirty(row: ConfigItemVo): boolean {
  return row.key in drafts.value && drafts.value[row.key] !== row.value;
}

/** 弹窗与提示里的可读值（布尔要说人话，不要 `true`） */
function displayOf(value: string | number | boolean | null): string {
  if (value === null || value === "") return "（空）";
  if (typeof value === "boolean") return value ? "开启" : "关闭";
  return String(value);
}

/** 范围 / 默认值的说明列 */
function boundText(row: ConfigItemVo): string {
  const parts: string[] = [];
  if (row.type === "int" && (row.min !== null || row.max !== null)) {
    parts.push(`范围 ${row.min ?? "-∞"} ~ ${row.max ?? "+∞"}`);
  }
  parts.push(`默认 ${displayOf(row.default)}`);
  return parts.join("｜");
}

async function save(row: ConfigItemVo) {
  const next = draftValue(row);
  if (next === null) return;

  try {
    await ElMessageBox.confirm(
      `把「${row.description}」(${row.key}) 从 ${displayOf(
        row.value
      )} 改为 ${displayOf(next)}？保存后**立即对全站生效**（不需要重启）。`,
      "确认修改平台配置",
      {
        type: "warning",
        confirmButtonText: "确认修改",
        cancelButtonText: "取消"
      }
    );
  } catch {
    return; // 用户取消
  }

  savingKey.value = row.key;
  try {
    const res = await updateConfig(row.key, next);
    if (res?.success) {
      message(res.data?.changed ? "已保存，配置已生效" : "已保存（值未变化）", {
        type: "success"
      });
      clearDraft(row.key);
      // 以服务端为准重拉：顺带刷新 `source`（DEFAULT → DB）与 `updatedAt`
      await load();
    } else {
      // `21501` 取值不合法 / `21502` 未登记 —— 服务端 message 就是要给运营看的话
      message(res?.message ?? "保存失败", { type: "error" });
    }
  } catch (e) {
    message(httpErrorMessage(e), { type: "error" });
  } finally {
    savingKey.value = null;
  }
}

/** 未登记项 + 布尔/整型之外的类型都不给编辑入口 */
function editable(row: ConfigItemVo): boolean {
  return isEditableType(row.type);
}

const hasUnmanaged = computed(() =>
  items.value.some(item => item.source === "UNMANAGED")
);
</script>

<template>
  <div v-loading="loading" class="p-4">
    <template v-if="canManage">
      <el-alert type="warning" :closable="false" class="mb-3">
        <template #title>
          这里改的是**全站立刻生效**的平台参数，请逐项确认后再保存
        </template>
        <div class="text-xs leading-5">
          · <b>充值汇率</b>（1 元 = N 金币）上界 1000
          是经济体系红线，不是随手填的边界<br />
          · <b>注册开关 / 评论开关</b>是风控闸门：关掉后 C 端接口会真的拒绝<br />
          ·
          <b>免费集数 / 单集定价 / 会员折扣</b
          >只影响<b>新建剧</b>的默认值，不改已有剧
        </div>
      </el-alert>

      <el-table :data="items" border stripe row-key="key">
        <el-table-column label="配置项" min-width="260">
          <template #default="{ row }">
            <div class="font-medium">{{ row.description }}</div>
            <div class="text-xs text-gray-400">{{ row.key }}</div>
          </template>
        </el-table-column>

        <el-table-column label="当前值" min-width="220">
          <template #default="{ row }">
            <!-- 未登记项：只读展示原始字符串 -->
            <template v-if="!editable(row)">
              <span class="text-gray-500">{{ row.rawValue ?? "—" }}</span>
            </template>

            <el-switch
              v-else-if="row.type === 'bool'"
              :model-value="draftValue(row) as boolean"
              :disabled="savingKey === row.key"
              @update:model-value="
                (v: string | number | boolean) => setDraft(row, Boolean(v))
              "
            />

            <el-input-number
              v-else-if="row.type === 'int'"
              :model-value="draftValue(row) as number"
              :min="row.min ?? undefined"
              :max="row.max ?? undefined"
              :disabled="savingKey === row.key"
              controls-position="right"
              class="w-[180px]"
              @update:model-value="
                (v: number | undefined) => v !== undefined && setDraft(row, v)
              "
            />

            <el-input
              v-else
              :model-value="String(draftValue(row) ?? '')"
              :disabled="savingKey === row.key"
              class="w-[220px]"
              @update:model-value="(v: string) => setDraft(row, v)"
            />
          </template>
        </el-table-column>

        <el-table-column label="范围 / 默认值" min-width="170">
          <template #default="{ row }">
            <span class="text-xs text-gray-500">{{ boundText(row) }}</span>
          </template>
        </el-table-column>

        <el-table-column label="来源" width="140">
          <template #default="{ row }">
            <el-tooltip
              :content="configSourceOf(row.source).hint"
              placement="top"
            >
              <el-tag :type="configSourceOf(row.source).type" size="small">
                {{ configSourceOf(row.source).label }}
              </el-tag>
            </el-tooltip>
          </template>
        </el-table-column>

        <el-table-column label="更新时间" width="170">
          <template #default="{ row }">
            <span class="text-xs">{{
              row.updatedAt ? fmtTime(row.updatedAt) : "—"
            }}</span>
          </template>
        </el-table-column>

        <el-table-column label="操作" width="150" fixed="right">
          <template #default="{ row }">
            <template v-if="editable(row)">
              <el-button
                link
                type="primary"
                :disabled="!isDirty(row)"
                :loading="savingKey === row.key"
                @click="save(row)"
              >
                保存
              </el-button>
              <el-button
                link
                :disabled="!isDirty(row)"
                @click="clearDraft(row.key)"
              >
                撤销
              </el-button>
            </template>
            <span v-else class="text-xs text-gray-400">不可改</span>
          </template>
        </el-table-column>

        <template #empty>
          <span class="text-gray-400">没有可展示的配置项</span>
        </template>
      </el-table>

      <el-alert v-if="hasUnmanaged" type="info" :closable="false" class="mt-3">
        列表里带「未登记」标记的行是库里存在、但**后端没有登记**的配置项：
        没有任何模块会读它，因此后端拒绝修改（`21502`）。它们通常是运维直接改库
        或历史遗留 —— 保留展示是为了让这类漂移看得见。
      </el-alert>
    </template>

    <el-alert
      v-else
      type="warning"
      :closable="false"
      title="无权限查看系统配置"
      description="系统配置需要 system:manage 权限（仅超级管理员）。若你确实需要，请联系超级管理员。"
    />
  </div>
</template>
