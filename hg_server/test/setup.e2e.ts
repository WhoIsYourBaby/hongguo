/**
 * e2e 专用初始化：先执行通用 setup，再拒绝非测试环境。
 *
 * ⚠️ 不要把这个守卫放进 `test/setup.ts` —— 单元测试也用那个文件，
 *    它们不需要（也不应该被要求）设置 `ALLOW_TEST_DATA`。
 */
import './setup.js';

if (process.env['NODE_ENV'] === 'production') {
  throw new Error('e2e 拒绝在 NODE_ENV=production 下运行');
}

if (process.env['ALLOW_TEST_DATA'] !== '1') {
  throw new Error(
    'e2e 需要显式设置 ALLOW_TEST_DATA=1，并指向测试库。\n' +
      '推荐：DOTENV_CONFIG_PATH=.env.test pnpm test:e2e（模板见 .env.test.example）',
  );
}
