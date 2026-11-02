<p align="center">
  <a href="http://nestjs.com/" target="blank"><img src="https://nestjs.com/img/logo-small.svg" width="120" alt="Nest Logo" /></a>
</p>

[circleci-image]: https://img.shields.io/circleci/build/github/nestjs/nest/master?token=abc123def456
[circleci-url]: https://circleci.com/gh/nestjs/nest

  <p align="center">A progressive <a href="http://nodejs.org" target="_blank">Node.js</a> framework for building efficient and scalable server-side applications.</p>
    <p align="center">
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/v/@nestjs/core.svg" alt="NPM Version" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/l/@nestjs/core.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/dm/@nestjs/common.svg" alt="NPM Downloads" /></a>
<a href="https://circleci.com/gh/nestjs/nest" target="_blank"><img src="https://img.shields.io/circleci/build/github/nestjs/nest/master" alt="CircleCI" /></a>
<a href="https://discord.gg/G7Qnnhy" target="_blank"><img src="https://img.shields.io/badge/discord-online-brightgreen.svg" alt="Discord"/></a>
<a href="https://opencollective.com/nest#backer" target="_blank"><img src="https://opencollective.com/nest/backers/badge.svg" alt="Backers on Open Collective" /></a>
<a href="https://opencollective.com/nest#sponsor" target="_blank"><img src="https://opencollective.com/nest/sponsors/badge.svg" alt="Sponsors on Open Collective" /></a>
  <a href="https://paypal.me/kamilmysliwiec" target="_blank"><img src="https://img.shields.io/badge/Donate-PayPal-ff3f59.svg" alt="Donate us"/></a>
    <a href="https://opencollective.com/nest#sponsor"  target="_blank"><img src="https://img.shields.io/badge/Support%20us-Open%20Collective-41B883.svg" alt="Support us"></a>
  <a href="https://twitter.com/nestframework" target="_blank"><img src="https://img.shields.io/twitter/follow/nestframework.svg?style=social&label=Follow" alt="Follow us on Twitter"></a>
