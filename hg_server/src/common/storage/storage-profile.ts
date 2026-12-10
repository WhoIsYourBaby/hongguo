/**
 * 存储 profile 的解析 —— 全项目**唯一**判定「当前生效的是哪一朵云」的地方。
 *
 * ## 决策（2026-10-13，见 docs/superpowers/plans/2026-10-13-cos-storage-driver-abstraction.md）
 *
 * | # | 决策 | 本文件的落点 |
 * |---|---|---|
 * | D1 | **一个部署环境固定一种云** | 只解析、不切换；换云 = 改 env + 重启 |
 * | D5 | **密钥只从环境变量读** | 返回结构里**没有任何密钥字段**，只有 ID 指纹与布尔 |
 *
 * ⚠️ **判空口径必须与消费方同源**（`cos.service.ts` 的 `readCosConfig` 同一理由）：
 * 一律 `trim()` 后判空 —— 否则 `COS_BUCKET=" "` 会让页面显示「已就绪」
 * 而 `CosService` 认为未配置，页面就成了骗人的。
 *
 * ⚠️ **本文件是纯函数模块**：不 import SDK、不 import Nest、不读全局状态
 * （`env` 一律以参数传入）—— 这样它能在单测里被穷举，而 P2 的 driver
 * 分派也能直接复用它。
 */

import type { StorageDriver } from './storage.types.js';

// ⚠️ `StorageDriver` 的**定义**在 `storage.types.ts`（零 import），这里只
//    re-export 一次：消费方（`cos.service.ts` / `bootstrap.ts` /
//    `storage-status.service.ts`）的 import 路径不变，而 `ObjectStorage` /
//    `StorageDriverConfig` 也能引用同一个类型（否则会形成循环）。
export type { StorageDriver } from './storage.types.js';

export const STORAGE_DRIVERS: readonly StorageDriver[] = [
  'tencent-cos',
  'aws-s3',
  'aliyun-oss',
];

/**
 * **数据面已接入**的 driver —— 即「`CosService` 真的能分派到一份实现」。
 *
 * ⚠️ **它与「允许的驱动」`STORAGE_DRIVERS` 是两件事，不要合并：**
 *
 * | 常量 | 回答的问题 | 消费方 |
 * |---|---|---|
 * | `STORAGE_DRIVERS` | `STORAGE_DRIVER` 这个值**合法**吗（能不能启动 / 页面显不显示） | `isStorageDriver`、生产启动断言 |
 * | `IMPLEMENTED_DRIVERS`（本常量） | 这个合法 driver **有数据面实现**吗（能不能跑自检 / 读写） | `StorageStatusService.info/check`、`CosService` 构造 |
 *
 * 两者分开是因为「登记了驱动名」与「接上了实现」是两个动作，而**漂移的代价不对称**：
 * 往 `STORAGE_DRIVERS` 加一个新值却忘了接实现时，页面会显示「就绪」、
 * 自检会拿着一个不存在的实现去跑 —— 那些失败看起来像权限 / 网络问题。
 *
 * ⚠️ **往 `STORAGE_DRIVERS` 加新值时，必须同时做两件事：**
 * 1. 在**本常量**里登记它；
 * 2. 在 `CosService` 的构造里**接上实现**（新 driver 类 + 分派分支）。
 *
 * 漏了第 2 步会在 `CosService` 构造时**响亮失败**（不静默落进 COS 分支）；
 * 漏了第 1 步则会让 `driverSupported` 谎报 `false`、
 * 让 `StorageStatusService.check()` 误抛 `21508` —— 一个**已经接入**的驱动
 * 会被判成「尚未接入」（`aws-s3` 上线后就是这么被误锁的：自检永远做不了）。
 */
export const IMPLEMENTED_DRIVERS: readonly StorageDriver[] = [
  'tencent-cos',
  'aws-s3',
  'aliyun-oss',
];

/**
 * `STORAGE_DRIVER` 缺省时的 driver。
 *
 * ⚠️ **必须是 tencent-cos**：本变量是为「海外部署选 AWS」新加的，
 *    缺省值一变，所有现有部署会当场换云（历史对象的 key 全部读不到）。
 */
export const DEFAULT_STORAGE_DRIVER: StorageDriver = 'tencent-cos';

export function isStorageDriver(value: string): value is StorageDriver {
  return (STORAGE_DRIVERS as readonly string[]).includes(value);
}

/** 每种 driver 的非密参数与凭据**变量名**（这里只有名字，没有值） */
interface DriverVars {
  region: string;
  bucket: string;
  idEnv: string;
  keyEnv: string;
  /** 仅 tencent-cos：拼 `qcs::` 资源与桶名后缀 */
  appId?: string;
  /** 仅 aws-s3：自定义端点（MinIO / R2），可选 */
  endpoint?: string;
}

