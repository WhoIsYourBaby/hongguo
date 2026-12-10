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

let hls: Hls | null = null;

/**
 * `load()` 的调用序号 —— **只有最新那次允许起播**。
 *
 * ⚠️⚠️ **不加这个，每次「换一集预览」都会泄漏一个 hls 实例**（已实证）。
 *
 * 成因是三个事实叠加：
 *
 * 1. `detail.vue` 的 `openPreview()` 在**同一个 tick** 里先改 `episodeId`
 *    再改 `visible`；
 * 2. 本组件有**两个** watcher（`modelValue` / `episodeId`）—— 同一次 flush 内
 *    各自入队、**互不去重**，两个回调里 `modelValue` 都已是 `true`
 *    ⇒ `load()` 被调用**两次**；
 * 3. `hls = inst` 是无条件覆盖，而两次 `load()` 开头的 `teardown()` 跑的时候
 *    两个请求都还没回来、`hls` 还是 `null` ⇒ **后创建的把前一个覆盖掉，
 *    前一个再也没人能销毁**。
 *
 * 后果不只是内存：僵尸实例的 ERROR 闭包调的是本文件的 `teardown()`，
 * 它一旦报致命错，会把**当前正在播的那个**实例拆掉，用户看到「播着播着变错误页」。
 */
let loadSeq = 0;

