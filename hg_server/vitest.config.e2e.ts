import { defineConfig } from 'vitest/config';
import tsconfigPaths from 'vite-tsconfig-paths';

export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    globals: true,
    root: './',
    setupFiles: ['./test/setup.ts'],
    include: ['**/*.e2e-spec.ts'],
    // e2e 会对同一 IP 反复调注册/登录接口，必须放宽限流阈值，
    // 否则跑第二遍就会命中限流（注册是 5 次/小时）
    env: {
      NODE_ENV: 'test',
      THROTTLE_REGISTER_LIMIT: '10000',
      THROTTLE_LOGIN_LIMIT: '10000',
      THROTTLE_ADMIN_LOGIN_LIMIT: '10000',
    },
    // e2e 共享同一个数据库连接，串行跑避免互相干扰
    fileParallelism: false,
    // ⚠️ **超时只针对 `content.e2e-spec.ts` 放宽，不做全局改动。**
    //
    //    背景：那个 spec 连的是**远程** MySQL，一个用例动辄十几次往返，
    //    5s 会掐断进行中的请求 —— 而**掐断会留下未释放的数据库行锁**，
    //    进而把 `afterAll` 的清理也堵死（表现为 hook timeout）。
    //
    //    但也不该全局放到 30s：那会让「某个用例突然从 1s 变 5s+」这种
    //    **真实的性能退化信号**被一起静音，而 `fileParallelism: false`
    //    下最坏情况是 30s × N 串行累加。
    //
    //    所以按文件给：只有那个重 spec 放宽，其余保持默认。
    testTimeout: 5_000,
    hookTimeout: 10_000,
    // 单个 spec 的覆盖见文件内的 `describe` 级配置
  },
});
