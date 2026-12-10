<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from "vue";
import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import {
  createDrama,
  dramaFieldOfErrorCode,
  getDrama,
  updateDrama,
  type CreateDramaPayload,
  type DramaVo
} from "@/api/content";
import { signAdminScene } from "@/api/upload";
import {
  IMAGE_MAX_BYTES,
  buildImageObjectName,
  uploadFiles
} from "@/utils/cos-upload";
import { memberPriceCoin } from "@/utils/member-price";
import CategoryTagPicker from "../../_shared/CategoryTagPicker.vue";

/**
 * 建剧 / 编辑剧。
 *
 * ## ⚠️ 可编辑性矩阵（判据在服务端，这里只是**提前置灰**）
 *
 * 服务端 `assertDramaContentEditable` / `assertPriceLocked` /
 * `assertFreeCountEditable` 是三条判据的**合取**：
 *
 * | 组 | 字段 | 条件 |
 * |---|---|---|
 * | 内容 | 标题/封面/简介/分类/标签 | `auditStatus ∈ {DRAFT, REJECTED}` |
 * | 钱 | `episodePriceCoin` | 内容组 **且** `publishedAt === null`（否则 `20411`） |
 * | 钱 | `vipDiscount` | 内容组 **且** `publishedAt === null`（否则 `20411`） |
 * | 钱 | `vipFreeEpisodeCount` | 内容组 **且** `publishedAt === null`（否则 `20411`） |
 * | 钱 | `freeEpisodeCount` | 内容组 **且** `publishedAt === null`（否则 `20410`） |
 *
 * ⚠️ `vipFreeEpisodeCount` 的**上限是服务端现算的 `totalEpisodes`**，超出报
 * `20425`（建剧时不判）—— 前端只提示上限，**不自己编报错文案**，直接显示
 * 服务端 `message`。
 *
 * ⚠️ **「钱组能不能改」看的是 `publishedAt`（是否曾经上架过），
 * 不是 `shelfStatus === 'ONLINE'`。** 一部「上线过 → 下架」的剧
 * `shelfStatus` 回到 `OFFLINE`，但定价**永久锁死**，任何接口都改不回来。
 * 用 `shelfStatus` 判会给出一个「看起来能改、点了必失败」的输入框。
 *
 * ## ⚠️ 不可编辑时**不发**对应字段
 *
 * 服务端只要看见字段非 `undefined` 就走可编辑性校验 —— 无脑全量提交会让
 * 「只想改个标题」的 `PENDING` 剧直接吃 `20410`。所以下面按组挑字段发。
 */

const props = defineProps<{
  modelValue: boolean;
  /** `null` = 新建 */
  dramaId: number | null;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  saved: [];
}>();

const loading = ref(false);
const submitting = ref(false);
const formRef = ref();
/** 编辑时载入的原值，用于算可编辑性与回填 */
const origin = ref<DramaVo | null>(null);

/**
 * 封面走「弹窗内直传」：选图 → 签 `drama_cover` 场景凭证 → 直传 COS →
 * `form.cover` = `cover/{adminId}/{对象名}`（b03 要求的前缀形态）。
 *
 * ## 两个已知限制（都不是本次能解的）
 *
 * - **已存在的封面无法预览**：桶是私有的、`publicUrl` 还是 `null`，
 *   而 `cover` 存的是桶内相对路径（不是可访问的 URL）。所以只有
 *   **刚选的这张**能本地预览，回填的旧封面只显示路径文字。
 * - **换封面不删旧对象**：s01 没有删除接口，旧对象会留在桶里当孤儿。
 *   中途取消也一样（对象已传、表单没提交）—— 可接受，量小而私有。
 */
const coverInput = ref<HTMLInputElement>();
const coverUploading = ref(false);
/** 本地预览的 `blob:` URL（仅本次会话选过的图） */
const coverPreview = ref("");

/**
 * 封面操作的**会话代次**。开/关弹窗、每次重新选图都自增。
 *
 * ⚠️ 直传是异步的，await 回来时弹窗可能已经关了、甚至已经换成了另一部剧。
 * 那时再写 `form.cover` 会把迟到的结果**染到别人的表单上**，而且服务端
 * 拦不住（前缀是提交者自己的 `cover/{adminId}/`、对象也确实存在）——
 * 所以任何写回/提示之前都必须核对自己的代次，不一致就整个丢弃。
 */
