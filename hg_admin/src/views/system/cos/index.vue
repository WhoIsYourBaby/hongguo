<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import { can } from "@/utils/capability";
import {
  checkStorage,
  getStorageInfo,
  type StorageCheckVo,
  type StorageInfoVo
} from "@/api/admin-system";
import { checkStepLabel, driverLabel } from "../_shared/dict";

/**
 * 对象存储配置（`/#/system/cos`）—— **只读诊断页**。
 *
 * ## ⚠️ 为什么没有「保存」按钮
 *
 * 决策 D1/D5：**一个部署环境固定一种云**，且**密钥只从环境变量读**
 * （密钥一旦入库，就会顺着 `GET /configs` 回显与审计日志的 `previousValue`
 * 明文落库 —— 见改造方案 §3.4）。所以本页只回答两个问题：
 *
 * 1. 这个环境**实际**用的是哪朵云、桶配对了没（`GET /storage`）
 * 2. 这朵云**现在**通不通（`POST /storage/check`）
 *
 * 换驱动 / 换桶 = 改部署环境变量 + 重启。
 *
 * ⚠️ 「能不能改」以服务端下发的 `editable` / `editableReason` 为准
 * （当前恒为 `false` + 环境变量说明），页面**不硬编码**这个结论 ——
 * 将来服务端放开在线编辑时，页面按同一个字段换文案。
 *
 * ## ⚠️ 自检是「写 + 读 + 删」，不是 ping
 *
 * 服务端会真的往桶里写一个 `__storage_probe__/…` 对象再删掉。四步缺一不可：
 * 只写不读会漏掉「能写不能读」，读了不删会在桶里留垃圾。
 */

const canView = can("systemCos");

const loading = ref(false);
const checking = ref(false);
const info = ref<StorageInfoVo | null>(null);
const checkResult = ref<StorageCheckVo | null>(null);

async function load() {
  if (!canView) return;
  loading.value = true;
  try {
    const res = await getStorageInfo();
    if (res?.success && res.data) {
      info.value = res.data;
      return;
    }
    message(res?.message ?? "加载存储配置失败", { type: "error" });
  } catch (e) {
    // ⚠️ 框架级失败（400/429/5xx）不进 `res.success` 分支，必须单独接住
    message(httpErrorMessage(e), { type: "error" });
  } finally {
    loading.value = false;
  }
}

onMounted(load);

async function runCheck() {
  checking.value = true;
  checkResult.value = null;
  try {
    const res = await checkStorage();
    if (res?.success && res.data) {
      checkResult.value = res.data;
      message(res.data.ok ? "自检通过" : "自检未通过，见下方每一步的结果", {
        type: res.data.ok ? "success" : "warning"
      });
      return;
    }
    // 21508（驱动未接入）走这里 —— 服务端 message 直接给运维看
    message(res?.message ?? "自检失败", { type: "error" });
  } catch (e) {
    message(httpErrorMessage(e), { type: "error" });
  } finally {
    checking.value = false;
  }
}

const canCheck = computed(() => info.value?.driverSupported === true);

/**
 * 「能不能改」由**服务端**说了算（`StorageInfoVo.editable`），
 * 页面**不许硬编码**成「永远只读」—— 当前服务端恒为 `false`，
 * 但把 `true` 这条路写死成「不提供保存」会让将来放开在线编辑时，
 * 页面还在说反话。
 */
const editable = computed(() => info.value?.editable === true);

/**
 * 只读 / 可编辑的**权威口径**来自服务端的 `editableReason`，
 * 页面只负责渲染它。`null` / 空串时给兜底文案（不是不显示）。
 */
const editableReason = computed(() => {
  const reason = info.value?.editableReason?.trim();
  if (reason) return reason;
  return editable.value
    ? "服务端未说明可编辑的方式与权限，请以接口返回的能力为准。"
    : "本页只读：一个部署环境只生效一种对象存储，且密钥只从环境变量读取（绝不入库、绝不经接口回显）。换驱动或换桶请改部署环境变量并重启服务。";
});

/** 可空字段统一渲染成 `—`，不要显示 `null` */
function text(value: string | null): string {
  return value === null || value === "" ? "—" : value;
}
</script>

