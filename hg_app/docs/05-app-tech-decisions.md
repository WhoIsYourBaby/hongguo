# App 技术选型与落地约定（D9）

> 状态：**已拍板（2026-10-05）**。本文只写「选了什么」与「选了它必须遵守什么」，
> 不写业务规则（业务在 [01](01-app-product-and-pages.md) 与 [specs/](specs/00-index.md)）。

## 一、决策记录

| 维度 | 选型 | 备注 |
|---|---|---|
| 状态管理 | **GetX** | 页面级 `logic + view + state` 组合 |
| 路由 | **GetX** | 与状态管理同源，减少一层依赖 |
| 网络 | **Dio + Retrofit** | Retrofit 走代码生成 |
| 播放器 | **`video_player`** | 官方插件，Android 走 ExoPlayer/Media3、iOS 走 AVPlayer |

---

## 二、GetX：路由 + 状态（logic / view / state）

### 2.1 目录约定（建议）

```
lib/
├── main.dart
├── core/
│   ├── network/          # Dio 实例、拦截器、Retrofit 客户端、错误映射
│   ├── router/           # 路由表、GetMiddleware（登录拦截 / redirect）
│   ├── storage/          # token 与本地态（上次 Tab、设备 id）
│   ├── constants/        # 枚举镜像、错误码、文案
│   └── theme/
└── modules/
    └── <module>/<page>/
        ├── <page>_logic.dart   # GetxController：请求、状态变更、业务动作
        ├── <page>_state.dart   # 页面状态（Rx / 不可变数据类）
        └── <page>_view.dart    # 纯渲染：订阅 state，触发 logic
```

### 2.2 必须遵守的三条

1. **view 不发请求**：所有网络调用只出现在 `*_logic.dart`；view 只读 state、调方法。
2. **一页一 logic**：状态不跨页共享（跨页共享的只有 token、用户摘要、余额这些放进 core 的全局 controller）。
3. **绑定用 Bindings**：`GetMaterialApp` 的路由表按页注册 `Binding`，避免 logic 泄漏到别的页面。

### 2.3 登录拦截与回跳（规格里的 `redirect` / `intent`）

规格中大量页面写的是「未登录时跳登录，携带 `redirect` 回本页 + `intent` 续做原动作」。用 GetX 落地：

- 用 `GetMiddleware` 做**路由级**拦截（需要登录才能进的页，如收藏/历史/订单/钱包）；
- 用**动作级**拦截处理「匿名可浏览但动作需登录」（点赞/收藏/评论/解锁）：
  `logic` 里统一调一个 `requireLogin(intent)` 帮助函数，未登录则 `Get.toNamed(login, arguments: {redirect, intent})`；
- 登录成功后由登录页 logic 读取 `arguments` 回跳并**自动续做 intent**；
- `20003`（token 失效）**不在这里处理**，由网络层统一登出（见下），页面只需进入未登录态。

> 与规格的对应：`user_login.yaml` 的 `route_arguments.redirect/intent`、各页 `guest` 状态。

---

## 三、网络层：Dio + Retrofit

### 3.1 本项目的三个特殊点（不处理一定会踩）

| 点 | 事实 | 落地做法 |
|---|---|---|
| **业务失败也是 HTTP 200** | `{code,message,data}`，`code != 0` 即失败（`00-OVERVIEW.md:150`） | Dio 的 `DioException` **抓不到业务失败**；必须在转换层统一判断 `code == 0`，否则页面会拿到"成功"的空数据 |
| **框架级失败才走 HTTP 错误** | 400 参数校验 / 429 限流 / 404 / 5xx | 这些要单独映射文案（`429` → 限流提示；`400` → 校验明细在 `data` 里） |
| **`20003` / `20004` 是全局横切** | token 失效 / 账号禁用（回查数据库，封禁立即生效） | 拦截器里统一：清 token → 切未登录态 → 跳登录；**不允许各页自己实现** |

### 3.2 拦截器清单（按顺序）

1. **BaseUrl + 前缀注入**：`--dart-define=API_BASE_URL`，默认 `http://localhost:3200`；
   ⚠️ Android 模拟器访问宿主机要用 `10.0.2.2:3200`，不是 `localhost`。
2. **Authorization 注入**：仅对 C 端接口（`/api/user/*`）注入 `Bearer <token>`；
   **播放列表与密钥请求不经过 Dio**（由播放器自己发起，凭证在 query token 里），所以不必也不该给它加头。
3. **信封解包**：`code == 0` → 返回 `data`；`code != 0` → 抛业务异常（携带 code 与 message）。
4. **全局错误映射**：`20003/20004` → 统一登出；`429` → 限流文案；网络异常 → 可重试文案。
5. **文案优先级**：**一律用服务端 `message`**，客户端不编造（各规格的验收标准都写了这条）。

### 3.3 引入 Retrofit = 引入代码生成（工具链变化）

`hg_app` 现在**没有任何代码生成**（无 `build_runner`、无生成配置，见 `../hg_app/CLAUDE.md:26-29`）。
用 Retrofit 后必须补上：

