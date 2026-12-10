<script setup lang="ts">
import { useI18n } from "vue-i18n";
import LayFrame from "../lay-frame/index.vue";
import LayFooter from "../lay-footer/index.vue";
import { useTags } from "@/layout/hooks/useTag";
import { useGlobal, isNumber } from "@pureadmin/utils";
import BackTopIcon from "@/assets/svg/back_top.svg?component";
import { h, computed, Transition, defineComponent } from "vue";
import { usePermissionStoreHook } from "@/store/modules/permission";

const props = defineProps({
  fixedHeader: Boolean
});

const { t } = useI18n();
const { showModel } = useTags();
const { $storage, $config } = useGlobal<GlobalPropertiesApi>();

const isKeepAlive = computed(() => {
  return $config?.KeepAlive;
});

const transitions = computed(() => {
  return route => {
    return route.meta.transition;
  };
});

const hideTabs = computed(() => {
  return $storage?.configure.hideTabs;
});

const hideFooter = computed(() => {
  return $storage?.configure.hideFooter;
});

const stretch = computed(() => {
  return $storage?.configure.stretch;
});

const layout = computed(() => {
  return $storage?.layout.layout === "vertical";
});

const getMainWidth = computed(() => {
  return isNumber(stretch.value)
    ? stretch.value + "px"
    : stretch.value
      ? "1440px"
      : "100%";
});

const getSectionStyle = computed(() => {
  return [
    hideTabs.value && layout ? "padding-top: 48px;" : "",
    !hideTabs.value && layout
      ? showModel.value == "chrome"
        ? "padding-top: 85px;"
        : "padding-top: 81px;"
      : "",
    hideTabs.value && !layout.value ? "padding-top: 48px;" : "",
    !hideTabs.value && !layout.value
      ? showModel.value == "chrome"
        ? "padding-top: 85px;"
        : "padding-top: 81px;"
      : "",
    props.fixedHeader
      ? ""
      : `padding-top: 0;${
          hideTabs.value
            ? "min-height: calc(100vh - 48px);"
            : "min-height: calc(100vh - 86px);"
        }`
  ];
});

const transitionMain = defineComponent({
  props: {
    route: {
      type: undefined,
      required: true
    }
  },
  render() {
    const transitionName =
      transitions.value(this.route)?.name || "fade-transform";
    const enterTransition = transitions.value(this.route)?.enterTransition;
    const leaveTransition = transitions.value(this.route)?.leaveTransition;
    const name = enterTransition ? "pure-classes-transition" : transitionName;
    return h(
      Transition,
      {
        name,
        enterActiveClass: enterTransition
          ? `animate__animated ${enterTransition}`
          : undefined,
        /**
         * 离场类里必须带 `page-leave-float`（见 `src/style/transition.scss`）。
         *
         * 因为它下面的 `mode: "out-in"` 被去掉了，进出场是**同时**进行的，
         * 两个页面会同时留在文档流里 —— 那会让内容区短暂变成「两页上下叠在
         * 一起」的高度。`page-leave-float` 把离场页挪出文档流、盖在原位。
         *
         * ⚠️ 显式写出来是为了**三种过渡名都带上它**：`fade-transform`、
         * `fade`（`/able/map`）、以及 animate.css 的
         * `enterTransition/leaveTransition`（`/able/draggable`）—— 后者生成的是
         * `animate__animated animate__xxx`，光靠 `<name>-leave-active` 选不中。
         */
        leaveActiveClass: `${
          leaveTransition
            ? `animate__animated ${leaveTransition}`
            : `${name}-leave-active`
        } page-leave-float`,
        /**
         * ⚠️ **这里不要再加回 `mode: "out-in"`。**
         *
         * out-in 会让 Vue 的 `BaseTransition` 进入 `isLeaving` 门闩：它先返回一个
         * 空占位符（`emptyPlaceholder`），等这次离场的 `afterLeave` 回调把门闩
         * 复位。而那个回调**只走一次** —— 它只在这个分支上挂一次，执行后就把
         * 自己 `delete` 掉。
         *
         * 麻烦在于「这次离场没跑动画」并不罕见：只要离场时那个 vnode 上取不到
         * transition hooks，`remove()` 就会走**没有 transition 的分支** —— 元素被
         * 立即摘掉，而 `transition.afterLeave()` 根本不会被调用
         * （`runtime-core` 的 `performRemove` 是
         * `if (transition && !transition.persisted && transition.afterLeave)`）。
         *
         * 实测 `/account/creators`、`/account/admins` 就是这种情况：离场元素
         * 14–42ms 内被直接移除、全程不带任何 `*-leave-*` 类；同批次的另外 6 个
         * 页面（`/welcome`、`/monitor/online-user`、`/result/success` 等）都正常
         * 跑动画。于是门闩永久为 `true`，**整个内容区对之后每一个路由都只渲染
         * 空占位符** —— 表现为「打开某个页面后其它页面全都打不开，必须整页刷新
         * 才能恢复」。
         *
         * 不加 out-in 时 `isLeaving` 根本不会被置位（只在 out-in 分支里置位），
         * 所以同样的页面最多是退场动画不好看，内容照常渲染。
         */
        appear: true
      },
      {
        default: () => [this.$slots.default()]
      }
    );
  }
});
</script>

