# 账号管理页面实现计划（对接 `hg_server` 的 `b02-account`）

> 目标：在后台左侧菜单**顶部**新增「账号管理」模块，实现创作者账号与管理账号的
> 增删改查、禁用/启用、重置密码、创作者作品统计。
>
> 服务端已实现（`hg_server/src/modules/admin/account/`），
> 契约见 `hg_server/docs/b02-account.md`。本文只讲前端要做什么。

---

## 一、范围

**做**：

| 子页面 | 路由 | 对接 |
|---|---|---|
| 创作者管理 | `/account/creators` | `b02` 的 `/creators` 系列 6 个接口 |
| 管理员管理 | `/account/admins` | `b02` 的 `/admins` 系列 5 个接口 |

**不做**：

- ❌ 修改角色 —— 服务端**不存在**改 role 的接口（`b02` 5.2①），前端也不提供入口。
  界面上不要出现「设为管理员 / 提升为超管」这类按钮，它们是造不出来的。
- ❌ 删除账号 —— 只允许禁用（`b02` 5.1）。「删除」按钮的文案直接写「禁用」。
- ❌ 超管账号的管理 —— 列表里**看不到** `SUPER_ADMIN`（服务端按角色过滤），
  也不提供任何操作超管的入口（`b02` 5.3 禁止跨超管操作）。
- ❌ C 端用户管理 —— 属于 `b05-user`，另一个前缀、另一张表。

---

## 二、服务端契约（前端必须照着来的部分）