const coverSession = ref(0);

function revokeCoverPreview() {
  if (coverPreview.value) {
    URL.revokeObjectURL(coverPreview.value);
    coverPreview.value = "";
  }
}

// 组件被卸载（路由离开）时 watch 不会触发 —— 预览的 blob 得在这里放掉
onBeforeUnmount(revokeCoverPreview);

const form = reactive<CreateDramaPayload & { tagIds: number[] }>({
  title: "",
  cover: "",
  description: "",
  categoryId: null as unknown as number,
  tagIds: [],
  episodePriceCoin: 8,
  // 0 = 会员免费（与存量剧口径一致）
  vipDiscount: 0,
  // 0 = 关闭 VIP 免费窗口（与存量剧行为逐字一致）
  vipFreeEpisodeCount: 0,
  freeEpisodeCount: 2
});

const isEdit = computed(() => props.dramaId !== null);

/** 内容组：仅 `DRAFT` / `REJECTED` 可改。新建时恒为真 */
const contentEditable = computed(() => {
  if (!isEdit.value) return true;
  const s = origin.value?.auditStatus;
  return s === "DRAFT" || s === "REJECTED";
});

/**
 * 钱组：内容组 **且** 从未上架过。
 * 新建的剧 `publishedAt` 必为 `null`，所以只看编辑态。
 */
const moneyEditable = computed(
  () => contentEditable.value && (origin.value?.publishedAt ?? null) === null
);

/** 整个表单没有任何可改字段时，提交按钮直接禁用 */
const nothingEditable = computed(() => isEdit.value && !contentEditable.value);

/**
 * 会员实付预览 —— 服务端才是权威，这里只帮运营看清折扣的含义。
 *
 * ⚠️ **算出来的数字不参与任何提交**：提交的是折扣本身，扣费价由服务端
 *    按同一公式现算（`floor(原价 × 折扣 / 10)`）。
 */
const memberPreview = computed(() =>
  memberPriceCoin(
    Number(form.episodePriceCoin) || 0,
    Number(form.vipDiscount) || 0
  )
);

const rules = {
  title: [
    { required: true, message: "请输入标题", trigger: "blur" },
    { min: 1, max: 128, message: "长度需在 1–128 字符之间", trigger: "blur" }
  ]
};

watch(
  () => props.modelValue,
  async open => {
    // 关/开都释放上一轮的本地预览 URL（图已提交或已放弃，都不该继续占着），
    // 并让还在飞的上传作废（见 coverSession 的说明）
    coverSession.value += 1;
    coverUploading.value = false;
    revokeCoverPreview();
    if (!open) return;
    origin.value = null;
    Object.assign(form, {
      title: "",
      cover: "",
      description: "",
      categoryId: null as unknown as number,
      tagIds: [],
      episodePriceCoin: 8,
      vipDiscount: 0,
      vipFreeEpisodeCount: 0,
      freeEpisodeCount: 2
    });

    if (props.dramaId === null) return;

    loading.value = true;
    try {
      const res = await getDrama(props.dramaId);
      if (!res?.success || !res.data) {
        message(res?.message ?? "加载失败", { type: "error" });
        emit("update:modelValue", false);
        return;
      }
      const d = res.data;
      origin.value = d;
      Object.assign(form, {
        title: d.title,
        cover: d.cover ?? "",
        description: d.description ?? "",
        categoryId: (d.categoryId ?? null) as unknown as number,
        // ⚠️ `tagIds` **只有详情接口返回**，列表 VO 里没有
        tagIds: d.tagIds ?? [],
        episodePriceCoin: d.episodePriceCoin,
        vipDiscount: d.vipDiscount,
        vipFreeEpisodeCount: d.vipFreeEpisodeCount,
        freeEpisodeCount: d.freeEpisodeCount
      });
    } catch (e) {
      message(httpErrorMessage(e), { type: "error" });
      emit("update:modelValue", false);
    } finally {
      loading.value = false;
    }
  }
);

