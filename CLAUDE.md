# CLAUDE.md（Monorepo 根）

本仓库是「红果」项目的 monorepo：三个项目**平铺**在仓库根，统一版本管理，但**不共享包管理器与依赖**。

## 项目地图

| 目录 | 定位 | 权威说明 |
| --- | --- | --- |
| `hg_admin/` | 后台运营端（Vue 3 + Vite 7 + TS，vue-pure-admin 派生） | `hg_admin/CLAUDE.md` + `hg_admin/docs/` |
| `hg_server/` | 服务端（NestJS 12 + Prisma 7 + MySQL） | `hg_server/CLAUDE.md` + `hg_server/docs/` |
| `hg_app/` | C 端 App（Flutter，仅 iOS/Android） | `hg_app/CLAUDE.md` + `hg_app/docs/specs/` |

**改动某个项目前，先读该项目的 `CLAUDE.md`** —— 根文件只描述仓库级约定，业务规则以各项目文档为准。

## 包管理器铁律

- `hg_admin`：**只允许 pnpm**（`preinstall: npx only-allow pnpm`）。Node 需 `^20.19.0 || >=22.13.0`。
- `hg_server`：**只能用 npm 安装依赖**（部署脚本依赖 `package-lock.json`）；脚本可以用 pnpm 跑（项目惯例），但**不要在该目录执行 `pnpm install`**。
- `hg_app`：Flutter/Dart 工具链（`flutter pub get` / `flutter test` / `flutter build`）。
- 根目录的 `pnpm install` 只安装 husky/commitlint/lint-staged，不参与上述任何项目的依赖解析；**不要**添加 `pnpm-workspace.yaml` 或 workspaces 字段。

## 命令约定

- 各项目命令默认在其目录下执行；`hg_admin` 的 `vite.config.ts` / `build/utils.ts` 使用 `root: process.cwd()`，**必须在 `hg_admin/` 内运行**（根脚本 `pnpm dev:admin` 等已封装）。
- 根目录提供 `dev:* / build:* / test:* / typecheck:* / install:*` 快捷脚本，见 `package.json` 与 `README.md`。

## 跨项目耦合（改动时必须一起考虑）

- `hg_admin/tests/unit/password.test.ts` 直接读取 `../hg_server/src/common/constants/password-policy.ts`；路径失效时该测试是 `skipIf` **静默跳过**，不要把跳过当通过。
- `hg_admin/tests/e2e/lib.mjs` 以 `../hg_server` 为 `SERVER_ROOT`，读取 `hg_server/.env`（可用 `HG_SERVER_ENV_FILE` 指向 `.env.test`），并直接 import `hg_server/node_modules` 中的 `mariadb` / `cos-nodejs-sdk-v5` / `bcryptjs`。e2e 账号由脚本**运行期自建、口令每轮随机**，不再依赖仓库里的静态凭据；跑之前必须设置 `HG_ALLOW_TEST_DATA=1`（`run.sh` 已自动导出）。**不要移动项目目录、不要把 hg_server 迁入任何 workspace 布局**，否则 e2e 会失效。
- 契约是人工镜像：`hg_server/docs/*` ↔ `hg_admin/src/api/*` / `hg_app/lib/core/network/*`（含 `error_code` / 枚举）。改接口的顺序应是 **server 文档与实现 → admin → app**，并同步三端测试。
- 项目内文档存在互相引用：`hg_server/docs/*` 里的 `../../hg_app`、`../../hg_admin`，`hg_app/docs/*` 里的 `../hg_server` —— 平铺布局是这些链接成立的前提。

## Git hooks 与 CI

- git hooks 统一在仓库根 `.husky/`（husky v9）：
  - `pre-commit`：`pnpm exec lint-staged`，只处理 `hg_admin/**`（命令委托给 `hg_admin` 自己的 prettier/eslint/stylelint）。
  - `commit-msg`：`pnpm exec commitlint`（conventional commits，type 枚举与 header ≤108 见根 `commitlint.config.js`）。
- `hg_admin` 目录内的 `.husky` / `.lintstagedrc` 已停用，**不要在那里重新执行 `husky`**（子目录执行会把 `core.hooksPath` 指错）。
- CI：根 `.github/workflows/admin-lint.yml`，仅 `hg_admin/**` 变更时触发，`working-directory: hg_admin`。

## CodeGraph

三个项目各自维护 `.codegraph/` 索引（平铺后路径未变，索引继续有效）。查询某个项目时把该项目目录作为 `projectPath`；如需整仓索引，可在仓库根单独 `codegraph init`（由用户决定，不要自行创建）。

## 部署速查

- admin：`docker build -f hg_admin/Dockerfile hg_admin`（context 必须是 `hg_admin`）。
- server：`cd hg_server && pnpm pack:deploy` → 上传 `hg_server_dist/` → `cd hg_server_dist && node main.js`。
- app：`cd hg_app && flutter build apk --release --dart-define=API_BASE_URL=...`。
