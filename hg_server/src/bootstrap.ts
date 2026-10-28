import type { INestApplication } from '@nestjs/common';

import { GLOBAL_PREFIX } from './common/auth/request-end.js';
import { isProduction, readAppEnv } from './common/env.js';
import {
  DEFAULT_STORAGE_DRIVER,
  readStorageDriver,
  resolveStorageProfile,
  STORAGE_DRIVERS,
  type StorageDriver,
} from './common/storage/storage-profile.js';

/**
 * ⚠️ 全局补丁：让 `BigInt` 能被 `JSON.stringify`。
 *
 * Prisma 的 `BigInt` 字段（如 `drama_episode.videoSize`）序列化时会直接抛
 * `TypeError: Do not know how to serialize a BigInt` —— 响应变成 500。
 *
 * 在本模块的**模块作用域**打补丁：`bootstrap.ts` 被 `main.ts` 与 e2e 同时引入，
 * 两边都会生效，不会出现「生产好的、测试坏的」。
 *
 * 代价：超过 `Number.MAX_SAFE_INTEGER`（约 9×10¹⁵）的值会丢精度。
 * 本项目的 BigInt 只用于文件字节数，远小于该量级，可接受。
 */
// oxlint-disable-next-line no-extend-native
(BigInt.prototype as unknown as { toJSON: () => number }).toJSON = function (
  this: bigint,
): number {
  return Number(this);
};

/**
 * `trust proxy` 的取值。**优先用白名单，跳数只是退化选项**。
 *
 * Express 的 `trust proxy` 接受：
 *   - IP / CIDR 列表（`'loopback, 10.0.0.0/8'`）—— **推荐**
 *   - 跳数（`1`）—— 只在确定代理会覆写 `X-Forwarded-For` 时才对
 *   - `false` —— 直连
 *
 * ⚠️ **为什么跳数不安全**：`trust proxy = n` 的语义是「从右往左数第 n 跳
 * 可信」，于是 `req.ip` 取的是 `X-Forwarded-For` 的**最右一项**。
 * 如果链路上有任何一条路径没有 L7 代理替你追加 XFF
 * （L4 SLB 只做 SNAT、安全组配错导致可直连 Node、内网 SSRF、
 * docker host 网络），那个值就是**客户端自己填的** —— 每个请求换一个
 * 随机 IP，登录限流、注册限流（唯一的防刷号手段）、审计日志的 `ip`
 * 字段全部失效。
 *
 * 白名单则是**失败关闭**的：对端不在名单里时 proxy-addr 直接返回
 * socket 地址，伪造的 XFF 根本不被采信。
 *
 * `TRUST_PROXY` 设了就按它（原样透传给 Express，支持 IP/CIDR/关键字）；
 * 否则退回 `TRUST_PROXY_HOPS`（默认生产 1 跳、其余直连）。
 */
function readTrustProxy(): string | number | boolean {
  const allowlist = process.env['TRUST_PROXY'];
  if (allowlist !== undefined && allowlist.trim() !== '') return allowlist.trim();

  const raw = process.env['TRUST_PROXY_HOPS'];
  if (raw !== undefined) {
    const n = Number.parseInt(raw, 10);
    return Number.isNaN(n) || n < 0 ? 0 : n;
  }
  return isProduction(readAppEnv()) ? 1 : 0;
}

/**
 * 应用级配置。**`main.ts` 与 e2e 测试都必须调用它** ——
 *
 * 全局前缀是守卫区分 C/B 端的依据（`isAdminRequest` 判定 `/api/admin`），
 * 如果测试环境不设前缀，守卫的路径判定就和生产不一致，
 * 测试会「通过」但线上行为不同。
 */
export function configureApp(app: INestApplication): void {
  const env = readAppEnv();

  app.setGlobalPrefix(GLOBAL_PREFIX);

  // 管理后台跑在不同端口，需要跨域
  app.enableCors({ origin: true, credentials: true });

  // 让 Prisma 在收到 SIGTERM 时正常断开
  app.enableShutdownHooks();

  /**
   * ⚠️ **`trust proxy` 不配会让限流彻底失效**。
   *
   * Express 默认不信任代理头，`req.ip` 拿到的是 socket 对端 ——
   * 挂在 LB/Nginx 后面时**所有用户共享同一个 IP**，
   * 「注册同 IP 每小时 5 次」会变成「全站每小时 5 次」，
   * 攻击者单点打满即可锁死全站注册。
   *
   * 但也不能无脑信任：`X-Forwarded-For` 是客户端可以自己填的头。
   * **`trust proxy` 必须精确匹配实际拓扑** —— 多信一跳就等于把
   * `req.ip` 交给攻击者，靠轮换 XFF 就能绕过全部限流。
   * 能用白名单（IP/CIDR）就别用跳数，见 `readTrustProxy()` 的说明。
   */
  const trustProxy = readTrustProxy();
  const instance = app.getHttpAdapter().getInstance() as unknown as {
    set: (key: string, value: unknown) => void;
  };
  instance.set('trust proxy', trustProxy);

  if (trustProxy === 0 && isProduction(env)) {
    // 生产环境没配代理跳数 → 限流按 socket IP 计数，几乎肯定是错的
    // eslint-disable-next-line no-console
    console.warn(
      '[bootstrap] TRUST_PROXY_HOPS 未配置且 NODE_ENV=production。\n' +
        '  若服务部署在 LB/Nginx 之后，限流会把所有用户算作同一个 IP。\n' +
        '  请按实际代理层数设置该变量（通常为 1）。',
    );
  }
}