async function onSubmit() {
  // ⚠️ 封面还在直传时不能提交：此刻 `form.cover` 还是旧值（或空），
  //    提交会把刚传的那张**静默丢掉**（对象在桶里、表单里没有）
  if (coverUploading.value) {
    message("封面还在上传，请稍候再提交", { type: "warning" });
    return;
  }
  await formRef.value?.validate();
  submitting.value = true;
  try {
    const payload: CreateDramaPayload = { title: form.title };

    // ⚠️ 按组挑字段：不可编辑的组**一个字段都不发**
    if (contentEditable.value) {
      payload.cover = form.cover || "";
      payload.description = form.description || undefined;
      payload.categoryId = form.categoryId ?? undefined;
      payload.tagIds = form.tagIds;
    }
    if (moneyEditable.value) {
      payload.episodePriceCoin = form.episodePriceCoin;
      payload.vipDiscount = form.vipDiscount;
      // ⚠️ 必须显式带上 0：`0` = 关闭，不等于「不传」——
      //    漏传会让服务端保留旧值（关不掉）或落默认值
      payload.vipFreeEpisodeCount = form.vipFreeEpisodeCount;
      payload.freeEpisodeCount = form.freeEpisodeCount;
    }

    const res = isEdit.value
      ? await updateDrama(props.dramaId as number, payload)
      : await createDrama(payload);

    if (!res?.success) {
      const field = dramaFieldOfErrorCode(res?.code);
      message(
        `${res?.message ?? "保存失败"}（${res?.code}）` +
          (field ? ` —— 见「${field}」` : ""),
        { type: "error" }
      );
      return;
    }
    message(isEdit.value ? "已保存" : "已创建", { type: "success" });
    emit("update:modelValue", false);
    emit("saved");
  } catch (e) {
    message(httpErrorMessage(e), { type: "error" });
  } finally {
    submitting.value = false;
  }
}

/**
 * 选封面 → 直传 COS → 把桶内路径写回 `form.cover`。
 *
 * 契约（s01-upload §四）：`drama_cover` 场景的凭证限定在 `cover/{adminId}/`，
 * **对象名由客户端定**；允许 jpg/png/webp、≤ 5 MB。类型/大小这里先挡一道
 * 给可读提示，服务端的 `10401` / `10402` 仍会判（申报字段是声明式的）。
 *
 * ⚠️ 上传成功 ≠ 保存：`form.cover` 要等提交表单才交给 b03。
 * 中途取消会在桶里留一个孤儿对象（s01 没有删除接口）。
 */
async function onPickCover(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  // 清空 value：否则「取消后重选同一个文件」不触发 change
  input.value = "";
  if (!file) return;

  // ⚠️ MIME 一次归一化贯穿到底（对象名、请求体、文案）——
  //    服务端 `contentTypes` 查表是精确匹配的，大小写混着来会 10401
  const mime = file.type.toLowerCase();
  const name = buildImageObjectName(mime);
  if (!name) {
    message("只支持 jpg / png / webp 格式的图片", { type: "error" });
    return;
  }
  if (file.size > IMAGE_MAX_BYTES) {
    message(`封面不能超过 ${IMAGE_MAX_BYTES / 1024 / 1024} MB`, {
      type: "error"
    });
    return;
  }

  // 本次操作的代次 —— 之后每个 await 回来都要先核对它
  const token = ++coverSession.value;
  const stale = () => token !== coverSession.value;
  coverUploading.value = true;
  try {
    // ① 签发凭证（业务失败也是 HTTP 200，要判 success）
    const signed = await signAdminScene({
      scene: "drama_cover",
      contentType: mime,
      size: file.size
    });
    // 弹窗已关/已换剧：结果与提示都作废（下同，见 coverSession 的说明）
    if (stale()) return;
    if (!signed?.success || !signed.data) {
      message(`${signed?.message ?? "获取上传凭证失败"}（${signed?.code}）`, {
        type: "error"
      });
      return;
    }

    // ② 直传。对象名换成生成名：原文件名可能是中文/重名，
    //    且扩展名必须小写（凭证 policy 按后缀白名单放行）
    const [outcome] = await uploadFiles([file], {
      driver: signed.data.driver,
      // ⚠️ credentials / post **恰好一个非空**（由 driver 决定），照实透传：
      //    S3 协议驱动（aws-s3 / aliyun-oss）走 post，漏传它封面就传不上去
      credentials: signed.data.credentials ?? undefined,
      post: signed.data.post ?? undefined,
      region: signed.data.region,
      bucket: signed.data.bucket,
      prefix: signed.data.prefix,
      objectName: () => name
    });
    if (stale()) return;
    if (!outcome?.ok) {
      message(`封面上传失败：${outcome?.message ?? "未知错误"}`, {
        type: "error"
      });
      return;
    }

    // ③ 写回路径 + 本地预览（publicUrl 为 null，服务端没有可访问地址）
    form.cover = `${signed.data.prefix}${name}`;
    revokeCoverPreview();
    coverPreview.value = URL.createObjectURL(file);
    message("封面已上传，保存后生效", { type: "success" });
  } catch (e) {
    if (stale()) return;
    message(httpErrorMessage(e), { type: "error" });
  } finally {
    // 只在仍是本代次时收尾 —— 否则会把新会话的上传态清掉
    if (!stale()) coverUploading.value = false;
  }
}
</script>

