# 端到端测试

起**真实服务端 + 真实数据库 + 真实浏览器**，跑那些类型检查和 lint 抓不到的东西：
权限门控、跨源、播放器生命周期、服务端契约。

## ⚠️ 测试体系现状（两个仓库不一样，别搞混）

| 仓库          | 单元测试                                | 端到端                           |
| ------------- | --------------------------------------- | -------------------------------- |
| **hg_server** | ✅ `vitest`，33 个 spec，`npm test`     | `npm run test:e2e`               |
| **hg_admin**  | ✅ `vitest`，`tests/unit/`，`pnpm test` | ✅ 就是这个目录，`pnpm test:e2e` |

**两边选的版本不同**（这边 5、那边 4），这是有意的：`hg_admin` 的 vite 7 是
一等依赖，`vitest@5` 的 peer 明确覆盖它；`hg_server` 没有自己的 vite。
「同一个工具」指 API 一致（`describe`/`it`/`expect`/`vi.fn` 4→5 没变），
不是版本号相同。理由写在 `vitest.config.ts` 里。

```bash
pnpm test:e2e              # 全部
pnpm test:e2e preview      # 只跑某一个
```

## ⚠️ 为什么要有这些

这个项目的 bug 历史上**不在类型里**，而在「几条链路拼起来」的地方：

| 出过的事                                                              | 类型检查能抓吗 |
| --------------------------------------------------------------------- | -------------- |
| `v-perms` 加在 Fragment 根组件上是**空操作**，没权限的项照样可点      | ❌             |
| 切 tab 只换了渲染的列，**请求恒为 `level=drama`**                     | ❌             |
| 迟到的响应**覆盖新列表**（`usePagedList` 无请求序号）                 | ❌             |
| 预览播放器**全绿但一个字节都没播出来**                                | ❌             |
| 重算页把「不会推上线」写反了，而它会写 `publishedAt` **永久锁死定价** | ❌             |

## ⚠️⚠️ 写断言时的三条铁律

这些都是**踩过才写下来的**，不是风格偏好。

### 1. 判「被拒绝」**不能看 HTTP 状态码**

本项目业务失败**一律是 HTTP 200** + `{code, message}` 信封
（全局过滤器把 `BizException` 映射成 200）。判据要看**响应体**。

### 2. 断言**结果**，不要断言**过程**

预览播放器那次就是这么骗过去的：17 条断言全在数网络请求
（签票 200 / 播放列表 200 / 分片请求发出去了），而 hls.js 一个字节都没喂进播放器。

**「请求发出去了」不等于「数据被用上了」，更不等于「画面出来了」。**

能断结果就断结果：

```js
// ❌ 数请求
check(
  "取了分片",
  requests.some(u => u.includes(".ts"))
);
// ✅ 断结果
check("数据真的进了播放器", mse.appendBuffer > 0); // 挂钩 SourceBuffer.appendBuffer
check("画面真的在动", video.currentTime > 0);
```

### 3. 控制台错误要**计入 pass/fail**，不能只打印

否则页面报一堆异常，脚本照样宣布「全绿」。

## 目录

```
lib.mjs              共享脚手架：env / API / 数据库 / CDP 浏览器 / 夹具
audit.mjs            批 5：审核中心（角色门控、队列切 tab、审核写路径、重算）
preview.mjs          批 6：预览播放器（服务端链路 + 浏览器里真的能播）
password.mjs         批 6：改密（登录后仅 toast 提示、直达改密页、表单校验、真实调用）
users-reset.mjs      批 7：C 端用户管理「重置密码」（按钮/弹窗/提交 → 结果：新密码可登录、旧密码失效）
trade-plans.mjs      批 8：交易管理「套餐与档位」新增 + 启停（超管能建/能停/能再启用 → 断到库里的行；页面上没有编辑入口；ADMIN 看不到写入口）
fixtures/make-hls.sh 用 ffmpeg 生成**真实**的 MPEG-TS 素材
run.sh               编排：起测试专用的 vite 与无头 Chrome，跑完收拾干净
```

> ⚠️ **所有套件默认自建临时后台账号**（`lib.mjs` 的 `ensureAdminFixture`）：
> 用户名固定 + upsert，口令每轮随机（`randomPassword()`），跑完**置为 DISABLED
> 并打乱密码哈希**（它们留下了 `admin_operation_log` 行，审计表 append-only 故不删账号）。
> 不再依赖 `superadmin` / `PermTest_331244` / `AuditTest_621971` 等预置账号。
> 只有显式提供 `HG_ADMIN_USER` + `HG_ADMIN_PASS` 时才使用现成超管；`password.mjs`
> 需要一个 `password_changed_at = NULL` 的夹具，因此默认自建 `e2e_password_super`。
>
> ⚠️ `trade-plans.mjs` 会自建 `e2e_trade_plans_super` / `e2e_trade_plans_admin`；
> 自建的套餐 / 档位行按 id 删净（无订单、无外键指进来；**这只是测试清理，平台没有删除套餐的接口**）。

