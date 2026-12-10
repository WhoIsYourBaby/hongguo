# /#/trade/plans 套餐与档位「新增 + 启停」实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把后台「交易管理 → 套餐与档位」（`/#/trade/plans`）从**只读**升级为**超级管理员可新增、可启用 / 停用** VIP 套餐与金币档位；`ADMIN` 仍然只读。**编辑（改价 / 改天数）本期不做。**

**Architecture:** **hg_server 零改动** —— 需要的写入接口与权限串（`plan:write`，超管专属）都已交付并被 `hg_server/test/admin-trade.e2e-spec.ts` 覆盖。本期全部工作落在 `hg_admin`：API 层只补 **3 个**写函数（新增 VIP、启停 VIP、新增金币）+ **1 个只暴露 `status` 的金币启停函数** → 创建表单纯逻辑抽成可单测模块 → 一个**只负责新增**的弹窗组件 → 页面接工具栏与启停按钮 → 浏览器 e2e 把「按钮真的在、点了真的落库」钉住。**不新增路由、不新增权限串、不新增 i18n key、不导出任何编辑函数。**

**Tech Stack:** Vue 3 `<script setup>` + TypeScript + Element Plus + Pinia + Tailwind（`hg_admin`，pnpm，dev 8848）；vitest 5（env=`node`，只放纯函数与纯数据）；`tests/e2e/` 的 CDP 无头 Chrome 套件（真服务端 + 真 MySQL + 真浏览器）。

---

## 0. 先回答被问的那个问题：现状确实是「只能查看」

`/#/trade/plans` 现在是**纯只读页**，不是漏了按钮，是上一批的**明确范围**。四处代码/注释互相印证：

| 位置                                             | 原话                                                                                                                             |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `hg_admin/src/views/trade/plans/index.vue:18-25` | 「套餐与档位（`/trade/plans`）—— **只读**。⚠️ 一个写入口都没有，这是产品口径……要加之前先补按钮级能力（`CAP.tradePlanWrite`）。」 |
| `hg_admin/src/api/trade.ts:19-24`                | 「⚠️ 全部是**读**接口，本文件里没有 POST / PUT / DELETE」                                                                        |
| `hg_admin/src/router/async-routes.ts:344-347`    | 「⚠️ **本页没有任何写操作** …… 本批不做管理页」                                                                                  |
| `hg_admin/src/utils/capability.ts:142-147`       | 「`tradePlanWrite` … 本批没有管理页，但能力项先登记好，将来做编辑页直接可用」                                                    |

页面上的 `el-alert` 也向用户写了同样的话（「本页为**只读**，新增 / 改价 / 启停由超级管理员在后续版本提供」）。**这一批就是那个「后续版本」的一部分**（新增 + 启停；**改价不在内**），所以那 4 处注释必须同批改掉并写明「编辑仍未提供」，否则下一个人读到的注释与代码互相矛盾。

服务端侧**不需要动**（已交付、已测）：

| 方法 | 路径                                    | 角色            | 本期是否用                                                                            |
| ---- | --------------------------------------- | --------------- | ------------------------------------------------------------------------------------- |
| GET  | `/api/admin/trade/vip-plans`            | ADMIN+          | ✅ 已有 `listVipPlans`                                                                |
| POST | `/api/admin/trade/vip-plans`            | **SUPER_ADMIN** | ✅ **新增 VIP**                                                                       |
| PUT  | `/api/admin/trade/vip-plans/:id`        | **SUPER_ADMIN** | ❌ **编辑，本期不用**                                                                 |
| PUT  | `/api/admin/trade/vip-plans/:id/status` | **SUPER_ADMIN** | ✅ **VIP 启停**                                                                       |
| GET  | `/api/admin/trade/coin-plans`           | ADMIN+          | ✅ 已有 `listCoinPlans`                                                               |
| POST | `/api/admin/trade/coin-plans`           | **SUPER_ADMIN** | ✅ **新增金币档位**                                                                   |
| PUT  | `/api/admin/trade/coin-plans/:id`       | **SUPER_ADMIN** | ✅ **金币启停**（⚠️ 它同时是服务端唯一的金币「编辑」接口，本期**只**用它传 `status`） |

服务端证据：`hg_server/src/modules/admin/trade/admin-trade-plan.controller.ts`、`dto/plan.dto.ts`、`admin-trade-plan.service.ts`、`test/admin-trade.e2e-spec.ts`（含「ADMIN 写 4 条 PUT/POST + 启停 → 20102 且没改到任何东西」「停用后 C 端不再返回」）。

---

## 1. 范围

### 做（P0）

1. **新增** VIP 套餐：名称 / 会员天数 / 价格（元） / 展示排序 / 初始状态。
2. **新增** 金币档位：名称 / 到账金币 / 赠送金币 / 价格（元） / 展示排序 / 初始状态。
3. **启用 / 停用** 两者。这是「下架的唯一手段」—— **平台没有删除套餐的接口，也不许加**（`vip_order.planId` 是外键，`b06` §5.1）。
4. 写入口**只对超管可见**；`ADMIN` 打开同一个 URL 仍然只读（页面本身对 ADMIN 开放，服务端读口径就是 `ADMIN+`）。
5. 同步 4 处过期注释（并写明「编辑仍未提供」）+ e2e 套件登记 + 浏览器 e2e。

### 不做（明确否决，写进计划免得被顺手加上）

- ❌ **不做编辑（改价 / 改天数）** —— 需求方 **2026-10-14 明确排除**。服务端 `PUT /vip-plans/:id` 与 `PUT /coin-plans/:id` 的编辑语义**仍然存在且仅超管可用，但页面不提供任何入口**，`api/trade.ts` **不导出** `updateVipPlan` / `updateCoinPlan`。
  - **代价（要知道再接受）**：本期页面改不了价格，改价只能直接调服务端接口（curl / 脚本）或等下一期。下一期做编辑时**服务端零改动**，只需补 API 函数 + 弹窗的编辑态。
  - **锁死的方式**：金币启停那个函数被刻意收窄成 `updateCoinPlanStatus(id, status)`（见 §2 坑 2），所以「顺手把编辑放出来」在类型层面就要先改签名，不会悄悄发生。
- ❌ **不做删除**：契约没有 `DELETE` 路由（`DELETE /vip-plans/:id` → 404 + `10002`），`21302`「该套餐已有订单，无法删除」在本模块**定义但不可达**。
- ❌ **不改服务端**：不为「让金币档位看起来对称」去加 `PUT /coin-plans/:id/status` —— 那会改契约、要同步 `admin-trade.controller.spec.ts` 的「7 条路径逐字一致」断言，收益为零。
- ❌ **不做排序拖拽 / 批量操作 / 导出**。
- ❌ **不把写权限给 ADMIN**：`PERM.PLAN_WRITE` 在 `PERMISSIONS_NEVER_FOR_ADMIN` 名单里，`permissions.spec.ts` 有断言守着。前端更不能「先放出来再让服务端拒」。
- ❌ **不改 `meta.roles`**：`/trade/plans` 继续是 `SUPER_ADMIN + ADMIN`（读口径），隐藏范围靠**按钮级** `CAP.tradePlanWrite`，不是靠把整页对 ADMIN 藏掉。

---

## 2. 五个必须知道的坑（这份计划的主要价值）

### 坑 1（最危险）给 `PUT /vip-plans/:id` 传 `status` 会**静默无效**

`UpdateVipPlanDto` 里**没有** `status` 字段，而全局 `ValidationPipe` 开了 `whitelist: true` —— 多传的字段被**剥掉**，DTO 变成 `{}`，Service 用一个「全 undefined」的 data 执行 `update`，**Prisma 照常成功**，接口回 `{code:0}` 和一行没变的记录。

于是页面会弹「已停用」、列表刷新后那一行**还是启用**，而且没有任何报错。VIP 的启停**必须**打 `/vip-plans/:id/status`。这条由 Task 1 的单测 + Task 6 的 e2e（既断言「打到了 `/status`」也断言「没打到不带 `/status` 的 `PUT /:id`」）双重钉住。

> 本期不导出 `updateVipPlan`，所以这条坑**在代码里已经不可达**；但它必须写下来 —— 下一期做编辑时，最容易犯的错就是「编辑和启停用一个函数」。

### 坑 2 金币档位没有 `/status` 路由，启停走 `PUT /coin-plans/:id` —— 而且**只传 `status`**

不是遗漏，是契约（`b06` §二 只给了 `GET/POST/PUT`）。`UpdateCoinPlanDto` **带** `status`，所以启停与「编辑」共用同一条接口。

⚠️ **本期把它收窄**：只导出

```ts
updateCoinPlanStatus(id, status); // 内部就是 PUT /coin-plans/:id + { status }
```

而不是 `updateCoinPlan(id, payload)`。这样「改价 / 改天数」在**类型层面**就不存在入口，不会因为「反正同一个接口，顺手把字段加上」而把被否决的范围偷偷做出来。**不要**为了对称去 `PUT /coin-plans/:id/status`（404 + `10002`）。

### 坑 3 金额是**整数分**，金币数是**个数**

`priceCents` 是分；`coinAmount` / `bonusCoin` 是金币数（不是钱，不除 100）。表单输入用「元」，提交前 `Math.round(yuan * 100)`。

- `19.99 * 100 === 1998.9999999999998` → 直接 `|0` / `parseInt` 会得到 **1998**（少一分）。
- 反向：清空 `el-input-number` 会 emit `null`（TS 上说是 `number`）→ `null * 100 === 0` → **静默变成免费套餐**。所以 `yuanToCents` 对非有限值返回 `NaN`（`@IsInt()` 会拒 NaN → 10001，响得很大声），表单再加 `required` 校验，用户看到的是字段错误而不是 0 元。

### 坑 4 两条路都要接错误

- **业务失败**：HTTP 200 + `code != 0`（`21304` 价格不能为负 / `21305` 天数必须大于 0 / `21301` 套餐不存在 / `20102` 无权限），读 `res.success`、展示服务端 `message`。
- **框架失败**：`coinAmount <= 0`（`@Min(1)`）、名称超 64 字符等会被 `ValidationPipe` 拦成 **HTTP 400 + `10001`**，走 axios 错误分支。只接一条的表现是「点了没反应」。必须 `.catch(e => message(httpErrorMessage(e)))`。
  （参考实现里 `banners/index.vue` 的 `toggleStatus` **没有** catch —— 本页不要照抄这一处。）

### 坑 5 新增成功后可能「看不见」

列表 `orderBy: [{sort:'asc'},{id:'asc'}]`，新建行落在末尾；而页面默认**不筛状态**（含 `DISABLED`），一旦运营把状态筛成 `DISABLED` 再新增（默认 `ENABLED`），新行会被筛选**直接排除** —— 表现是「提示已创建，列表里找不到」。

处理（明确决策，不是随手写的）：**新增成功后把 `query.status` 清空、`query.page` 归 1 再拉取**，保证刚建的行至少不受筛选排斥。**不**做「跳到最后一页」—— 与 `banners` / `categories` 等既有页面保持一致（它们新增后只 `fetchList()`），多出来的行为不值得引入。

---

## 3. 文件结构