/** 彻底拆掉播放器 —— 关闭、切集、组件卸载都要走它 */
function teardown() {
  if (hls) {
    hls.destroy();
    hls = null;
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
  // ⚠️ 先领号 —— 之后每个 await 回来都要验号（见 `loadSeq` 的注释）
  const my = ++loadSeq;
  teardown();
  failure.value = "";
  loading.value = true;

  try {
    const res = await getPreviewTicket(props.episodeId);
    if (my !== loadSeq) return; // 已被更新的一次 load 取代，丢弃
    if (!res?.success || !res.data?.playUrl) {
      // 直接展示服务端文案：20503（不是待审）/ 20507（切片未就绪）等
      failure.value = res?.message ?? "无法签发预览凭证";
      return;
    }

    await nextTick();
    if (my !== loadSeq) return;
    const video = videoRef.value;
    if (!video) return;

    /**
     * ## ⚠️⚠️ 分支顺序必须是「**先 hls.js，原生只作兜底**」
     *
     * 我第一版写反了（先问 `canPlayType`），**那样在 Chrome 上根本播不了** ——
     * 实测无头 Chrome 的 `video.canPlayType("application/vnd.apple.mpegurl")`
     * 返回 **`"maybe"`**（真值），但 Chrome **并不支持原生 HLS**。于是代码走了
     * 原生分支：把 m3u8 当普通视频源塞给 `<video>` → 取回来解析不了 → 报错。
     *
     * 更隐蔽的是它**看起来像在工作**：Chrome 会去请求那个 m3u8 URL，网络面板里
     * 有一条 200，很容易被当成「hls.js 正常取到了播放列表」。
     * （我批 6 的自测就是这么被骗过去的。）
     *
     * `canPlayType` 的返回值只能当**线索**，不能当能力判定 ——
     * `Hls.isSupported()` 会真的去探测 `MediaSource`，那个才作数。
     * 顺序反过来之后：Chrome/Edge/Firefox 走 hls.js；只有
     * **Safari（尤其 iOS，没有 MSE）** 才落到原生分支。
     */
    if (!Hls.isSupported()) {
      if (!video.canPlayType("application/vnd.apple.mpegurl")) {
        failure.value = "当前浏览器不支持 HLS 播放";
        return;
      }
      /**
       * ⚠️ 原生这条路**必须自己挂 `error` 监听** —— hls.js 那条靠
       * `Hls.Events.ERROR` 写 `failure`，原生没有它。不挂的话播不了时
       * 用户看到的是一块**没有任何文字的黑框**，而且「重新加载」按钮是
       * `v-if="failure"` ⇒ `failure` 恒为空串，**连重试入口都没有**。
       */
      video.addEventListener(
        "error",
        () => {
          if (my !== loadSeq) return;
          failure.value =
            "播放失败：浏览器无法加载该预览（凭证可能已过期，或分片不可用）";
        },
        { once: true }
      );
      video.src = res.data.playUrl;
      return;
    }

    const inst = new Hls({
      // ⚠️ 不要开 `xhrSetup` 去加 Authorization —— 那两条路是 @Public()，
      //    加了反而会因为 CORS 预检失败而播不了
      enableWorker: true
    });
    hls = inst;

    inst.on(Hls.Events.ERROR, (_e, data) => {
      // ⚠️ **必须先确认报错的是当前这个实例** —— 僵尸实例的闭包指向的是
      //    本文件的 `teardown()`，不设这道闸它会把正在播的那个拆掉
      if (hls !== inst) return;

      /**
       * ## ⚠️⚠️ 关于「凭证过期」的真实因果（我第一版写反了，这里是核实过的）
       *
       * **开播之后 token 再过期，不会有任何请求报错。** 因为只有两条请求带
       * 预览 token：播放列表与密钥。而：
       *
       * - 播放列表是 **VOD**（服务端强制 `#EXT-X-ENDLIST`），hls.js 只在
       *   **直播**时才重载 level ⇒ 它一辈子只取一次；
       * - 密钥在开播前取一次并缓存；
       * - **切片行是独立签名的绝对地址、不带 token**（COS 默认签 7200 秒）。
       *
       * 所以「一集 1～3 分钟、审十几集，token 大概率中途过期 → 看着看着黑屏」
       * **这条因果链是错的**。第一版注释这么写，是把影响说大了。
       *
       * **真正会踩到的是**：开播**那一刻**票就已经过期（或本来就无效）——
       * 首次加载拿到的是 `HTTP 200 + JSON 信封`，hls.js 报
       * `MANIFEST_PARSING_ERROR` / `NETWORK_ERROR` / **`fatal: true`**，
       * 也就是下面这一段。
       *
       * 另有两条**非致命**的静默路径（今天不可达，因为播放列表被强制成 VOD）：
       * level 重载失败是 `fatal: false`，密钥请求拿到 JSON 会被当成 AES key
       * （`key-loader` 不校验长度）→ 解出垃圾 → 分段被当 gap 跳过。将来若支持
       * 直播型播放列表，这两条会变成**无声黑屏**，届时要把它们也接上。
       */
      if (!data.fatal) return;

      /**
       * ⚠️⚠️ **文案不能咬定是「凭证失效」** —— 实测踩过：
       *
       * 本机 `CDN_BASE` 为空 ⇒ 分片走 **COS 预签名**（见 `slice-url.ts`），
       * 而那个桶**没有配 CORS** ⇒ 浏览器把请求拦在 `net::ERR_FAILED
       * MissingAllowOriginHeader`。表现是：**黑屏约 35 秒**（hls.js 重试
       * 到上限才报致命错），然后弹出「凭证已失效」—— **把人指向 token，
       * 而真凶是桶的跨域配置**。
       *
       * 浏览器**不会**把 CORS 的具体原因暴露给 JS（安全设计），所以前端
       * **分不清**「token 过期」和「跨域被拦」。分不清就别装懂，
       * 把两种可能都列出来，并给出可操作的方向。
       *
       * ⚠️ 另外：只把 `NETWORK_ERROR` 归到这里。`OTHER_ERROR` 的成员是
       * `INTERNAL_EXCEPTION` / `ATTACH_MEDIA_ERROR` / 切换 / DRM 等，
       * 与取流无关 —— 第一版把它们也归成「凭证失效」，是误报。
       */
      failure.value =
        data.type === Hls.ErrorTypes.NETWORK_ERROR
          ? "无法加载视频分片。常见原因：预览凭证已过期（有效期 5 分钟），" +
            "或分片域名的跨域（CORS）未放行 —— 后者需要运维在对象存储/CDN 上配置"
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

/**
 * ⚠️ **必须是「一个 watcher 看两个源」，不能拆成两个。**
 *
 * `detail.vue` 的 `openPreview()` 在**同一个 tick** 里先改 `episodeId`
 * 再改 `visible`。拆成两个 watcher 的话它们**各自入队、互不去重** ——
 * 一次点击触发**两次 `load()`**，于是签两张票、建两个 hls 实例，
 * 后一个把前一个覆盖掉、前一个永远没人销毁（实证过的泄漏）。
 *
 * 数组源在同一次 flush 里**只会回调一次**，这才是「一次意图 = 一次加载」。
 */
watch(
  () => [props.modelValue, props.episodeId] as const,
  ([open]) => {
    if (open) load();
    else teardown();
  }
);

onBeforeUnmount(teardown);

function onClose() {
  emit("update:modelValue", false);
}

async function onReload() {
  // 重新签发 —— 用户不需要知道「凭证」这回事，只要按钮有用
  //
  // ⚠️ **必须 await 再判** —— `load()` 在第一个 await 之前就同步把
  //    `failure` 清空了，不 await 的话 `!failure.value` 恒为真，
  //    重新签票**失败**也会弹「已重新加载预览」
  await load();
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
