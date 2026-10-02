<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from "vue";
import Hls from "hls.js";
import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import { getPreviewTicket } from "@/api/audit";

/**
 * 待审集的预览播放器。
 *
 * ## ⚠️ 这里的鉴权模型与全站**相反**
 *
 * 播放列表与密钥两条路是 `@Public()` 的 —— **hls.js 取分片时不带
 * `Authorization` 头**，所以服务端把鉴权整个放进了 query token。
 * 也就是说：`playUrl` 本身**就是凭证**，谁拿到谁能播。
 *
 * 前端这边要做的只有一件事：**别把它写进 URL、日志或错误上报**。
 * 它只在本组件的内存里。
 *
 * ## ⚠️⚠️ 凭证只有 5 分钟，**必须处理过期**
 *
 * `PREVIEW_TTL_SECONDS` 是 300 秒（不是 C 端播放 token 的 2 小时）——
 * 审核预览是一次性的，刻意缩短泄露窗口。
 *
 * 但一集 1～3 分钟、审一部剧要看十几集，**token 大概率在中途过期**。
 * 不处理的话症状是「看着看着突然黑屏/卡住」，而且控制台只有一条
 * 网络错误 —— 很难联想到这里。所以：
 *
 * - hls.js 报**致命网络错误**时，提示「预览凭证已过期」并给「重新加载」
 * - 重新加载会**重新签发**一张票（`playUrl` 是新的）
 */

const props = defineProps<{
  modelValue: boolean;
  episodeId: number | null;
  /** 显示用：第 N 集 */
  epNo: number | null;
}>();
const emit = defineEmits<{ "update:modelValue": [boolean] }>();

const videoRef = ref<HTMLVideoElement>();
const loading = ref(false);
/** 凭证过期 / 播放失败时的提示；非空即显示「重新加载」 */
const failure = ref<string>("");
/** 剩余有效期（秒）—— 只在调试时看，但过期提示要靠它算 */
const ttl = ref(0);

let hls: Hls | null = null;
let ttlTimer: ReturnType<typeof setInterval> | null = null;

/** 彻底拆掉播放器与定时器 —— 关闭、切集、组件卸载都要走它 */
function teardown() {
  if (hls) {
    hls.destroy();
    hls = null;
  }
  if (ttlTimer) {
    clearInterval(ttlTimer);
    ttlTimer = null;
  }
  const v = videoRef.value;
  if (v) {
    v.pause();
    v.removeAttribute("src");
    v.load();
  }
}

/**
 * 取票并起播。
 *
 * ⚠️ **每次调用都会拿一张新票** —— 「重新加载」直接复用它，不要再写一份。
 */
async function load() {
  if (props.episodeId == null) return;
  teardown();
  failure.value = "";
  loading.value = true;

  try {
    const res = await getPreviewTicket(props.episodeId);
    if (!res?.success || !res.data?.playUrl) {
      // 直接展示服务端文案：20503（不是待审）/ 20507（切片未就绪）等
      failure.value = res?.message ?? "无法签发预览凭证";
      return;
    }
    ttl.value = res.data.expiresInSeconds;

    await nextTick();
    const video = videoRef.value;
    if (!video) return;

    // ⚠️ Safari 原生支持 HLS，用 hls.js 反而多一层；两条路都要留着
    if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = res.data.playUrl;
      return;
    }
    if (!Hls.isSupported()) {
      failure.value = "当前浏览器不支持 HLS 播放";
      return;
    }

    const inst = new Hls({
      // ⚠️ 不要开 `xhrSetup` 去加 Authorization —— 那两条路是 @Public()，
      //    加了反而会因为 CORS 预检失败而播不了
      enableWorker: true
    });
    hls = inst;

    inst.on(Hls.Events.ERROR, (_e, data) => {
      if (!data.fatal) return;
      /**
       * ⚠️ **这里就是 token 过期真正暴露的地方。**
       *
       * 过期后服务端对播放列表/密钥/分片一律返回业务失败（HTTP 200 或 4xx），
       * hls.js 归类为**致命网络错误**。不区分的话用户只看到黑屏。
       */
      const isNetwork =
        data.type === Hls.ErrorTypes.NETWORK_ERROR ||
        data.type === Hls.ErrorTypes.OTHER_ERROR;
      failure.value = isNetwork
        ? "预览凭证已失效（有效期 5 分钟），或分片已不可用"
        : `播放失败：${data.details}`;
      teardown();
    });

    inst.loadSource(res.data.playUrl);
    inst.attachMedia(video);
  } catch (e) {
    failure.value = httpErrorMessage(e);
  } finally {
    loading.value = false;
  }
}

// 打开时起播，关闭时彻底拆掉（**不能只 pause** —— hls 实例会继续拉流）
watch(
  () => props.modelValue,
  open => {
    if (open) load();
    else teardown();
  }
);

// 换集时重新取票
watch(
  () => props.episodeId,
  () => {
    if (props.modelValue) load();
  }
);

onBeforeUnmount(teardown);

function onClose() {
  emit("update:modelValue", false);
}

function onReload() {
  // 重新签发 —— 用户不需要知道「凭证」这回事，只要按钮有用
  load();
  if (!failure.value) message("已重新加载预览", { type: "success" });
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    :title="epNo != null ? `预览 · 第 ${epNo} 集` : '预览'"
    width="720px"
    destroy-on-close
    @update:model-value="onClose"
    @closed="teardown"
  >
    <div v-loading="loading" class="bg-black rounded" style="min-height: 240px">
      <video
        v-if="!failure"
        ref="videoRef"
        controls
        playsinline
        class="w-full rounded"
        style="max-height: 60vh"
      />
      <el-empty v-else :description="failure" />
    </div>

    <template #footer>
      <div class="flex items-center gap-2">
        <!-- ⚠️ 有效期只有 5 分钟，明说 —— 否则「看到一半断了」会被当成 bug 上报 -->
        <span class="text-xs text-gray-400">
          预览凭证有效期 5 分钟，过期后点「重新加载」即可续上
        </span>
        <div class="flex-1" />
        <el-button v-if="failure" type="primary" @click="onReload">
          重新加载
        </el-button>
        <el-button @click="onClose">关闭</el-button>
      </div>
    </template>
  </el-dialog>
</template>
