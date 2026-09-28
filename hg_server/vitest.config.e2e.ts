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
  },
});