/**
 * 启动前断言：生产环境不允许带着不完整配置上线。
 *
 * 刻意放在**进程启动时**而不是第一次用到时 ——
 * 宁可起不来，也不要上线后才发现「切片全 403」。
 */
export function assertProductionConfig(
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (!isProduction(readAppEnv(env))) return;

  /**
   * ⚠️ **`STORAGE_DRIVER` 取值非法比「缺变量」更危险，生产环境必须拒绝启动。**
   *
   * `resolveStorageProfile` 在取值非法时会按默认 `tencent-cos` 展示（否则页面
   * 什么都显示不出来），若启动断言也静默跟随，运维以为配的是 AWS ——
   * 于是上传写进 COS、页面显示 AWS，且全程没有任何报错。
   *
   * ⚠️ **判定只走 `readStorageDriver`** —— 自己再解析一遍 `STORAGE_DRIVER`
   *    就有了第二个事实来源，而它与 `CosService` 的分派漂移的表现正是
   *    「启动放行、运行时分派到另一朵云」。
   */
  const declared = (env['STORAGE_DRIVER'] ?? '').trim();
  if (declared !== '' && readStorageDriver(env) === null) {
    throw new Error(
      `生产环境 STORAGE_DRIVER 取值非法：${declared}` +
        `（只能是 ${STORAGE_DRIVERS.join(' / ')}）`,
    );
  }

  /**
   * 未设时按默认 driver 断言 —— 不写 `STORAGE_DRIVER` 的现有部署，
   * 必填清单必须与从前**逐项一致**（仍是 COS 五项 + `PUBLIC_BASE_URL`）。
   */
  const driver: StorageDriver = readStorageDriver(env) ?? DEFAULT_STORAGE_DRIVER;

  /**
   * 每个 driver 的**必填清单**（按 driver 三选一，互不牵连）。
   *
   * ⚠️ `aliyun-oss` 侧**不要求** `COS_*` / `AWS_*` / `STS_*` / `CDN_*`：
   * 端点由 region 派生（无环境变量入口，决策 A5），直传走预签名 POST
   * （不需要 STS / RAM Role），CDN 鉴权适配不在本期（决策 A8）。
   */
  const storageRequired: Array<[string, string]> =
    driver === 'aws-s3'
      ? [
          ['AWS_REGION', 'S3 地域。缺失时 SDK 无法构造桶域名'],
          ['AWS_S3_BUCKET', 'S3 存储桶。缺失时上传模块全部接口返回 10414'],
          ['AWS_ACCESS_KEY_ID', '服务端 S3 密钥 ID。缺失时读不了 m3u8、列不了对象'],
          ['AWS_SECRET_ACCESS_KEY', '服务端 S3 密钥。缺失时读不了 m3u8、列不了对象'],
        ]
      : driver === 'aliyun-oss'
        ? [
            [
              'ALIYUN_OSS_REGION',
              'OSS 地域（如 ap-southeast-1）。缺失时派生不出端点、也列不了对象',
            ],
            [
              'ALIYUN_OSS_BUCKET',
              'OSS 桶名（无 appid 后缀）。缺失时上传模块全部接口返回 10414',
            ],
            [
              'ALIYUN_OSS_ACCESS_KEY_ID',
              '服务端 RAM 用户 AccessKey ID。缺失时读不了 m3u8、列不了对象',
            ],
            [
              'ALIYUN_OSS_ACCESS_KEY_SECRET',
              '服务端 RAM 用户 AccessKey Secret。缺失时读不了 m3u8、列不了对象',
            ],
          ]
        : [
            // ⚠️ 这里**没有"缺失就退化成本地存储"这一项**。
            //    本地降级模式本期不做（见 docs/s01-upload.md 6.10），
            //    所以 COS 配不齐时不是"少个功能"，而是上传模块整个不可用
            //    （接口一律返回 10414）。生产环境宁可起不来。
            ['COS_BUCKET', '对象存储桶。缺失时上传模块全部接口返回 10414'],
            ['COS_REGION', 'COS 地域。缺失时 SDK 无法构造桶域名'],
            ['COS_APP_ID', 'COS APPID。缺失时拼不出 STS 的 Resource 前缀'],
            ['COS_SECRET_ID', '服务端 COS 密钥。缺失时读不了 m3u8、列不了对象'],
            ['COS_SECRET_KEY', '服务端 COS 密钥。缺失时读不了 m3u8、列不了对象'],
          ];

  const required: Array<[string, string]> = [
    ...storageRequired,
    // ⚠️ **`STS_SECRET_ID` / `STS_SECRET_KEY` 不在这里** —— 它们缺省时
    //    回退到 `COS_SECRET_ID` / `COS_SECRET_KEY`（见 `sts.service.ts`
    //    的 `readStsConfig`）。列成必填会让「只想用一把密钥」的部署
    //    直接起不来，而那是一个**完全合法**的配置。
    //
    //    回退不放大权限：签发用的密钥只决定「这次签发能不能成功」，
    //    临时凭证的能力**完全由 policy 决定**（`PutObject` + 三条 condition）。
    // ⚠️ **`AWS_STS_ROLE_ARN` 已随 `sts:AssumeRole` 一起删除** —— S3 直传改走
    //    **预签名 POST**（`StsService.signPresignedPost`），**不需要任何 IAM Role**，
    //    所以它现在既不在必填清单里、也不是任何别的前提。
    //    AWS 部署真正缺不了的是上面那四项：签名要用 `AWS_ACCESS_KEY_ID` /
    //    `AWS_SECRET_ACCESS_KEY`（缺时 `signPresignedPost` 抛 10414、不静默降级），
    //    驱动要用 `AWS_REGION` / `AWS_S3_BUCKET`。
    // ⚠️ **`CDN_BASE` / `CDN_AUTH_KEY` 不在必填清单里** —— CDN 是**可选的**。
    //    桶是私有读写，切片地址必须带签名，但签名有两种实现
    //    （见 `common/play/slice-url.ts`）：
    //      · 配了这两项 → CDN TypeD 签名（生产推荐：边缘缓存、带宽便宜）
    //      · 没配     → COS 预签名 URL（开发/演示够用）
    //    把它们列成必填会让「不想配 CDN」的环境起不来，而那是合法配置。
    //
    //    ⚠️ 但**生产环境应当配** —— 不配的话每个切片请求都直达 COS，
    //    没有边缘缓存，带宽成本高且延迟大。这是一个**部署建议**，
    //    不是一个能靠断言强制的约束。
    // ⚠️ 不能用 `req.headers.host` 代替它：Host 头可伪造，
    //    且反向代理后拿到的是内网地址。缺了它，播放地址与
    //    m3u8 里的密钥端点都拼不出来
    ['PUBLIC_BASE_URL', '本服务的公网基址。缺失时播放/预览地址拼不出来'],
  ];

  // ⚠️ **必须 trim。** 用 `!env[k]` 判空的话，`COS_BUCKET=" "` 能通过启动断言，
  //    而 `CosService` 在构造时是 `.trim()` 过的、会认为它没配 ——
  //    于是生产环境**成功启动**，然后所有需要对象存储的接口返回 10414。
  //    这正是这条断言想避免的状态，判空口径必须与消费方同源。
  const missing = required.filter(([k]) => (env[k] ?? '').trim() === '');
  if (missing.length > 0) {
    const detail = missing.map(([k, why]) => `  - ${k}：${why}`).join('\n');
    throw new Error(`生产环境缺少必需配置：\n${detail}`);
  }

  // ⚠️ **上面那张清单是静态的，查不出「配了但非法」的项** —— 而这类同样会让服务
  //    带着不可用的对象存储上线：`resolveStorageProfile` 会把它们收集进 `missing`
  //    （例如 `AWS_S3_ENDPOINT="minio.local:9000"` 漏写 scheme 时会算出 host 为空的
  //    URL，签名合法但请求必然失败；`CosService` 则直接判 unconfigured，让所有
  //    需要对象存储的接口返回 `10414`）。**这正是本函数要避免的状态**，必须一并消费。
  //
  // ⚠️ 静态清单先判、这里后判，所以既有的「缺 COS_BUCKET 就点名 COS_BUCKET」等断言
  //    顺序不变；本函数对非生产的早退在这之前，所以这条只在生产生效。
  const { missing: profileMissing } = resolveStorageProfile(env);
  if (profileMissing.length > 0) {
    const detail = profileMissing.map((why) => `  - ${why}`).join('\n');
    throw new Error(`生产环境对象存储配置非法：\n${detail}`);
  }
}
