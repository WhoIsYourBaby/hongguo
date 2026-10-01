<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { message } from "@/utils/message";
import { fmtBytes } from "@/utils/format";
import { httpErrorMessage } from "@/utils/http-error";
import {
  completeEpisodeUpload,
  initEpisodeUpload,
  type KeyMaterial
} from "@/api/upload";
import {
  PLAYLIST_NAME,
  isSecretFile,
  partitionFiles,
  uploadFiles,
  type UploadOutcome,
  type UploadProgress
} from "@/utils/cos-upload";

/**
 * 切片上传向导。
 *
 * ## 为什么是**两个**输入
 *
 * 切片目录与清单文件是**兄弟关系**，不在同一个目录里：
 *
 * ```
 * video/
 *   ├─ 第1集/                    ← ① 选这个目录（整目录上传）
 *   │    index.m3u8  seg_0000.ts  …
 *   └─ 第1集.manifest.json       ← ② 单独选这个（含密钥材料）
 * ```
 *
 * 清单**不上传**，它只用于把 `keyBase64` / `ivHex` 交给 `complete`
 * （密钥的原始字节在创作者本机，浏览器读不到任意路径 —— 见 §3.4.5）。
 *
 * ## ⚠️ 加密与否由**本地 m3u8 有没有 `EXT-X-KEY`** 判定
 *
 * 服务端就是这么判的（`10416` / `10417` 那条「⇔」），前端必须用**同一条判据**，
 * 否则会出现「前端以为不用传密钥、服务端以为必须传」的错配。
 * 所以这里读本地 `index.m3u8` 的文本，而不是「用户选没选清单」。
 */

const props = defineProps<{
  modelValue: boolean;
  episodeId: number;
  /** 当前媒体状态，用于展示「上次传到哪」 */
  mediaStatus?: string;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  /** 上传并校验成功 */
  uploaded: [];
}>();

const dirInput = ref<HTMLInputElement>();
const manifestInput = ref<HTMLInputElement>();

const picked = ref<File[]>([]);
const skippedSecrets = ref<string[]>([]);
const manifest = ref<KeyMaterial | null>(null);
/** 本地 `index.m3u8` 里有没有 `EXT-X-KEY` —— 决定要不要交密钥材料 */
const encrypted = ref(false);

const phase = ref<"idle" | "uploading" | "completing">("idle");
const progress = ref<UploadProgress | null>(null);
const outcomes = ref<UploadOutcome[]>([]);
const missing = ref<string[]>([]);
const errorText = ref("");

const totalBytes = computed(() => picked.value.reduce((s, f) => s + f.size, 0));
const failed = computed(() => outcomes.value.filter(o => !o.ok));

const percent = computed(() => {
  const p = progress.value;
  if (!p || p.total === 0) return 0;
  return Math.round((p.settled / p.total) * 100);
});

function reset() {
  picked.value = [];
  skippedSecrets.value = [];
  manifest.value = null;
  encrypted.value = false;
  progress.value = null;
  outcomes.value = [];
  missing.value = [];
  errorText.value = "";
  phase.value = "idle";
}

watch(
  () => props.modelValue,
  open => {
    if (open) reset();
  }
);

/** 选目录。`webkitdirectory` 给出的是**递归**的全目录文件列表 */
async function onPickDir(e: Event) {
  const input = e.target as HTMLInputElement;
  const all = Array.from(input.files ?? []);
  const { uploadable, skipped } = partitionFiles(all);

  picked.value = uploadable;
  skippedSecrets.value = skipped;
  missing.value = [];
  outcomes.value = [];

  // ⚠️ 密钥类文件被跳过要说出来 —— 静默丢弃会变成「我明明选了 21 个」的疑问
  if (skipped.length > 0) {
    message(
      `已跳过 ${skipped.length} 个密钥类文件（切勿上传）：${skipped.join("、")}`,
      { type: "warning" }
    );
  }

  // 读本地 m3u8 判断加不加密
  const playlist = uploadable.find(f => f.name.toLowerCase() === PLAYLIST_NAME);
  if (!playlist) {
    encrypted.value = false;
    errorText.value = `目录里没有 ${PLAYLIST_NAME} —— 这不是一份完整的切片产物`;
    return;
  }
  errorText.value = "";
  const text = await playlist.text();
  encrypted.value = /#EXT-X-KEY/i.test(text);
  if (encrypted.value && !manifest.value) {
    message("这是**加密产物**，还需要选择同名的 manifest.json", {
      type: "warning"
    });
  }
}

