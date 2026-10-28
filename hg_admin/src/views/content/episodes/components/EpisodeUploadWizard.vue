<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { message } from "@/utils/message";
import { fmtBytes } from "@/utils/format";
import { httpErrorMessage } from "@/utils/http-error";
import {
  completeEpisodeUpload,
  initEpisodeUpload,
  type InitEpisodeUploadVo,
  type KeyMaterial
} from "@/api/upload";
import {
  PLAYLIST_NAME,
  partitionFiles,
  uploadFiles,
  type UploadOutcome,
  type UploadProgress
} from "@/utils/cos-upload";
import { postExpiresAt } from "@/utils/s3-upload";
import {
  KEY_BYTES,
  isEncryptedPlaylist,
  keyBytesToBase64,
  parseIvHex,
  videoIdOfKeyName
} from "@/utils/hls-key";

/**
 * 切片上传向导。
 *
 * ## 只需要选**一样**东西：切片目录
 *
 * 密钥材料的两半都在创作者本机、且**都在切片目录里**：
 *
 * ```
 * video/
 *   └─ 第1集/                    ← 选这个目录（整目录上传）
 *        index.m3u8  seg_0000.ts  …
 *        <videoId>.key           ← 16 字节裸密钥（本地读，**绝不上传**）
 * ```
 *
 * `<videoId>.key` 要在 `partitionFiles` **之前**从全量文件列表里读出来
 * （过滤后它就不在列表里了）；IV 从本地 `index.m3u8` 的 `#EXT-X-KEY` 行
 * 解析。两者加文件名（仅溯源）组成 `complete` 的 `key` 对象。
 *
 * > 旧实现让用户额外选一份兄弟文件 `*.manifest.json` 来拿密钥材料；
 * > 密钥改落切片目录后（hls_tool A5，2026-10-02 定案：「路径 A」）
 * > 它是冗余载体，已弃用。见 `hg_server/docs/s01-upload.md` §3.4.5。
 *
 * ## ⚠️ 加密与否的判据必须与**服务端逐条对齐**
 *
 * `10416` / `10417` 那条「⇔」由服务端按 m3u8 判：大小写敏感的
 * `#EXT-X-KEY:` 行、`METHOD=NONE` 不算、缺 `METHOD` 按加密处理。
 * 这条判据已经收进 `@/utils/hls-key` 的 `isEncryptedPlaylist`，
 * 前端**不许**再用别的近似写法（判错的方向要么白传一次、要么静默
 * 把加密集存成未加密）。
 */

/** 服务端 `KeyMaterialDto.videoId` 的 `@MaxLength`。超限就省略该字段（仅溯源） */
const VIDEO_ID_MAX = 64;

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

const picked = ref<File[]>([]);
const skippedSecrets = ref<string[]>([]);
/** 从切片目录本地读出的密钥材料（加密产物才有） */
const keyMaterial = ref<KeyMaterial | null>(null);
/** 本地 m3u8 是不是加密产物 —— 决定要不要交密钥材料（判据见文件头） */
const encrypted = ref(false);

const phase = ref<"idle" | "uploading" | "completing">("idle");
const progress = ref<UploadProgress | null>(null);
const outcomes = ref<UploadOutcome[]>([]);
const missing = ref<string[]>([]);

/**
 * 两类错误**分开存**，因为它们的门控语义相反：
 *
 * - `preflightError`：目录本身不可用（缺播放列表 / 缺 .key / IV 缺失 / 混入
 *   多集产物…）。**参与 `canStart` 门控** —— 修好之前不该开始上传。
 * - `runError`：上传/校验过程中的失败（init 失败 / 有文件没传上去 /
 *   complete 失败）。**不门控** —— 用户按提示点「开始上传」就是重试。
 *
 * ⚠️ 合成一个 ref 曾让任何一次上传失败都把主按钮**永久禁用**，
 * 而文案还写着「先重试它们再交作业」—— 唯一的出路是关掉弹窗重来。
 */
