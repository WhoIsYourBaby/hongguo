<script setup lang="ts">
import { reactive, ref, watch } from "vue";
import type { FormInstance } from "element-plus";

import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import { generatePassword } from "@/utils/password";
import { resetUserPassword, type AdminUserVo } from "@/api/admin-user";

/**
 * 重置 C 端用户密码（`PUT /users/:id/password`，契约 `b05-user.md` §5.11）。
 *
 * ## ⚠️ 为什么没有复用 `account/ResetPasswordDialog.vue`
 *
 * 两者看着像，但**受众与语义都不同**，硬合并会把差异藏进 `if`：
 *
 * | | `account/ResetPasswordDialog`（b02） | 本组件（b05） |
 * |---|---|---|
 * | 表 | `admin_user`（能进后台的账号） | `user`（App 注册用户） |
 * | 错误码 | `20306` 弱密码 / `20305` 已禁用 | `21206` 弱密码 / `21207` 已封禁 |
 * | 会话时长文案 | 旧 token 7 天 | 旧 token 7 天、**可续签到 30 天** |
 *
 * 只有「表单 + 密码强度归服务端判」这一层是共通的，其余都是不同的文案与码值。
 *
 * ## ⚠️⚠️ 这不是「止损」手段，界面上必须说清楚
 *
 * 无状态 JWT 无法主动失效 —— 重置密码**不会终止**目标已签发的会话，
 * 旧 token 在其有效期内仍然可用（C 端 7 天，且可续签到首次登录起 30 天）。
 * 账号疑似被盗的正确操作是**封禁**（`UserAuthGuard` 每次请求回查 `status`，
 * 下一个请求就 `20004`），不是重置密码。
 *
 * 界面上若把「重置密码」呈现为安全处置手段，超管会误以为事件已控制住，
 * 而攻击者的 token 还能用很久 —— 与 `b02` 那张弹窗同一口径。
 */

const props = defineProps<{
  /** `v-model:visible` */
  visible: boolean;
  /** 目标行；`null` 时不提交（防御性） */
  row: AdminUserVo | null;
}>();

const emit = defineEmits<{
  "update:visible": [boolean];
  /** 已成功、或目标状态已被改动（`21202` / `21207`）—— 两种情况都要重拉列表 */
  refresh: [];
}>();

/** 服务端错误码（`b05` §六），**只列本弹窗会遇到的** */
const WEAK_PASSWORD = 21206;
const USER_NOT_FOUND = 21202;
const USER_DISABLED = 21207;

const formRef = ref<FormInstance>();
const submitting = ref(false);
/** 密码强度不足（`21206`）→ 挂在字段上，不要只弹一条 toast */
const fieldError = ref<string>();

const form = reactive({ password: "" });

const rules = {
  password: [
    // ⚠️ 只校验非空，强度归服务端判 `21206`
    //    —— 与 b02 同一条理由：写进 DTO/@Matches 会被拦成通用的 `10001`，
    //    操作者看不到「密码至少 8 位」这种可读提示。
    { required: true, message: "请输入新密码", trigger: "blur" }
  ]
};

watch(
  () => props.visible,
  v => {
    if (!v) return;
    /**
     * ⚠️ 默认**预填一个一定合规的密码**，而不是留空。
     *
     * 留空的话操作者每次都要现场现编一个，编出来的往往是 `12345678` ——
     * 点提交才被 `21206` 拒。预填的值可以直接用，也可以改成自己的。
     * 这不改变「密码由操作者指定、服务端不生成不回显」的契约：
     * 值就摆在输入框里、可见可改，保存后系统里再也看不到它。
     */
    form.password = generatePassword();
    fieldError.value = undefined;
    formRef.value?.clearValidate();
  }
);

async function onSubmit() {
  const ok = await formRef.value?.validate().catch(() => false);
  if (!ok || !props.row) return;

  submitting.value = true;
  fieldError.value = undefined;

  try {
    const res = await resetUserPassword(props.row.id, form.password);

    if (res?.success) {
      message("密码已重置，请把新密码转告该用户", { type: "success" });
      emit("update:visible", false);
      emit("refresh");
      return;
    }

    if (res?.code === WEAK_PASSWORD) {
      // 字段级错误：弹窗**不关**，让操作者当场改
      fieldError.value = res.message || "密码强度不足";
      return;
    }

    if (res?.code === USER_NOT_FOUND || res?.code === USER_DISABLED) {
      // ⚠️ 两种情况都说明**页面上那一行已经过期了**（被他人删了 / 封了）：
      //    提示 + 关弹窗 + 重拉列表，否则「重置密码」按钮还是可点的，
      //    操作者会反复点同一条注定失败的请求。
      message(res.message || "操作失败", { type: "error" });
      emit("update:visible", false);
      emit("refresh");
      return;
    }

    message(res?.message || "重置失败", { type: "error" });
  } catch (error: unknown) {
    // ⚠️ 框架级失败**不走上面的业务码分支**（HTTP 非 2xx 直接 throw），
    //    漏接就表现为「点了没反应」——这是本仓最难查的一类 bug。
    message(httpErrorMessage(error), { type: "error" });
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
        重置密码<strong>不会</strong>让该用户已登录的会话失效
      </template>
      <div class="text-xs leading-5">
        旧登录状态在 token 到期前仍然可用（7 天，可续签，总时长上限 30 天）。<br />
        如果账号<span class="font-bold">疑似被盗</span>，请改用
        <span class="font-bold">「封禁」</span> —— 封禁下一个请求即生效，
        且不会清理订单与金币。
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
        ⚠️ 服务端字段级错误用 `el-form-item` 的 `error` 直接渲染。
        不要「设一个 ref 再 validateField」—— 若规则里只有 required，
        非空密码校验会通过，错误就**什么都不显示**（点了确认像没反应）。
      -->
      <el-form-item label="新密码" prop="password" :error="fieldError">
        <el-input
          v-model="form.password"
          type="password"
          show-password
          placeholder="由你指定并转告对方"
          @input="fieldError = undefined"
        />
        <div class="text-xs text-gray-500 leading-5 mt-1">
          <strong>请自行记下并转告该用户</strong> —— 保存后系统不会再显示它。<br />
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