<template>
  <div v-loading="loading" class="p-4">
    <template v-if="canView">
      <el-alert type="info" :closable="false" class="mb-3">
        <template #title>
          {{
            editable ? "存储配置支持在线修改" : "本页是**只读诊断**，不提供保存"
          }}
        </template>
        <div class="text-xs leading-5">
          <!-- 权威口径：服务端下发的 editableReason（null 时用兜底文案） -->
          {{ editableReason }}<br />
          ⚠️ 换云之后**此前上传的内容不会被自动迁移**：历史剧集的切片与封面
          仍在原存储里，播放与封面会取不到。换云属于部署期操作。
        </div>
      </el-alert>

      <el-descriptions
        v-if="info"
        :column="2"
        border
        title="当前生效配置"
        class="mb-4"
      >
        <el-descriptions-item label="存储驱动">
          <el-tag size="small">{{ driverLabel(info.driver) }}</el-tag>
          <span class="ml-2 text-xs text-gray-400">
            {{
              info.driverEnv === null
                ? "未设 STORAGE_DRIVER（走默认）"
                : `STORAGE_DRIVER=${info.driverEnv}`
            }}
          </span>
        </el-descriptions-item>

        <el-descriptions-item label="就绪状态">
          <el-tag v-if="info.ready" type="success" size="small">已就绪</el-tag>
          <el-tag v-else type="danger" size="small">未就绪</el-tag>
          <el-tag
            v-if="!info.driverSupported"
            type="warning"
            size="small"
            class="ml-2"
          >
            该驱动尚未接入（仅展示）
          </el-tag>
        </el-descriptions-item>

        <el-descriptions-item label="地域">
          {{ text(info.region) }}
        </el-descriptions-item>
        <el-descriptions-item label="存储桶">
          {{ text(info.bucket) }}
        </el-descriptions-item>

        <el-descriptions-item
          v-if="info.driver === 'tencent-cos'"
          label="APPID"
        >
          {{ text(info.appId) }}
        </el-descriptions-item>
        <el-descriptions-item v-else label="访问端点">
          <!-- 非 COS driver 的端点：aws-s3 = 可选的自定义端点；aliyun-oss = 服务端按
               region 派生的 OSS S3 兼容端点（https://s3.oss-{region}.aliyuncs.com） -->
          {{ text(info.endpoint) }}
        </el-descriptions-item>

        <el-descriptions-item label="凭据（ID）">
          <span class="text-xs">{{ info.credentialIdEnv }}</span>
          <span class="ml-2">{{ text(info.credentialIdFingerprint) }}</span>
        </el-descriptions-item>
        <el-descriptions-item label="凭据（密钥）">
          <el-tag
            :type="info.secretConfigured ? 'success' : 'danger'"
            size="small"
          >
            {{ info.secretConfigured ? "已配置" : "未配置" }}
          </el-tag>
          <span class="ml-2 text-xs text-gray-400">
            {{ info.credentialKeyEnv }}（值不回显）
          </span>
        </el-descriptions-item>

        <el-descriptions-item label="CDN 基址">
          {{ text(info.cdnBase) }}
          <span v-if="info.cdnBase === null" class="ml-2 text-xs text-gray-400">
            未配 → 切片走预签名 URL
          </span>
        </el-descriptions-item>
        <el-descriptions-item label="公网基址">
          {{ text(info.publicBaseUrl) }}
        </el-descriptions-item>
      </el-descriptions>

      <el-alert
        v-if="info && info.missing.length > 0"
        type="error"
        :closable="false"
        class="mb-3"
        title="以下配置缺失或非法，需要对象存储的接口会失败"
      >
        <ul class="text-xs leading-5">
          <li v-for="m in info.missing" :key="m">· {{ m }}</li>
        </ul>
      </el-alert>

      <el-card shadow="never" class="mb-3">
        <template #header>
          <div class="flex items-center justify-between">
            <span>连通性自检</span>
            <el-button
              type="primary"
              :loading="checking"
              :disabled="!canCheck"
              @click="runCheck"
            >
              运行自检
            </el-button>
          </div>
        </template>

        <p class="text-xs leading-5 text-gray-500">
          服务端会向桶里写入一个
          <code>__storage_probe__/</code> 开头的探针对象， 依次执行 写入 →
          读元信息 → 读内容比对 → 删除。任何一步失败都会短路，
          后续步骤标记为「已跳过」。
          <template v-if="!canCheck">
            当前驱动尚未接入数据面，自检不可用。
          </template>
        </p>

        <el-table
          v-if="checkResult"
          :data="checkResult.steps"
          border
          size="small"
        >
          <el-table-column label="步骤" width="200">
            <template #default="{ row }">{{
              checkStepLabel(row.name)
            }}</template>
          </el-table-column>
          <el-table-column label="结果" width="100">
            <template #default="{ row }">
              <el-tag :type="row.ok ? 'success' : 'danger'" size="small">
                {{ row.ok ? "通过" : "失败" }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="耗时" width="100">
            <template #default="{ row }">{{ row.ms }} ms</template>
          </el-table-column>
          <el-table-column label="错误">
            <template #default="{ row }">
              <span class="text-xs text-red-500">{{ row.error ?? "—" }}</span>
            </template>
          </el-table-column>
        </el-table>

        <el-alert
          v-if="checkResult && !checkResult.ok"
          type="warning"
          :closable="false"
          class="mt-2"
          title="自检未通过"
          :description="`探针对象：${checkResult.probeKey}。请按失败步骤的原因排查（凭证权限、桶名/地域、CORS 与网络）。`"
        />
      </el-card>
    </template>

    <el-alert
      v-else
      type="warning"
      :closable="false"
      title="无权限查看对象存储配置"
      description="该页面需要 system:manage 权限（仅超级管理员）。"
    />
  </div>
</template>
