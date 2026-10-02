# demo —— 未注册的模板演示模块（存档）

这里是从 `src/router/modules/` 与 `async-routes.ts` 摘出来的 vue-pure-admin 演示模块。
**它们不参与路由注册、不出现在菜单里** —— 保留源码只为作编码参考：例如将来做
b08「系统配置 / 操作日志 / 看板」时，`modules/system`、`modules/monitor` 的 CRUD
与日志页写法可以直接借鉴。

## 为什么放在这

`src/router/index.ts` 用 `import.meta.glob("./modules/**/*.ts")` 自动注册路由 ——
**在 `src/router/modules/` 下的文件会被注册，不在的就不会**。这是结构性边界，
不需要维护排除名单（与 hg_server「路径隔离靠结构保证」是同一个思路）。

`async-routes.ts` 里的五个条目（system / monitor / permission / frame / tabs）同理，
只是它们手写在 `localAsyncRoutes` 数组里 —— 已从数组摘除，定义搬到本目录。

## 目录

| 路径              | 原位置                       | 内容                                  |
| ----------------- | ---------------------------- | ------------------------------------- |
| `modules/`        | `src/router/modules/*.ts`    | 21 个静态路由模块（含 iframe 外链页） |
| `async-routes.ts` | `src/router/async-routes.ts` | 5 个动态路由条目 + `ALL_ROLES`        |

页面本身仍在 `src/views/<同名目录>/`，未做任何删改，仍受 typecheck / lint 覆盖。

## 转正（让某个模块重新出现在菜单里）

- `modules/` 里的：`git mv` 回 `src/router/modules/`（glob 会自动收集），
  并同步 `tests/unit/routes.test.ts` 的目录断言（它按白名单校验该目录）。
- `async-routes.ts` 里的：把对应常量移回 `src/router/async-routes.ts`、
  加进 `localAsyncRoutes` 数组，并恢复该文件顶部 `@/router/enums` 里
  对应的 rank import。

⚠️ 搬回 `modules/` 的模块**没有 `meta.roles`**（模板原样），会对三种角色都可见 ——
转正前先按红果的角色模型补 `roles`（口径见 `async-routes.ts` 头部注释与 CLAUDE.md）。