</p>
  <!--[![Backers on Open Collective](https://opencollective.com/nest/backers/badge.svg)](https://opencollective.com/nest#backer)
  [![Sponsors on Open Collective](https://opencollective.com/nest/sponsors/badge.svg)](https://opencollective.com/nest#sponsor)-->

## Description

[Nest](https://github.com/nestjs/nest) framework TypeScript starter repository.

## Project setup

```bash
$ npm install
```

## Compile and run the project

```bash
# development
$ npm run start

# watch mode
$ npm run start:dev

# production mode
$ npm run start:prod
```

## Run tests

```bash
# unit tests
$ npm run test

# e2e tests
$ npm run test:e2e

# test coverage
$ npm run test:cov
```

## 部署

部署产物是 `hg_server_dist/`。`nest build` 把 TypeScript 编译成 ESM（`type: "module"`）输出到该目录；`postbuild`（[`scripts/prepare-deploy-manifest.mjs`](scripts/prepare-deploy-manifest.mjs)）再生成裁剪版 `package.json`（`start` 为 `node main.js`，不含 devDependencies）并复制 `package-lock.json`。

**只执行 `pnpm build` 不能直接上传运行**：`hg_server_dist/` 里没有 `node_modules` 和 `.env`，上传到服务器后直接 `node main.js` 会报 `ERR_MODULE_NOT_FOUND`。注意本机在仓库内试跑会向上命中仓库根的 `node_modules`，不能用来判断包是否完整。按下面两种方式之一准备。

### 方式一：打成「上传即用」包（推荐）

```bash
pnpm pack:deploy
```

内部依次执行：`pnpm build` → 在 `hg_server_dist/` 内 `npm ci --omit=dev --ignore-scripts` 安装生产依赖 → 冒烟检查（导入整张模块图并执行 `assertProductionConfig()`）→ 复制 `.env` 并 `chmod 600`。

`.env` 选择顺序：`DEPLOY_ENV_FILE` > `.env.production` > `.env`。`development` / `test` 配置只会告警（`pack:deploy` 带 `--allow-development-env`），不会启用生产断言——上传前务必确认 `hg_server_dist/.env` 的 `NODE_ENV`（见下方「服务器要求」）。

服务器上不需要再装依赖。上传整个 `hg_server_dist/` 后：

```bash
cd /path/to/hg_server_dist
node main.js        # 或 npm start
```

### 方式二：服务器自行安装生产依赖

```bash
pnpm build
# 上传 hg_server_dist/ 后，在服务器上：
cd /path/to/hg_server_dist
npm ci --omit=dev --ignore-scripts
# 准备 .env
node main.js
```

需要服务器能访问 npm registry；否则用方式一。`hg_server_dist/package.json` 与 `package-lock.json` 已配套，`npm ci` 可直接使用。

### 服务器要求与注意事项

- **Node 版本**：`@prisma/client` 7 要求 `^20.19 || ^22.12 || >=24`，Nest 12 要求 `>=20`；建议 Node 22.12+ 或 24。
- **工作目录必须是 `hg_server_dist/`**：`src/main.ts` 首行 `import 'dotenv/config'`，dotenv 从 `process.cwd()` 读取 `.env`。使用 pm2 / systemd 时要显式设置工作目录，例如 `pm2 start main.js --name hg_server --cwd /path/to/hg_server_dist`；否则 `NODE_ENV` 缺失会导致启动失败。
- **`NODE_ENV` 必须是 `production`**：打包前直接检查 `hg_server_dist/.env`，确认 `NODE_ENV=production`；非 production 不会启用生产断言。
- **启动环境不要预置同名变量**：运行时 `import 'dotenv/config'` 默认不覆盖已存在的环境变量，pm2 / systemd / shell 里预置的 `NODE_ENV`、`DATABASE_URL` 会盖过 `.env`。用干净环境启动，并确认实际生效的 `NODE_ENV`。
- **端口**：`PORT`，默认 3200。
- **反向代理**：`trust proxy` 必须与实际拓扑一致。生产默认按 1 跳处理：直连时设 `TRUST_PROXY_HOPS=0`，N 层 L7 代理设 N，或优先用 `TRUST_PROXY`（IP/CIDR 白名单）。置信跳数偏少会让所有用户共享同一个 IP（限流误伤全站）；置信过多或在直连时保留默认 1 跳，则客户端可以伪造 `X-Forwarded-For` 绕过限流与审计。
- **`PUBLIC_BASE_URL`**：`.env.example` 模板值是 `http://localhost:3200`，部署时必须改成服务器公网地址；生产环境缺这一项会直接拒绝启动，播放列表/密钥地址也拼不出来。
- **数据库迁移不在部署包内**：`hg_server_dist/` 没有 `prisma/schema.prisma`、`prisma/migrations/`，也没有 prisma CLI（`@prisma/client` 的 optional peer，不会安装）。迁移要在有仓库和 devDependencies 的机器上执行，并显式指定部署包实际使用的那份配置：
  ```bash
  # 在仓库根目录；DOTENV_CONFIG_PATH 决定 prisma7.config.ts 读取哪份 env
  DOTENV_CONFIG_PATH=.env.production npx prisma migrate deploy
  ```
  `prisma7.config.ts` 默认只加载 `process.cwd()/.env`，既不读 `DEPLOY_ENV_FILE`，也不会自动选 `.env.production`；不指定 `DOTENV_CONFIG_PATH` 就会迁移到 `.env` 指向的库（用 `DEPLOY_ENV_FILE` 指定了别的文件时，这里也要换成同一个文件）。schema 有变更时，迁移后还必须先 `pnpm db:generate` 再 `pnpm build` / `pnpm pack:deploy`，否则 dist 里是旧 client。应用启动时只 `$connect()`，不会建表；部分模块启动期会读表，但异常被捕获，缺表可能延迟到请求期才暴露。
- **服务器无需 `prisma generate`**：Prisma Client 已随 `nest build` 编译进 `hg_server_dist/generated/prisma/`；Prisma 7 使用 `@prisma/client` 自带的 wasm 运行时，无需引擎二进制。
- 环境变量契约见 [`docs/s00-common.md`](docs/s00-common.md) 第十一节。
- ⚠️ `nest-cli.json` 开启了 `deleteOutDir`：任何 `pnpm build` / `pnpm start` / `pnpm start:dev` 都会清空 `hg_server_dist/`（包括 `node_modules/` 和 `.env`）。打包上传前最后一条命令必须是 `pnpm pack:deploy`（或 `pnpm build`），不要上传失败后残留的目录。
- ⚠️ `hg_server_dist/` 内含真实密钥，已在 `.gitignore` 中；不要分享、提交或上传到公开位置。服务器运行用户必须能读 `.env`（`chmod 600` 后 `chown` 给运行用户）。

> `pnpm run deploy` 才是 `package.json` 里的 Nest Mau 云部署命令；直接输入 `pnpm deploy` 是 pnpm 10 内置的 workspace deploy（会遮蔽同名脚本），与上述流程无关。

## Observability

In production applications, observability is essential for understanding how your system behaves, detecting issues early, and maintaining reliable performance.

[NestJS Observe](https://observe.nestjs.com) automatically instruments your NestJS application, giving you deep visibility into your system with minimal setup:

- **Distributed tracing:** Follow requests across services and understand how they flow through your system.
- **Waterfall analysis:** Visualize request execution and identify slow operations, bottlenecks, and unexpected delays.
- **Performance analysis:** Analyze application performance in real time and quickly pinpoint areas that need optimization.
- **Metrics:** Track key application and infrastructure metrics to understand system health and performance trends.
- **Logging:** Centralize and correlate logs with traces and other telemetry to make debugging easier.
- **Error tracking:** Detect errors quickly and investigate their root causes with the surrounding context.
- **SLA monitoring:** Track service-level objectives and identify when your application is approaching or exceeding defined thresholds.
- **Alarms and alerts:** Set up alerts for critical errors, performance degradation, SLA violations, and other anomalies so your team can react quickly.

## Resources

Check out a few resources that may come in handy when working with NestJS:

- Visit the [NestJS Documentation](https://docs.nestjs.com) to learn more about the framework.
- For questions and support, please visit our [Discord channel](https://discord.gg/G7Qnnhy).
- To dive deeper and get more hands-on experience, check out our official video [courses](https://courses.nestjs.com/).
- Deploy your application to AWS with the help of [NestJS Mau](https://mau.nestjs.com) in just a few clicks.
- Auto-instrument your application with [NestJS Observer](https://observer.nestjs.com). Distributed tracing, metrics, and logging made easy. Error tracking and performance monitoring for your NestJS applications.
- Visualize your application graph and interact with the NestJS application in real-time using [NestJS Devtools](https://devtools.nestjs.com).
- Need help with your project (part-time to full-time)? Check out our official [enterprise support](https://enterprise.nestjs.com).
- To stay in the loop and get updates, follow us on [X](https://x.com/nestframework) and [LinkedIn](https://linkedin.com/company/nestjs).
- Looking for a job, or have a job to offer? Check out our official [Jobs board](https://jobs.nestjs.com).

## Support

Nest is an MIT-licensed open source project. It can grow thanks to the sponsors and support by the amazing backers. If you'd like to join them, please [read more here](https://docs.nestjs.com/support).

## Stay in touch

- Author - [Kamil Myśliwiec](https://twitter.com/kammysliwiec)
- Website - [https://nestjs.com](https://nestjs.com/)
- Twitter - [@nestframework](https://twitter.com/nestframework)

## License

Nest is [MIT licensed](https://github.com/nestjs/nest/blob/master/LICENSE).