async function onPickManifest(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    const raw = JSON.parse(await file.text()) as Record<string, unknown>;
    manifest.value = {
      videoId: typeof raw.videoId === "string" ? raw.videoId : undefined,
      keyBase64: typeof raw.keyBase64 === "string" ? raw.keyBase64 : undefined,
      ivHex: typeof raw.ivHex === "string" ? raw.ivHex : undefined
    };
    if (!manifest.value.keyBase64 || !manifest.value.ivHex) {
      message("清单里缺少 keyBase64 或 ivHex", { type: "error" });
      manifest.value = null;
    }
  } catch {
    message("清单文件不是合法 JSON", { type: "error" });
    manifest.value = null;
  }
}

/** 未加密的产物**必须不传** `key`（服务端按 m3u8 判定，传了报 10417） */
function keyPayload(): KeyMaterial | undefined {
  if (!encrypted.value) return undefined;
  return manifest.value ?? undefined;
}

const canStart = computed(
  () =>
    phase.value === "idle" &&
    picked.value.length > 0 &&
    !errorText.value &&
    (!encrypted.value || manifest.value !== null)
);

async function onStart() {
  errorText.value = "";
  outcomes.value = [];
  missing.value = [];

  let prefix = "";
  let uploadToken = "";
  try {
    // ── ① init：定前缀 + 拿临时凭证（**只调一次**，重调会换前缀）──
    const init = await initEpisodeUpload(props.episodeId);
    if (!init?.success || !init.data) {
      errorText.value = `${init?.message ?? "初始化失败"}（${init?.code}）`;
      return;
    }
    prefix = init.data.prefix;
    uploadToken = init.data.uploadToken;

    // ── ② 并发直传 ──
    phase.value = "uploading";
    outcomes.value = await uploadFiles(picked.value, {
      credentials: init.data.credentials,
      region: init.data.region,
      bucket: init.data.bucket,
      prefix,
      onProgress: p => (progress.value = p)
    });

    if (failed.value.length > 0) {
      errorText.value = `有 ${failed.value.length} 个文件没传上去，先重试它们再交作业`;
      return;
    }

    // ── ③ complete：校验完整性 + 落库 ──
    phase.value = "completing";
    const done = await completeEpisodeUpload(uploadToken, keyPayload());
    if (done?.success) {
      message(
        `上传完成：${done.data?.segmentCount ?? 0} 个切片，` +
          `${Math.round((done.data?.durationMs ?? 0) / 1000)} 秒`,
        { type: "success" }
      );
      emit("uploaded");
      emit("update:modelValue", false);
      return;
    }

    // ⚠️ `10406`（缺切片）时服务端在 `data.missing` 里给出**缺了哪几个** ——
    //    据此只补传缺的，不必整个目录重传
    const errData = done?.data as unknown as { missing?: string[] } | null;
    if (done?.code === 10406 && errData?.missing?.length) {
      missing.value = errData.missing;
      errorText.value = `服务端说还缺 ${errData.missing.length} 个切片，补传后再试一次`;
      // 只留下缺的那些，用户点「开始上传」就是补传
      picked.value = picked.value.filter(f =>
        errData.missing!.includes(f.name)
      );
      progress.value = null;
      outcomes.value = [];
      return;
    }
    errorText.value = `${done?.message ?? "校验失败"}（${done?.code}）`;
  } catch (e) {
    errorText.value = httpErrorMessage(e);
  } finally {
    phase.value = "idle";
  }
}
</script>

