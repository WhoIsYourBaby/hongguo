<script setup lang="ts">
import { getMine } from "@/api/user";
import { useRoute, useRouter } from "vue-router";
import { ref, onBeforeMount, watch } from "vue";
import { ReText } from "@/components/ReText";
import Profile from "./components/Profile.vue";
import Preferences from "./components/Preferences.vue";
import SecurityLog from "./components/SecurityLog.vue";
import { useGlobal, deviceDetection } from "@pureadmin/utils";
import AccountManagement from "./components/AccountManagement.vue";
import ChangePassword from "./components/ChangePassword.vue";
import { useDataThemeChange } from "@/layout/hooks/useDataThemeChange";
import LaySidebarTopCollapse from "@/layout/components/lay-sidebar/components/SidebarTopCollapse.vue";
import { resolveBack } from "@/utils/back";

import leftLine from "~icons/ri/arrow-left-s-line";
import ProfileIcon from "~icons/ri/user-3-line";
import PreferencesIcon from "~icons/ri/settings-3-line";
import SecurityLogIcon from "~icons/ri/window-line";
import AccountManagementIcon from "~icons/ri/profile-line";
import LockPasswordIcon from "~icons/ri/lock-password-line";

defineOptions({
  name: "AccountSettings"
});

const router = useRouter();
const isOpen = ref(deviceDetection() ? false : true);
const { $storage } = useGlobal<GlobalPropertiesApi>();
onBeforeMount(() => {
  useDataThemeChange().dataThemeChange($storage.layout?.themeMode);
});

const userInfo = ref({
  avatar: "",
  username: "",
  nickname: ""
});
const panes = [
  {
    key: "profile",
    label: "个人信息",
    icon: ProfileIcon,
    component: Profile
  },
  {
    key: "preferences",
    label: "偏好设置",
    icon: PreferencesIcon,
    component: Preferences
  },
  {
    key: "securityLog",
    label: "安全日志",
    icon: SecurityLogIcon,
    component: SecurityLog
  },
  {
    key: "accountManagement",
    label: "账户管理",
    icon: AccountManagementIcon,
    component: AccountManagement
  },
  {
    key: "password",
    label: "修改密码",
    icon: LockPasswordIcon,
    component: ChangePassword
  }
];

/**
 * ⚠️ **支持用 `?tab=password` 直接落到「修改密码」。**
 *
 * 用户从「账号设置」进来默认落在「个人信息」，想去改密得自己点一下 tab；
 * `?tab=password` 让任何入口（链接、菜单、未来的强制改密守卫）能直达表单。
 *
 * ⚠️ **登录处理器不再用它**（2026-10-12 起）：服务端下发
 * `mustChangePassword` 时只弹一条 toast 提示，不再自动跳到这里。
 *
 * ⚠️ 只认 `panes` 里**声明过的 key** —— 否则 URL 上随便挂个
 * `?tab=xxx` 会让内容区空白。
 */
const route = useRoute();

/** 只认 `panes` 里声明过的 key —— 否则 `?tab=xxx` 会让内容区空白 */
function paneFromQuery(): string {
  const q = route.query.tab;
  return typeof q === "string" && panes.some(p => p.key === q) ? q : "profile";
}

const witchPane = ref(paneFromQuery());

/**
 * ⚠️ **必须监听 `route.query.tab`，不能只在 setup 读一次。**
 *
 * `/account-settings` 是 `remaining.ts` 的静态路由，根 `<router-view />`
 * 没有 `key` —— 用户**已经在本页**时再跳到 `?tab=password`，
 * **组件不会重建**，只读一次的话 tab 不会切。
 *
 * 今天从登录跳过来是全新挂载，所以看不出问题；但一旦按「强制改密」的设想
 * 加上路由守卫，守卫触发时用户很可能就停在 account-settings 页上，
 * 正好踩这个坑。
 */
watch(
  () => route.query.tab,
  () => (witchPane.value = paneFromQuery())
);

