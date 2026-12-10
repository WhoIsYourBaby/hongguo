import { isProduction, readAppEnv } from '../src/common/env.js';

/**
 * 测试数据写入守卫。
 *
 * 所有会**写入**测试/验收数据的脚本都必须在入口调用它：
 * 只有显式设置 `ALLOW_TEST_DATA=1` 且 `NODE_ENV` 不是 `production` 时才放行。
 *
 * ⚠️ 这不是绝对隔离：本地 `.env` 通过隧道指向生产库时，`NODE_ENV` 仍可能是
 *    `development`。真正的隔离靠 `.env.test` + 独立测试库；本守卫只负责
 *    “没有明确说这是测试数据，就不要写”的 fail-closed 语义。
 */
export function assertTestDataAllowed(script: string): void {
  const env = readAppEnv();

  if (isProduction(env)) {
    throw new Error(
      `[${script}] 拒绝在生产环境（NODE_ENV=production）写入测试数据`,
    );
  }

  if (process.env['ALLOW_TEST_DATA'] !== '1') {
    throw new Error(
      `[${script}] 需要显式设置 ALLOW_TEST_DATA=1 才允许写入测试数据。\n` +
        '  请先确认 DATABASE_URL 指向本地/测试库，而不是生产库。',
    );
  }
}