<template>
  <el-dialog
    :model-value="props.modelValue"
    title="上传切片"
    width="680px"
    destroy-on-close
    :close-on-click-modal="false"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <el-alert
      type="info"
      :closable="false"
      show-icon
      class="mb-3"
      title="需要选两样东西"
    >
      切片目录本身，以及它**旁边的** <code>manifest.json</code>
      （清单不参与上传，只用来把密钥材料交给服务端）。目录里的
      <code>*.key</code> 会被自动跳过。
    </el-alert>

    <!-- ① 切片目录 -->
    <div class="mb-3">
      <div class="mb-1 flex items-center gap-2">
        <el-tag size="small" type="primary">①</el-tag>
        <span>切片目录</span>
      </div>
      <input
        ref="dirInput"
        type="file"
        webkitdirectory
        multiple
        class="hidden"
        @change="onPickDir"
      />
      <el-button :disabled="phase !== 'idle'" @click="dirInput?.click()">
        选择目录
      </el-button>
      <span v-if="picked.length" class="ml-3 text-sm text-gray-500">
        {{ picked.length }} 个文件 / {{ fmtBytes(totalBytes) }}
        <el-tag v-if="encrypted" type="warning" size="small" class="ml-2">
          加密产物
        </el-tag>
        <el-tag v-else type="info" size="small" class="ml-2">未加密</el-tag>
      </span>
    </div>

    <!-- ② 清单 -->
    <div class="mb-3">
      <div class="mb-1 flex items-center gap-2">
        <el-tag size="small" :type="encrypted ? 'danger' : 'info'"> ② </el-tag>
        <span>
          清单文件
          <span class="text-xs text-gray-400">
            （加密产物必选，未加密可跳过）
          </span>
        </span>
      </div>
      <input
        ref="manifestInput"
        type="file"
        accept="application/json,.json"
        class="hidden"
        @change="onPickManifest"
      />
      <el-button :disabled="phase !== 'idle'" @click="manifestInput?.click()">
        选择 manifest.json
      </el-button>
      <span v-if="manifest" class="ml-3 text-sm text-green-600">
        已读取密钥材料{{ manifest.videoId ? `（${manifest.videoId}）` : "" }}
      </span>
    </div>

    <!-- 进度 -->
    <div v-if="progress" class="mb-3">
      <el-progress :percentage="percent" :stroke-width="14" />
      <div class="mt-1 text-xs text-gray-500">
        {{ progress.settled }} / {{ progress.total }} 已完成 · 成功
        {{ progress.ok }} · 失败 {{ progress.failed }}
        <span v-if="progress.current.length">
          · 正在传 {{ progress.current.join("、") }}
        </span>
      </div>
    </div>

    <!-- 失败明细 -->
    <el-alert
      v-if="failed.length"
      type="error"
      :closable="false"
      show-icon
      class="mb-3"
    >
      <template #title>{{ failed.length }} 个文件上传失败</template>
      <div class="max-h-[120px] overflow-y-auto text-xs">
        <div v-for="f in failed.slice(0, 20)" :key="f.name">
          {{ f.name }} —— {{ f.message }}（试了 {{ f.attempts }} 次）
        </div>
      </div>
    </el-alert>

    <el-alert
      v-if="errorText"
      type="warning"
      :closable="false"
      show-icon
      class="mb-3"
      :title="errorText"
    >
      <div v-if="missing.length" class="max-h-[120px] overflow-y-auto text-xs">
        缺少：{{ missing.join("、") }}
      </div>
    </el-alert>

    <template #footer>
      <el-button
        :disabled="phase !== 'idle'"
        @click="emit('update:modelValue', false)"
      >
        关闭
      </el-button>
      <el-button
        type="primary"
        :loading="phase !== 'idle'"
        :disabled="!canStart"
        @click="onStart"
      >
        {{ missing.length ? "补传缺失切片" : "开始上传" }}
      </el-button>
    </template>
  </el-dialog>
</template>