| 动作 | 文件                                                             | 职责                                                                                                                                                     |
| ---- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 改   | `hg_admin/src/api/trade.ts`                                      | +3 个写函数（新增 VIP / 启停 VIP / 新增金币）+1 个**只暴露 status** 的金币启停函数、+2 个 payload 类型；重写文件头（去掉「全部是读接口」，写明不做编辑） |
| 新   | `hg_admin/src/views/trade/_shared/plan-form.ts`                  | 创建表单纯逻辑：元→分、错误码→字段、表单→payload、`nextStatus`、空表单常量                                                                               |
| 新   | `hg_admin/src/views/trade/plans/components/PlanCreateDialog.vue` | **只负责新增**的弹窗（`kind` 区分两种口径），唯一提交入口                                                                                                |
| 改   | `hg_admin/src/views/trade/plans/index.vue`                       | 工具栏「新增」按钮、操作列「停用 / 启用」、权限门控、alert 文案、接弹窗                                                                                  |
| 改   | `hg_admin/src/utils/capability.ts`                               | 只改注释：`tradePlanWrite` 已被 `/trade/plans` 的新增与启停消费                                                                                          |
| 改   | `hg_admin/src/router/async-routes.ts`                            | 只改注释：b06 块「本页没有任何写操作」→ 「新增与启停已有，编辑仍未提供」                                                                                 |
| 新   | `hg_admin/tests/unit/trade-plans.test.ts`                        | 4 条写接口的 method/path/body 断言 + 「不导出编辑函数」的范围断言 + 纯函数单测                                                                           |
| 新   | `hg_admin/tests/e2e/trade-plans.mjs`                             | 浏览器 e2e：超管能建 / 能停 / 能再启用 + 页面上没有编辑入口 + ADMIN 看不到写入口                                                                         |
| 改   | `hg_admin/tests/e2e/run.sh`                                      | 默认套件加 `trade-plans`                                                                                                                                 |
| 改   | `hg_admin/tests/e2e/README.md`                                   | 套件表加一行                                                                                                                                             |

**不动**：`hg_server/**`（含 `docs/b06-trade.md`）、`hg_admin/src/router/enums.ts`、`locales/**`、`src/api/enums.ts`。

---

## Global Constraints

- `hg_admin` **只允许 pnpm**（`preinstall: npx only-allow pnpm`）；`hg_server` 依赖用 npm 装、脚本用 pnpm 跑 —— **本期不碰 `hg_server`**。
- 响应信封恒为 `{code, message, data}`，**业务失败也是 HTTP 200**；判成功用 `res.success`，只有框架级失败（400/429/5xx）走 `.catch`。
- 分页请求 `page`/`pageSize`，响应读 `data.page`（**不是 `currentPage`**）；`el-pagination` 自己的 `v-model:current-page` 是 EP 的 API，不要动。
- 金额一律**整数分**，金币是**个数**；服务端不做浮点，前端展示层负责 ÷100。
- 代理**没有 rewrite**，`/api` 前缀原样带给后端。
- **前端权限不是安全边界**：前端藏按钮只是避免「点了必 20102」，服务端才是边界。
- `hg_admin` 的 vitest 环境是 **`node`**（没有 jsdom）：`tests/unit/` 只放纯函数与纯数据；要测组件先问「这段逻辑能不能拎成纯函数」。
- 提交走 commitlint（conventional commits，header ≤ 108 字符）；`hg_admin_dist/` 不提交；`hg_server` **不要跑 `pnpm install`**。
- e2e 会写真实数据：**必须 `finally` 清理**；**审计表 `admin_operation_log` append-only，一行都不删**；不打印 JWT。

---

## Task 1: API 层——新增 + 启停共 4 条路径（含「VIP 启停必须走 /status」与「不导出编辑」两条护栏）

**Files:**

- Modify: `hg_admin/src/api/trade.ts`（文件头注释 `5-31` 行；类型区与接口区追加）
- Test: `hg_admin/tests/unit/trade-plans.test.ts`（本任务先建文件，只放接口断言；Task 2 再追加纯函数用例）

**Interfaces:**

- Consumes: `@/utils/http` 的 `http.request<T>(method, url, param?, config?)`；`./types` 的 `ApiResult`；`./enums` 的 `EnabledStatus`
- Produces（后续任务按这些签名调用）：
  - `createVipPlan(data: CreateVipPlanPayload): Promise<ApiResult<VipPlanVo>>`
  - `updateVipPlanStatus(id: number, status: EnabledStatus): Promise<ApiResult<VipPlanVo>>`
  - `createCoinPlan(data: CreateCoinPlanPayload): Promise<ApiResult<CoinPlanVo>>`
  - `updateCoinPlanStatus(id: number, status: EnabledStatus): Promise<ApiResult<CoinPlanVo>>`
  - 类型 `CreateVipPlanPayload` / `CreateCoinPlanPayload`
  - **不导出**：`updateVipPlan`、`updateCoinPlan`（编辑语义，本期不做）

- [ ] **Step 1: 写失败的测试**

新建 `hg_admin/tests/unit/trade-plans.test.ts`：

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * ⚠️ **必须切断这条 import 边**（`vitest.config.ts` 里记录过的坑）：
 * `@/api/trade` → `@/utils/http` → store → `@/router/index` → `@/plugins/i18n`，
 * i18n 在 `main.ts` 之外被加载时 vite 会把 `locales/en.yaml` 当 JS 解析并报
 * `Parse failure: Expected ';', '}' or <eof>`。
 *
 * 本文件测的是「前端到底打哪个 method/path/body」—— mock 掉 http 即可
 * （与 `tests/unit/interaction-api.test.ts` 同一种修法：剪边，不搬插件表）。
 */
vi.mock("@/utils/http", () => ({ http: { request: vi.fn() } }));

import { http } from "@/utils/http";
import {
  createCoinPlan,
  createVipPlan,
  updateCoinPlanStatus,
  updateVipPlanStatus
} from "@/api/trade";

const request = vi.mocked(http.request);

/**
 * ## 这一组守的是**会静默失效 / 会越界的两条路径**
 *
 * 1. VIP 启停若打到 `PUT /vip-plans/:id`，服务端 `whitelist: true` 会把
 *    `status` 剥掉 → DTO 变 `{}` → `update` 用一个全 undefined 的 data
 *    执行成功 → 回 `{code:0}` 而**那一行没变**。页面弹「已停用」，
 *    刷新后仍是启用，任何功能用例都不会红。
 * 2. 金币档位若打到 `/coin-plans/:id/status` → 路由不存在 → 404 + `10002`。
 * 3. 本期**不做编辑**：本模块不得导出任何「改价 / 改天数」的函数。
 */
describe("套餐写接口的 method / path / body", () => {
  beforeEach(() => request.mockReset());

  it("⚠️ VIP 启停打 `/vip-plans/:id/status`（不是 `/vip-plans/:id`）", async () => {
    await updateVipPlanStatus(12, "DISABLED");
    expect(request).toHaveBeenCalledWith(
      "put",
      "/api/admin/trade/vip-plans/12/status",
      { data: { status: "DISABLED" } }
    );
  });

  it("⚠️ 金币启停打 `/coin-plans/:id`（没有 `/status` 路由），且 body 只有 status", async () => {
    await updateCoinPlanStatus(12, "DISABLED");
    expect(request).toHaveBeenCalledWith(
      "put",
      "/api/admin/trade/coin-plans/12",
      { data: { status: "DISABLED" } }
    );
  });

  it("新增 VIP 套餐：POST `/vip-plans`", async () => {
    await createVipPlan({
      name: "月卡",
      days: 30,
      priceCents: 990,
      sort: 0,
      status: "ENABLED"
    });
    expect(request).toHaveBeenCalledWith("post", "/api/admin/trade/vip-plans", {
      data: {
        name: "月卡",
        days: 30,
        priceCents: 990,
        sort: 0,
        status: "ENABLED"
      }
    });
  });

  it("新增金币档位：POST `/coin-plans`", async () => {
    await createCoinPlan({
      name: "100 金币",
      coinAmount: 100,
      bonusCoin: 0,
      priceCents: 600,
      sort: 0,
      status: "ENABLED"
    });
    expect(request).toHaveBeenCalledWith(
      "post",
      "/api/admin/trade/coin-plans",
      {
        data: {
          name: "100 金币",
          coinAmount: 100,
          bonusCoin: 0,
          priceCents: 600,
          sort: 0,
          status: "ENABLED"
        }
      }
    );
  });
});

/**
 * ⚠️ **范围断言**：本期只做「新增 + 启停」，编辑（改价 / 改天数）被明确排除。
 *
 * 服务端的 `PUT /vip-plans/:id` 与 `PUT /coin-plans/:id` 的编辑语义仍然存在，
 * 所以「顺手加一个 updateVipPlan」是**几乎没有摩擦力**的 —— 这条断言就是
 * 那道摩擦：先红，再让人回来读需求。
 */