### 2.1 接口清单

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/api/admin/account/creators` | 创作者列表 |
| POST | `/api/admin/account/creators` | 创建创作者 |
| PUT | `/api/admin/account/creators/:id` | 编辑（昵称/备注） |
| PUT | `/api/admin/account/creators/:id/status` | 禁用/启用 |
| PUT | `/api/admin/account/creators/:id/password` | 重置密码 |
| GET | `/api/admin/account/creators/:id/stats` | 作品统计 |
| GET | `/api/admin/account/admins` | 管理员列表 |
| POST | `/api/admin/account/admins` | 创建管理员 |
| PUT | `/api/admin/account/admins/:id` | 编辑 |
| PUT | `/api/admin/account/admins/:id/status` | 禁用/启用 |
| PUT | `/api/admin/account/admins/:id/password` | 重置密码 |

### 2.2 ⚠️ 分页字段名与模板不一致（最容易踩的一个）

**服务端返回 `page`，模板的既有页面读 `currentPage`。**

```jsonc
// 服务端 pageResult() 的实际形状
{ "list": [...], "total": 137, "page": 1, "pageSize": 20 }
//                                    ↑ 不是 currentPage
```

`src/views/system/user/utils/hook.tsx` 里写的是 `pagination.currentPage = data.currentPage`
—— 那是照着 mock 的 `{list,total,pageSize,currentPage}` 写的。
**新页面必须读 `data.page`**，否则分页器永远停在第一页，而且不报错。

> ✅ **该问题已于 2026-09-29 全量统一**：mock 响应、`ResultTable` 类型、
> 7 个消费页面（`system/user`、`system/role`、`monitor/*`、`SecurityLog`）
> 全部改成 `page`。完整约定与「哪些 `currentPage` 不能动」见
> [`server-integration.md` 的「分页字段名」一节](./server-integration.md#-分页字段名一律用服务端的-page不要用-currentpage)。

请求侧参数名是 `page` / `pageSize`（`PageQueryDto`，`pageSize` 上限 100、超限**夹紧不报错**）。

### 2.3 列表查询参数

| 参数 | 说明 |
|---|---|
| `page` / `pageSize` | 分页 |
| `keyword` | 可选，对 `username` **或** `nickname` 模糊匹配 |
| `status` | 可选，`ACTIVE` / `DISABLED` |

排序固定 `createdAt DESC`（服务端定死，前端不传排序参数）。

### 2.4 响应信封

服务端统一 `{code, message, data}`，`src/utils/http/index.ts` 的拦截器已经把它
翻译成 `{...envelope, success: code === 0}` —— **业务代码照常判 `res.success`、读 `res.data`**。

⚠️ **框架级失败走 HTTP 错误**（400/404/429/5xx），不进 `res.success` 分支。
调用处必须 `.catch`，否则表现为「点了没反应」。可参考登录页的 catch 写法。

### 2.5 错误码 → 提示文案

服务端的错误码是**给前端直接展示用的**（`message` 已经写好了），
前端优先用 `res.message`，只在拿不到时兜底：

| 码 | 服务端 message | 前端处理 |
|---|---|---|
| `20102` | 无权限执行此操作 | 非超管访问 —— 整页提示无权限 |
| `20301` | 不能对自己执行此操作 | 直接展示 |
| `20302` | 该用户名已被占用 | 绑定到表单的 `username` 字段 |
| `20303` | 账号不存在 | 提示 + **刷新列表**（数据可能已被他人改动） |
| `20304` | 不允许创建超级管理员账号 | 正常 UI 走不到（前端不提供角色选择）；走到就是 bug |
| `20305` | 该账号已被禁用 | 直接展示（提示先启用再重置密码） |
| `20306` | 密码强度不足 | 绑定到表单的 `password` 字段 |
| `20307` | 不允许操作超级管理员账号 | 正常 UI 走不到（列表里没有超管） |
| `10001` | 请求参数不合法 | `data` 是**字段级**明细，可逐字段标红 |
| `20003` | 未登录或登录已过期 | 拦截器已统一登出，页面不用管 |

> ⚠️ `20304` / `20307` 在正常 UI 下**不可能触发**。它们出现在这里是为了
> 「万一出现了，日志里能看出来是前端漏了约束」，而不是要写提示文案。

### 2.6 几个必须照做的交互约束

| 约束 | 原因 |
|---|---|
| 创建/重置密码**都不回显密码** | 服务端的密码由超管在请求体里指定，响应里没有该字段（`b02` 5.4）。**不要设计「复制初始密码」的 UI**，那一栏永远是空的 |
| 重置密码的提示语必须说清「旧会话仍有效」 | 无状态 JWT，重置**不终止**目标已签发的 token（`b02` 5.9）。账号疑似被盗的正确操作是**禁用**，不是重置 |
| 「禁用」不是「删除」 | 禁用后作品保持上线（`b02` 5.5），文案里要说明 |
| 创建后目标首次登录会被要求改密 | 服务端把 `passwordChangedAt` 置 `null`，`b01` 的 `/me` 返回 `mustChangePassword: true`（`b02` 5.4） |
| 列表项**不含** `passwordHash` | 服务端显式挑字段。前端类型定义里也不要出现它 |

---

## 三、页面结构

两个页面**除「统计」入口外完全同构**，共用一套组件，用 `kind` 参数区分：

```
src/views/account/
├── creators/index.vue          ← 创作者管理（kind="creator"）
├── admins/index.vue            ← 管理员管理（kind="admin"）
└── components/
    ├── AccountTable.vue        ← 列表 + 筛选 + 分页 + 操作列（共用）
    ├── AccountFormDialog.vue   ← 新增/编辑弹窗（共用）
    ├── ResetPasswordDialog.vue ← 重置密码弹窗（共用）
    └── CreatorStatsDialog.vue  ← 作品统计弹窗（仅创作者）
src/api/admin-account.ts        ← 11 个接口 + 类型
src/router/async-routes.ts      ← 菜单挂载（见第五节）
```

**为什么共用而不是写两遍**：两边唯一的差异是
①创建时调哪个 endpoint ②创作者多一个「统计」按钮。
复制两份的话，将来改一处必然漏另一处 —— 而这两个页面管的是**凭据**，
漏改的后果不是"样式不一致"。

### 列表页（`AccountTable.vue`）

- 顶部筛选：`keyword` 输入框 + `status` 下拉 + 「查询 /重置」按钮（对齐 `system/user` 的既有版式）
- 右上：`新增创作者` / `新增管理员`
- 表格列：`id` / `username` / `nickname` / `remark` / `status`（标签） / `createdAt` / `lastLoginAt` / 操作
- 操作列：`编辑` `禁用|启用` `重置密码`（创作者另加 `统计`）
- 分页

### 新增/编辑弹窗（`AccountFormDialog.vue`）

| 字段 | 新增 | 编辑 |
|---|---|---|
| `username` | 必填，3–32 位字母数字下划线 | **不可改**（服务端无此接口） |
| `password` | 必填，前端只校验非空 | **不出现**（改密码走「重置密码」） |
| `nickname` | 必填，1–64 | 可改 |
| `remark` | 可选，≤255 | 可改 |

- **没有「角色」选择器** —— 角色由点的是哪个页面的「新增」决定。
- 前端**不做密码强度校验**（只校验非空）。强度归服务端判 `20306`，
  前端自己写一套规则会和服务端的 `password-policy.ts` 漂移 ——
  登录页就踩过这个坑（前端 8–18 位、服务端 ≥8 位，导致合法密码提交不上去）。

### 重置密码弹窗

- 只输入新密码（同样**不做强度校验**）
- ⚠️ 输入框**打开即预填一个合规密码**（`src/utils/password.ts` 的
  `generatePassword()`：12 位、含字母与数字、剔除 `0/O/1/l/I` 这些口头转告必错的字符），
  超管可直接用、也可改成自己的。留空会诱导他现场现编出 `12345678`，
  点了提交才被 `20306` 拒 —— 而密码是要**念给用户听**的，默认值必须一次可用
- 提交前弹二次确认，文案包含：**「该账号已登录的会话不会失效」**
- 目标为 `DISABLED` 时按钮**置灰**并提示「请先启用该账号」（服务端会返回 `20305`，
  前端提前拦一道，省一次往返）

### 统计弹窗（仅创作者）

只读展示 `b02` §二 的七个字段，**不做图表**：

| 字段 | 展示 |
|---|---|
| `dramaCount` / `onlineCount` / `pendingCount` / `rejectedCount` | 四个数字卡片 |
| `totalEpisodes` | 集数 |
| `totalPlayCount` | 播放量 |
| `totalVideoSize` | 字节数 → **格式化成 MB/GB** |

> ⚠️ **不要把前四个数字画成饼图或堆叠柱状图。**
> 服务端文档明确说明它们**不是同一维度**（`onlineCount` 看 `shelfStatus`，
> 另两个看 `auditStatus`），三者之和不等于 `dramaCount`（一部已过审但下架的剧
> 不属于任何桶）。画成饼图会显示一个"加起来不到 100%"的错图。

---

## 四、API 层（`src/api/admin-account.ts`）

一个文件放全部 11 个函数 + 类型。路径**带 `/api` 前缀**
（代理只转发 `/api`，mock 只拦裸路径 —— 见 `docs/server-integration.md` 第五节）。

```ts
export interface AccountVo {
  id: number;
  username: string;
  nickname: string;
  role: "CREATOR" | "ADMIN" | "SUPER_ADMIN";
  status: "ACTIVE" | "DISABLED";
  remark: string | null;
  createdBy: number | null;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface AccountListResult {
  success: boolean;
  code?: number;
  message?: string;
  data?: { list: AccountVo[]; total: number; page: number; pageSize: number };
}
```

⚠️ **`data.page` 不是 `data.currentPage`** —— 见 2.2。

本模块**没有对应 mock**（b02 是纯新增页面），所以不涉及删 mock 文件；
但要注意 `mock/system.ts` 里那些 `/user`、`/role` 的 mock 仍在服务，
它们的路径是裸的，不会与本模块的 `/api/admin/account/*` 冲突。

---

## 五、菜单与路由

### 5.1 排序机制与「放最前面」的落地方式

**排序在 `src/router/utils.ts:44-52` 的 `ascending()`**：

```ts
function ascending(arr: any[]) {
  arr.forEach((v, index) => {
    // 当rank不存在时，根据顺序自动创建，首页路由永远在第一位
    if (handRank(v)) v.meta.rank = index + 2;
  });
  return arr.sort((a, b) => a?.meta.rank - b?.meta.rank);
}
```

三条规则：

| 规则 | 含义 |
|---|---|
| `home` 的 rank **恒为 0** | `handRank` 里 `rank === 0 && name !== "Home"` 会被重新编号 —— 所以 **0 被首页独占**，业务模块不能用 |
| 顶级路由**没写 rank** 时 | 自动取 `index + 2`（按数组顺序） |
| 其余 | 按 `rank` 升序；**相等时不保证稳定**（不应依赖数组顺序去打破平局） |

当前 rank 占用：`home`(0)、模板演示模块 **1–12 与 17–27**、
我们的业务模块 `frame`(11) `permission`(13) `system`(14) `monitor`(15) `tabs`(16)。

**「放最前面」= 让 account 拿到 1**，即 `home` 之后的第一个。

### 5.2 落地方式：把演示模块的 rank 挪到 100+

**演示菜单保留不动，只改它们的 rank 数值** —— 这样既满足「放最前面」，
又不删除任何页面。改动**只在 `src/router/enums.ts` 一个文件里**：

```ts
// 业务模块 1–99（保持现值，async-routes 里的引用不用动）
const account = 1,        // ← 新增。home(0) 之后第一个
  frame = 11,
  permission = 13,
  system = 14,
  monitor = 15,
  tabs = 16,

  // 模板演示模块统一挪到 100+，排在全部业务模块之后
  chatai = 100, vueflow = 101, ganttastic = 102, components = 103,
  able = 104, table = 105, form = 106, list = 107, result = 108,
  error = 109, nested = 110, about = 111, codemirror = 112,
  markdown = 113, editor = 114, flowchart = 115, formdesign = 116,
  board = 117, ppt = 118, mind = 119, guide = 120, menuoverflow = 121;
```

**为什么只改数值就够**：`src/router/modules/*.ts` 里写的是
`rank: chatai` 这样的**标识符引用**，不是字面量。
改 `enums.ts` 的值，那些文件一行都不用动。

> 这样最终菜单顺序是：
> `首页(0)` → **`账号管理(1)`** → 内容管理(2) / 审核中心(3) / 运营配置(4)
>
> ⚠️ **2026-10-02 更新**：全部演示模块已归档、不注册（源码在 `src/router/demo/`），
> 「排在最后但仍可访问」的状态已结束，菜单只剩业务模块。

### 5.3 角色可见性（⚠️ 演示菜单对所有人开放，account 仅超管）

`filterNoPermissionTree`（`src/router/utils.ts`）的规则是
**「`meta.roles` 不存在 → 不过滤，人人可见」**：

| 菜单 | `meta.roles` | 谁看得见 |
|---|---|---|
| 22 个模板演示模块 | 无 | **所有已登录账号** |
| `permission` / `iframe` / `tabs` | `ALL_ROLES` | 全部三种角色 |
| `system` / `monitor` | `["SUPER_ADMIN"]` | 仅超管 |
| **`account`（本次新增）** | `["SUPER_ADMIN"]` | **仅超管** |

（上表是本节写作时的状态。⚠️ **2026-10-02 更新**：演示模块已全部归档、
不注册，当前菜单只剩业务模块 —— 见 `src/router/demo/README.md`。）

> ⚠️ **这只是菜单可见性，不是安全边界。** 真正的拦截在服务端的
> `@RequireRole(SUPER_ADMIN)`；前端藏菜单只是避免「点了才 403」的糟糕体验。
> 直接输 URL 仍会被服务端拒（`20102`），页面要给出可读提示而不是白屏。
>
> 当前 `ADMIN` 与 `CREATOR` 看到的菜单**完全相同** —— 因为还没有任何
> 面向这两类角色的业务页面。account 管理是第一个角色专属的业务模块，
> 后续 `b03-content`（创作者可见）、`b04-audit`（管理员可见）落地后，
> 二者的菜单才会真正分化。

### 5.4 菜单定义（加进 `src/router/async-routes.ts`）

```ts
const accountRouter = {
  path: "/account",
  meta: { icon: "ri:user-settings-line", title: "menus.pureAccount", rank: account /* = 1 */ },
  children: [
    { path: "/account/creators", component: "account/creators/index",
      name: "AccountCreators", meta: { title: "menus.pureCreators", roles: ["SUPER_ADMIN"] } },
    { path: "/account/admins", component: "account/admins/index",
      name: "AccountAdmins", meta: { title: "menus.pureAdmins", roles: ["SUPER_ADMIN"] } }
  ]
};
```

- `rank` 需要在 `src/router/enums.ts` 新增一个常量（值取决于第五节的决策）
- `roles: ["SUPER_ADMIN"]` —— 与服务端的 `@RequireRole(SUPER_ADMIN)` 对齐。
  这是**菜单可见性**，不是安全边界（服务端才是）；两者对齐是为了避免
  「菜单看得见、点进去 403」。
- 文案需要补 i18n：`locales/zh-CN.yaml` 与 `en.yaml` 各加 3 个 key
  （`menus.pureAccount` / `pureCreators` / `pureAdmins`）。
  **漏了会显示成原始 key**，且不报错。

### 5.5 权限串

本模块对应 `account:manage`（服务端 `PERM.ACCOUNT_MANAGE`，仅超管经通配符展开）。
`/auth/me` 已经把它下发了（超管的通配符服务端已展开）。

⚠️ **按钮级控制用 `v-perms`，不是 `v-auths`** ——
两者检查的东西不同：

| 指令 | 依据 | 用于 |
|---|---|---|
| `v-perms="'account:manage'"` | **store 里的 `permissions`**（`hasPerms`） | ✅ 本模块 |
| `v-auths="[...]"` | **路由 `meta.auths`**（`hasAuth`） | 模板演示页的按钮级权限 |

用错了不会报错，只会**静默地不生效**（或多删一个按钮）。

---

## 六、实现顺序

1. `src/api/admin-account.ts` + 类型
2. `AccountTable.vue`（先跑通「列表 + 分页」，验掉 2.2 的字段名坑）
3. `AccountFormDialog.vue`（新增/编辑）
4. `ResetPasswordDialog.vue`
5. `CreatorStatsDialog.vue`
6. 两个 `index.vue`（薄壳，传 `kind`）
7. 菜单 + i18n + rank 决策落地
8. 自测（见第七节）

---

## 七、验收标准

- [ ] 超管登录后，左侧菜单**顶部**出现「账号管理」，含两个子页面
- [ ] 非超管（ADMIN/CREATOR）登录后**看不到**这个菜单；直接输 URL 访问会被服务端拒（`20102`），页面给出可读提示
- [ ] 创作者列表能按 `keyword`（用户名或昵称）与 `status` 筛选
- [ ] **翻到第 2 页时，表格内容确实变了**（这条专门验 2.2 的 `page`/`currentPage` 坑）
- [ ] 新增创作者成功后，列表出现该账号，且**界面上没有任何地方显示密码**
- [ ] 新增时用已存在的用户名 → 提示「该用户名已被占用」（`20302`），且标在用户名字段上
- [ ] 新增时用弱密码（如 `12345678`）→ 提示「密码强度不足」（`20306`）
- [ ] 界面上**找不到**任何修改角色的入口
- [ ] 禁用创作者 → 列表状态变为「已禁用」；再点变回「启用」（幂等，不报错）
- [ ] 对已禁用账号，「重置密码」按钮置灰并提示先启用
- [ ] 重置密码的确认弹窗里**明确写了「该账号已登录的会话不会失效」**
- [ ] 创作者统计弹窗显示 7 个字段；新建的创作者全是 0；`totalVideoSize` 格式化后带单位
- [ ] 所有请求失败（断网 / 后端未启动）都有可见提示，**没有静默失败**
- [ ] `npx vue-tsc --noEmit` 与 `npx vite build` 全过

---

## 八、已确认的决策（2026-09-29）

1. **演示菜单保留不动**，只把它们的 rank 挪到 100+，
   account 取 rank 1 排在 `home` 之后（见 5.1 / 5.2）。
2. **账号管理仅超管可见**（`roles: ["SUPER_ADMIN"]`）；
   演示菜单维持「无 `roles` → 对所有已登录账号可见」。
   创作者与管理员的菜单分化要等 `b03-content` / `b04-audit` 落地（见 5.3）。
3. **统计按「七个数字」做，不做图表** —— 服务端 `b02` 只提供累计值，
   趋势图需要新增按时间的聚合接口。