## 前置条件

1. **服务端**：`cd hg_server && npm run start:dev`（默认 3200）
2. **数据库**：从 `hg_server/.env`（或 `HG_SERVER_ENV_FILE` 指向的 `.env.test`）读 `DATABASE_URL`，需可达
3. **测试数据开关**：`run.sh` 会自动导出 `HG_ALLOW_TEST_DATA=1`；单独运行某个脚本时必须手动设置（否则 `openDb()` 拒绝连接）
4. **ffmpeg**：生成 HLS 夹具用（`brew install ffmpeg`）；`run.sh` 会在缺失时自动生成
5. **Chrome**：路径可用 `CHROME_BIN` 覆盖

### ⚠️ 桶的 CORS 必须放行测试的 origin

`preview.mjs` 会跨源取 **COS 上的分片**，而分片是**独立签名、不带预览 token** 的
绝对地址。浏览器对跨源 XHR 要求 CORS，**桶上没配就直接失败**
（症状：`net::ERR_FAILED` + `MissingAllowOriginHeader`，播放器黑屏）。

在腾讯云控制台「存储桶 → 安全管理 → 跨域访问 CORS」加一条：

| 项          | 值                                               |
| ----------- | ------------------------------------------------ |
| 来源 Origin | `http://localhost:8862`（与 `HG_WEB_PORT` 一致） |
| 允许的方法  | `GET`、`HEAD`                                    |
| 允许的头部  | `*`                                              |
| 暴露的头部  | `ETag`、`Content-Length`、`Content-Range`        |
| 超时        | 600                                              |

> 换端口跑就要同步改这条规则 —— CORS 是**按 origin 匹配**的。
> 生产环境同理，要放行后台真实的域名。

## 环境变量

除 `HG_ALLOW_TEST_DATA` 外都有默认值，一般不用设（`HG_ALLOW_TEST_DATA` 由 `run.sh`
自动设为 `1`；单独跑某个脚本时必须手动导出）：

| 变量                      | 默认                        | 说明                                                |
| ------------------------- | --------------------------- | --------------------------------------------------- |
| `HG_API_BASE`             | `http://127.0.0.1:3200`     | 服务端                                              |
| `HG_WEB_BASE`             | `http://localhost:8862`     | vite（**必须与桶 CORS 放行的 origin 一致**）        |
| `HG_CDP_BASE`             | `http://127.0.0.1:9227`     | 无头 Chrome 的 CDP                                  |
| `HG_SERVER_ENV_FILE`      | `hg_server/.env`            | 数据库/COS 配置来源；建议指向 `hg_server/.env.test` |
| `HG_ALLOW_TEST_DATA`      | 无（`run.sh` 自动设为 `1`） | 直连数据库写夹具的显式开关；单独跑脚本时必填        |
| `HG_ADMIN_USER` / `_PASS` | 无                          | **可选**：用现成超管；两者必须同时提供              |
| `HG_HLS_FIXTURE`          | `/tmp/hg_hls_fixture`       | 真实 HLS 素材目录                                   |

## ⚠️ 这些测试会**写真实数据**

它们造剧、传 COS、调审核接口。所以：

- 每份测试都在 `finally` 里清理（删剧、清 COS 前缀、把临时账号恢复成 DISABLED）
- **绝不 `DELETE FROM drama_audit_log` 或任何审计表** —— 审计表 append-only，
  删它需要用户明确授权。**删剧时的外键级联是允许的**（那是应用自身的行为）
- **不按模式/关键字批量删** —— 要删就先只读列出具体 id，再按字面量 id 删
- **不 KILL 数据库连接**
- **不打印任何 JWT** —— 它们是可用的活凭证

## 已知的「验不了」

- `password.mjs` 只验**登录后弹了提示、落点是首页**（以及直达
  `?tab=password` 仍可用），**不验「绕不过去」** ——
  因为**绕得过去**：路由守卫不查 `mustChangePassword`、服务端没有接口拒绝它、
  而且这个标志不落盘（`utils/auth.ts` 的 `setUserKey` 是白名单，把它丢了）。
  哪天做成真门禁了，在这里补「绕过用例」。
  > ⚠️ 2026-10-12 起登录后**不再**自动跳 `/account-settings?tab=password`
  > （只弹 toast）。所以这段里「历史中上一条是 `/login`」那个死场景**再也造不出来**——
  > 它现在只由 `tests/unit/back.test.ts` 的纯函数分支守着，e2e 覆盖的是
  > 「整页直达没有上一条」那一种。
- SPA 内的 hash 跳转不触发整页加载，所以对「登录流程」这类必须走真实表单的场景，
  `browser.logout()` 是必需的 —— 直接注入登录态的话压根不经过登录处理器。