describe("本期范围：不导出编辑（改价 / 改天数）函数", () => {
  it("trade.ts 的导出里没有 `updateVipPlan` / `updateCoinPlan`", async () => {
    const mod = await import("@/api/trade");
    expect(Object.keys(mod)).not.toContain("updateVipPlan");
    expect(Object.keys(mod)).not.toContain("updateCoinPlan");
  });

  it("金币启停的入参只有 `(id, status)` —— 传不了价格 / 金币数", () => {
    // 类型层面的护栏：多传第三个参数会被 TS 拒（此处用参数个数做运行时佐证）
    expect(updateCoinPlanStatus.length).toBe(2);
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd hg_admin && pnpm test -- tests/unit/trade-plans.test.ts`
Expected: FAIL —— `createVipPlan is not a function` / `updateVipPlanStatus is not a function`（导入为 `undefined`，前 4 个用例全红；后 2 个范围用例此时**碰巧通过**，因为它们断言的是「不存在」）。

- [ ] **Step 3: 实现 API 层**

`hg_admin/src/api/trade.ts` —— 先把文件头注释（第 5–31 行整段）替换为：

```ts
/**
 * 交易管理（`b06-trade`）—— 订单查询 / 订单详情 / 收入概览 / 套餐与档位的**新增与启停**。
 *
 * 路径**带 `/api` 前缀** = 已迁到 hg_server（代理只转发 `/api`）。
 *
 * | 本文件 | 服务端 | 角色 |
 * |---|---|---|
 * | `listVipOrders` | `GET /api/admin/trade/vip-orders` | ADMIN+ |
 * | `listCoinOrders` | `GET /api/admin/trade/coin-orders` | ADMIN+ |
 * | `getOrderDetail` | `GET /api/admin/trade/orders/:orderNo` | ADMIN+ |
 * | `getTradeStats` | `GET /api/admin/trade/stats` | **仅超管** |
 * | `listVipPlans` / `listCoinPlans` | `GET /vip-plans`、`GET /coin-plans` | ADMIN+ |
 * | `createVipPlan` | `POST /vip-plans` | **仅超管** |
 * | `updateVipPlanStatus` | `PUT /vip-plans/:id/status` | **仅超管** |
 * | `createCoinPlan` | `POST /coin-plans` | **仅超管** |
 * | `updateCoinPlanStatus` | `PUT /coin-plans/:id`（只传 `status`） | **仅超管** |
 *
 * ## ⚠️ 本期**没有编辑**（改价 / 改天数）—— 这是范围，不是遗漏
 *
 * 服务端有 `PUT /vip-plans/:id`（编辑套餐）与 `PUT /coin-plans/:id`
 * （编辑+启停金币档位），仅超管。**需求方 2026-10-14 明确把编辑排除在本期之外**，
 * 所以本文件**不导出** `updateVipPlan` / `updateCoinPlan` ——
 * `tests/unit/trade-plans.test.ts` 有断言守着「导出里没有它们」。
 *
 * 金币档位的启停被刻意收窄成 `updateCoinPlanStatus(id, status)`（而不是
 * 一个能改价格和金币数的通用 update），**就是为了让「顺手把编辑放出来」
 * 在签名层面先被拦一次**。下一期做编辑时，服务端零改动。
 *
 * ## ⚠️ 订单恒为**只读**，套餐**没有删除**
 *
 * 订单是**只读凭证**（`b06` §一）：不退款、不取消、不补单、不改状态。
 * 套餐**只能停用、不能删除**（§5.1，`vip_order.planId` 是外键）——
 * 契约里没有 `DELETE` 路由（`DELETE /vip-plans/:id` → 404 + `10002`，
 * `21302` 因此定义但不可达）。**不要加删除函数。**
 *
 * ## ⚠️ 金额字段全是**整数分**
 *
 * `amountCents` / `priceCents` / `vipRevenueCents` / `coinRevenueCents` /
 * `arpu` 的单位都是**分**（`b06` §5.6），展示层负责 ÷100。
 * 与之相对的 `coinConsumed` / `coinAmount` / `bonusCoin` 是**金币数**，不是钱。
 */
```

在「接口」区（`listCoinPlans` 之后）追加：

```ts
// ────────────────────────── 写：新增 / 启停（仅超管）──────────────────────────

/**
 * 新增 VIP 套餐（`POST /vip-plans`）。**仅超管**（权限串 `plan:write`）。
 *
 * 金额单位是**分**；`days <= 0` → `21305`、`priceCents < 0` → `21304`
 * （由服务端 Service 判，不是 `10001`）。
 */
export interface CreateVipPlanPayload {
  /** 1–64 字符，服务端会 trim；超长 → HTTP 400 + `10001` */
  name: string;
  days: number;
  priceCents: number;
  /** 展示位：升序，小的在前。缺省 0 */
  sort?: number;
  /** 初始状态，缺省 `ENABLED`。允许先建停用项、确认后再启用 */
  status?: EnabledStatus;
}

export const createVipPlan = (data: CreateVipPlanPayload) =>
  http.request<ApiResult<VipPlanVo>>("post", "/api/admin/trade/vip-plans", {
    data
  });

/**
 * VIP 套餐**启用 / 停用**。
 *
 * ⚠️⚠️ **必须走这条 `/status` 路由**。写成
 * `PUT /vip-plans/:id` 带 `{status}` 是**静默无效**的：
 * `UpdateVipPlanDto` 没有 `status` 字段，全局 `ValidationPipe` 的
 * `whitelist: true` 会把它剥掉 → Service 用一个全 undefined 的 data
 * 执行 `update` → Prisma 照常成功 → 回 `{code:0}`，**那一行没变**。
 * 症状是「页面弹已停用、刷新还是启用、零报错」。
 */
export const updateVipPlanStatus = (id: number, status: EnabledStatus) =>
  http.request<ApiResult<VipPlanVo>>(
    "put",
    `/api/admin/trade/vip-plans/${id}/status`,
    { data: { status } }
  );

/**
 * 新增金币档位（`POST /coin-plans`）。**仅超管**。
 *
 * ⚠️ `coinAmount` 是**金币个数**（不是分）；`<= 0` 会撞服务端 DTO 的
 * `@Min(1)` → **HTTP 400 + `10001`**（不是 2130x），调用方必须 `.catch`。
 * `bonusCoin` 是赠送，允许 0。
 */
export interface CreateCoinPlanPayload {
  name: string;
  coinAmount: number;
  bonusCoin?: number;
  priceCents: number;
  sort?: number;
  status?: EnabledStatus;
}

export const createCoinPlan = (data: CreateCoinPlanPayload) =>
  http.request<ApiResult<CoinPlanVo>>("post", "/api/admin/trade/coin-plans", {
    data
  });

/**
 * 金币档位**启用 / 停用**。
 *
 * ⚠️ 服务端**没有** `/coin-plans/:id/status`（`b06` §二 只给了 `GET/POST/PUT`），
 * 所以这条路是 `PUT /coin-plans/:id` 带 `{status}`。打到 `/status` 会 404 + `10002`。
 *
 * ⚠️ **签名刻意只有 `(id, status)`** —— 同一条接口在服务端也能改价格 / 金币数，
 * 但**本期不做编辑**，所以这里不给那些字段留入口。改名/改价属于下一期。
 */
export const updateCoinPlanStatus = (id: number, status: EnabledStatus) =>
  http.request<ApiResult<CoinPlanVo>>(
    "put",
    `/api/admin/trade/coin-plans/${id}`,
    { data: { status } }
  );
```

同时把两个列表函数上方的 `（**只读**）` 注释删掉（`listVipPlans` / `listCoinPlans` 现在是读的一半，不再是「本文件只读」的证据）。

- [ ] **Step 4: 跑测试确认通过**

Run: `cd hg_admin && pnpm test -- tests/unit/trade-plans.test.ts`
Expected: PASS，6 passed。

- [ ] **Step 5: 类型检查**

Run: `cd hg_admin && pnpm typecheck`
Expected: 无输出、退出码 0。

- [ ] **Step 6: 提交**

```bash
cd hg_admin
git add src/api/trade.ts tests/unit/trade-plans.test.ts
git commit -m "feat(trade): add plan create/status APIs, no edit exports"
```

---

## Task 2: 创建表单纯逻辑（元→分、payload、错误码→字段）

**Files:**

- Create: `hg_admin/src/views/trade/_shared/plan-form.ts`
- Test: `hg_admin/tests/unit/trade-plans.test.ts`（追加 describe）

**Interfaces:**

- Consumes: `@/api/trade` 的类型（**只 `import type`** —— 编译期擦除，所以本模块没有 http / store / i18n 的运行时依赖）；`@/api/enums` 的 `EnabledStatus`
- Produces:
  - `interface PlanFormState { name: string; days: number; coinAmount: number; bonusCoin: number; priceYuan: number; sort: number; status: EnabledStatus }`
  - `EMPTY_PLAN_FORM: PlanFormState`
  - `yuanToCents(yuan: number | null | undefined): number`（非法值 → `NaN`）
  - `nextStatus(s: EnabledStatus): EnabledStatus`
  - `buildVipCreatePayload(f: PlanFormState): CreateVipPlanPayload`
  - `buildCoinCreatePayload(f: PlanFormState): CreateCoinPlanPayload`
  - `type PlanFormField = "priceYuan" | "days"`
  - `planFieldOfErrorCode(code?: number): PlanFormField | null`

> ⚠️ **本期没有** `formFromVipPlan` / `formFromCoinPlan` / `centsToYuan` / `buildVipUpdatePayload`
> —— 那些是「编辑」才需要的东西，不在范围内。不要因为「反正以后要用」提前加。

- [ ] **Step 1: 写失败的测试**

在 `hg_admin/tests/unit/trade-plans.test.ts` **末尾追加**：

```ts
// ────────────────────────── 创建表单纯逻辑 ──────────────────────────

import {
  EMPTY_PLAN_FORM,
  buildCoinCreatePayload,
  buildVipCreatePayload,
  nextStatus,
  planFieldOfErrorCode,
  yuanToCents,
  type PlanFormState
} from "@/views/trade/_shared/plan-form";

const formOf = (over: Partial<PlanFormState> = {}): PlanFormState => ({
  ...EMPTY_PLAN_FORM,
  ...over
});

describe("yuanToCents —— 元 → 分", () => {
  it("⚠️ 19.99 元 = 1999 分（`Math.trunc(19.99*100)` 会得 1998，少一分）", () => {
    expect(yuanToCents(19.99)).toBe(1999);
  });

  it("9.9 元 = 990 分", () => {
    expect(yuanToCents(9.9)).toBe(990);
  });

  it("0.1 + 0.2 元 = 30 分（浮点尾巴被抹平）", () => {
    expect(yuanToCents(0.1 + 0.2)).toBe(30);
  });

  it("⚠️ 空值返回 NaN，**绝不能是 0** —— 0 会静默变成免费套餐", () => {
    expect(Number.isNaN(yuanToCents(null))).toBe(true);
    expect(Number.isNaN(yuanToCents(undefined))).toBe(true);
    expect(Number.isNaN(yuanToCents(Number.NaN))).toBe(true);
  });

  it("0 元是合法价格（免费），返回 0 而不是 NaN", () => {
    expect(yuanToCents(0)).toBe(0);
  });
});

describe("nextStatus", () => {
  it("ENABLED → DISABLED → ENABLED", () => {
    expect(nextStatus("ENABLED")).toBe("DISABLED");
    expect(nextStatus("DISABLED")).toBe("ENABLED");
  });
});

describe("创建 payload 构造", () => {
  it("VIP：名称 trim、价格换算成分、带初始状态", () => {
    const p = buildVipCreatePayload(
      formOf({
        name: "  月卡  ",
        days: 30,
        priceYuan: 9.9,
        sort: 2,
        status: "DISABLED"
      })
    );
    expect(p).toEqual({
      name: "月卡",
      days: 30,
      priceCents: 990,
      sort: 2,
      status: "DISABLED"
    });
  });

  it("金币：金币数**不除 100**，价格才除", () => {
    const p = buildCoinCreatePayload(
      formOf({
        name: "100 金币",
        coinAmount: 100,
        bonusCoin: 20,
        priceYuan: 6,
        status: "ENABLED"
      })
    );
    expect(p).toEqual({
      name: "100 金币",
      coinAmount: 100,
      bonusCoin: 20,
      priceCents: 600,
      sort: 0,
      status: "ENABLED"
    });
  });

  it("⚠️ 空价格 → `priceCents` 是 NaN（被服务端 `@IsInt` 拒成 10001），不是 0", () => {
    const p = buildVipCreatePayload(
      formOf({ name: "月卡", priceYuan: Number.NaN })
    );
    expect(Number.isNaN(p.priceCents)).toBe(true);
  });
});

describe("planFieldOfErrorCode —— 服务端业务码 → 表单字段", () => {
  it("21304 → 价格；21305 → 天数", () => {
    expect(planFieldOfErrorCode(21304)).toBe("priceYuan");
    expect(planFieldOfErrorCode(21305)).toBe("days");
  });

  it("其余码（含 10001）返回 null —— 10001 是通用校验，指哪个字段不固定", () => {
    expect(planFieldOfErrorCode(10001)).toBeNull();
    expect(planFieldOfErrorCode(21301)).toBeNull();
    expect(planFieldOfErrorCode(undefined)).toBeNull();
  });
});
```

> ⚠️ `import` 写在文件中部是合法的（ESM 提升）；本文件的 `vi.mock("@/utils/http")` 在顶部，追加的 import 在其后，安全。

- [ ] **Step 2: 跑测试确认失败**

Run: `cd hg_admin && pnpm test -- tests/unit/trade-plans.test.ts`
Expected: FAIL —— `Failed to resolve import "@/views/trade/_shared/plan-form"`（Task 1 的 6 个用例仍 PASS）。

- [ ] **Step 3: 实现纯函数模块**

新建 `hg_admin/src/views/trade/_shared/plan-form.ts`：

```ts
import type { EnabledStatus } from "@/api/enums";
import type { CreateCoinPlanPayload, CreateVipPlanPayload } from "@/api/trade";

/**
 * **新增**套餐 / 档位表单的纯逻辑。
 *
 * 为什么单独一个文件：`hg_admin` 的 vitest 环境是 `node`（没有 jsdom），
 * 组件测不了 —— 而这里恰好有一处**会静默出错**的东西，必须被单测钉住：
 *
 * **元 ↔ 分**：`19.99 * 100 = 1998.9999999999998`，截断就少一分；
 * 空输入 `null * 100 = 0` 会**静默变成免费套餐**。
 *
 * ⚠️ **本模块只服务「新增」**。本期不做编辑，所以这里：
 * · 没有 `centsToYuan`（不需要把库里的「分」回填成「元」）
 * · 没有 `formFromVipPlan` / `formFromCoinPlan`（没有编辑态要回填）
 * · 没有 `buildVipUpdatePayload`（服务端编辑接口不含 status，是另一条坑）
 * 下一期做编辑时再加，不要提前铺。
 *
 * ⚠️ 本文件对 `@/api/trade` **只用 `import type`** —— 编译期擦除，
 * 所以它没有 http → store → router → i18n 那条运行时依赖链。
 */

/** 表单的**用户视角**状态：价格是「元」，金币是「个数」 */
export interface PlanFormState {
  name: string;
  /** VIP：会员天数（> 0） */
  days: number;
  /** 金币：到账金币**个数**（不是钱） */
  coinAmount: number;
  /** 金币：赠送**个数**，0 = 无赠送 */
  bonusCoin: number;
  /** ⚠️ 单位是**元**（界面给人看的），提交前才换算成分 */
  priceYuan: number;
  /** 展示位：升序，小的在前 */
  sort: number;
  status: EnabledStatus;
}

/** 新建时的初值。价格 0 元是合法的（免费档位），别改成 1 */
export const EMPTY_PLAN_FORM: PlanFormState = {
  name: "",
  days: 30,
  coinAmount: 100,
  bonusCoin: 0,
  priceYuan: 0,
  sort: 0,
  status: "ENABLED"
};

/**
 * 元 → 分（四舍五入到整数分）。
 *
 * ⚠️ **必须 `Math.round`**：`19.99 * 100` 在 IEEE754 下是
 * `1998.9999999999998`，`Math.trunc` / `| 0` / `parseInt` 都会得到 **1998**。
 *
 * ⚠️ 非有限值（`el-input-number` 被清空时 emit 的 `null`）返回 **`NaN`**，
 * 不是 0 —— `@IsInt()` 会拒 NaN 并回 `10001`（响得很大声），
 * 而 0 会**静默**把套餐变成免费。
 */
export function yuanToCents(yuan: number | null | undefined): number {
  if (typeof yuan !== "number" || !Number.isFinite(yuan)) return Number.NaN;
  return Math.round(yuan * 100);
}

/** 启停的下一个状态 */
export function nextStatus(status: EnabledStatus): EnabledStatus {
  return status === "ENABLED" ? "DISABLED" : "ENABLED";
}

/** 名称统一 trim（服务端 DTO 也 trim；这里做是为了让 1–64 的校验与落库一致） */
const trimmed = (name: string): string => name.trim();

/**
 * VIP **新增** payload。`CreateVipPlanDto` 允许 `status`，所以带上 ——
 * 允许运营「先建一个停用的套餐，确认无误再启用」。
 */
export function buildVipCreatePayload(f: PlanFormState): CreateVipPlanPayload {
  return {
    name: trimmed(f.name),
    days: f.days,
    priceCents: yuanToCents(f.priceYuan),
    sort: f.sort,
    status: f.status
  };
}

/**
 * 金币档位**新增** payload。
 *
 * ⚠️ 与启停区分开：启停走 `updateCoinPlanStatus(id, status)`（同一个服务端
 * 接口，但只传 status）。本期不做编辑，所以这里只有创建。
 */
export function buildCoinCreatePayload(
  f: PlanFormState
): CreateCoinPlanPayload {
  return {
    name: trimmed(f.name),
    coinAmount: f.coinAmount,
    bonusCoin: f.bonusCoin,
    priceCents: yuanToCents(f.priceYuan),
    sort: f.sort,
    status: f.status
  };
}

/** 表单字段名（用于把服务端错误码指回具体输入框） */
export type PlanFormField = "priceYuan" | "days";

/**
 * 服务端**业务码** → 表单字段。
 *
 * ⚠️ 只映射 `b06` 为套餐分配的两个码（`21304` 价格不能为负、
 * `21305` 天数必须大于 0）。**不要把 `10001` 映进来** —— 它是
 * `ValidationPipe` 的通用参数错误（名称超长、金币数 < 1 都是它），
 * 指到哪个字段不固定，猜错比不猜更糟。
 */
export function planFieldOfErrorCode(code?: number): PlanFormField | null {
  switch (code) {
    case 21304:
      return "priceYuan";
    case 21305:
      return "days";
    default:
      return null;
  }
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd hg_admin && pnpm test -- tests/unit/trade-plans.test.ts`
Expected: PASS，全部用例通过（17 个：Task 1 的 6 个 + 本任务 11 个）。

- [ ] **Step 5: 提交**

```bash
cd hg_admin
git add src/views/trade/_shared/plan-form.ts tests/unit/trade-plans.test.ts
git commit -m "feat(trade): extract create-form logic with yuan/cents guard"
```

---

## Task 3: 新增弹窗组件（只负责创建）

**Files:**

- Create: `hg_admin/src/views/trade/plans/components/PlanCreateDialog.vue`

**Interfaces:**

- Consumes: Task 1 的 `createVipPlan` / `createCoinPlan`；Task 2 的 `PlanFormState` / `EMPTY_PLAN_FORM` / `buildVipCreatePayload` / `buildCoinCreatePayload` / `planFieldOfErrorCode`；`@/utils/message` 的 `message`；`@/utils/http-error` 的 `httpErrorMessage`
- Produces（Task 4 依赖的组件契约）：
  - props：`modelValue: boolean`、`kind: PlanKind`（`"vip" | "coin"`）
  - emits：`update:modelValue(boolean)`、`saved()`

> **关于「没有单测」**：本仓 vitest 环境是 `node`（无 jsdom），组件不测是既定政策（见 `hg_admin/CLAUDE.md` §单元测试）。因此**所有能出错的逻辑都已经在 Task 2 抽成纯函数并被单测覆盖**，本组件只剩渲染与接线；它的验收由 `pnpm typecheck` + `pnpm lint` + Task 6 的浏览器 e2e 承担。

- [ ] **Step 1: 创建组件**

新建 `hg_admin/src/views/trade/plans/components/PlanCreateDialog.vue`：

```vue
<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import { createCoinPlan, createVipPlan, type PlanKind } from "@/api/trade";
import {
  EMPTY_PLAN_FORM,
  buildCoinCreatePayload,
  buildVipCreatePayload,
  planFieldOfErrorCode,
  type PlanFormState
} from "../../_shared/plan-form";

/**
 * **新增** VIP 套餐 / 金币档位的弹窗（仅超管，入口由页面用
 * `CAP.tradePlanWrite` 门控）。
 *
 * ## ⚠️ 这里**只有新增**，没有编辑态
 *
 * 本期范围是「新增 + 启停」，**编辑（改价 / 改天数）被明确排除**。
 * 所以本组件没有 `editing` prop、不回填任何行、不 import 任何 update 函数 ——
 * 这是**刻意的**：服务端那两条编辑接口（`PUT /vip-plans/:id`、
 * `PUT /coin-plans/:id`）只需要再写十几行就能接上，正因为「太容易」，
 * 才把边界放在组件契约上（没有 `editing` 就没法编辑）。
 *
 * 下一期做编辑时：加 `editing` prop + 回填 + `buildVipUpdatePayload`
 * （⚠️ VIP 编辑接口**不含 `status`**，别复用启停那条路）。
 *
 * ## 价格输入是「元」，提交才换算成「分」
 *
 * `el-input-number` 加 `:precision="2"`；清空时它 emit 的是 `null`
 * （TS 说是 `number`），所以 `priceRule` 用 `Number.isFinite` 把住，
 * 而不是依赖 `yuanToCents` 兜底 —— 兜底是 `NaN`（会被服务端拒），
 * 但用户看到的是 toast 而不是字段红框，体验差一截。
 */

const props = defineProps<{
  modelValue: boolean;
  /** 当前 tab 的口径。弹窗是模态的，打开期间切不了 tab */
  kind: PlanKind;
}>();

const emit = defineEmits<{
  (e: "update:modelValue", v: boolean): void;
  (e: "saved"): void;
}>();

const formRef = ref();
const submitting = ref(false);
const form = reactive<PlanFormState>({ ...EMPTY_PLAN_FORM });

const visible = computed({
  get: () => props.modelValue,
  set: v => emit("update:modelValue", v)
});

const isVip = computed(() => props.kind === "vip");
const title = computed(() => `新增${isVip.value ? "VIP 套餐" : "金币档位"}`);

/**
 * ⚠️ 每次打开都重置成空表单。
 *
 * `el-dialog` 虽然标了 `destroy-on-close`，但那是销毁**插槽内容**、
 * 不重置这里的 `reactive` 对象（它在 setup 作用域里活到组件卸载）。
 * 不重置的话「建一个 → 取消 → 再建」会带着上一次的输入，很容易误提交。
 */
watch(
  () => props.modelValue,
  open => {
    if (!open) return;
    Object.assign(form, { ...EMPTY_PLAN_FORM });
    formRef.value?.clearValidate?.();
  }
);

/** 价格（元）：必填 + 非负 + 至多两位小数 */
const priceRule = {
  validator: (_rule: unknown, value: unknown, cb: (e?: Error) => void) => {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return cb(new Error("请输入价格"));
    }
    if (value < 0) return cb(new Error("价格不能为负"));
    if (Math.abs(value * 100 - Math.round(value * 100)) > 1e-9) {
      return cb(new Error("价格最多两位小数"));
    }
    cb();
  },
  trigger: "blur"
};

const rules = {
  name: [
    { required: true, message: "请输入名称", trigger: "blur" },
    { min: 1, max: 64, message: "长度需在 1–64 字符之间", trigger: "blur" }
  ],
  days: [
    { required: true, message: "请输入会员天数", trigger: "blur" },
    {
      type: "number" as const,
      min: 1,
      message: "会员天数必须大于 0",
      trigger: "blur"
    }
  ],
  coinAmount: [
    { required: true, message: "请输入到账金币", trigger: "blur" },
    {
      type: "number" as const,
      min: 1,
      message: "到账金币必须大于 0",
      trigger: "blur"
    }
  ],
  bonusCoin: [
    {
      type: "number" as const,
      min: 0,
      message: "赠送金币不能为负",
      trigger: "blur"
    }
  ],
  priceYuan: [priceRule]
};

async function onSubmit() {
  try {
    await formRef.value?.validate();
  } catch {
    return; // 校验失败，字段已飘红
  }

  submitting.value = true;
  try {
    const res = isVip.value
      ? await createVipPlan(buildVipCreatePayload(form))
      : await createCoinPlan(buildCoinCreatePayload(form));

    if (!res?.success) {
      // 业务失败：HTTP 200 + code != 0。文案用服务端的，别自己编
      message(`${res?.message ?? "创建失败"}（${res?.code}）`, {
        type: "error"
      });
      const field = planFieldOfErrorCode(res?.code);
      if (field) formRef.value?.scrollToField?.(field);
      return;
    }

    message("已创建", { type: "success" });
    visible.value = false;
    emit("saved");
  } catch (e) {
    // ⚠️ 框架级失败（400 参数校验 / 429 / 5xx）**不进** res.success 分支。
    //    不接这一条的表现是「点了没反应」（金币数 <= 0 就是 10001 + 400）
    message(httpErrorMessage(e), { type: "error" });
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <el-dialog v-model="visible" :title="title" width="560px" destroy-on-close>
    <el-form ref="formRef" :model="form" :rules="rules" label-width="110px">
      <el-form-item label="名称" prop="name">
        <el-input
          v-model="form.name"
          maxlength="64"
          show-word-limit
          :placeholder="isVip ? '如：会员月卡' : '如：100 金币'"
        />
      </el-form-item>

      <!-- ── VIP 专属 ── -->
      <el-form-item v-if="isVip" label="会员天数" prop="days">
        <el-input-number v-model="form.days" :min="1" :max="3650" />
        <span class="ml-2 text-xs text-gray-400">
          下单时按这个天数算会员到期时间
        </span>
      </el-form-item>

      <!-- ── 金币专属 ── -->
      <template v-else>
        <el-form-item label="到账金币" prop="coinAmount">
          <el-input-number v-model="form.coinAmount" :min="1" />
          <span class="ml-2 text-xs text-gray-400">金币**个数**，不是钱</span>
        </el-form-item>
        <el-form-item label="赠送金币" prop="bonusCoin">
          <el-input-number v-model="form.bonusCoin" :min="0" />
          <span class="ml-2 text-xs text-gray-400">0 = 无赠送</span>
        </el-form-item>
      </template>

      <el-form-item label="价格（元）" prop="priceYuan">
        <el-input-number
          v-model="form.priceYuan"
          :min="0"
          :precision="2"
          :step="1"
        />
        <span class="ml-2 text-xs text-gray-400">
          提交时换算成「分」存库；0 = 免费档位
        </span>
      </el-form-item>

      <el-form-item label="展示排序" prop="sort">
        <el-input-number v-model="form.sort" :min="-9999" :max="9999" />
        <span class="ml-2 text-xs text-gray-400">数字小的排在前面</span>
      </el-form-item>

      <el-form-item label="初始状态" prop="status">
        <el-radio-group v-model="form.status">
          <el-radio value="ENABLED">启用</el-radio>
          <el-radio value="DISABLED">停用</el-radio>
        </el-radio-group>
        <div class="mt-1 text-xs text-gray-400">
          选「停用」= 先建好但 C 端看不到，确认无误后在列表里启用
        </div>
      </el-form-item>
    </el-form>

    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="submitting" @click="onSubmit">
        确定
      </el-button>
    </template>
  </el-dialog>
</template>
```

- [ ] **Step 2: 类型检查 + lint**

Run: `cd hg_admin && pnpm typecheck && pnpm lint:eslint`
Expected: 退出码 0。

- [ ] **Step 3: 提交**

```bash
cd hg_admin
git add src/views/trade/plans/components/PlanCreateDialog.vue
git commit -m "feat(trade): add plan create-only dialog component"
```

---

## Task 4: 页面接入（工具栏新增 / 操作列启停 / 权限门控 / 文案）

**Files:**

- Modify: `hg_admin/src/views/trade/plans/index.vue`（`<script setup>` 1–85 行；模板 87–201 行）

**Interfaces:**

- Consumes: `CAP.tradePlanWrite`（Task 5 只改它的注释，能力项本身已存在）；`updateVipPlanStatus` / `updateCoinPlanStatus` / `nextStatus`；Task 3 的 `PlanCreateDialog`
- Produces: 页面行为契约（Task 6 的 e2e 按此断言）：
  - 工具栏出现「新增 VIP 套餐」/「新增金币档位」按钮（**仅超管**）
  - 表格操作列**只有一个**「停用 / 启用」按钮（**仅超管**）—— **没有「编辑」**
  - 启停前有 `ElMessageBox` 确认
  - 写成功后 `fetchList()`；**新增**成功额外把 `query.status` 清空、`query.page` 归 1

- [ ] **Step 1: 重写 `<script setup>`**

`hg_admin/src/views/trade/plans/index.vue` 的 `<script setup lang="ts">` 整段（第 1–85 行）替换为：

```vue
<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ElMessageBox } from "element-plus";
import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import { fmtTime } from "@/utils/format";
import { usePagedList } from "@/hooks/usePagedList";
import { can } from "@/utils/capability";
import {
  listCoinPlans,
  listVipPlans,
  updateCoinPlanStatus,
  updateVipPlanStatus,
  type CoinPlanVo,
  type ListPlansQuery,
  type PlanKind,
  type VipPlanVo
} from "@/api/trade";
import { ENABLED_STATUS, toOptions } from "@/views/content/_shared/dict";
import StatusTag from "@/views/content/_shared/StatusTag.vue";
import { fmtYuan } from "../_shared/format";
import { nextStatus } from "../_shared/plan-form";
import PlanCreateDialog from "./components/PlanCreateDialog.vue";

/**
 * 套餐与档位（`/trade/plans`）—— 读 ADMIN+，**新增与启停仅超管**。
 *
 * ## 本期范围：新增 + 启停，**没有编辑**
 *
 * 编辑（改价 / 改天数）被需求方明确排除在本期之外：
 * 页面上**不出现**「编辑」按钮，`api/trade.ts` 也不导出任何 update 函数。
 * 服务端那两条编辑接口（`PUT /vip-plans/:id`、`PUT /coin-plans/:id`）仍在，
 * 下一期要做得先补 API 函数与弹窗的编辑态。
 *
 * 因此本页的写入口只有两个：**工具栏的新增** 与 **操作列的启停**。
 *
 * ## 权限：读和写是两个口径，别合并
 *
 * · `CAP.tradePlans`（`roles` 逃生口，`SUPER_ADMIN + ADMIN`）= **读**，
 *   决定整页显不显示。服务端的读口径就是 `ADMIN+`（`b06` §二 逐行标注）。
 * · `CAP.tradePlanWrite`（`perms: ['plan:write']`，超管通过通配符获得）
 *   = **写**，只管工具栏按钮、操作列与新增弹窗。
 *
 * ADMIN 打开本页**照常看得见全量列表**（含已停用项），只是没有任何写入口。
 * 不要为了「省事」把整页对 ADMIN 藏掉 —— 那会让他连对账都做不了。
 *
 * ## ⚠️ 为什么必须有这一页：套餐只能停用、不能删除（`b06` §5.1）
 *
 * `vip_order.planId` 是外键，删套餐会让历史订单答不出「当时买的是什么」。
 * 契约里**根本没有** DELETE 路由，所以本页也不提供删除入口
 * （`DELETE /vip-plans/:id` → 404 + `10002`，`21302` 定义但不可达）。
 * 停用过的套餐必须仍然可见（服务端不带 `status` 时返回全部，含
 * `DISABLED`）—— 运营要靠这一页确认「哪个套餐已经停用、不要再报了」。
 *
 * ## ⚠️ 两个口径共用一个 `usePagedList`（同 `orders/index.vue`）
 *
 * 分流键是 `query.kind`，它同时是 tab 的值和请求参数 —— tab 与请求
 * 必须是同一个值（`audit/queue` 踩过「表头换了、数据没换」那个坑）。
 * 也不用两个实例：本页开了 `syncQueryToUrl`，两个实例会互相覆盖
 * `page`/`pageSize`。
 */

const canRead = can("tradePlans");
/** 写能力：`plan:write`（仅超管）。前端只是别造死按钮，边界在服务端 */
const canWrite = can("tradePlanWrite");

/** 套餐查询。`kind` 是分流键，同时驱动 tab */
interface PlansQuery extends ListPlansQuery {
  kind: PlanKind;
}

const { loading, list, total, query, fetchList, onSearch, onReset } =
  usePagedList<VipPlanVo | CoinPlanVo, PlansQuery>({
    fetcher: q => (q.kind === "vip" ? listVipPlans(q) : listCoinPlans(q)),
    initialQuery: {
      page: 1,
      pageSize: 20,
      kind: "vip",
      // 默认**不筛**状态 = 服务端返回全部（含 DISABLED），这是运营最需要看的口径
      status: undefined
    },
    fallbackMessage: "加载套餐失败",
    syncQueryToUrl: true,
    numberKeys: ["page", "pageSize"],
    immediate: canRead
  });

/** 切口径：回第 1 页再拉（第 2 个 tab 不该从第 1 个 tab 的页码开始） */
watch(
  () => query.kind,
  () => {
    query.page = 1;
    fetchList();
  }
);

const isVip = computed(() => query.kind === "vip");

const STATUS_OPTIONS = toOptions(ENABLED_STATUS);

// ────────────────────────── 新增（唯一的创建入口）──────────────────────────

const dialogVisible = ref(false);

function openCreate() {
  dialogVisible.value = true;
}

/**
 * 新增成功后的刷新。
 *
 * ⚠️ 要清掉状态筛选并回到第 1 页：新建的默认是 `ENABLED`，
 * 而运营可能把筛选停在 `DISABLED` —— 不清理的话表现是「提示已创建，
 * 列表里找不到」。**不做**「跳到最后一页」：新行按 `sort asc, id asc`
 * 排在末尾，与 `banners` / `categories` 等既有页面保持一致即可。
 */
function onCreated() {
  query.status = undefined;
  query.page = 1;
  fetchList();
}

// ────────────────────────── 启用 / 停用 ──────────────────────────

/** 正在启停的行 id（防连点：第二次点击会用同一个 `row.status` 再发一次） */
const togglingId = ref<number | null>(null);

/**
 * 启用 / 停用。**两条路径不一样**：
 *
 * · VIP  → `PUT /vip-plans/:id/status`（服务端有独立的启停路由）
 * · 金币 → `PUT /coin-plans/:id` 带 `{status}`（没有 `/status` 路由）
 *
 * ⚠️ 不要把 VIP 也改成「PUT /vip-plans/:id 带 status」—— `UpdateVipPlanDto`
 * 没有该字段，`whitelist: true` 会把它剥掉，接口回成功而**那一行没变**。
 */
async function onToggleStatus(row: VipPlanVo | CoinPlanVo) {
  const next = nextStatus(row.status);
  const verb = next === "ENABLED" ? "启用" : "停用";

  try {
    await ElMessageBox.confirm(
      `确定${verb}「${row.name}」吗？\n` +
        (next === "DISABLED"
          ? "停用后 C 端不再展示它，但**已购用户的权益不受影响**，历史订单也能继续追溯到它。"
          : "启用后 C 端会立刻能看到并购买它。"),
      `${verb}确认`,
      { type: "warning", confirmButtonText: verb, cancelButtonText: "取消" }
    );
  } catch {
    return; // 用户取消
  }

  togglingId.value = row.id;
  try {
    const res = isVip.value
      ? await updateVipPlanStatus(row.id, next)
      : await updateCoinPlanStatus(row.id, next);

    if (!res?.success) {
      message(`${res?.message ?? `${verb}失败`}（${res?.code}）`, {
        type: "error"
      });
      return;
    }
    message(`已${verb}`, { type: "success" });
    fetchList();
  } catch (e) {
    // ⚠️ 框架级失败（400/429/5xx）不走 res.success 分支；不接会「点了没反应」
    message(httpErrorMessage(e), { type: "error" });
  } finally {
    togglingId.value = null;
  }
}
</script>
```

- [ ] **Step 2: 改模板的三处**

**(a)** `el-alert` 整块（第 89–92 行）替换为：

```vue
<el-alert type="info" :closable="false" class="mb-3">
      套餐<b>只能停用、不能删除</b> —— 历史订单要能追溯「用户当时买的是什么」。
      <template v-if="canWrite">
        本页可<b>新增</b>与<b>启停</b>；<b>改价 / 改天数暂未开放</b>，需要时请联系开发。
      </template>
      <template v-else>
        新增 / 启停<b>仅超级管理员</b>可用。
      </template>
    </el-alert>
```

**(b)** 在查询 `</el-form>` 之后、表格之前插入工具栏：

```vue
<div class="mb-3 flex justify-end">
        <!-- ⚠️ 用 `v-if="canWrite"` 而不是 `v-perms`：本页要同时藏掉整列
             操作按钮，`can()` 一处判断更好审；且 `v-perms` 是 mounted 钩子。 -->
        <el-button v-if="canWrite" type="primary" @click="openCreate">
          新增{{ isVip ? "VIP 套餐" : "金币档位" }}
        </el-button>
      </div>
```

**(c)** 在「创建时间」列之后、`<template #empty>` 之前插入操作列（**只有启停，没有编辑**），并在模板末尾（`</div>` 之前）挂弹窗：

```vue
<!-- ⚠️ 本期**不做编辑**：这一列只有启停按钮。
             服务端的 `PUT /vip-plans/:id` / `PUT /coin-plans/:id`（编辑语义）
             刻意不接 —— 加「编辑」按钮之前先回去读范围。 -->
<el-table-column v-if="canWrite" label="操作" width="120" fixed="right">
          <template #default="{ row }">
            <el-button
              link
              :type="row.status === 'ENABLED' ? 'warning' : 'success'"
              :loading="togglingId === row.id"
              @click="onToggleStatus(row)"
            >
              {{ row.status === "ENABLED" ? "停用" : "启用" }}
            </el-button>
          </template>
        </el-table-column>
```

```vue
<PlanCreateDialog
  v-model="dialogVisible"
  :kind="query.kind"
  @saved="onCreated"
/>
```

- [ ] **Step 3: 类型检查 + lint + 单测**

Run: `cd hg_admin && pnpm typecheck && pnpm lint:eslint && pnpm test`
Expected: 全部退出码 0。

- [ ] **Step 4: 手动跑一遍（dev 8848 + hg_server 3200）**

Run: `cd hg_admin && pnpm dev`，用超管登录后访问 `http://localhost:8848/#/trade/plans`
Expected（对着第 6 节「功能」验收项逐条勾）：

1. 工具栏出现「新增 VIP 套餐」；填名称/天数 7/价格 9.9/排序后确认 → toast「已创建」，列表出现该行，价格显示 **¥9.90**。
2. **页面上找不到任何「编辑」按钮**（这一条要在 DOM 里真的找一遍）。
3. 该行「停用」→ 确认框 → 列表状态变「禁用」；把状态筛选切到「禁用」仍能看到它；再点「启用」→ 回到启用。
4. 切到「金币档位」tab，同样走一遍新增 / 停用 / 启用。
5. 用 **ADMIN** 账号登录同一个 URL → 列表能看、筛选能用，**没有任何新增 / 停用 / 启用按钮**。

- [ ] **Step 5: 提交**

```bash
cd hg_admin
git add src/views/trade/plans/index.vue
git commit -m "feat(trade): wire plan create and status toggle entries"
```

---

## Task 5: 同步 4 处「只读」声明（注释即契约）

> 这不是「顺手整理」：项目里这些注释是**事实来源**，留着会直接误导下一个人
> （现状：代码已有写入口，而 4 处注释说「本页没有任何写操作」）。

**Files:**

- Modify: `hg_admin/src/utils/capability.ts:142-147`
- Modify: `hg_admin/src/router/async-routes.ts:336-348`
- Modify: `hg_admin/tests/e2e/README.md`（套件表，与 Task 6 一起提交）
- Modify: `hg_admin/tests/e2e/run.sh`（默认套件，与 Task 6 一起提交）

- [ ] **Step 1: `capability.ts` 的 `tradePlanWrite` 注释**

把

```ts
/**
 * 套餐与档位的**写**（新增 / 编辑 / 启停，5 条）。
 * 服务端仅 `SUPER_ADMIN`，权限串 `plan:write`。本批没有管理页，
 * 但能力项先登记好，将来做编辑页直接可用。
 */
```

替换为：

```ts
/**
 * 套餐与档位的**写**：**新增 + 启停**（服务端共 5 条写接口，本期用其中 4 条）。
 * 服务端仅 `SUPER_ADMIN`，权限串 `plan:write`。
 *
 * 消费方：`views/trade/plans/index.vue`（2026-10-14 起，工具栏「新增」
 * 与操作列「停用 / 启用」由它门控）。
 *
 * ⚠️ **编辑（改价 / 改天数）不在本期范围**：页面没有编辑入口，
 *    `api/trade.ts` 也不导出 update 函数。别用「服务端有接口」当理由
 *    把入口放出来 —— 范围是需求方定的，接口存在 ≠ 本期要做。
 *
 * ⚠️ 与 `tradePlans`（读）是**两个口径**：读给 `ADMIN+`，写仅超管。
 *    不要用本项去渲染「整页可见性」，那会让 ADMIN 连对账都做不了。
 */
```

- [ ] **Step 2: `async-routes.ts` 的 b06 块注释**

把该块中的这两段（约 336–348 行）：

```ts
 * ⚠️ **本页没有任何写操作** —— 订单是只读凭证（不提供退款 / 取消 / 补单），
 * 套餐也只做只读展示 + 启停状态徽标。套餐的增改启停是超管接口，
 * 本批**不做管理页**（要做得先补权限串 `plan:write` 的按钮级能力）。
```

替换为：

```ts
 * ⚠️ **订单仍然没有任何写操作** —— 订单是只读凭证（不提供退款 / 取消 /
 * 补单，`b06` §一）。套餐与档位**已有「新增 + 启停」两个写入口**
 * （2026-10-14），集中在 `/trade/plans`，由**按钮级** `CAP.tradePlanWrite`
 * （`plan:write`，仅超管）门控 —— 所以这条路由的 `roles` 仍是
 * `SUPER_ADMIN + ADMIN`（读口径），**不要**为了「写仅超管」把整页对
 * ADMIN 藏掉，服务端的读口径就是 ADMIN+。
 *
 * ⚠️ **编辑（改价 / 改天数）仍未提供**：服务端有 `PUT /vip-plans/:id` 与
 * `PUT /coin-plans/:id`（编辑语义），但页面刻意不接。要加先过需求方。
```

同时把块首的标题行 `交易管理（b06-trade）—— 订单查询、收入概览、套餐（**只读**）。`
改为 `交易管理（b06-trade）—— 订单查询、收入概览、套餐与档位（读 ADMIN+、新增与启停仅超管、无编辑）。`

- [ ] **Step 3: 「只读」残留自检**

Run: `cd hg_admin && grep -rn "只读\|本批不做\|不做管理页" src/api/trade.ts src/views/trade src/router/async-routes.ts src/utils/capability.ts`
Expected: 只剩**订单**相关的「只读凭证」表述（那是真的），**不应**再出现「套餐只读 / 本页没有任何写操作 / 不做管理页」。

- [ ] **Step 4: 提交**

```bash
cd hg_admin
git add src/utils/capability.ts src/router/async-routes.ts
git commit -m "docs(trade): update stale read-only claims for create/toggle"
```

---

## Task 6: 浏览器 e2e（按钮真的在 → 点了真的落库 → 没有编辑入口）

**Files:**

- Create: `hg_admin/tests/e2e/trade-plans.mjs`
- Modify: `hg_admin/tests/e2e/run.sh`（`SUITES=(audit preview password users-reset)` → 加 `trade-plans`）
- Modify: `hg_admin/tests/e2e/README.md`（套件表追加一行）

**Interfaces:**

- Consumes: `tests/e2e/lib.mjs` 的 `createChecker` / `login` / `openBrowser` / `openDb` / `SERVER_ROOT`
- Produces: `node tests/e2e/trade-plans.mjs` 退出码 0/1

> **为什么这一层必须有**：服务端契约已由 `hg_server/test/admin-trade.e2e-spec.ts` 覆盖（含 `ADMIN` 写 → `20102` 且没落库、停用后 C 端不再返回）。
> 这里补的是**另一半**：按钮真的渲染出来了、弹窗事件真的接上了、提交真的打到那条接口、**数据库里的行真的变了**，以及**页面上真的没有编辑入口**。
> `v-perms` 加在 Fragment 根上是空操作、事件没接上会「点了没反应」—— 这两类本仓历史上的真实事故，typecheck 与单测一条都抓不到。

- [ ] **Step 1: 写套件**

新建 `hg_admin/tests/e2e/trade-plans.mjs`：

```js
/**
 * 批 8：交易管理「套餐与档位」（`/#/trade/plans`）的**新增 + 启停**。
 *
 * 契约：`hg_server/docs/b06-trade.md` §二（读 ADMIN+ / 写仅超管）、§5.1
 * （只能停用不能删除）；`hg_admin` 本仓 `src/views/trade/plans/index.vue`。
 *
 * ## 断言的是**结果**，不是过程
 *
 * 「发出了一条 POST」不算通过（`README.md` 铁律 2）：每步都拿
 * **数据库里的行**收口 —— 价格真的是 990 分、状态真的变成 DISABLED。
 * 因为踩过的最贵的坑正是「请求全绿，而东西一个字节没变」
 * （VIP 启停若打到 `PUT /vip-plans/:id`，`whitelist` 会剥掉 status，
 * 接口回 `{code:0}` 而那一行没动 —— 本套件就是为了让这条路径当场变红）。
 *
 * ## 本期不做编辑，所以还断「没有编辑入口」
 *
 * 服务端有两条编辑接口，接上只需要十几行 —— 正因为太容易，
 * 这里同时断「页面上找不到编辑按钮」与「整轮操作里没有出现过不带
 * `/status` 的 `PUT /vip-plans/:id`」。
 *
 * ## 夹具
 *
 * 自建超管与 ADMIN（`lib.mjs` 的默认口令是过期的，且我们需要**两个角色**），
 * 自建的两张套餐行在 `finally` 里按 id 删净（它们没有订单，没有外键指进来）。
 * ⚠️ 两个夹具管理员会留下 `admin_operation_log` 行（`adminUserId` 是 Restrict
 * 外键，审计表 append-only）—— 所以**不删账号**，按本目录既定做法
 * 「置为 DISABLED + 打乱密码」，用户名固定，反复跑不堆积。
 */
import path from "node:path";
import {
  SERVER_ROOT,
  createChecker,
  login,
  openBrowser,
  openDb,
  pickResponses
} from "./lib.mjs";

const { check, summary } = createChecker();

const suffix = Date.now().toString(36);
const VIP_NAME = `E2E会员_${suffix}`;
const COIN_NAME = `E2E金币_${suffix}`;
const SUPER_NAME = "e2e_trade_plans_super";
const ADMIN_NAME = "e2e_trade_plans_admin";
const FIXTURE_PASS = randomPassword(); // 每轮随机，代码里不保存口令

let db = null;
let browser = null;
const superId = { v: 0 };
const adminId = { v: 0 };
const vipPlanIds = [];
const coinPlanIds = [];

/** 绕过 Vue 的输入框赋值：直接用原型上的 setter + 原生事件 */
const fill = (label, value) => `(() => {
  const items = [...document.querySelectorAll(".el-dialog .el-form-item")];
  const item = items.find(i =>
    (i.querySelector(".el-form-item__label")?.textContent ?? "").trim().startsWith(${JSON.stringify(label)})
  );
  if (!item) return "no-item";
  const input = item.querySelector("input");
  if (!input) return "no-input";
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(input, ${JSON.stringify(String(value))});
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
  input.dispatchEvent(new Event("blur", { bubbles: true }));
  return "ok";
})()`;

const clickDialogButton = text => `(() => {
  const btn = [...document.querySelectorAll(".el-dialog__footer button")]
    .find(b => b.textContent.trim() === ${JSON.stringify(text)});
  if (!btn) return "no-btn";
  btn.click();
  return "ok";
})()`;

const clickRowButton = (rowText, btnText) => `(() => {
  const rows = [...document.querySelectorAll(".el-table__body tbody tr")];
  const row = rows.find(r => r.textContent.includes(${JSON.stringify(rowText)}));
  if (!row) return "no-row";
  const btn = [...row.querySelectorAll("button")]
    .find(b => b.textContent.trim() === ${JSON.stringify(btnText)});
  if (!btn) return "no-btn";
  btn.click();
  return "ok";
})()`;

const hasRow = rowText => `(() => {
  const rows = [...document.querySelectorAll(".el-table__body tbody tr")];
  return rows.some(r => r.textContent.includes(${JSON.stringify(rowText)}));
})()`;

/** 点确认框上的动作按钮（`ElMessageBox` 的文案由页面给） */
const confirmBox = text => `(() => {
  const box = document.querySelector(".el-message-box");
  if (!box) return "no-box";
  const btn = [...box.querySelectorAll("button")]
    .find(b => b.textContent.trim() === ${JSON.stringify(text)});
  if (!btn) return "no-confirm";
  btn.click();
  return "ok";
})()`;

/**
 * 读回库里的行 —— **断结果**的落点。
 *
 * ⚠️ 两张表的列不一样（`vip_plan` 没有 `coin_amount`），所以拆成两个函数；
 * 合成一个「按 table 查同样几列」的会在另一张表上直接 SQL 报错。
 */
async function vipPlanRow(name) {
  const [row] = await db.query(
    "SELECT id, price_cents, days, status FROM vip_plan WHERE name = ? ORDER BY id DESC LIMIT 1",
    [name]
  );
  return row ?? null;
}

async function coinPlanRow(name) {
  const [row] = await db.query(
    "SELECT id, price_cents, coin_amount, bonus_coin, status FROM coin_plan WHERE name = ? ORDER BY id DESC LIMIT 1",
    [name]
  );
  return row ?? null;
}

try {
  // ────────────────────────── 夹具 ──────────────────────────

  db = await openDb();
  const bcrypt = (
    await import(path.join(SERVER_ROOT, "node_modules/bcryptjs/index.js"))
  ).default;

  for (const [name, role, slot] of [
    [SUPER_NAME, "SUPER_ADMIN", superId],
    [ADMIN_NAME, "ADMIN", adminId]
  ]) {
    const hash = await bcrypt.hash(FIXTURE_PASS, 10);
    await db.query(
      "INSERT INTO admin_user (username, password_hash, nickname, role, status) VALUES (?, ?, ?, ?, 'ACTIVE') ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash), role = VALUES(role), status = 'ACTIVE'",
      [name, hash, `E2E trade fixture`, role]
    );
    const [row] = await db.query(
      "SELECT id FROM admin_user WHERE username = ?",
      [name]
    );
    slot.v = Number(row.id);
  }
  check("夹具：超管与 ADMIN 账号已就绪", superId.v > 0 && adminId.v > 0);

  const superAdmin = await login(SUPER_NAME, FIXTURE_PASS);
  const admin = await login(ADMIN_NAME, FIXTURE_PASS);
  check(
    "超管权限里含 `plan:write`（前端 `can('tradePlanWrite')` 的依据）",
    superAdmin.permissions.includes("plan:write"),
    superAdmin.permissions.join(",")
  );
  check(
    "⚠️ ADMIN 权限里**没有** `plan:write`（否则他会看见点了必 20102 的按钮）",
    !admin.permissions.includes("plan:write")
  );

  browser = await openBrowser();

  // ────────────────────────── 超管：VIP 新增 ──────────────────────────

  await browser.visit(superAdmin, "/trade/plans");
  const toolbar = await browser.evaluate(`(() => {
    const btn = [...document.querySelectorAll("button")]
      .find(b => b.textContent.trim().startsWith("新增"));
    return btn ? btn.textContent.trim() : null;
  })()`);
  check(
    "⭐ 超管能看到「新增」按钮",
    typeof toolbar === "string" && toolbar.includes("新增"),
    String(toolbar)
  );
  check(
    "⚠️ 页面上**没有**「编辑」按钮（本期不做编辑）",
    (await browser.evaluate(
      `[...document.querySelectorAll("button")].every(b => b.textContent.trim() !== "编辑")`
    )) === true
  );

  await browser.evaluate(`(() => {
    const btn = [...document.querySelectorAll("button")]
      .find(b => b.textContent.trim().startsWith("新增"));
    btn.click(); return "ok";
  })()`);
  await browser.sleep(800);

  check(
    "弹窗已打开",
    (await browser.evaluate(
      `Boolean(document.querySelector(".el-dialog"))`
    )) === true
  );
  await browser.evaluate(fill("名称", VIP_NAME));
  await browser.evaluate(fill("会员天数", 7));
  await browser.evaluate(fill("价格", 9.9));
  await browser.evaluate(fill("展示排序", 9999));
  await browser.sleep(300);
  check(
    "点到「确定」",
    (await browser.evaluate(clickDialogButton("确定"))) === "ok"
  );
  await browser.sleep(1800);

  const createdVip = await vipPlanRow(VIP_NAME);
  check(
    "⭐ 新增的 VIP 套餐真的落库了",
    Boolean(createdVip),
    JSON.stringify(createdVip)
  );
  check(
    "⭐ 9.9 元存成 **990 分**（元→分换算正确）",
    createdVip?.price_cents === 990,
    String(createdVip?.price_cents)
  );
  check(
    "天数按输入的 7 落库",
    createdVip?.days === 7,
    String(createdVip?.days)
  );
  check(
    "初始状态默认 ENABLED",
    createdVip?.status === "ENABLED",
    String(createdVip?.status)
  );
  if (createdVip) vipPlanIds.push(createdVip.id);

  check(
    "写请求真的打到了 `POST /api/admin/trade/vip-plans`",
    pickResponses(browser, "/api/admin/trade/vip-plans").some(
      r => r.status === 200
    )
  );
  check(
    "列表里能看到新行（页面已刷新）",
    (await browser.evaluate(hasRow(VIP_NAME))) === true
  );

  // ────────────────────────── 超管：VIP 停用 / 再启用 ──────────────────────────

  check(
    "点到行内「停用」",
    (await browser.evaluate(clickRowButton(VIP_NAME, "停用"))) === "ok"
  );
  await browser.sleep(700);
  check(
    "启停有二次确认（确认框已弹出并点到确认）",
    (await browser.evaluate(confirmBox("停用"))) === "ok"
  );
  await browser.sleep(1800);

  const disabledVip = await vipPlanRow(VIP_NAME);
  check(
    "⭐⭐ VIP 停用**真的落库**",
    disabledVip?.status === "DISABLED",
    String(disabledVip?.status)
  );
  check(
    "启停打的是 `/status` 子路径",
    browser.requests.some(u =>
      /\/api\/admin\/trade\/vip-plans\/\d+\/status$/.test(u)
    ),
    browser.requests
      .filter(u => u.includes("vip-plans"))
      .slice(-3)
      .join(" | ")
  );
  check(
    "⚠️ 整轮没有出现过不带 `/status` 的 `PUT /vip-plans/:id`（那条是编辑，本期不做；写了也会被 whitelist 静默剥掉 status）",
    !browser.requests.some(u => /\/api\/admin\/trade\/vip-plans\/\d+$/.test(u)),
    browser.requests.filter(u => /vip-plans\/\d+$/.test(u)).join(" | ")
  );

  check(
    "点到行内「启用」",
    (await browser.evaluate(clickRowButton(VIP_NAME, "启用"))) === "ok"
  );
  await browser.sleep(700);
  await browser.evaluate(confirmBox("启用"));
  await browser.sleep(1800);
  const reEnabledVip = await vipPlanRow(VIP_NAME);
  check(
    "⭐ 再启用也能落库（停用过的套餐必须能重新启用 —— `b06` §七）",
    reEnabledVip?.status === "ENABLED",
    String(reEnabledVip?.status)
  );

  // ────────────────────────── 超管：金币新增 + 启停 ──────────────────────────

  await browser.visit(superAdmin, "/trade/plans?kind=coin");
  await browser.evaluate(`(() => {
    const btn = [...document.querySelectorAll("button")]
      .find(b => b.textContent.trim().startsWith("新增"));
    btn.click(); return "ok";
  })()`);
  await browser.sleep(800);
  await browser.evaluate(fill("名称", COIN_NAME));
  await browser.evaluate(fill("到账金币", 100));
  await browser.evaluate(fill("赠送金币", 20));
  await browser.evaluate(fill("价格", 6));
  await browser.sleep(300);
  await browser.evaluate(clickDialogButton("确定"));
  await browser.sleep(1800);

  const createdCoin = await coinPlanRow(COIN_NAME);
  check(
    "金币档位新增落库（金币数**不除 100**）",
    createdCoin?.coin_amount === 100 && createdCoin?.bonus_coin === 20,
    JSON.stringify(createdCoin)
  );
  check(
    "金币档位价格 6 元 = 600 分",
    createdCoin?.price_cents === 600,
    String(createdCoin?.price_cents)
  );
  if (createdCoin) coinPlanIds.push(createdCoin.id);

  check(
    "点到行内「停用」",
    (await browser.evaluate(clickRowButton(COIN_NAME, "停用"))) === "ok"
  );
  await browser.sleep(700);
  await browser.evaluate(confirmBox("停用"));
  await browser.sleep(1800);

  const disabledCoin = await coinPlanRow(COIN_NAME);
  check(
    "⭐⭐ 金币档位停用落库（**没有** `/coin-plans/:id/status` 路由，走 `PUT /coin-plans/:id`）",
    disabledCoin?.status === "DISABLED",
    String(disabledCoin?.status)
  );
  check(
    "⚠️ 没有打到不存在的 `/coin-plans/:id/status`",
    !browser.requests.some(u => /\/coin-plans\/\d+\/status$/.test(u))
  );
  check(
    "金币启停确实打到了 `PUT /coin-plans/:id`",
    browser.requests.some(u => /\/api\/admin\/trade\/coin-plans\/\d+$/.test(u)),
    browser.requests
      .filter(u => u.includes("coin-plans"))
      .slice(-3)
      .join(" | ")
  );

  // ────────────────────────── ADMIN：只读 ──────────────────────────

  await browser.visit(admin, "/trade/plans");
  const adminUi = await browser.evaluate(`(() => {
    const buttons = [...document.querySelectorAll("button")].map(b => b.textContent.trim());
    return {
      hasTable: Boolean(document.querySelector(".el-table")),
      hasCreate: buttons.some(t => t.startsWith("新增")),
      hasEdit: buttons.includes("编辑"),
      hasToggle: buttons.some(t => t === "停用" || t === "启用")
    };
  })()`);
  check(
    "ADMIN 能看到列表（读口径 ADMIN+ 没被收掉）",
    adminUi?.hasTable === true,
    JSON.stringify(adminUi)
  );
  check(
    "⚠️ ADMIN **看不到**「新增」按钮",
    adminUi?.hasCreate === false,
    JSON.stringify(adminUi)
  );
  check(
    "⚠️ ADMIN 看不到操作列的「停用 / 启用」（也没有「编辑」）",
    adminUi?.hasEdit === false && adminUi?.hasToggle === false,
    JSON.stringify(adminUi)
  );

  const errs = [...new Set(browser.consoleErrors)];
  check("页面无控制台错误", errs.length === 0, errs.slice(0, 3).join(" | "));
} catch (e) {
  check(
    "执行未抛异常",
    false,
    `${e.message}\n${(e.stack ?? "").split("\n")[1] ?? ""}`
  );
} finally {
  browser?.close();
  if (db) {
    // 自建套餐行没有订单、也没有外键指进来 → 可以删净
    // （⚠️ 这是测试清理，**不是**产品路径：平台没有删除套餐的接口）
    if (vipPlanIds.length) {
      await db.query("DELETE FROM vip_plan WHERE id IN (?)", [vipPlanIds]);
    }
    if (coinPlanIds.length) {
      await db.query("DELETE FROM coin_plan WHERE id IN (?)", [coinPlanIds]);
    }
    // ⚠️ 审计表 append-only：夹具管理员留下了 admin_operation_log 行
    //    （adminUserId 是 Restrict 外键），所以只能置 DISABLED + 打乱密码
    for (const id of [superId.v, adminId.v]) {
      if (id) {
        await db.query(
          "UPDATE admin_user SET status = 'DISABLED', password_hash = ? WHERE id = ?",
          [`disabled-by-e2e-${Date.now()}`, id]
        );
      }
    }
    await db.end();
  }
}

process.exit(summary() ? 1 : 0);
```

- [ ] **Step 2: 加进编排与文档**

`hg_admin/tests/e2e/run.sh` 第 85 行附近：

```bash
  SUITES=(audit preview password users-reset trade-plans)
```

`hg_admin/tests/e2e/README.md` 的套件表（第 72 行 `users-reset.mjs` 之后）加一行：

```markdown
trade-plans.mjs 批 8：交易管理「套餐与档位」新增 + 启停（超管能建/能停/能再启用 → 断到库里的行；页面上没有编辑入口；ADMIN 看不到写入口）
```

- [ ] **Step 3: 跑 e2e**

前置（三个都要，`run.sh` 只管 vite + Chrome）：

```bash
# 终端 1：服务端（真 MySQL）
cd hg_server && npm run start:dev
# 终端 2：
cd hg_admin && pnpm test:e2e trade-plans
```

Expected: `N 通过 / 0 失败`，退出码 0。

- [ ] **Step 4: 提交**

```bash
cd hg_admin
git add tests/e2e/trade-plans.mjs tests/e2e/run.sh tests/e2e/README.md
git commit -m "test(trade): add e2e for plan create/toggle and admin read-only view"
```

---

## Task 7: 验收执行（全绿的证据）

**Files:** 无（只跑命令、留证据）

- [ ] **Step 1: 静态检查**

```bash
cd hg_admin && pnpm typecheck && pnpm lint && pnpm test
```

Expected: 三条全过；`pnpm test` 里 `tests/unit/trade-plans.test.ts` 全绿。

- [ ] **Step 2: 服务端未被误改（零改动证明）**

```bash
cd hg_server && git status --short
```

Expected: 空输出（本期不碰服务端）。

- [ ] **Step 3: 浏览器 e2e**

```bash
cd hg_admin && pnpm test:e2e trade-plans
```

Expected: `0 失败`。

- [ ] **Step 4: 回归——同模块的审核链路没被碰坏**

```bash
cd hg_admin && pnpm test:e2e audit
```

Expected: 0 失败（`usePagedList` / 路由 / 权限三层没有连带变化；这一条是防「顺手改了公共件」）。

- [ ] **Step 5: 逐条勾第 6 节的验收标准**，把命令输出贴进交付说明。

---

## 4. 回归面（改这些会连带影响谁）

| 改的东西                                           | 谁在用                      | 怎么防                                                             |
| -------------------------------------------------- | --------------------------- | ------------------------------------------------------------------ |
| `CAP.tradePlanWrite`                               | 只有 `/trade/plans`         | `pnpm test` 的 `routes.test.ts` + 本页 e2e 的 ADMIN 断言           |
| `usePagedList` 的 `query.status`                   | 同页筛选 + `syncQueryToUrl` | 改的是**值**不是钩子；`tests/unit/query.test.ts` 守着 restore 逻辑 |
| `@/views/content/_shared/dict` 的 `ENABLED_STATUS` | 全站状态标签                | **只读不改**（页面只 `toOptions`）                                 |
| `src/api/trade.ts`                                 | 订单三页 + stats            | 本期只在文件末尾**追加**，不改既有导出；`pnpm typecheck` 全量把关  |
| b06 契约                                           | 服务端 + 前端               | **服务端零改动**，`git status` 为空即证                            |

---

## 5. 风险登记

| #   | 风险                           | 触发条件                                            | 处置                                                                                                    |
| --- | ------------------------------ | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| R1  | **VIP 启停静默无效**           | 有人把启停写成 `PUT /vip-plans/:id` 带 `{status}`   | Task 1 单测（path）+ Task 6 e2e（既断「打到 `/status`」也断「没打到不带 `/status` 的 `PUT`」）双重钉住  |
| R2  | **范围蔓延：编辑被顺手做出来** | 「服务端有接口，接上很便宜」                        | 不导出 update 函数（单测断言 `Object.keys`）+ e2e 断「页面上没有编辑按钮」+ capability/路由注释写明排除 |
| R3  | **改价少一分**                 | 用 `trunc` / `parseInt` 换算元→分                   | `yuanToCents` 用 `Math.round`，单测固定 `19.99 → 1999`                                                  |
| R4  | **0 元套餐**（清空价格）       | `el-input-number` 清空 emit `null` → `null*100 = 0` | `yuanToCents(null) === NaN`；表单 `priceRule` 必填                                                      |
| R5  | **点了没反应**                 | 只接 `res.success`、不接 `.catch`                   | 两处提交都 `.catch(httpErrorMessage)`；Task 5 记录 `banners` 的反例                                     |
| R6  | **新增后看不见**               | 状态筛选停在 `DISABLED`                             | `onCreated()` 清筛选 + 回第 1 页（文档里写明*不*做的部分）                                              |
| R7  | 误加删除入口                   | 「反正服务端有 21302」                              | §1「不做」写死；`21302` 契约上不可达                                                                    |
| R8  | ADMIN 看见写按钮               | 用 `tradePlans`（roles）去门控写入口                | 写入口一律 `CAP.tradePlanWrite`；e2e 有 ADMIN 断言                                                      |

---

## 6. 验收标准（可勾选，每条都给了判据与取证方式）

### A. 功能（超管）

- [ ] **A1 新增 VIP 套餐**：填名称 / 会员天数 / 价格（元）/ 排序 / 初始状态 → 提交成功，列表出现该行。
  - 取证：DB `SELECT name, days, price_cents, sort, status FROM vip_plan WHERE name='<名字>'` → `price_cents` = 输入元 × 100（如 9.9 → **990**），`days` 与输入一致。
- [ ] **A2 新增金币档位**：填名称 / 到账金币 / 赠送金币 / 价格 / 排序 → 成功；`coin_amount` **不被除 100**，`bonus_coin` 允许 0，`price_cents` = 元 × 100（6 → **600**）。
- [ ] **A3 初始状态可选**：新建时选「停用」→ 落库 `status='DISABLED'`，C 端看不到；默认（不选）为 `ENABLED`。
- [ ] **A4 停用 VIP 套餐**：列表操作列「停用」+ 二次确认 → 该行 `status='DISABLED'`。
  - 取证：`SELECT status FROM vip_plan WHERE id=<id>`；且 `browser.requests` 里出现 `PUT /api/admin/trade/vip-plans/<id>/status`。
- [ ] **A5 再启用 VIP 套餐**：对 `DISABLED` 行点「启用」→ `status='ENABLED'`（`b06` §七 要求停用项能重新启用）。
- [ ] **A6 停用 / 启用金币档位**：走 `PUT /api/admin/trade/coin-plans/<id>`（请求里**不出现** `/coin-plans/<id>/status`），`status` 落库正确。
- [ ] **A7 停用后仍可见**：把状态筛选切到「禁用」→ 被停用的行仍在列表里（管理端口径：不带 `status` 返回全部）。
- [ ] **A8 没有编辑入口**：页面上**不存在**「编辑」按钮；不存在任何改价 / 改天数的可操作控件。
  - 取证：e2e 的「页面上没有『编辑』按钮」断言 + 人工在 DOM 里找一遍。
- [ ] **A9 停用不影响历史订单**：停用只改套餐行，不碰 `vip_order` / `user` 的会员到期时间（服务端 e2e 已断言「停用后 C 端不返回、老订单不受影响」，本期不重复回归）。

### B. 权限与安全

- [ ] **B1 超管可写**：`/auth/me` 的 `permissions` 含 `plan:write`；页面上「新增」按钮与操作列可见。
- [ ] **B2 ADMIN 只读**：ADMIN 打开同一 URL → **列表能看、筛选能用**，但**没有**「新增」「停用 / 启用」「编辑」任何按钮。
  - 取证：e2e 的 `adminUi` 断言（`hasCreate === false && hasEdit === false && hasToggle === false`），且 `hasTable === true`。
- [ ] **B3 服务端才是边界**：ADMIN / CREATOR 直接调写接口 → `code=20102` 且没改到任何东西（**看响应体**，不看 HTTP 状态码）。
  - 取证：`hg_server/test/admin-trade.e2e-spec.ts` 的「权限边界」describe（已有用例）。
- [ ] **B4 前端权限不是安全边界**：即使有人强行把 `canWrite` 改成 `true`，服务端仍拒（同 B3）。
- [ ] **B5 不新增权限串 / 不改角色矩阵**：`permissions.ts` 与 `router/enums.ts` 无改动。

### C. 数据与契约

- [ ] **C1 金额单位是分**：所有请求体里 `priceCents` 是整数；DB 列也是整数，无浮点尾巴（`9.9 → 990`）。
- [ ] **C2 金币不是钱**：`coinAmount` / `bonusCoin` 原样提交，不做 ÷/× 100。
- [ ] **C3 两条启停路径正确**：VIP 走 `/vip-plans/:id/status`，金币走 `PUT /coin-plans/:id`（Task 1 单测 + Task 6 e2e 双重断言）。
- [ ] **C4 不触碰服务端的编辑接口**：整轮操作里 **`PUT /vip-plans/:id`（不带 `/status`）出现 0 次**；`api/trade.ts` 不导出 `updateVipPlan` / `updateCoinPlan`（单测 `Object.keys` 断言）。
- [ ] **C5 没有删除路径**：前端不出现删除按钮；没有任何 `deleteVipPlan` / `deleteCoinPlan` 函数；`DELETE /api/admin/trade/vip-plans/:id` → 404 + `10002`（服务端已有断言）。
- [ ] **C6 业务码文案**：`21304` / `21305` / `21301` / `20102` 直接展示服务端 `message`，前端不自己编号；`21304` 指向价格、`21305` 指到天数（`scrollToField`）。
- [ ] **C7 框架级失败有反馈**：金币数填 0、名称超 64 字符 → 出现错误 toast（HTTP 400 + `10001` 被 `.catch` 接住），**不是「点了没反应」**。
- [ ] **C8 响应信封**：所有判定走 `res.success`；只有 400/429/5xx 走 catch。

### D. 交互与文案

- [ ] **D1 二次确认**：停用 / 启用前有 `ElMessageBox` 确认，文案写明「停用后 C 端不再展示，但**已购用户权益不受影响**、历史订单可追溯」。
- [ ] **D2 刷新与筛选**：写操作成功后列表自动刷新；**新增**成功后状态筛选被清空且回到第 1 页（保证新行不被筛选排斥）。
- [ ] **D3 防连点**：启停请求进行中该行按钮 `loading`，不可重复提交。
- [ ] **D4 表单校验**：名称 1–64；VIP 天数 ≥1；到账金币 ≥1；赠送金币 ≥0；价格 ≥0 且最多两位小数；排序 −9999..9999。
- [ ] **D5 弹窗可重复使用**：连续「打开 → 取消 → 再打开」时表单是**干净的空值**，不残留上一次输入。
- [ ] **D6 文案不再自相矛盾**：页面 alert 不再说「本页为只读」，且**写明「改价 / 改天数暂未开放」**；`index.vue` / `api/trade.ts` / `async-routes.ts` / `capability.ts` 四处注释与实现一致（Task 5 的 grep 自检只剩订单相关的「只读凭证」）。
- [ ] **D7 空态 / 分页不受影响**：切 tab 回第 1 页、筛选后页码归 1、页大小切换正常（既有行为不回归）。
- [ ] **D8 价格展示正确**：列表价格列把「分」显示成「元」（990 → ¥9.90），未受本期改动影响。

### E. 工程与回归

- [ ] **E1** `pnpm typecheck`、`pnpm lint`、`pnpm test` 全绿。
- [ ] **E2** `pnpm test:e2e trade-plans` 全绿（`0 失败`），且新套件已登记进 `run.sh` 默认列表与 `README.md`。
- [ ] **E3** `hg_server` 工作区**零改动**（`git status --short` 为空）。
- [ ] **E4** `pnpm test:e2e audit` 回归绿（公共件未被误改）。
- [ ] **E5** 提交信息符合 commitlint（conventional commits，header ≤108）。
- [ ] **E6** 权限三层未被绕过：`/trade/plans` 仍是 `roles: ["SUPER_ADMIN","ADMIN"]`（**不是**只写超管）——`routes.test.ts` 全表扫描为证。

---

## 7. 执行方式（交接）

计划完成后二选一：

1. **Subagent-Driven（推荐）** —— 每个 Task 派一个全新 subagent，Task 间由 Lead 审 diff 再放行。Task 1/2 是单测闭环、Task 3/4/5 是同一页面附近的连续改动（**建议同一人串行做，避免同文件并发写**）、Task 6/7 是集成验收（Lead 亲自跑）。
2. **Inline Execution** —— 本会话直接按 Task 顺序执行，每个 Task 结束时停下给 Lead 看 diff。

**写作用域提醒（若并行）**：Task 1 独占 `src/api/trade.ts` + `tests/unit/trade-plans.test.ts`；Task 2 独占 `src/views/trade/_shared/plan-form.ts` + 同一个测试文件（⚠️ **与 Task 1 同文件 → 必须串行**）；Task 3 独占 `src/views/trade/plans/components/**`；Task 4 独占 `src/views/trade/plans/index.vue`；Task 5 独占注释文件；Task 6 独占 `tests/e2e/**`。

---

## 附：与上一版计划的差异（2026-10-14 范围收窄）

上一版（`2026-10-14-trade-plans-admin-crud.md`）包含**编辑（改价 / 改天数）**，已按需求方要求删除。本版的差异：

| 项           | 上一版（含编辑）                                             | 本版（仅新增 + 启停）                                                                                |
| ------------ | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| API 函数     | 5 个（含 `updateVipPlan` / `updateCoinPlan`）                | **4 个**，且不导出任何编辑函数                                                                       |
| 金币启停入口 | `updateCoinPlan(id, payload)`（能吃下改价字段）              | **`updateCoinPlanStatus(id, status)`**（签名锁死，只传状态）                                         |
| 弹窗         | `PlanFormDialog`（新增 + 编辑两态、回填）                    | **`PlanCreateDialog`**（只有新增）                                                                   |
| 纯函数       | 含 `centsToYuan` / `formFrom*Plan` / `buildVipUpdatePayload` | **去掉**（编辑才需要）                                                                               |
| 操作列       | 「编辑」+「停用 / 启用」                                     | **只有「停用 / 启用」**                                                                              |
| e2e          | 编辑改价 → 1990 分                                           | **去掉改价步骤**，改为断言「页面上没有编辑入口」「没有不带 `/status` 的 `PUT /vip-plans/:id`」       |
| 验收标准     | 34 条（含改价 / 回填）                                       | 收敛为 **A9 条 + B5 + C8 + D8 + E6（共 36 条）**，新增「无编辑入口」与「不触碰编辑接口」两条反向判据 |
