#!/usr/bin/env node
/**
 * 构建后生成「可直接上传服务器」的部署清单：
 * `hg_server_dist/package.json`（裁剪版）+ `hg_server_dist/package-lock.json`（原样复制）。
 *
 * 为什么不直接 copy 仓库根目录那份 package.json：
 *   1. 根 package.json 带 `postinstall: prisma generate` —— 服务器上没有 prisma CLI
 *      （它是 devDependency），发布包里也没有 `prisma/schema.prisma`，装依赖时会以
 *      `prisma: not found` 整个中断。Prisma Client 已经由 `nest build` 编译进
 *      `hg_server_dist/generated/prisma/`，服务器不需要再生成一次。
 *   2. 根 package.json 带 devDependencies（vitest / nest CLI / prisma），服务器一个都用不上。
 *   3. 根 package.json 的 `start` 是 `nest start`，需要源码和 devDependencies；
 *      部署清单里的 `start` 直接是 `node main.js`，宝塔「Node 项目」不配启动命令也能跑。
 *
 * ⚠️ `dependencies` 必须原样保留 —— `npm ci` 会拿它与 package-lock.json 的根条目比对。
 *    裁剪版 package.json 配原 lock 已实测可正常 `npm ci --omit=dev`。
 *
 * ⚠️ `nest-cli.json` 开了 `deleteOutDir`：`pnpm start:dev` / `pnpm start` / 直接
 *    `nest build` 都会清空 `hg_server_dist/` 且不生成清单。打包上传前的最后一条命令
 *    必须是 `pnpm build`。
 *
 * 用法：`pnpm build` 之后由 package.json 的 `postbuild` 自动执行，一般不需要手动调用。
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = fileURLToPath(new URL('../', import.meta.url));
const distDir = join(rootDir, 'hg_server_dist');
const sourcePath = join(rootDir, 'package.json');
const lockPath = join(rootDir, 'package-lock.json');
const distMainPath = join(distDir, 'main.js');

function fail(message) {
  console.error(message);
  process.exit(1);
}

if (!existsSync(distMainPath)) {
  fail('hg_server_dist/main.js 不存在：请先执行 `pnpm build`。');
}

if (!existsSync(lockPath)) {
  fail('package-lock.json 不存在，无法生成可 `npm ci` 的部署清单。');
}

const source = JSON.parse(readFileSync(sourcePath, 'utf8'));

if (!source.dependencies) {
  fail('package.json 里没有 dependencies，拒绝生成空的部署清单。');
}

// 产物是 ESM（main.js 里是 import 语法）。Node 22.7+ 会做模块语法探测，
// 本机漏掉这个字段不一定报错，但部署到旧版 Node 会直接 `Cannot use import statement
// outside a module`。宁可在这里拦下，也不要把问题留到服务器上。
if (source.type !== 'module') {
  fail('仓库根 package.json 的 type 必须是 "module"（编译产物是 ESM）。');
}

const manifest = {
  name: source.name,
  version: source.version,
  private: true,
  license: source.license,
  type: 'module',
  scripts: {
    start: 'node main.js',
    'start:prod': 'node main.js',
  },
  dependencies: source.dependencies,
};

// engines 目前没写，但将来加了要跟着带到服务器上，否则 Node 版本约束会丢失
if (source.engines) {
  manifest.engines = source.engines;
}

// 先复制 lock 再写 manifest：lock 复制失败时 dist 里不会留下半成品清单
copyFileSync(lockPath, join(distDir, 'package-lock.json'));
writeFileSync(
  join(distDir, 'package.json'),
  `${JSON.stringify(manifest, null, 2)}\n`,
);

console.log(
  `已生成部署清单：hg_server_dist/package.json` +
    `（${Object.keys(manifest.dependencies).length} 个生产依赖）` +
    ` + package-lock.json`,
);
