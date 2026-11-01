<script setup lang="ts">
import { useI18n } from "vue-i18n";
import Motion from "./utils/motion";
import { useRouter } from "vue-router";
import { message } from "@/utils/message";
import { loginRules } from "./utils/rule";
import TypeIt from "@/components/ReTypeit";
import { debounce } from "@pureadmin/utils";
import { useNav } from "@/layout/hooks/useNav";
import { useEventListener } from "@vueuse/core";
import type { FormInstance } from "element-plus";
import { $t, transformI18n } from "@/plugins/i18n";
import { operates, thirdParty } from "./utils/enums";
import { useLayout } from "@/layout/hooks/useLayout";
import LoginPhone from "./components/LoginPhone.vue";
import LoginRegist from "./components/LoginRegist.vue";
import LoginUpdate from "./components/LoginUpdate.vue";
import LoginQrCode from "./components/LoginQrCode.vue";
import { useUserStoreHook } from "@/store/modules/user";
import { initRouter, getTopMenu } from "@/router/utils";
import { bg, avatar, illustration } from "./utils/static";
import { ReImageVerify } from "@/components/ReImageVerify";
import { ref, toRaw, reactive, watch, computed } from "vue";
import { useRenderIcon } from "@/components/ReIcon/src/hooks";
import { useTranslationLang } from "@/layout/hooks/useTranslationLang";
import { useDataThemeChange } from "@/layout/hooks/useDataThemeChange";

import dayIcon from "@/assets/svg/day.svg?component";
import darkIcon from "@/assets/svg/dark.svg?component";
import globalization from "@/assets/svg/globalization.svg?component";
import Lock from "~icons/ri/lock-fill";
import Check from "~icons/ep/check";
import User from "~icons/ri/user-3-fill";
import Info from "~icons/ri/information-line";
import Keyhole from "~icons/ri/shield-keyhole-line";

defineOptions({
  name: "Login"
});

const imgCode = ref("");
const loginDay = ref(7);
const router = useRouter();
const loading = ref(false);
const checked = ref(false);
const disabled = ref(false);
const ruleFormRef = ref<FormInstance>();
const currentPage = computed(() => {
  return useUserStoreHook().currentPage;
});

const { t } = useI18n();
const { initStorage } = useLayout();
initStorage();
const { dataTheme, themeMode, dataThemeChange } = useDataThemeChange();
dataThemeChange(themeMode.value);
const { title, getDropdownItemStyle, getDropdownItemClass } = useNav();
const { locale, translationCh, translationEn } = useTranslationLang();

/**
 * ⚠️ **不要在这里预填密码。**
 *
 * 模板原本预填的是演示账号（`admin` / `admin123`）。我们一度把
 * hg_server seed 的初始超管凭据填了进来方便联调 —— 但那是错的：
 * 这两行会被**打进生产产物**（`hg_admin_dist/static/js/*.js` 里能直接搜到明文），
 * 任何人打开后台页面源码就拿到了一组可用的超管账号密码。
 *
 * 「上线前记得清空」这种约定靠不住，所以这里干脆不填。
 * 初始凭据见 `hg_server/prisma/seed.ts`，本地联调时自己敲一次。
 *
 * 用户名保留预填只是省一次输入，它不是秘密。
 * 当前 seed 的超管是 `ligun123`（见 `hg_server/prisma/seed.ts`）。
 */
const ruleForm = reactive({
  username: "ligun123",
  password: "",
  verifyCode: ""
});