<template>
  <el-dialog
    :model-value="props.modelValue"
    :title="isEdit ? '编辑剧' : '新建剧'"
    width="640px"
    destroy-on-close
    @update:model-value="emit('update:modelValue', $event)"
  >
    <el-alert
      v-if="nothingEditable"
      type="warning"
      :closable="false"
      show-icon
      class="mb-3"
    >
      <template #title>
        当前状态（{{ origin?.auditStatus }}）不允许修改内容
      </template>
      审核中与已通过的剧全字段锁定。如需修改请先<strong>撤回审核</strong>。
    </el-alert>

    <el-alert
      v-else-if="contentEditable && !moneyEditable"
      type="warning"
      :closable="false"
      show-icon
      class="mb-3"
    >
      <template #title>
        定价、会员折扣、免费集数与 VIP 免费集数已永久锁定
      </template>
      这部剧<strong>曾经上架过</strong>，定价、会员折扣、免费集数与 VIP
      免费集数不能再改（免费集数如需调整，只能由超管在剧库列表操作）。其余字段仍可编辑。
    </el-alert>

    <el-form
      ref="formRef"
      v-loading="loading"
      :model="form"
      :rules="rules"
      label-width="100px"
    >
      <el-form-item label="标题" prop="title">
        <el-input
          v-model="form.title"
          maxlength="128"
          show-word-limit
          :disabled="!contentEditable"
        />
      </el-form-item>

      <!-- ⚠️ 星号是**纯视觉提示**（封面在提交审核时必填），刻意**不用**
           `el-form-item` 的 `required` 属性：EP 会因此往 `normalizedRules`
           里注入一条真的 `{required}` 校验规则，把「可留空先建草稿」堵死
           （草稿允许无封面，`20403` 只在提交审核时判，前端预告在
           `useDramaOps.ts` 的 `submitBlockers`）。 -->
      <el-form-item prop="cover">
        <template #label>
          <span class="mr-1 text-[var(--el-color-danger)]">*</span>封面
        </template>
        <div class="flex items-start gap-3">
          <div
            class="flex h-[120px] w-[90px] shrink-0 items-center justify-center overflow-hidden rounded border border-gray-200 bg-gray-50 text-center text-xs text-gray-400"
          >
            <img
              v-if="coverPreview"
              :src="coverPreview"
              alt="封面预览"
              class="h-full w-full object-cover"
            />
            <span v-else-if="form.cover" class="px-1">
              已上传<br />（私有桶，暂无法预览）
            </span>
            <span v-else>未上传</span>
          </div>
          <div class="flex flex-col gap-2">
            <input
              ref="coverInput"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              class="hidden"
              @change="onPickCover"
            />
            <el-button
              :disabled="!contentEditable || coverUploading"
              :loading="coverUploading"
              @click="coverInput?.click()"
            >
              {{ form.cover ? "更换封面" : "上传封面" }}
            </el-button>
            <span class="text-xs text-gray-400">
              jpg / png / webp，≤ 5
              MB；也可留空先建草稿，提交审核时<strong>必填</strong>（否则
              <code>20403</code>）—— 服务端会真的去问 COS 这个对象在不在。
            </span>
            <span v-if="form.cover" class="break-all text-xs text-gray-400">
              桶内路径：{{ form.cover }}
            </span>
          </div>
        </div>
      </el-form-item>

      <el-form-item label="简介" prop="description">
        <el-input
          v-model="form.description"
          type="textarea"
          :rows="3"
          maxlength="2000"
          show-word-limit
          :disabled="!contentEditable"
        />
      </el-form-item>

      <CategoryTagPicker
        v-model:category-id="form.categoryId"
        v-model:tag-ids="form.tagIds"
        :disabled="!contentEditable"
      />

      <el-form-item label="单集售价" prop="episodePriceCoin">
        <el-input-number
          v-model="form.episodePriceCoin"
          :min="1"
          :disabled="!moneyEditable"
        />
        <span class="ml-2 text-xs text-gray-400">金币</span>
      </el-form-item>

      <el-form-item label="会员折扣" prop="vipDiscount">
        <!-- ⚠️ `:precision="0"` 是必须的：默认允许小数折，而服务端是 Int（0–10），
             传 9.5 会被 DTO 拦成 `10001` —— 让运营点一次错一次 -->
        <el-input-number
          v-model="form.vipDiscount"
          :min="0"
          :max="10"
          :step="1"
          :precision="0"
          :disabled="!moneyEditable"
        />
        <span class="ml-2 text-xs text-gray-400">
          折（0 折 = 会员免费，10 折 = 全额付费）
        </span>
        <div class="mt-1 w-full text-xs text-gray-400">
          会员实付
          <strong>{{ memberPreview }}</strong>
          金币 / 集（原价 {{ form.episodePriceCoin }} 金币；折后不足 1
          金币按免费）
        </div>
      </el-form-item>

      <el-form-item label="免费集数" prop="freeEpisodeCount">
        <el-input-number
          v-model="form.freeEpisodeCount"
          :min="0"
          :disabled="!moneyEditable"
        />
        <span class="ml-2 text-xs text-gray-400">
          前 N 集免费试看，不能超过现有总集数（{{
            origin?.totalEpisodes ?? "—"
          }}）
        </span>
      </el-form-item>

      <el-form-item label="VIP 免费集数" prop="vipFreeEpisodeCount">
        <!-- ⚠️ `:precision="0"` 是必须的（同「会员折扣」）：服务端是 Int（`20425` 校验
             也按整数比），默认允许小数会让运营点一次错一次 -->
        <el-input-number
          v-model="form.vipFreeEpisodeCount"
          :min="0"
          :step="1"
          :precision="0"
          :disabled="!moneyEditable"
        />
        <span class="ml-2 text-xs text-gray-400">
          VIP 免费截止集号 N：集号 ≤ N 的付费集对<strong>有效 VIP</strong>免费
        </span>
        <div class="mt-1 w-full text-xs text-gray-400">
          0 = 关闭；只对「免费集数」之后的付费集生效，其余集仍按会员折扣 /
          原价付费；<strong>上线后锁定</strong>。不能超过现有总集数（{{
            origin?.totalEpisodes ?? "—"
          }}），超出会被服务端拒绝（<code>20425</code>，文案以服务端为准）。
        </div>
      </el-form-item>

      <!-- 编辑态给一段只读上下文，省得运营为了看状态再回去列表 -->
      <el-descriptions v-if="isEdit && origin" :column="2" border size="small">
        <el-descriptions-item label="审核状态">
          {{ origin.auditStatus }}
        </el-descriptions-item>
        <el-descriptions-item label="上架状态">
          {{ origin.shelfStatus }}
        </el-descriptions-item>
        <el-descriptions-item label="总集数">
          {{ origin.totalEpisodes }}
        </el-descriptions-item>
        <el-descriptions-item label="是否曾上架">
          {{ origin.publishedAt ? "是（钱组已锁）" : "否" }}
        </el-descriptions-item>
      </el-descriptions>
    </el-form>

    <template #footer>
      <el-button @click="emit('update:modelValue', false)">取消</el-button>
      <el-button
        type="primary"
        :loading="submitting"
        :disabled="nothingEditable"
        @click="onSubmit"
      >
        确定
      </el-button>
    </template>
  </el-dialog>
</template>