/**
 * 左上角「返回」。
 *
 * ⚠️ **不能只写 `router.go(-1)`** —— 历史里的上一条是 `/login` 时（登录
 * 成功后直接 `push` 到本页会造成，见 `@/utils/back`），守卫会把「已登录
 * 却要进登录页」**原样弹回来**，表现就是**点了完全没反应**；新标签页
 * 直达 / 刷新后则压根没有上一条。两种情况的正确落点都是**首页**。
 *
 * ⚠️ 触发它的那条自动跳转（`mustChangePassword` → `?tab=password`）
 * 2026-10-12 已去掉（改成只弹提示），所以今天走不到第一种历史里；
 * 判据**保留作兜底**，理由写在 `@/utils/back` 的注释里。
 *
 * 判据与理由见 `@/utils/back` 的 `resolveBack`（纯函数，有单元测试）。
 */
function onBack() {
  const decision = resolveBack(router.options.history.state.back);
  if (decision.type === "push") {
    router.push(decision.path);
  } else {
    router.go(-1);
  }
}

getMine().then(res => {
  userInfo.value = res.data;
});
</script>

<template>
  <el-container class="h-full">
    <el-aside
      v-if="isOpen"
      class="pure-account-settings overflow-hidden px-2 dark:bg-(--el-bg-color)! border-r-[1px] border-[var(--pure-border-color)]"
      :width="deviceDetection() ? '180px' : '240px'"
    >
      <el-menu :default-active="witchPane" class="pure-account-settings-menu">
        <div
          class="h-[50px]! text-[var(--pure-theme-menu-text)] cursor-pointer text-sm transition-all duration-300 ease-in-out hover:scale-105 will-change-transform transform-gpu origin-center hover:text-base! hover:text-[var(--pure-theme-menu-title-hover)]!"
          @click="onBack"
        >
          <div
            class="h-full flex items-center px-[var(--el-menu-base-level-padding)]"
          >
            <IconifyIconOffline :icon="leftLine" />
            <span class="ml-2">返回</span>
          </div>
        </div>
        <div class="flex items-center ml-8 mt-4 mb-4">
          <el-avatar :size="48" :src="userInfo.avatar" />
          <div class="ml-4 flex flex-col max-w-[130px]">
            <ReText class="font-bold self-baseline!">
              {{ userInfo.nickname }}
            </ReText>
            <ReText class="self-baseline!" type="info">
              {{ userInfo.username }}
            </ReText>
          </div>
        </div>
        <el-menu-item
          v-for="item in panes"
          :key="item.key"
          :index="item.key"
          @click="
            () => {
              witchPane = item.key;
              if (deviceDetection()) {
                isOpen = !isOpen;
              }
            }
          "
        >
          <div class="flex items-center z-10">
            <el-icon><IconifyIconOffline :icon="item.icon" /></el-icon>
            <span>{{ item.label }}</span>
          </div>
        </el-menu-item>
      </el-menu>
    </el-aside>
    <el-main>
      <LaySidebarTopCollapse
        v-if="deviceDetection()"
        class="px-0"
        :is-active="isOpen"
        @toggleClick="isOpen = !isOpen"
      />
      <component
        :is="panes.find(item => item.key === witchPane).component"
        :class="[!deviceDetection() && 'ml-[120px]']"
      />
    </el-main>
  </el-container>
</template>

<style lang="scss">
.pure-account-settings {
  background: var(--pure-theme-menu-bg) !important;
}

.pure-account-settings-menu {
  background-color: transparent;
  border: none;

  .el-menu-item {
    height: 48px !important;
    color: var(--pure-theme-menu-text);
    background-color: transparent !important;
    transition: color 0.2s;

    &:hover {
      color: var(--pure-theme-menu-title-hover) !important;
    }

    &.is-active {
      color: #fff !important;

      &:hover {
        color: #fff !important;
      }

      &::before {
        position: absolute;
        inset: 0 8px;
        clear: both;
        margin: 4px 0;
        content: "";
        background: var(--el-color-primary);
        border-radius: 3px;
      }
    }
  }
}
</style>

<style lang="scss" scoped>
body[layout] {
  .el-menu--vertical .is-active {
    color: #fff !important;
    transition: color 0.2s;

    &:hover {
      color: #fff !important;
    }
  }
}
</style>