const preflightError = ref("");
const runError = ref("");

/**
 * `init` 会话：**同一次「选目录 → 上传」期间只 init 一次**。
 *
 * ⚠️ 复用是「补传能收敛」的前提：`init` 每次签发**新**的版本化前缀，而
 * `complete` 按 token 里的前缀 ListObjects。若每次重试都重新 init，
 * 10406 补传只有缺的那几个切片会落进新前缀（连 index.m3u8 都没有），
 * 永远收敛不了；且每轮都把上一批已成功的切片变成孤儿前缀。
 * 凭证 30 分钟有效（s01 §6.2），过期（或换目录）才重新 init。
 */
const session = ref<InitEpisodeUploadVo | null>(null);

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
  keyMaterial.value = null;
  encrypted.value = false;
  progress.value = null;
  outcomes.value = [];
  missing.value = [];
  preflightError.value = "";
  runError.value = "";
  session.value = null;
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
  // 清空 value：否则重选**同一个目录**（「重切一次再传」的正常路径）
  // 不会再触发 change，界面表现为「点了没反应」
  input.value = "";

  // 新目录 = 新会话：init 的前缀/凭证不能跨目录复用
  session.value = null;
  encrypted.value = false;
  keyMaterial.value = null;
  preflightError.value = "";
  runError.value = "";
  missing.value = [];
  outcomes.value = [];
  progress.value = null;

  // ⚠️ 密钥要在 partitionFiles **之前**从全量列表里找 —— 过滤后它就不在列表里了
  const keyFiles = all.filter(f => /\.key$/i.test(f.name));
  const keyFile = keyFiles[0];
  const { uploadable, skipped } = partitionFiles(all);

  picked.value = uploadable;
  skippedSecrets.value = skipped;

  // ⚠️ 密钥类文件被跳过要说出来 —— 静默丢弃会变成「我明明选了 21 个」的疑问
  if (skipped.length > 0) {
    message(
      `已跳过 ${skipped.length} 个密钥类文件（切勿上传）：${skipped.join("、")}`,
      { type: "warning" }
    );
  }

  // ⚠️ 选到**父目录**（含多集产物）时，各集的同名 `seg_*.ts` / `index.m3u8`
  //    会并发传进同一个 prefix、后写覆盖先写，而 complete 看到的是
  //    「引用的切片都在」→ 静默混播。密钥那份守卫（多个 .key）对未加密
  //    产物不生效，这条对两种产物都生效。
  const playlists = all.filter(f => f.name.toLowerCase() === PLAYLIST_NAME);
  if (playlists.length > 1) {
    preflightError.value =
      `目录里有 ${playlists.length} 个 ${PLAYLIST_NAME} —— ` +
      "疑似混入了多集产物，请选到单集的切片目录";
    return;
  }
  const playlist = playlists[0];
  if (!playlist) {
    preflightError.value = `目录里没有 ${PLAYLIST_NAME} —— 这不是一份完整的切片产物`;
    return;
  }

  try {
    // 读本地 m3u8：判加不加密（与服务端同判据），加密时顺带取 IV
    const text = await playlist.text();
    encrypted.value = isEncryptedPlaylist(text);
    if (!encrypted.value) return;

    // ── 加密产物：把密钥材料从目录里读出来（路径 A）──
    // 三个失败口径都不许静默：它们是「目录不完整」的三张面孔，
    // 让用户现在就看到，而不是等 complete 报一个对不上号的码。
    if (!keyFile) {
      preflightError.value =
        "加密产物，但切片目录里没有 <videoId>.key —— 目录不完整，重切一次再传";
      return;
    }
    if (keyFiles.length > 1) {
      // 正常产物恰好一把密钥（hls_tool 每个切片目录只写一个 .key）。
      // 多个说明目录里混了别的产物 —— 拿错密钥时服务端**验不出来**
      // （IV 对账只能证明 IV 一致，证明不了密钥对得上），只能在这里拦。
      preflightError.value =
        `目录里有 ${keyFiles.length} 个 .key（${keyFiles.map(f => f.name).join("、")}）` +
        " —— 疑似混入了别的切片产物，请选一个干净的目录";
      return;
    }
    const bytes = new Uint8Array(await keyFile.arrayBuffer());
    if (bytes.length !== KEY_BYTES) {
      preflightError.value =
        `${keyFile.name} 是 ${bytes.length} 字节，` +
        `AES-128 密钥必须恰好 ${KEY_BYTES} 字节`;
      return;
    }
    const ivHex = parseIvHex(text);
    if (!ivHex) {
      preflightError.value =
        `${PLAYLIST_NAME} 的 #EXT-X-KEY 行里没有可用的 IV —— ` +
        "产物不完整或工具版本不对";
      return;
    }
    const videoId = videoIdOfKeyName(keyFile.name);
    keyMaterial.value = {
      // ⚠️ 超长（密钥文件被改过名）就**省略**这个字段：videoId 仅作溯源，
      //    服务端 DTO 是 `@MaxLength(64)`，超限会让整个 complete 被
      //    ValidationPipe 拦成通用的 10001（框架级失败，看不到 104xx）
      videoId: videoId.length <= VIDEO_ID_MAX ? videoId : undefined,
      keyBase64: keyBytesToBase64(bytes),
      ivHex
    };
  } catch (e) {
    // 读盘失败（权限/被占用/文件被换掉）不能裸奔：否则 encrypted 停在
    // 半截状态、按钮可能还亮着，用户传完才会撞上 10416
    preflightError.value = `读取目录内文件失败：${httpErrorMessage(e)} —— 请重选目录`;
  }
}