```bash
flutter pub add dio retrofit json_annotation
flutter pub add --dev build_runner retrofit_generator json_serializable build_ver...  # 版本以 pub 为准
dart run build_runner build --delete-conflicting-outputs
```

**约定**：
- 生成的 `*.g.dart` **提交入库**（避免每人本地重新生成导致 diff 噪音）；
- 枚举与错误码的镜像集中放 `core/constants/`，与 `hg_server` 的文档逐条对齐（不要散落在各页）；
- 模型字段名与 [02 契约要点](02-app-api-contract-notes.md) 完全一致（`camelCase`，金额单位是**分**）。

---

## 四、播放器：`video_player`

### 4.1 为什么它能用

- Android（ExoPlayer/Media3）与 iOS（AVPlayer）**都原生支持 AES-128 加密的 HLS**；
- 我们的播放列表由服务端重写过：切片行是**已签名的绝对地址**、密钥 URI 是**带 query token 的绝对地址**
  → **播放器自己会去请求密钥，不需要注入任何 header**，这正好绕开 `video_player` 不能自定义请求头的短板；
- 播放列表带 `no-store`，而 `video_player` 默认不做磁盘缓存，符合契约（**不要**引入缓存插件）。

### 4.2 选了它就必须遵守（否则会出 bug）

| 规格里的约束 | 在 `video_player` 上的落地 |
|---|---|
| 凭证 2 小时 + 过期重签 | `VideoPlayerController` **不能换 URL** → 过期或失败时**销毁重建** controller，并从当前进度 seek 回去 |
| 每次拉播放列表都重跑闸门 | **seek 会触发重新拉 m3u8**，可能被拦（会员到期后拖进度条被拦是**正确行为**）→ 必须处理成付费墙而不是崩溃/黑屏 |
| 不缓存播放列表 | 不引入缓存插件；不要自行实现 m3u8 落盘 |
| **播放地址没有 `.m3u8` 后缀**（c05 的 `playUrl` 是 `/play/playlist/:id?token=...`） | **Android 必须显式传 `formatHint: VideoFormat.hls`**：ExoPlayer 只按 URI 后缀猜格式，猜不到会把 m3u8 当普通媒体文件解析，抛 `UnrecognizedInputFormatException`（2026-11-24 生产实测）。两处播放入口 `feed_player.dart` / `video_playback_engine.dart` 都要传；iOS（AVPlayer）按内容嗅探、忽略该参数，无需平台分支 |
| 密钥 16 字节裸二进制 | 无需客户端代码（播放器按 m3u8 的 URI 取）；**禁止**自己预取密钥再喂给播放器 |
| 「已看完」由客户端判定 | 用 `controller.value.position / duration` 与进度上报共用同一份数据 |
| 进度每 5 秒上报 | **独立定时器**，不依赖播放器回调；暂停/退出补报一次 |

### 4.3 风险与预案

| 风险 | 影响 | 预案 |
|---|---|---|
| **web 平台不支持 HLS** | Chrome 不原生支持 HLS（只有 Safari 支持） | ✅ **已排除（D10 已定：只做 iOS / Android）**——不需要 web 分支，播放器只需一套实现 |
| 需要注入请求头 / 更多格式支持 | `video_player` 能力上限 | 备选 **`media_kit`（libmpv）** 或 **`fvp`**（video_player 的增强分支） |
| 时长与服务端不一致 | 进度比与「已看完」判定漂移 | 以服务端 `durationMs` 为准做兜底，播放器时长仅作展示校正 |
| iOS 后台/画中画行为 | 体验差异 | 明确「切后台暂停并停止上报」（各播放相关规格已写） |

### 4.4 必须做的三条验证（开工第一周）

用远程库里**唯一那集真实加密样本**验证（剧 4485 / 集 7279，`READY`、加密、9 切片、COS 可读）：

1. **能播**：`video_player` 加载改写后的 playlist，画面出得来（本地 `CDN_BASE` 为空 → 走 COS 预签名）；
2. **密钥能取**：确认播放器按 m3u8 里的 `URI` 自动取到 16 字节密钥并正常解密（不报 20806）；
3. **拖拽能续**：seek 触发重新拉播放列表后仍能继续播，且被拦时能被识别为付费墙/权限问题而非播放器崩溃。

> ⚠️ 这三条依赖后端 **c05 落地**（当前未实现，会 404）。若后端排期滞后，可先用 `hls_tool` 产出的本地切片 +
> 本地 m3u8 做**播放器能力验证**，把「服务端改写后的真实链路」留到 c05 完成后补验。
>
> ⚠️ **必须在 Android 真机/模拟器上验**：iOS（AVPlayer）会按响应内容嗅探格式，能掩盖 Android 的
> 格式识别问题 —— 生产曾因此出现「iOS 能播、Android 报 `UnrecognizedInputFormatException`」。
> 根因与修法见 §4.2 的 formatHint 行。

---

## 五、与后端排期的对齐（决定先写哪些页）

后端只有 c01（注册登录）+ `POST /api/user/upload/sts` 可用，其余 404。**建议的开工顺序**：

