<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import type { FormInstance, FormRules } from "element-plus";
import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import { changePassword } from "@/api/user";

/**
 * 修改自己的密码（`PUT /api/admin/auth/password`）。
 *
 * ## ⚠️ 强度规则**以服务端为准**，前端这份只是省一次往返
 *
 * 服务端的 `checkPassword`（`common/constants/password-policy.ts`）判三件事：
 * 长度 ≥ 8、不能全是数字、UTF-8 字节数 ≤ 72。这里照抄一份做**预检**，
 * 但**失败提示一律用服务端返回的 message** —— 两边的判据一旦漂移，
 * 只有服务端那句是真的。
 *
 * ⚠️ 特别地，「不能全是数字」这条**看起来像多余的**（`12345678` 也是 8 位），
 * 但它是服务端真实存在的规则，前端不预检的话用户会白跑一次网络。
 *
 * ## ⚠️ 「原密码」与「新密码」不能相同
 *
 * 这是服务端的 `20105`。前端**不**预检这条 —— 它需要一次 `bcrypt.compare`，
 * 前端做不到，硬猜只会猜错。
 */

const PASSWORD_MIN = 8;
/** 服务端按 UTF-8 **字节**算上限（bcrypt 的 72 字节） */
const PASSWORD_MAX_BYTES = 72;

const formRef = ref<FormInstance>();
const submitting = ref(false);

const form = reactive({
  oldPassword: "",
  newPassword: "",
  confirmPassword: ""
});

/** 与服务端 `checkPassword` 对齐的预检。返回 null 表示通过 */
function precheck(pw: string): string | null {
  if (pw.length < PASSWORD_MIN) return `密码至少 ${PASSWORD_MIN} 位`;
  if (/^\d+$/.test(pw)) return "密码不能全是数字";
  // ⚠️ 按**字节**算，不是字符数 —— 64 个汉字 = 192 字节，会被 bcrypt 截断
  if (new TextEncoder().encode(pw).length > PASSWORD_MAX_BYTES) {
    return "密码过长（含多字节字符时请缩短）";
  }
  return null;
}

const rules: FormRules = {
  oldPassword: [{ required: true, message: "请输入原密码", trigger: "blur" }],
  newPassword: [
    { required: true, message: "请输入新密码", trigger: "blur" },
    {
      validator: (_r, v: string, cb) => {
        const p = precheck(v ?? "");
        p ? cb(new Error(p)) : cb();
      },
      trigger: "blur"
    }
  ],
  confirmPassword: [
    { required: true, message: "请再输入一次新密码", trigger: "blur" },
    {
      validator: (_r, v: string, cb) => {
        // ⚠️ 只在前端拦「两次不一致」—— 服务端没有这个字段，无从校验
        v !== form.newPassword ? cb(new Error("两次输入的新密码不一致")) : cb();
      },
      /**
       * ⚠️ **触发源里必须带上 `change`**（不能只 `blur`）。
       *
       * 否则会出现「校验残留」：先让确认框报「不一致」，再回头把**新密码**
       * 改成与确认框一致 —— 那个「不一致」的红字会一直留在那里，
       * 直到用户再去 blur 一次确认框。用户看着是「明明一样却报不一致」。
       *
       * （不会错误提交 —— `onSubmit` 的 `validate()` 会重跑全部规则 ——
       * 纯粹是显示问题，但足够让人困惑。）
       */
      trigger: ["blur", "change"]
    }
  ]
};

/**
 * ⚠️ 改了「新密码」要**重新校验确认框** —— 它的校验依赖 `newPassword`，
 * 而 element-plus 不会自动联动（见 `confirmPassword` 的 `trigger` 注释）。
 */
watch(
  () => form.newPassword,
  () => {
    if (form.confirmPassword) {
      formRef.value?.validateField("confirmPassword").catch(() => {});
    }
  }
);

const canSubmit = computed(
  () => !!form.oldPassword && !!form.newPassword && !!form.confirmPassword
);

/**
 * ⚠️ **两类失败都要接**（本项目业务失败是 HTTP 200）：
 * `20104` / `20105` / `20106` 走 `success === false`，
 * 网络/框架失败才是真抛。
 */
async function onSubmit() {
  if (!formRef.value) return;
  const ok = await formRef.value.validate().catch(() => false);
  if (!ok) return;

  submitting.value = true;
  try {
    const res = await changePassword({
      oldPassword: form.oldPassword,
      newPassword: form.newPassword
    });
    if (!res?.success) {
      // ⚠️ **原样展示服务端文案** —— `20106` 的「至少 8 位 / 不能全是数字 /
      //    过长」三种原因只有服务端分得清
      message(`${res?.message ?? "修改失败"}（${res?.code}）`, {
        type: "error"
      });
      return;
    }
    message("密码已修改，下次登录请使用新密码", { type: "success" });
    formRef.value.resetFields();
  } catch (e) {
    message(httpErrorMessage(e), { type: "error" });
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <el-card shadow="never">
    <template #header>
      <div class="font-medium">修改密码</div>
    </template>

    <!--
      ⚠️ 这条不是装饰：服务端在 `passwordChangedAt IS NULL` 时会下发
         `mustChangePassword`，登录后会**弹一条 toast 提示**让用户来这儿改。
         ⚠️ 2026-10-12 起**不再自动跳转** —— 文案里别写「会被带到这里」，
         否则用户会去找一个根本不存在的跳转。
    -->
    <el-alert type="info" :closable="false" class="mb-4">
      <div class="text-sm">
        如果你使用的是<b>初始密码</b>，登录后会出现一条提示，建议尽快在本页改掉
        —— 初始密码在交给使用者之前是共享的，不改掉等于没有账号保护。
        <br />
        改完之后服务端的 <code>mustChangePassword</code> 会变为
        false，登录时不再提示。
        <br />
        ⚠️ 目前它只是<b>登录时的一条文字提示</b>，不是硬门禁 ——
        你仍然可以先去做别的事。
        要让「必须先改密」真的拦得住，得在服务端或路由守卫上另加检查（见
        <code>login/index.vue</code> 里的说明）。
      </div>
    </el-alert>

    <el-form
      ref="formRef"
      :model="form"
      :rules="rules"
      label-width="100px"
      class="max-w-[460px]"
      @submit.prevent
    >
      <el-form-item label="原密码" prop="oldPassword">
        <el-input
          v-model="form.oldPassword"
          type="password"
          show-password
          autocomplete="current-password"
        />
      </el-form-item>
      <el-form-item label="新密码" prop="newPassword">
        <el-input
          v-model="form.newPassword"
          type="password"
          show-password
          autocomplete="new-password"
        />
      </el-form-item>
      <el-form-item label="确认新密码" prop="confirmPassword">
        <el-input
          v-model="form.confirmPassword"
          type="password"
          show-password
          autocomplete="new-password"
          @keyup.enter="onSubmit"
        />
      </el-form-item>
      <el-form-item>
        <el-button
          type="primary"
          :loading="submitting"
          :disabled="!canSubmit"
          @click="onSubmit"
        >
          保存
        </el-button>
      </el-form-item>
    </el-form>

    <el-descriptions :column="1" border class="max-w-[460px] mt-2">
      <el-descriptions-item label="强度要求">
        至少 {{ PASSWORD_MIN }} 位；不能全是数字；含多字节字符时不超过
        {{ PASSWORD_MAX_BYTES }} 字节
      </el-descriptions-item>
    </el-descriptions>
  </el-card>
</template>