<template>
  <section
    :class="[fixedHeader ? 'app-main' : 'app-main-nofixed-header']"
    :style="getSectionStyle"
  >
    <router-view>
      <template #default="{ Component, route }">
        <LayFrame :currComp="Component" :currRoute="route">
          <template #default="{ Comp, fullPath, frameInfo }">
            <el-scrollbar
              v-if="fixedHeader"
              :wrap-style="{
                display: 'flex',
                'flex-wrap': 'wrap',
                'max-width': getMainWidth,
                margin: '0 auto',
                transition: 'all 300ms cubic-bezier(0.4, 0, 0.2, 1)'
              }"
              :view-style="{
                /* 离场页（.page-leave-float）以这一层为包含块，见 style/transition.scss。
                   必须是**滚动内容**这一层，不能是 .el-scrollbar：滚动发生在内层
                   .el-scrollbar__wrap，包含块挂在外层的话，滚动过页面再切页时离场页
                   会跳回顶部，宽度也会多算一条滚动条。 */
                position: 'relative',
                display: 'flex',
                flex: 'auto',
                overflow: 'hidden',
                'flex-direction': 'column'
              }"
            >
              <el-backtop
                :title="t('buttons.pureBackTop')"
                target=".app-main .el-scrollbar__wrap"
              >
                <BackTopIcon />
              </el-backtop>
              <div class="grow">
                <transitionMain :route="route">
                  <keep-alive
                    v-if="isKeepAlive"
                    :include="usePermissionStoreHook().cachePageList"
                  >
                    <component
                      :is="Comp"
                      :key="fullPath"
                      :frameInfo="frameInfo"
                      class="main-content"
                    />
                  </keep-alive>
                  <component
                    :is="Comp"
                    v-else
                    :key="fullPath"
                    :frameInfo="frameInfo"
                    class="main-content"
                  />
                </transitionMain>
              </div>
              <LayFooter v-if="!hideFooter" />
            </el-scrollbar>
            <div v-else class="grow">
              <transitionMain :route="route">
                <keep-alive
                  v-if="isKeepAlive"
                  :include="usePermissionStoreHook().cachePageList"
                >
                  <component
                    :is="Comp"
                    :key="fullPath"
                    :frameInfo="frameInfo"
                    class="main-content"
                  />
                </keep-alive>
                <component
                  :is="Comp"
                  v-else
                  :key="fullPath"
                  :frameInfo="frameInfo"
                  class="main-content"
                />
              </transitionMain>
            </div>
          </template>
        </LayFrame>
      </template>
    </router-view>

    <!-- 页脚 -->
    <LayFooter v-if="!hideFooter && !fixedHeader" />
  </section>
</template>

<style scoped>
.app-main {
  position: relative;
  width: 100%;
  height: 100vh;
  overflow-x: hidden;
}

.app-main-nofixed-header {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
}

.main-content {
  margin: 24px;
}
</style>