| 步骤 | 内容 | 依赖 |
|---|---|---|
| 1 | `core/`（network/router/storage/theme/constants）+ 主壳与 4 Tab 骨架 | 无 |
| 2 | 登录 / 注册 / 启动页 → **立刻可联调** | c01 ✅ 已实现 |
| 3 | 个人中心（资料）+ 反馈（含图片直传） | c02 未实现；s01 的 sts ✅ 已实现 |
| 4 | 首页 / 剧详情 / 播放 / 选集 / 付费墙 | **等 c03 + c05 + c07** |
| 5 | 剧场 / 榜单 / 搜索 / 收藏 / 历史 / 钱包 / 订单 / 评论 / 举报 | 等 c03/c05/c06/c07/c08 |

**结论**：App 侧可以先并行做完步骤 1–3（唯一真能联调的链路），播放链路必须等后端。
mock 层建议按「可切换的数据源」实现（一个接口两个实现），而不是把假数据写进页面。

---

## 六、B0 落地实况（2026-10-05）

**已完成并验证**：

| 项 | 实况 |
|---|---|
| 依赖 | `get 4.7.x` · `dio 5.9.x` · **`retrofit 4.10` + `retrofit_generator 10.x`（必须成对）** · `json_annotation 4.9.x` · `shared_preferences` · `build_runner` · `json_serializable` |
| `lib/core/` | `theme`（夜魅 15 令牌 → `ThemeData`）· `constants`（`AppConfig` / `ErrorCode` 镜像）· `network`（信封 + 异常 + Dio 拦截器 + Retrofit 接口）· `storage` · `session` · `router` · `di` · `widgets` |
| `lib/modules/` | 主壳 4 Tab（推荐 / 剧场 / 榜单 / 我的）+ **启动页 / 登录 / 注册 / 设置**（可真联调 c01）；其余 Tab 为占位 |
| 代码生成 | `dart run build_runner build` → 5 个 `*.g.dart`，**提交入库** |
| 验证 | `flutter analyze` → **No issues found**；`flutter test` → **8/8 通过**（主题装配 + 错误码文案优先级 + 信封拆解） |

**三个必须记住的版本坑**（都写在 `pubspec.yaml` 注释里，别随手升）：

1. `retrofit_generator 9.x` 依赖 `analyzer ^6.5`，而 **Dart 3.10 已移除 SDK 的 `_macros`**
   → 9.x 在本机**依赖无解**（不是代码错误），必须用 10.x；
2. `retrofit 4.10` 给 `Parser` 加了 `DartMappable`，**9.x 生成器的 switch 不覆盖它**，成对升级才行；
3. `json_annotation 4.11+` 会把 json_serializable 推到需要 `source_gen ^4.x`，与生成器约束互斥
   → 锁在 4.9.x。

**另外两点落地时踩到的**：

- `build_runner` 本机版本已移除 `--delete-conflicting-outputs`（传了只会 warning 并忽略）；
- **Retrofit 不支持 `ApiEnvelope<Map<String, dynamic>>` 这种返回类型**：会生成 `Map.fromJson(...)`，
  而 `Map` 没有该构造 → 生成代码编译失败。所以 `logout` 改为 **Dio 直发、忽略响应**
  （服务端本就是空实现，响应没有被消费的价值）。

**尚未验证（属于下一批）**：真机/模拟器跑起来 · `pod install` 与 iOS 构建 · 与真实后端的端到端
（需要先起 `hg_server`，且注册限流 5 次/小时/IP，本地建议 `THROTTLE_REGISTER_LIMIT=10000`）。

## 七、待确认（与本文相关的）

- ~~**D10 目标平台**~~ → ✅ **已定（2026-10-05）：只做 iOS / Android**，不做 web；
  `video_player` 的 web 分支预案作废。
- **D11 后端排期** → ✅ **已定（2026-10-05）**：`c03 → c04 → c05 → c07 → c02 → c06 → c08`
  （见 [04](04-backend-gap-tickets.md)）。该顺序由 **[D20](01-app-product-and-pages.md) 间接锁死**：
  UI 严格按 B1→B2→B3→B4，而 UI 批次与后端模块一一对应（B1↔c03、B2↔c04/c05、B3↔c07、B4↔c02/c06/c08）。
- **D12 设计输入** → ✅ **已定（2026-10-05）**：夜魅 22/22 页视觉稿已固化在
  [`design/od/`](../design/od/README.md)。**使用规则**由四条决策定死：
  [D17](01-app-product-and-pages.md) 实测稿子优先于 `brand-spec.md` ·
  [D18](01-app-product-and-pages.md) 设备框预览投影不进主题 ·
  [D19](01-app-product-and-pages.md) 旧 5 页作废 ·
  [D20](01-app-product-and-pages.md) 严格按 B1→B2→B3→B4 施工。审计见 [08](08-design-audit.md)。

### 下一步（视觉落地的前置）

先完成 [08](08-design-audit.md) **第四节的 `core/theme` 对齐（7 项）** —— 一次改动、全站受益，
且必须**单写者独占**（`lib/core/theme/**` 是所有页面的公共依赖）；
再按 **D20** 的顺序逐页施工（6 步流程见 [08](08-design-audit.md) 第六节）。
