import { defineConfig } from "vitest/config";

import { alias } from "./build/utils";

/**
 * 单元测试配置（`vitest`）。
 *
 * 跑：`pnpm test` / `pnpm test:watch`。用例在 `tests/unit/`。
 *
 * ## 别名直接**复用** `build/utils.ts` 导出的那一份
 *
 * 这是选 vitest 而不是 Jest 的主要理由：它跟 Vite 走同一套解析，
 * `@/` 指向哪里**只有一处定义**。
 *
 * Jest 要在这里再写一遍 `moduleNameMapper` —— 于是「`@` 指向 src」这件事
 * 有了第二处副本，改了 `build/utils.ts` 忘了改这里，测试就报「找不到模块」
 * 而构建是好的。这个项目在别处已经反复吃过「两处配置说同一件事」的亏。
 *
 * ## 环境用 `node`，不是 `jsdom`
 *
 * 这里只跑**纯函数与纯数据**（字典、路由表、查询整形、审核文案）。
 * 不引入 jsdom 是**有意**的：它是个不小的依赖，而且会让「本该是纯函数的
 * 东西悄悄依赖上 DOM」变得可行。
 *
 * 真需要测组件再加 `environment: "jsdom"` + `pnpm add -D jsdom` ——
 * 但先问一句：那段逻辑能不能从组件里拎出来变成纯函数？
 * `pruneEmpty`（`@/utils/query`）就是这么来的。
 *
 * ## ⚠️ 与 `hg_server` 版本不同（这边 5、那边 4），是有意的
 *
 * | | vite 从哪来 | 约束 |
 * |---|---|---|
 * | `hg_server` | **没有自己的 vite**，vitest 自带一份（8.3.1） | 装哪个版本都行 |
 * | `hg_admin` | **vite 7.2.7 是一等依赖**（构建、dev server 都靠它） | vitest 必须跟它兼容 |
 *
 * 而 `vitest@5` 的 peer 明确写 `vite: ^6.4.0 || ^7.0.0 || ^8.0.0`，覆盖本仓。
 * `vitest@4` 没把 vite 列为 peer（自带），硬压到 4 等于让一个自带 vite 8 的
 * 工具去跑 vite 7 的项目，**没验证过**。
 *
 * 「两边用同一个工具」指 **API 一致**（`describe`/`it`/`expect`/`vi.fn`，
 * 4→5 没变），不是版本号必须相同。
 *
 * ---
 *
 * # ⚠️⚠️ 两个坑：症状都极具误导性
 *
 * `hg_admin` 的业务模块**传递性地耦合到 app 启动流程**，所以
 * 「测一个纯函数却报了个莫名其妙的错」是常态。下面两条都真实撞过。
 *
 * ## 坑 1：`RollupError: Parse failure ... At file: /locales/en.yaml`
 *
 * **报的是 yaml 语法错，而 yaml 完全没问题。**
 *
 * 链条：被测模块 → … → `@/plugins/i18n`，那里用
 * `import.meta.glob("../../locales/*.y(a)?ml")` 加载语言包。把 yaml 转成
 * JS 模块是 **Vite 插件**（`@intlify/unplugin-vue-i18n`）干的，而本配置
 * **没带 app 那套插件**，于是它按 JS 去解析 yaml。
 *
 * ## 坑 2：`TypeError: Cannot read properties of undefined (reading 'split')`
 *
 * 在 `getHistoryMode`（`src/router/utils.ts`）里，`routerHistory` 是 `undefined`。
 *
 * 链条：被测模块 → … → `@/router/index`，那里读
 * `import.meta.env.VITE_ROUTER_HISTORY`。而 vitest 默认 mode 是 `test`，
 * **只加载 `.env` 与 `.env.test`** —— 那个变量在 **`.env.development`** 里。
 *
 * ## 两个坑的根子是同一个，修法也是同一个
 *
 * `@/utils/http` 为了做 401 登出 import 了 `@/store/modules/user`，
 * 那边一路 import 到 `@/router/index` 与 `@/plugins/i18n`。
 * **任何碰 `@/utils/http` 的模块都会把整个 app 拖进来。**
 *
 * 修法二选一：
 *
 * | 办法 | 代价 |
 * |---|---|
 * | **在用例里 `vi.mock` 掉那条边**（**首选**） | 用例里多两行；见 `tests/unit/review.test.ts` |
 * | 把 app 的插件表 / env / DOM 全搬进测试环境 | 慢、会引入副作用、且每撞一个新模块就要再搬一样 |
 *
 * 现在这份配置**一个插件都不需要**，就是走了第一条 —— 别在没必要时把它喂胖。
 */
export default defineConfig({
  resolve: { alias },
  test: {
    globals: true,
    // 与 hg_server 保持一致，两边写法相同
    include: ["tests/unit/**/*.test.ts"],
    // ⚠️ 显式排除 e2e —— 那套是 `node tests/e2e/xxx.mjs` 直接跑的独立脚本，
    //    不是 vitest 用例。不排的话 vitest 会尝试收集它们并报一堆错。
    exclude: ["node_modules/**", "dist/**", "hg_admin_dist/**", "tests/e2e/**"]
  }
});