const onLogin = async (formEl: FormInstance | undefined) => {
  if (!formEl) return;
  await formEl.validate(valid => {
    if (valid) {
      loading.value = true;
      useUserStoreHook()
        .loginByUsername({
          username: ruleForm.username,
          password: ruleForm.password
        })
        .then(res => {
          if (res.success) {
            // 获取后端路由
            return initRouter().then(() => {
              disabled.value = true;
              /**
               * 服务端下发了 `mustChangePassword`（还在用初始密码）→
               * **只弹一条 toast 提示，不做任何跳转**（2026-10-12 起）。
               *
               * 落点和普通登录**完全一样**（`getTopMenu(true).path`）。
               * 曾经这里是 `push` 到 `/account-settings?tab=password` 把用户
               * 直接带到改密表单 —— 已按产品要求去掉：登录后去哪由用户自己
               * 决定，不要替他改道。`?tab=password` 这个能力**保留**，
               * 只是改成用户从「账号设置」自己进去时才用得上。
               *
               * 提示文案必须**说清去哪改** —— 不再自动跳了，只写「请先修改」
               * 用户找不到入口。（toast 8 秒，够读完一行字。）
               *
               * ## ⚠️⚠️ 这是**引导，不是门禁** —— 别在别处把它说成「强制」
               *
               * 核实过的现状（三处都没有拦）：
               *
               * | 位置 | 有没有拦 |
               * |---|---|
               * | 全局路由守卫（`router/index.ts`） | **没有** —— 只判 token / `meta.roles` / 白名单 |
               * | 服务端 | **没有** —— 没有任何接口在 `passwordChangedAt IS NULL` 时拒绝请求 |
               * | 本文件 | 只在**登录那一刻**弹一次 toast |
               *
               * 而且这个标志**不落盘**（`utils/auth.ts` 的 `setUserKey` 是白名单，
               * `mustChangePassword` 被丢掉）—— **刷新页面后前端连「该提示」
               * 都不知道**（`/auth/me` 会返回它，但没人再去读）。
               *
               * 所以绕过是容易的：点菜单、或关掉标签页重开
               * （token 还在 → 根本不经过登录处理器 → 连这一次提示都没有）。
               *
               * 要做成真门禁得二选一：**服务端在标志为 null 时拒绝业务请求**，
               * 或**前端把标志持久化 + 在守卫里复查**（后者还要求
               * `account-settings/index.vue` 监听 `route.query.tab`，
               * 否则守卫跳过去时用户已在该页，不会切 tab —— 那里已经补了）。
               *
               * ⚠️ 注意做成真门禁的**即时后果**：当前库里**全部 6 个账号**
               * 的 `passwordChangedAt` 都是 NULL（含超管 `ligun123`），
               * 也就是说所有人都必须立刻改一次密码才能继续用。
               */
              const mustChangePassword = !!res.data?.mustChangePassword;
              router
                .push(getTopMenu(true).path)
                .then(() => {
                  if (mustChangePassword) {
                    message(
                      "当前使用的是初始密码，建议尽快在「账号设置 → 修改密码」中修改",
                      {
                        type: "warning",
                        duration: 8000
                      }
                    );
                  } else {
                    message(t("login.pureLoginSuccess"), { type: "success" });
                  }
                })
                .finally(() => (disabled.value = false));
            });
          } else {
            // ⚠️ 优先用**服务端文案**。服务端对不同的失败给了不同的码和
            //    文案（20101 账号或密码错误 / 20103 账号已被禁用），
            //    一律弹「登录失败」会让用户完全不知道该改什么。
            message(res.message || t("login.pureLoginFail"), {
              type: "error"
            });
          }
        })
        /**
         * ⚠️ **必须接住 HTTP 层失败**，不能只写 `.then`。
         *
         * 服务端对框架级拒绝保留语义化状态码（见 hg_server 的
         * `s00-common.md` 5.2），这些走的是 axios 的 error 分支，
         * 不进 `.then`。没有 `.catch` 就是**未处理的 Promise rejection**：
         * 按钮转一圈恢复原样、页面没有任何提示，用户只会以为「点了没反应」。
         *
         * 最常见的两种：
         *   - **429 限流** —— 登录是 10 次/分钟，连着敲错几次密码就会撞上
         *   - **连不上后端** —— 本地忘了起 hg_server、或服务挂了
         */
        .catch((error: any) => {
          const body = error?.response?.data;
          const status = error?.response?.status;
          let text: string;
          if (body?.message) {
            text = `${body.message}（${body.code}）`;
          } else if (status) {
            text = `请求失败（HTTP ${status}）`;
          } else {
            text = "无法连接服务器，请确认后端已启动";
          }
          message(text, { type: "error" });
        })
        .finally(() => (loading.value = false));
    }
  });
};