const DRIVER_VARS: Record<StorageDriver, DriverVars> = {
  'tencent-cos': {
    region: 'COS_REGION',
    bucket: 'COS_BUCKET',
    appId: 'COS_APP_ID',
    idEnv: 'COS_SECRET_ID',
    keyEnv: 'COS_SECRET_KEY',
  },
  'aws-s3': {
    region: 'AWS_REGION',
    bucket: 'AWS_S3_BUCKET',
    endpoint: 'AWS_S3_ENDPOINT',
    idEnv: 'AWS_ACCESS_KEY_ID',
    keyEnv: 'AWS_SECRET_ACCESS_KEY',
  },
  // ⚠️ **没有 endpoint 环境变量**（决策 A5）：阿里云端点由 region 派生，
  //    不开放 `-internal` / 加速端点入口 —— 预签名 URL 与浏览器直传必须走
  //    公网端点，内网端点会让封面/切片在浏览器里打不开。
  'aliyun-oss': {
    region: 'ALIYUN_OSS_REGION',
    bucket: 'ALIYUN_OSS_BUCKET',
    idEnv: 'ALIYUN_OSS_ACCESS_KEY_ID',
    keyEnv: 'ALIYUN_OSS_ACCESS_KEY_SECRET',
  },
};

/**
 * 阿里云 OSS 国际站的 **S3 兼容端点**（由 region 派生，**全项目唯一一份**）。
 *
 * 形如 `https://s3.oss-ap-southeast-1.aliyuncs.com`；对象访问走虚拟主机
 * `{bucket}.s3.oss-{region}.aliyuncs.com`（见 `s3-target.ts`）。
 *
 * ⚠️ **不提供环境变量入口**（决策 A5）：派生值比「让运维手写」更难配错，
 *    且预签名 URL / 浏览器直传必须走公网端点 —— 配成内网端点会让
 *    封面与切片在浏览器里打不开（服务端自检却可能全绿）。
 */
export function aliyunOssEndpoint(region: string): string {
  return `https://s3.oss-${region.trim()}.aliyuncs.com`;
}

export interface ResolvedStorageProfile {
  driver: StorageDriver;
  region: string | null;
  bucket: string | null;
  /** 仅 `tencent-cos` */
  appId: string | null;
  /**
   * 访问端点。
   * · `tencent-cos` → 恒 `null`（默认域名由 bucket + region 拼，不需要端点）；
   * · `aws-s3` → `AWS_S3_ENDPOINT`（可选，空 = AWS 官方端点）；
   * · `aliyun-oss` → **派生值** `https://s3.oss-${region}.aliyuncs.com`，
   *   region 缺失时为 `null`。
   */
  endpoint: string | null;
  credentialIdEnv: string;
  /** ID 的末 4 位；值本身永不出服务器 */
  credentialIdFingerprint: string | null;
  credentialKeyEnv: string;
  /** 密钥是否已配置（**密钥值永不回显**） */
  secretConfigured: boolean;
  /** 缺失 / 非法项的人话描述，非空即「未就绪」 */
  missing: string[];
}

function readEnv(env: NodeJS.ProcessEnv, name: string): string {
  return env[name]?.trim() ?? '';
}

/**
 * ID 指纹 —— 回答「线上用的是哪把钥匙」，**只取末 4 位**。
 *
 * ⚠️ **只对 ID 做指纹，绝不对密钥做。** COS 的 `SecretId` / AWS 的
 * `AccessKeyId` 是标识符（AWS 控制台同样只显示它的末 4 位），泄露末 4 位
 * 不产生可利用信息；而 `SecretKey` / `SecretAccessKey` 回显任何片段都会
 * 提高爆破起点，所以密钥只回「已配置 / 未配置」。
 */
export function fingerprintOf(value: string): string | null {
  const v = value.trim();
  if (v === '') return null;
  return v.length <= 4 ? v : `…${v.slice(-4)}`;
}

/**
 * `AWS_S3_ENDPOINT`（自定义端点，MinIO / R2）的形态校验 —— **全项目唯一一份**，
 * 配置层（`resolveStorageProfile` 的 `missing`）与实现层（`resolveS3Target`）
 * 共用它，避免「什么算合法」出现第二份实现。
 *
 * ⚠️ **必须校验，不能只做 `new URL()`**（实测，2026-10-13）：`new URL('minio.local:9000')`
 * 会把 `minio.local:` 当成 **scheme** 且**不抛** —— `host` 是空串，于是
 * `AwsS3Driver.getSignedUrl()` 照常算出
 * `https:///hongguo-media/hls/1/2/seg_0000.ts?...&X-Amz-Signature=…`
 * （**签名完全合法、host 为空**），`buildS3PostPolicy()` 的 `url` 同样是 `https:///hongguo-media`；
 * 另一种写法 `s3.example.com` 则抛裸 `Invalid URL`。两者都只在客户端发请求时才暴露。
 *
 * 合法 = `http://` / `https://` + **非空 host**。
 */
export function isHttpEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.host !== '';
  } catch {
    return false;
  }
}

