import { defineConfig } from 'vitest/config';
import tsconfigPaths from 'vite-tsconfig-paths';

export default defineConfig({
  // Resolves the path aliases declared in tsconfig.json, including the ones
  // added by `nest g library`.
  plugins: [tsconfigPaths()],
  test: {
    globals: true,
    root: './',
    setupFiles: ['./test/setup.ts'],
    include: ['**/*.spec.ts'],
    // ⚠️ 必须钉死 NODE_ENV，不能靠环境继承。
    //    `readAppEnv()` 会拒绝未设置的值，而 dotenv 不覆盖已存在的变量 ——
    //    开发机上若 `export NODE_ENV=development`，`allowsDevFallback` 与
    //    过滤器「不回显原始异常信息」的断言都会随环境翻转，测试时绿时红。
    env: { NODE_ENV: 'test' },
  },
});