const immediateDebounce: any = debounce(
  formRef => onLogin(formRef),
  1000,
  true
);

useEventListener(document, "keydown", ({ code }) => {
  if (
    ["Enter", "NumpadEnter"].includes(code) &&
    !disabled.value &&
    !loading.value
  )
    immediateDebounce(ruleFormRef.value);
});

watch(imgCode, value => {
  useUserStoreHook().SET_VERIFYCODE(value);
});
watch(checked, bool => {
  useUserStoreHook().SET_ISREMEMBERED(bool);
});
watch(loginDay, value => {
  useUserStoreHook().SET_LOGINDAY(value);
});
</script>

<template>
  <div class="select-none">
    <img :src="bg" class="wave" />
    <div class="flex-c absolute right-5 top-3">
      <!-- 主题 -->
      <el-switch
        v-model="dataTheme"
        inline-prompt
        :active-icon="dayIcon"
        :inactive-icon="darkIcon"
        @change="dataThemeChange"
      />
      <!-- 国际化 -->
      <el-dropdown trigger="click">
        <globalization
          class="hover:text-primary hover:bg-[transparent]! w-[20px] h-[20px] ml-1.5 cursor-pointer outline-hidden duration-300"
        />
        <template #dropdown>
          <el-dropdown-menu class="translation">
            <el-dropdown-item
              :style="getDropdownItemStyle(locale, 'zh')"
              :class="['dark:text-white!', getDropdownItemClass(locale, 'zh')]"
              @click="translationCh"
            >
              <IconifyIconOffline
                v-show="locale === 'zh'"
                class="check-zh"
                :icon="Check"
              />
              简体中文
            </el-dropdown-item>
            <el-dropdown-item
              :style="getDropdownItemStyle(locale, 'en')"
              :class="['dark:text-white!', getDropdownItemClass(locale, 'en')]"
              @click="translationEn"
            >
              <span v-show="locale === 'en'" class="check-en">
                <IconifyIconOffline :icon="Check" />
              </span>
              English
            </el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
    </div>
    <div class="login-container">
      <div class="img">
        <component :is="toRaw(illustration)" />
      </div>
      <div class="login-box">
        <div class="login-form">
          <avatar class="avatar" />
          <Motion>
            <h2 class="outline-hidden">
              <TypeIt
                :options="{ strings: [title], cursor: false, speed: 100 }"
              />
            </h2>
          </Motion>

          <el-form
            v-if="currentPage === 0"
            ref="ruleFormRef"
            :model="ruleForm"
            :rules="loginRules"
            size="large"
          >
            <Motion :delay="100">
              <el-form-item
                :rules="[
                  {
                    required: true,
                    message: transformI18n($t('login.pureUsernameReg')),
                    trigger: 'blur'
                  }
                ]"
                prop="username"
              >
                <el-input
                  v-model="ruleForm.username"
                  clearable
                  :placeholder="t('login.pureUsername')"
                  :prefix-icon="useRenderIcon(User)"
                />
              </el-form-item>
            </Motion>

            <Motion :delay="150">
              <el-form-item prop="password">
                <el-input
                  v-model="ruleForm.password"
                  clearable
                  show-password
                  :placeholder="t('login.purePassword')"
                  :prefix-icon="useRenderIcon(Lock)"
                />
              </el-form-item>
            </Motion>

            <Motion :delay="200">
              <el-form-item prop="verifyCode">
                <el-input
                  v-model="ruleForm.verifyCode"
                  clearable
                  :placeholder="t('login.pureVerifyCode')"
                  :prefix-icon="useRenderIcon(Keyhole)"
                >
                  <template v-slot:append>
                    <ReImageVerify v-model:code="imgCode" />
                  </template>
                </el-input>
              </el-form-item>
            </Motion>

            <Motion :delay="250">
              <el-form-item>
                <div class="w-full h-[20px] flex justify-between items-center">
                  <el-checkbox v-model="checked">
                    <span class="flex">
                      <select
                        v-model="loginDay"
                        :style="{
                          width: loginDay < 10 ? '10px' : '16px',
                          outline: 'none',
                          background: 'none',
                          appearance: 'none',
                          border: 'none'
                        }"
                      >
                        <option value="1">1</option>
                        <option value="7">7</option>
                        <option value="30">30</option>
                      </select>
                      {{ t("login.pureRemember") }}
                      <IconifyIconOffline
                        v-tippy="{
                          content: t('login.pureRememberInfo'),
                          placement: 'top'
                        }"
                        :icon="Info"
                        class="ml-1"
                      />
                    </span>
                  </el-checkbox>
                  <el-button
                    link
                    type="primary"
                    @click="useUserStoreHook().SET_CURRENTPAGE(4)"
                  >
                    {{ t("login.pureForget") }}
                  </el-button>
                </div>
                <el-button
                  class="w-full mt-4!"
                  size="default"
                  type="primary"
                  :loading="loading"
                  :disabled="disabled"
                  @click="onLogin(ruleFormRef)"
                >
                  {{ t("login.pureLogin") }}
                </el-button>
              </el-form-item>
            </Motion>

            <Motion :delay="300">
              <el-form-item>
                <div class="w-full h-[20px] flex justify-between items-center">
                  <el-button
                    v-for="(item, index) in operates"
                    :key="index"
                    class="w-full mt-4!"
                    size="default"
                    @click="useUserStoreHook().SET_CURRENTPAGE(index + 1)"
                  >
                    {{ t(item.title) }}
                  </el-button>
                </div>
              </el-form-item>
            </Motion>
          </el-form>

          <Motion v-if="currentPage === 0" :delay="350">
            <el-form-item>
              <el-divider>
                <p class="text-gray-500 text-xs">
                  {{ t("login.pureThirdLogin") }}
                </p>
              </el-divider>
              <div class="w-full flex justify-evenly">
                <span
                  v-for="(item, index) in thirdParty"
                  :key="index"
                  :title="t(item.title)"
                >
                  <IconifyIconOnline
                    :icon="`ri:${item.icon}-fill`"
                    width="20"
                    class="cursor-pointer text-gray-500 hover:text-blue-400"
                  />
                </span>
              </div>
            </el-form-item>
          </Motion>
          <!-- 手机号登录 -->
          <LoginPhone v-if="currentPage === 1" />
          <!-- 二维码登录 -->
          <LoginQrCode v-if="currentPage === 2" />
          <!-- 注册 -->
          <LoginRegist v-if="currentPage === 3" />
          <!-- 忘记密码 -->
          <LoginUpdate v-if="currentPage === 4" />
        </div>
      </div>
    </div>
    <div
      class="w-full flex-c absolute bottom-3 text-sm text-[rgba(0,0,0,0.6)] dark:text-[rgba(220,220,242,0.8)]"
    >
      Copyright © 2020-present
      <a
        class="hover:text-primary!"
        href="https://github.com/pure-admin"
        target="_blank"
      >
        &nbsp;{{ title }}
      </a>
    </div>
  </div>
</template>

<style scoped>
@import url("@/style/login.css");
</style>

<style lang="scss" scoped>
:deep(.el-input-group__append, .el-input-group__prepend) {
  padding: 0;
}

.translation {
  ::v-deep(.el-dropdown-menu__item) {
    padding: 5px 40px;
  }

  .check-zh {
    position: absolute;
    left: 20px;
  }

  .check-en {
    position: absolute;
    left: 20px;
  }
}
</style>