/**
 * 读出生效的存储 driver。
 *
 * ## 三态语义 —— **这就是它必须独立成一个函数的原因**
 *
 * | 入参 | 返回 | 谁在用 |
 * |---|---|---|
 * | 未设 / 全空白 | `DEFAULT_STORAGE_DRIVER`（`tencent-cos`） | 现有部署行为不变 |
 * | 合法值 | 该值 | `CosService` 分派、`feedback-image` 域名 |
 * | **非法值** | **`null`** | 生产启动断言靠这个 `null` 拒绝启动 |
 *
 * ⚠️ **`resolveStorageProfile` 内部改成调用本函数** —— 否则「什么算合法」
 * 这件事又有两处实现，而它们漂移的表现是「启动放行、运行时分派到另一朵云」。
 * 注意 `resolveStorageProfile` 对非法值仍要回落到默认 driver（页面得有个东西可显示），
 * 那是它的职责，不是本函数的。
 */
export function readStorageDriver(
  env: NodeJS.ProcessEnv = process.env,
): StorageDriver | null {
  const declared = readEnv(env, 'STORAGE_DRIVER');
  if (declared === '') return DEFAULT_STORAGE_DRIVER;
  return isStorageDriver(declared) ? declared : null;
}

/**
 * 解析当前生效的存储 profile。
 *
 * ⚠️ **`STORAGE_DRIVER` 写了非法值时不再解析参数**：只报这一条。
 *    否则一个 `aliyun-cos` 笔误会连带刷出五条「COS_* 未配置」，
 *    把真正的错因埋掉。
 *
 * ⚠️ **「什么算合法」只由 `readStorageDriver` 判定**：本函数对它的 `null`
 *    做**回落**（页面得有东西可显示），但绝不自己再判一遍 —— 两份判定漂移
 *    的表现是「启动放行、运行时分派到另一朵云」。
 */
export function resolveStorageProfile(
  env: NodeJS.ProcessEnv = process.env,
): ResolvedStorageProfile {
  const declared = readEnv(env, 'STORAGE_DRIVER');
  const resolved = readStorageDriver(env);

  if (resolved === null) {
    const vars = DRIVER_VARS[DEFAULT_STORAGE_DRIVER];
    return {
      driver: DEFAULT_STORAGE_DRIVER,
      region: null,
      bucket: null,
      appId: null,
      endpoint: null,
      credentialIdEnv: vars.idEnv,
      credentialIdFingerprint: null,
      credentialKeyEnv: vars.keyEnv,
      secretConfigured: false,
      missing: [
        `STORAGE_DRIVER="${declared}" 取值非法，只能是 ${STORAGE_DRIVERS.join(' / ')}` +
          `（当前按默认 ${DEFAULT_STORAGE_DRIVER} 展示，但服务端未就绪）`,
      ],
    };
  }

  const driver: StorageDriver = resolved;
  const vars = DRIVER_VARS[driver];

  const region = readEnv(env, vars.region);
  const bucket = readEnv(env, vars.bucket);
  const appId = vars.appId ? readEnv(env, vars.appId) : '';
  // ⚠️ `aliyun-oss` **没有** endpoint 环境变量：端点由 region 派生（决策 A5）。
  const endpointEnv = vars.endpoint ? readEnv(env, vars.endpoint) : '';
  const endpoint =
    driver === 'aliyun-oss'
      ? region === ''
        ? ''
        : aliyunOssEndpoint(region)
      : endpointEnv;
  const idValue = readEnv(env, vars.idEnv);
  const keyValue = readEnv(env, vars.keyEnv);

  const missing: string[] = [];
  if (region === '') missing.push(`${vars.region} 未配置`);
  if (bucket === '') missing.push(`${vars.bucket} 未配置`);
  if (vars.appId && appId === '') missing.push(`${vars.appId} 未配置`);
  // ⚠️ `AWS_S3_ENDPOINT` 是**可选**的（不配 = AWS 官方端点），但**配了就必须合法**：
  //    形态错的端点会算出「签名合法、host 为空」的 URL（见 `isHttpEndpoint`），
  //    而那是在客户端请求时才炸的静默失败，所以在这里就让它进 `missing`
  //    （页面显示缺失项，`CosService` 也会按未配置处理 —— 不静默降级到官方端点）。
  //    `aliyun-oss` 的端点是派生值，不走这段校验（派生值恒为 `https://` + 非空 host）。
  if (vars.endpoint && endpointEnv !== '' && !isHttpEndpoint(endpointEnv)) {
    missing.push(
      `${vars.endpoint}="${endpointEnv}" 非法：必须写成 http(s)://host[:port]` +
        '（例如 http://minio.local:9000）',
    );
  }
  if (idValue === '') missing.push(`${vars.idEnv} 未配置`);
  if (keyValue === '') missing.push(`${vars.keyEnv} 未配置`);

  return {
    driver,
    region: region === '' ? null : region,
    bucket: bucket === '' ? null : bucket,
    appId: appId === '' ? null : appId,
    endpoint: endpoint === '' ? null : endpoint,
    credentialIdEnv: vars.idEnv,
    credentialIdFingerprint: fingerprintOf(idValue),
    credentialKeyEnv: vars.keyEnv,
    secretConfigured: keyValue !== '',
    missing,
  };
}
