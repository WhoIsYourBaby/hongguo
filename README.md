# 红果 Monorepo

一个仓库包含三个项目（由三个独立仓库通过 `git subtree` 合并而来，历史完整保留）：

| 目录 | 项目 | 技术栈 | 包管理 | 本地端口 |
| --- | --- | --- | --- | --- |
| `hg_admin/` | 后台运营端 | Vue 3 + Vite 7 + TypeScript + Element Plus（vue-pure-admin 派生） | **pnpm** | 8848 |
| `hg_server/` | 服务端 | NestJS 12 + Prisma 7 + MySQL | **npm**（依赖安装） | 3200 |
| `hg_app/` | C 端 App（黄瓜短剧） | Flutter（GetX + Dio/Retrofit，仅 iOS/Android） | pub | — |

## 截图

> 截图均使用演示数据，非线上真实内容。

### C 端 App（`hg_app`）

| 剧场 | 播放页 | 榜单 | 我的 |
| :---: | :---: | :---: | :---: |
| <a href="screenshots/app-theater.jpg"><img src="screenshots/app-theater.jpg" width="200" alt="剧场" /></a> | <a href="screenshots/app-player.jpg"><img src="screenshots/app-player.jpg" width="200" alt="播放页" /></a> | <a href="screenshots/app-rankings.jpg"><img src="screenshots/app-rankings.jpg" width="200" alt="榜单" /></a> | <a href="screenshots/app-profile.jpg"><img src="screenshots/app-profile.jpg" width="200" alt="我的" /></a> |

### 后台运营端（`hg_admin`）

| 剧库 | 剧集管理 |
| :---: | :---: |
| <a href="screenshots/admin-dramas.png"><img src="screenshots/admin-dramas.png" width="420" alt="剧库" /></a> | <a href="screenshots/admin-episodes.png"><img src="screenshots/admin-episodes.png" width="420" alt="剧集管理" /></a> |
| <a href="screenshots/admin-categories.png"><img src="screenshots/admin-categories.png" width="420" alt="分类管理" /></a> | <a href="screenshots/admin-audit-logs.png"><img src="screenshots/admin-audit-logs.png" width="420" alt="审核记录" /></a> |

## 环境要求

- Node.js `^20.19.0 || >=22.13.0`（本地推荐 v24.21.0，见 `.nvmrc`）
- pnpm `>=9`（根目录 `packageManager` 固定 10.34.5）
- Flutter 3.38.10 / Dart 3.10.9
- 三端的详细环境变量与依赖说明见各自目录下的 `CLAUDE.md` / `README.md`

## 首次安装

```bash
pnpm install            # 根目录：只安装 git hooks / commitlint / lint-staged
pnpm install:admin      # hg_admin：pnpm install --frozen-lockfile
pnpm install:server     # hg_server：npm ci（会跑 prisma generate）
pnpm install:app        # hg_app：flutter pub get
```

> 包管理器不可混用：`hg_admin` 只允许 pnpm（`preinstall: only-allow pnpm`）；`hg_server` 的部署链路依赖 `package-lock.json`，只能用 npm 安装；根目录的 pnpm 只服务 git hooks，不参与任何项目的依赖。

## 常用命令（根目录）

```bash
pnpm dev:admin          # admin dev server（8848）
pnpm dev:server         # server watch 模式（3200）
pnpm run:app            # flutter run（当前选中设备）

pnpm build:admin        # 产物 hg_admin/hg_admin_dist
pnpm build:server       # 产物 hg_server/hg_server_dist
pnpm pack:server        # 生成可上传的完整部署包（含生产 node_modules + .env）

pnpm typecheck:admin
pnpm typecheck:server
pnpm test:admin
pnpm test:server
pnpm test:app

pnpm install:admin / install:server / install:app
```

等价的原生命令仍可直接在各自目录执行（`hg_admin` 内 `pnpm dev`、`hg_server` 内 `pnpm start:dev`、`hg_app` 内 `flutter run` 等），详见项目内 `CLAUDE.md`。

## 目录结构

```
.
├── .github/workflows/admin-lint.yml   # admin CI（带 paths 过滤）
├── .husky/                            # 根级 git hooks
├── hg_admin/                          # 后台运营端
├── hg_server/                         # 服务端
├── hg_app/                            # Flutter App
├── screenshots/                       # README 展示截图
├── package.json                       # 根编排脚本 + git 工具依赖
├── lint-staged.config.mjs             # 只作用于 hg_admin/**
├── commitlint.config.js
└── README.md / CLAUDE.md
```

## 部署

- **hg_admin**：构建产物是 `hg_admin/hg_admin_dist/`。Dockerfile 的 build context 必须是 `hg_admin`：
  ```bash
  docker build -f hg_admin/Dockerfile hg_admin
  ```
  生产 `VITE_PUBLIC_PATH=/admin/`（子路径部署）。
- **hg_server**：`pnpm pack:server`（等价 `cd hg_server && pnpm pack:deploy`）生成 `hg_server_dist/`，内含编译产物、部署清单、生产 `node_modules` 与 `.env`；上传服务器后 `cd hg_server_dist && node main.js`（服务器工作目录必须是 `hg_server_dist/`）。包内有真实密钥，不要提交/分享。
- **hg_app**：
  ```bash
  cd hg_app
  flutter build apk --release --dart-define=API_BASE_URL=https://www.avbaby.ai
  ```

## Git 约定

- 三个项目由 `git subtree` 导入（`hg_admin` / `hg_server` / `hg_app` 各自历史可 `git log --follow` 追溯）。
- pre-commit 只对 `hg_admin/**` 跑 lint-staged；commit-msg 使用 conventional commits（header ≤108）。
- CI：`.github/workflows/admin-lint.yml` 只在 `hg_admin/**` 变更时运行；`hg_server` / `hg_app` 暂无 CI。
