#!/usr/bin/env node
/**
 * 生成「上传即用」的完整部署包：在 `pnpm build` 的产物基础上，再往
 * `hg_server_dist/` 里放入：
 *   1. `node_modules/` —— 生产依赖，服务器上不需要再跑 `npm ci`；
 *   2. `.env` —— 部署配置，服务器上不需要再手动建。
 *
 * `.env` 选择顺序：
 *   1. 环境变量 `DEPLOY_ENV_FILE`（显式指定，找不到直接失败）
 *   2. `.env.production`
 *   3. `.env`
 *
 * ⚠️ development / test 配置：`pnpm pack:deploy` 默认带 `--allow-development-env`，
 *    只打印警告；直接运行本脚本时会拒绝。这两个环境不启用生产断言
 *    （development 还允许开发兜底密钥），打到服务器上等于关掉安全兜底。
 *
 * ⚠️ 打出来的包里有**真实密钥**，不要分享、提交或放到公开位置。`hg_server_dist/`
 *    已在 .gitignore 里，但压缩包不要随手发人。
 *
 * 用法（会自动先跑 build）：
 *   pnpm pack:deploy                       # 默认放行 development/test（只警告）
 *   DEPLOY_ENV_FILE=.env.server pnpm pack:deploy
 *   直接运行本脚本且希望严格拒绝 development/test：
 *     node scripts/prepare-deploy-bundle.mjs
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'dotenv';

const APP_ENVS = ['development', 'test', 'staging', 'production'];

const rootDir = fileURLToPath(new URL('../', import.meta.url));
const distDir = join(rootDir, 'hg_server_dist');
const distMainPath = join(distDir, 'main.js');
const distManifestPath = join(distDir, 'package.json');
const distLockPath = join(distDir, 'package-lock.json');

function fail(message) {
  console.error(message);
  process.exit(1);
}

/** 路径在仓库内就打印相对路径，否则打印绝对路径 */
function displayPath(path) {
  const rel = relative(rootDir, path);
  return rel.startsWith('..') ? path : rel;
}

/** 用应用代码自己的方式做冒烟：模块图导入 + 生产配置断言 */
function smokeTest(childEnv) {
  const code = [
    "await import('dotenv');",
    "await import('./app.module.js');",
    "const { assertProductionConfig } = await import('./bootstrap.js');",
    'assertProductionConfig();',
    "console.log('DEPLOY_BUNDLE_OK');",
  ].join('\n');

  const result = spawnSync(
    process.execPath,
    ['--input-type=module', '--eval', code],
    { cwd: distDir, env: childEnv, stdio: 'inherit' },
  );

  if (result.error) {
    fail(`无法执行 Node 冒烟检查：${result.error.message}`);
  }
  if (result.status !== 0) {
    fail('部署包冒烟失败：模块导入或生产配置校验未通过（见上方输出）。');
  }
}

// ① 确认 build 已完成（清单由 postbuild 生成）
if (
  !existsSync(distMainPath) ||
  !existsSync(distManifestPath) ||
  !existsSync(distLockPath)
) {
  fail(
    'hg_server_dist 里的构建产物/部署清单不完整：请先执行 `pnpm build`（或直接用 `pnpm pack:deploy`）。',
  );
}

// ② 选择并校验 .env —— 先校验，避免装完依赖才发现配置不对
const explicitEnvFile = process.env.DEPLOY_ENV_FILE;
let envSource;

if (explicitEnvFile) {
  envSource = resolve(rootDir, explicitEnvFile);
  if (!existsSync(envSource)) {
    fail(`DEPLOY_ENV_FILE 指向的文件不存在：${envSource}`);
  }
} else {
  envSource = ['.env.production', '.env']
    .map((name) => join(rootDir, name))
    .find((path) => existsSync(path));
  if (!envSource) {
    fail('找不到部署用的 .env：请创建 .env.production，或用 DEPLOY_ENV_FILE 指定。');
  }
}

// ⚠️ 用 dotenv 自己的解析器，不要手写正则 —— 重复键、行尾注释、跨行引号的语义
//    必须与服务器上 `import 'dotenv/config'` 完全一致，否则会出现
//    「打包时判定 production、运行时实际 development」这种最危险的分歧。
const envVars = parse(readFileSync(envSource, 'utf8'));
const appEnv = envVars['NODE_ENV'];

if (!appEnv) {
  fail(`${displayPath(envSource)} 没有设置 NODE_ENV（允许：${APP_ENVS.join(' | ')}）。`);
}

if (!APP_ENVS.includes(appEnv)) {
  fail(`${displayPath(envSource)} 的 NODE_ENV 非法：'${appEnv}'（允许：${APP_ENVS.join(' | ')}）。`);
}

if (appEnv === 'development' || appEnv === 'test') {
  const allowed =
    process.argv.includes('--allow-development-env') ||
    process.env.ALLOW_DEVELOPMENT_ENV === '1';
  const warning =
    `${displayPath(envSource)} 的 NODE_ENV=${appEnv} 不是部署环境：` +
    '不启用生产断言' +
    (appEnv === 'development' ? '，且允许开发兜底密钥' : '') +
    '。';
  if (!allowed) {
    fail(
      `${warning}\n请准备 NODE_ENV=production 的 .env.production（或用 DEPLOY_ENV_FILE 指定）；` +
        '\n确认就是要打这个配置，请加 `--allow-development-env`。',
    );
  }
  console.warn(`⚠️ ${warning}（已按 --allow-development-env 继续）`);
} else if (appEnv !== 'production') {
  console.warn(
    `⚠️ 部署包使用 NODE_ENV=${appEnv}（非 production），生产断言不会启用。`,
  );
}

// ③ 安装生产依赖到 dist（npm ci 会先清掉旧的 node_modules）
console.log('安装生产依赖到 hg_server_dist/ …');
const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const install = spawnSync(
  npmBin,
  [
    'ci',
    '--omit=dev',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    '--prefer-offline',
  ],
  { cwd: distDir, stdio: 'inherit' },
);

if (install.error) {
  fail(`无法执行 npm：${install.error.message}`);
}
if (install.status !== 0) {
  fail(`生产依赖安装失败（npm 退出码 ${install.status}）。`);
}

// ④ 冒烟：真正导入整张模块图（能抓出任何漏装的运行期依赖），
//    并复用 src/bootstrap.ts 的 assertProductionConfig() 做生产配置预检 ——
//    不在这里复制一份「必填变量清单」，那会和源码漂移。
//    childEnv 让 .env 的取值成为唯一事实来源（dotenv 默认不覆盖已存在的环境变量）。
const childEnv = { ...process.env, ...envVars };
smokeTest(childEnv);

// ⑤ 复制 .env（权限收紧到仅属主可读）
copyFileSync(envSource, join(distDir, '.env'));
chmodSync(join(distDir, '.env'), 0o600);

console.log(
  `\n部署包已就绪：hg_server_dist/\n` +
    `  - 编译产物 + 部署清单\n` +
    `  - node_modules/（生产依赖，服务器无需再 npm ci）\n` +
    `  - .env（来自 ${displayPath(envSource)}，NODE_ENV=${appEnv}）\n` +
    `\n⚠️ 包内含真实密钥，请勿分享、提交或上传到公开位置。\n` +
    `⚠️ 服务器上运行用户必须能读 .env（以 www 上传/解压，或 chown -R www:www hg_server_dist）。`,
);
