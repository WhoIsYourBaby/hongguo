<script setup lang="ts">
import { ref, reactive, computed, watch } from "vue";
import type { FormInstance, FormRules } from "element-plus";
import { message } from "@/utils/message";

import {
  accountApi,
  fieldOfErrorCode,
  type AccountKind,
  type AccountVo
} from "@/api/admin-account";

/**
 * 新增 / 编辑弹窗。创作者与管理员共用。
 *
 * ⚠️ **没有「角色」选择器** —— 服务端根本不存在改 role 的接口
 * （`b02` 5.2①）。角色由「从哪个页面的新增按钮进来」决定，
 * 请求体里也不传 `role`。
 */
const props = defineProps<{
  visible: boolean;
  kind: AccountKind;
  /** `null` = 新增；否则是编辑 */
  row: AccountVo | null;
}>();

const emit = defineEmits<{
  (e: "update:visible", v: boolean): void;
  (e: "success"): void;
}>();

const isEdit = computed(() => props.row !== null);
const isCreator = computed(() => props.kind === "creator");
const label = computed(() => (isCreator.value ? "创作者" : "管理员"));
const title = computed(() => `${isEdit.value ? "编辑" : "新增"}${label.value}`);

const formRef = ref<FormInstance>();
const submitting = ref(false);
/** 服务端返回的字段级错误，挂到对应表单项上 */
const serverFieldError = reactive<{ username?: string; password?: string }>({});

const form = reactive({
  username: "",
  password: "",
  nickname: "",
  remark: ""
});

/** 服务端返回的字段级错误优先于本地规则 —— 它是权威判定 */
function usernameValidator(
  _r: unknown,
  value: string,
  cb: (e?: Error) => void
) {
  if (serverFieldError.username) {
    return cb(new Error(serverFieldError.username));
  }
  if (!value) return cb(new Error("请输入用户名"));
  if (!/^[a-zA-Z0-9_]{3,32}$/.test(value)) {
    return cb(new Error("3–32 位字母、数字或下划线"));
  }
  cb();
}
function passwordValidator(
  _r: unknown,
  value: string,
  cb: (e?: Error) => void
) {
  if (serverFieldError.password) {
    return cb(new Error(serverFieldError.password));
  }
  if (!value) return cb(new Error("请输入初始密码"));
  cb();
}

const rules = computed<FormRules>(() => ({
  // 先跑服务端挂上来的错误（20302 用户名占用），再跑本地格式校验
  username: [{ validator: usernameValidator, trigger: "blur" }],
  password: [
    // ⚠️ **只校验非空，不校验强度。** 强度归服务端判 `20306` ——
    //    前端自己写一套规则必然与服务端 password-policy.ts 漂移。
    //    登录页踩过这个坑：前端要求 8–18 位、服务端只要求 ≥8 位，
    //    结果是服务端能接受的密码前端提交不上去。
    { validator: passwordValidator, trigger: "blur" }
  ],
  nickname: [
    { required: true, message: "请输入昵称", trigger: "blur" },
    { max: 64, message: "昵称不能超过 64 字符", trigger: "blur" }
  ],
  remark: [{ max: 255, message: "备注不能超过 255 字符", trigger: "blur" }]
}));

watch(
  () => props.visible,
  v => {
    if (!v) return;
    serverFieldError.username = undefined;
    serverFieldError.password = undefined;
    formRef.value?.clearValidate();

    if (props.row) {
      form.username = props.row.username;
      form.nickname = props.row.nickname;
      form.remark = props.row.remark ?? "";
      form.password = "";
    } else {
      form.username = "";
      form.password = "";
      form.nickname = "";
      form.remark = "";
    }
  }
);

async function onSubmit() {
  const ok = await formRef.value?.validate().catch(() => false);
  if (!ok) return;

  submitting.value = true;
  serverFieldError.username = undefined;
  serverFieldError.password = undefined;

  try {
    const res = props.row
      ? await accountApi[props.kind].update(props.row.id, {
          nickname: form.nickname,
          remark: form.remark || undefined
        })
      : await accountApi[props.kind].create({
          username: form.username,
          password: form.password,
          nickname: form.nickname,
          remark: form.remark || undefined
        });

    if (res?.success) {
      message(`${isEdit.value ? "编辑" : "新增"}成功`, { type: "success" });
      emit("update:visible", false);
      emit("success");
      return;
    }

    /**
     * 业务失败。服务端的 `message` 是给用户看的，**优先直接展示**。
     * 但 20302 / 20306 更适合挂在字段上 —— 用户一眼看到是哪一栏错了。
     */
    const field = fieldOfErrorCode(res?.code);
    if (field) {
      serverFieldError[field] = res?.message || "校验失败";
      formRef.value?.validateField(field);
    } else if (res?.code === 20303) {
      // 目标可能已被他人改动 —— 关掉弹窗并刷新
      message(res.message || "账号不存在", { type: "error" });
      emit("update:visible", false);
      emit("success");
    } else {
      message(res?.message || "操作失败", { type: "error" });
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
    :title="title"
    width="520px"
    :close-on-click-modal="false"
    @update:model-value="emit('update:visible', $event)"
  >
    <el-form
      ref="formRef"
      :model="form"
      :rules="rules"
      label-width="90px"
      @submit.prevent
    >
      <!-- 编辑时用户名不可改：服务端没有改用户名的接口 -->
      <el-form-item v-if="!isEdit" label="用户名" prop="username">
        <el-input
          v-model="form.username"
          placeholder="3–32 位字母、数字或下划线"
        />
      </el-form-item>
      <el-form-item v-else label="用户名">
        <el-input :model-value="form.username" disabled />
      </el-form-item>

      <!--
        密码只在新增时出现。
        ⚠️ 编辑走的是「重置密码」那个独立入口 —— 服务端也没有
        「改昵称时顺便改密码」这种接口。
      -->
      <el-form-item v-if="!isEdit" label="初始密码" prop="password">
        <el-input
          v-model="form.password"
          type="password"
          show-password
          placeholder="由你指定并转告对方"
        />
        <div class="text-xs text-gray-500 leading-5 mt-1">
          对方首次登录后会被要求修改密码。<br />
          <!-- 这条必须写清楚：界面上任何地方都不会回显密码 -->
          <strong>请自行记下并转告</strong> —— 保存后系统不会再显示它。
        </div>
      </el-form-item>

      <el-form-item label="昵称" prop="nickname">
        <el-input v-model="form.nickname" maxlength="64" />
      </el-form-item>

      <el-form-item label="备注" prop="remark">
        <el-input
          v-model="form.remark"
          type="textarea"
          :rows="3"
          maxlength="255"
          show-word-limit
        />
      </el-form-item>
    </el-form>

    <template #footer>
      <el-button @click="emit('update:visible', false)">取消</el-button>
      <el-button type="primary" :loading="submitting" @click="onSubmit">
        确定
      </el-button>
    </template>
  </el-dialog>
</template>
