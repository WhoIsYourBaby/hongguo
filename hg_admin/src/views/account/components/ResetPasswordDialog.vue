<script setup lang="ts">
import { ref, reactive, computed, watch } from "vue";
import type { FormInstance } from "element-plus";
import { message } from "@/utils/message";
import { generatePassword } from "@/utils/password";

import {
  accountApi,
  fieldOfErrorCode,
  type AccountKind,
  type AccountVo
} from "@/api/admin-account";

/**
 * 重置密码。
 *
 * ⚠️ **这不是「止损」手段，界面上必须说清楚。**
 *
 * 无状态 JWT 无法主动失效 —— 重置密码**不会终止**目标已签发的会话，
 * 旧 token 在 7 天有效期内仍然可用（`hg_server/docs/b02-account.md` 5.9）。
 * 账号疑似被盗的正确操作是**禁用**（守卫每次请求回查 `status`，
 * 下一个请求就失效），不是重置密码。
 *
 * 界面上若把「重置密码」呈现为安全处置手段，超管会误以为事件已控制住，
 * 而攻击者的 token 还有 7 天。
 */
const props = defineProps<{
  visible: boolean;
  kind: AccountKind;
  row: AccountVo | null;
}>();

const emit = defineEmits<{
  (e: "update:visible", v: boolean): void;
  (e: "success"): void;
}>();

const label = computed(() => (props.kind === "creator" ? "创作者" : "管理员"));

const formRef = ref<FormInstance>();
const submitting = ref(false);
const serverError = ref<string>();

const form = reactive({ password: "" });

const rules = {
  password: [
    // ⚠️ 只校验非空，强度归服务端判 20306（与新增弹窗同一条理由）
    { required: true, message: "请输入新密码", trigger: "blur" }
  ]
};

watch(
  () => props.visible,
  v => {
    if (!v) return;
    /**
     * ⚠️ 默认**预填一个一定合规的密码**，而不是留空 ——
     * 留空的话超管每次都要现编，编出来的往往是 `12345678`，点提交才被
     * `20306` 拒。预填值可直接用、可改；「密码由超管指定、服务端不生成
     * 不回显」的契约不变（值就在输入框里可见可改，保存后不再显示）。
     */
    form.password = generatePassword();
    serverError.value = undefined;
    formRef.value?.clearValidate();
  }
);

async function onSubmit() {
  const ok = await formRef.value?.validate().catch(() => false);
  if (!ok || !props.row) return;

  submitting.value = true;
  serverError.value = undefined;

  try {
    const res = await accountApi[props.kind].resetPassword(
      props.row.id,
      form.password
    );

    if (res?.success) {
      message("密码已重置", { type: "success" });
      emit("update:visible", false);
      emit("success");
      return;
    }

    const field = fieldOfErrorCode(res?.code);
    if (field === "password") {
      serverError.value = res?.message || "密码强度不足";
    } else {
      message(res?.message || "重置失败", { type: "error" });
    }
  } catch (error: any) {
    const body = error?.response?.data;
    if (body?.message) {
      message(`${body.message}（${body.code}）`, { type: "error" });
    } else if (error?.response?.status) {
      message(`请求失败（HTTP ${error.response.status}）`, { type: "error" });
    } else {
      message("无法连接服务器，请确认后端已启动", { type: "error" });
    }
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <el-dialog
    :model-value="visible"
    :title="`重置密码 · ${row?.nickname ?? ''}`"
    width="520px"
    :close-on-click-modal="false"
    @update:model-value="emit('update:visible', $event)"
  >
    <el-alert type="warning" :closable="false" class="mb-4">
      <template #title>
        重置密码<strong>不会</strong>让该{{ label }}已登录的会话失效
      </template>
      <div class="text-xs leading-5">
        旧登录状态在 token 到期前（最长 7 天）仍然可用。<br />
        如果账号<span class="font-bold">疑似被盗</span>，请改用
        <span class="font-bold">「禁用」</span> —— 禁用下一个请求即生效。
      </div>
    </el-alert>

    <el-form
      ref="formRef"
      :model="form"
      :rules="rules"
      label-width="90px"
      @submit.prevent
    >
      <!--
        ⚠️ 服务端字段级错误（20306）用 `el-form-item` 的 `error` 直接渲染。
        早期写法是「设一个 ref 再 validateField」，但规则里只有 required，
        非空密码能通过校验 —— 错误**什么都不显示**，点了确认像没反应。
      -->
      <el-form-item label="新密码" prop="password" :error="serverError">
        <el-input
          v-model="form.password"
          type="password"
          show-password
          placeholder="由你指定并转告对方"
          @input="serverError = undefined"
        />
        <div class="text-xs text-gray-500 leading-5 mt-1">
          <strong>请自行记下并转告</strong> —— 保存后系统不会再显示它。<br />
          已自动填入一个合规密码（至少 8
          位、非全数字），可直接使用或改成你自己的。
        </div>
      </el-form-item>
    </el-form>

    <template #footer>
      <el-button @click="emit('update:visible', false)">取消</el-button>
      <el-button type="primary" :loading="submitting" @click="onSubmit">
        确认重置
      </el-button>
    </template>
  </el-dialog>
</template>
