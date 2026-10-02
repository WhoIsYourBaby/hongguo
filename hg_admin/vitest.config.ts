import { defineConfig } from "vitest/config";

import { alias } from "./build/utils";

/**
 * 单元测试配置（`vitest`）。
 *
 * ## ⚠️ 别名直接**复用** `build/utils.ts` 导出的那一份
 *
 * 这是选 vitest 而不是 Jest 的主要理由：它跟 Vite 走同一套解析，
 * `@/` 指向哪里**只有一处定义**。
 *
 * Jest 要在这里再写一遍 `moduleNameMapper` —— 于是「`@` 指向 src」这件事
 * 有了第二处副本，改了 `build/utils.ts` 忘了改这里，测试就报「找不到模块」
 * 而构建是好的。这个项目在别处已经反复吃过「两处配置说同一件事」的亏
 * （`dict.ts` / `capability.ts` 的注释里都在讲单一事实来源）。
 *
 * ## ⚠️ 版本与 `hg_server` **不一样**（这边 5，那边 4），这是有意的
 *
 * 两边的前提不同：
 *
 * | | vite 从哪来 | 约束 |
 * |---|---|---|
 * | `hg_server` | **没有自己的 vite**，vitest 自带一份（8.3.1） | 想装哪个版本都行 |
 * | `hg_admin` | **vite 7.2.7 是一等依赖**（构建、dev server 都靠它） | vitest 必须跟它兼容 |
 *
 * 而 `vitest@5` 的 peer 明确写的是 `vite: ^6.4.0 || ^7.0.0 || ^8.0.0` ——
 * 覆盖本仓的 7.2.7。`vitest@4` 没把 vite 列为 peer（它自带），
 * 硬压到 4 等于让一个自带 vite 8 的工具去跑 vite 7 的项目，**没验证过**。
 *
 * 「两边用同一个工具」指的是 **API 一致**（`describe` / `it` / `expect` /
 * `vi.fn`，这些 4→5 没变），不是版本号必须相同。等哪天两边都方便了再一起升。
 *
 * ## 环境用 `node`，不是 `jsdom`
 *
 * 这里只跑**纯函数与纯数据**（字典、格式化、路由表、能力判定）。
 * 不引入 jsdom 是**有意**的：它是个不小的依赖，而且会让「本该是纯函数的
 * 东西悄悄依赖上 DOM」变得可行。
 *
 * 真需要测组件时再加 `environment: "jsdom"` + `pnpm add -D jsdom` ——
 * 但先问一句：那个逻辑能不能从组件里拎出来变成纯函数？
 *
 * ## 跟 e2e 的分工
 *
 * | | 单元（这里） | 端到端（`tests/e2e/`） |
 * |---|---|---|
 * | 跑什么 | 纯函数、纯数据 | 真服务端 + 真数据库 + 真浏览器 |
 * | 速度 | 秒级 | 分钟级 |
 * | 抓得到 | 分支、边界、数据一致性 | 权限门控、跨源、播放器、时序 |
 * | 抓不到 | **任何需要真跑起来的东西** | —— |
 *
 * ⚠️ 别指望单元测试能替代 e2e：本项目的几个大坑（切 tab 没换请求、
 * 预览全绿但一个字节没播、迟到响应覆盖列表）**单元测试一个都抓不到**。
 */
export default defineConfig({
  resolve: { alias },
  test: {
    globals: true,
    // 与 hg_server 保持一致，两边写法相同
    include: ["tests/unit/**/*.test.ts"],
    // ⚠️ 显式排除 e2e —— 那套是 `node tests/e2e/xxx.mjs` 直接跑的独立脚本，
    //    不是 vitest 用例。不排的话 vitest 会尝试收集它们并报一堆错。
    exclude: ["node_modules/**", "dist/**", "tests/e2e/**"]
  }
});