/** 未加密的产物**必须不传** `key`（服务端按 m3u8 判定，传了报 10417） */
function keyPayload(): KeyMaterial | undefined {
  if (!encrypted.value) return undefined;
  return keyMaterial.value ?? undefined;
}

const canStart = computed(
  () =>
    phase.value === "idle" &&
    picked.value.length > 0 &&
    // 只看**预检**错误：运行期失败（runError）不门控，点按钮就是重试
    !preflightError.value &&
    (!encrypted.value || keyMaterial.value !== null)
);

async function onStart() {
  runError.value = "";
  outcomes.value = [];
  missing.value = [];

  try {
    // ── ① init：定前缀 + 拿临时凭证 ──
    // ⚠️ **同一会话内复用**（见 `session` 的说明）：补传必须落在**同一个**
    //    版本前缀里，重新 init 会换前缀、让补传永远收敛不了
    let s = session.value;
    /**
     * 会话到期时刻（Unix 秒；`null` = **读不出来**）。
     *
     * ⚠️ 两条 driver 的到期时间来源不同：
     * · `tencent-cos` → `credentials.expiredTime`（服务端直接下发）
     * · S3 协议驱动（`aws-s3` / `aliyun-oss`）→ 藏在 `post.fields.policy` 的
     *   base64 JSON 里，由 `postExpiresAt` 解出来
     *
     * 不解 S3 那一侧的话，S3 协议驱动的部署下向导**永远认为会话未过期** ——
     * POST 一过期（30 分钟）就是整批 403，用户只能重选目录 / 重开向导才能换会话。
     *
     * ⚠️ 读不出来时**当成未过期**沿用：宁可让服务端拒（403 有明确报错），
     *    也不要因为解不出来就每次上传都重新 `init` —— 那会换掉版本前缀，
     *    让「补传落在同一个前缀」这条不变量失效（见下面 `session` 的说明）。
     */
    const expiresAt = s
      ? (s.credentials?.expiredTime ?? postExpiresAt(s.post))
      : null;
    // ⚠️ 只有「本来有会话、且会话**已过期**」这一种情况会换前缀 ——
    //    要单独记下来提示用户（见下面的 warning）：重新 init 必然换前缀，
    //    此前已传的分片在新前缀下不被 complete 识别，用户点「重试」时
    //    实际是**整体重传**，不说出来就等于「静默换掉版本前缀」。
    const sessionExpired =
      s !== null &&
      expiresAt !== null &&
      expiresAt * 1000 <= Date.now() + 60_000;
    if (!s || sessionExpired) {
      const init = await initEpisodeUpload(props.episodeId);
      if (!init?.success || !init.data) {
        runError.value = `${init?.message ?? "初始化失败"}（${init?.code}）`;
        return;
      }
      s = init.data;
      session.value = s;
      if (sessionExpired) {
        // ⚠️ 不许改成「过期就不重新 init」（会让上传永远失败），
        //    也不许放弃「同一会话内复用」这条不变量 —— 只能把代价说清楚
        message(
          "上传会话已过期，已重新申请上传前缀；此前的分片属于旧前缀，需要整体重传",
          { type: "warning" }
        );
      }
    }

    // ── ② 并发直传 ──
    phase.value = "uploading";
    outcomes.value = await uploadFiles(picked.value, {
      driver: s.driver,
      // ⚠️ 两条 VO 里 credentials / post **恰好一个非空**（由 driver 决定），
      //    这里照实透传，由 `pickUploader` 决定用哪个（别在这里 if driver 分支）
      credentials: s.credentials ?? undefined,
      post: s.post ?? undefined,
      region: s.region,
      bucket: s.bucket,
      prefix: s.prefix,
      onProgress: p => (progress.value = p)
    });

    if (failed.value.length > 0) {
      runError.value = `有 ${failed.value.length} 个文件没传上去，点「开始上传」重试`;
      return;
    }

    // ── ③ complete：校验完整性 + 落库 ──
    phase.value = "completing";
    const done = await completeEpisodeUpload(s.uploadToken, keyPayload());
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
    //    据此只补传缺的，不必整个目录重传。补传复用同一前缀（见 ① 与 session）
    const errData = done?.data as unknown as { missing?: string[] } | null;
    if (done?.code === 10406 && errData?.missing?.length) {
      missing.value = errData.missing;
      runError.value = `服务端说还缺 ${errData.missing.length} 个切片，点「补传缺失切片」再试一次`;
      // 只留下缺的那些，用户点「开始上传」就是补传
      picked.value = picked.value.filter(f =>
        errData.missing!.includes(f.name)
      );
      progress.value = null;
      outcomes.value = [];
      return;
    }
    runError.value = `${done?.message ?? "校验失败"}（${done?.code}）`;
  } catch (e) {
    runError.value = httpErrorMessage(e);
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
      title="只需要选一样东西：切片目录"
    >
      密钥材料（目录里的 <code>&lt;videoId&gt;.key</code> 与 m3u8 里的 IV）会从
      目录中<strong>本地读取</strong>后随校验一并交给服务端 ——
      这两种文件都<strong>不会上传</strong>；<code>*.key</code> 会被自动跳过。
    </el-alert>

    <!-- 切片目录（唯一输入） -->
    <div class="mb-3">
      <div class="mb-1 flex items-center gap-2">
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
      <span v-if="keyMaterial" class="ml-3 text-sm text-green-600">
        已从目录读取密钥材料{{
          keyMaterial.videoId ? `（${keyMaterial.videoId}）` : ""
        }}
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
      v-if="preflightError"
      type="error"
      :closable="false"
      show-icon
      class="mb-3"
      :title="preflightError"
    />

    <!-- 运行期失败：**不门控**主按钮 —— 点「开始上传 / 补传缺失切片」就是重试 -->
    <el-alert
      v-if="runError"
      type="warning"
      :closable="false"
      show-icon
      class="mb-3"
      :title="runError"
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
