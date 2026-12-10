import { defineConfig } from 'vitest/config';
import tsconfigPaths from 'vite-tsconfig-paths';

export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    globals: true,
    root: './',
    setupFiles: ['./test/setup.e2e.ts'],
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
    // ⚠️ **`hookTimeout` 只能全局设**（见 `content.e2e-spec.ts` 顶部那段说明：
    //    vitest 4 的 `SuiteOptions` 没有 `hookTimeout`，写进 `describe` 会被**静默忽略**）。
    //    所以「按文件放宽」对 hook 不可用，这里只能给一个对所有文件都够用的值。
    //
    //    2026-10-06 从 10s 提到 30s，依据是实测而非预防性放宽：
    //    · `upload.e2e-spec.ts` 的 `beforeAll` 要建 4 个管理员 + 4 次后台登录 + 1 个用户
    //      + 多部剧/剧集（约 20 次远程往返），是最重的 hook；
    //    · 它在 10s 下**开始偶发失败**（同一提交、同一环境，有时过有时不过），
    //      失败表现为 `Hook timed out in 10000ms` + 该文件 25 条全 skipped；
    //    · 提到 60s 后 `25 passed`、整个文件 43.6s —— 说明不是坏了，就是**比 10s 慢**。
    //    · 已排除「是应用启动变慢」：同轮的 `throttle.e2e-spec.ts`（同样在 `beforeAll`
    //      里启 `AppModule`）在 10s 下正常通过。
    //
    //    ⚠️ 上面那段「不该全局放宽 testTimeout」的理由**依然成立** —— 它说的是
    //       **用例**耗时，而 hook 没有按文件覆盖的手段，两者是不同的取舍，别把这条
    //       当成「全局放宽也没关系」的先例。
    hookTimeout: 30_000,
    // 单个 spec 的覆盖见文件内的 `describe` 级配置
  },
});
