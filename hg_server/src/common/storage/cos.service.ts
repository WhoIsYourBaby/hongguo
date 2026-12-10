import { Injectable, Logger } from '@nestjs/common';

import { AwsS3Driver } from './aws-s3.driver.js';
import { IMPLEMENTED_DRIVERS, resolveStorageProfile } from './storage-profile.js';
import { TencentCosDriver, readCosConfig } from './tencent-cos.driver.js';

import {
  isS3CompatibleDriver,
  type CosObjectInfo,
  type ObjectStorage,
  type StorageDriver,
} from './storage.types.js';

// ② 供消费方使用 —— 导出名与原来完全一致（`CosConfig` / `CosObjectInfo` /
//    `StorageDriverConfig` 都定义在 `storage.types.ts`），所以 5 个消费方一字不改：
//    `upload.service.ts` 的 `import { CosService, type CosObjectInfo }`、
//    `upload.e2e-spec.ts` 的 `import { readCosConfig }`、`sts.service.ts`
//    的 `CosConfig` 引用，等等。
export type {
  CosConfig,
  CosObjectInfo,
  ObjectStorage,
  StorageDriverConfig,
} from './storage.types.js';
export { readCosConfig } from './tencent-cos.driver.js';

/**
 * 对象存储的**唯一入口**（DI 令牌 `CosService` 保留原名，消费方不改，
 * 见 `docs/s01-upload.md` 0.3）。
 *
 * ## 分派规则（决策 D1：一个部署环境固定一种云）
 *
 * 构造时按 `resolveStorageProfile()` 选 driver，**进程内不变**。
 * 运行中改 `STORAGE_DRIVER` 不生效 —— 这是刻意的：读一半旧一半新会产生
 * 「桶 A 写、桶 B 读」这种极难排查的状态（D4：改配置 + 重启才生效）。
 *
 * ⚠️ **`driver` 字段外泄给 `StsService` 与 `feedback-image` 做分流**：
 * 那两处的判据是「哪个云」，不是「哪个桶」，所以必须能问出来。
 *
 * ⚠️ **本类没有自己的实现** —— 全部行为在 `TencentCosDriver` / `AwsS3Driver`。
 *    它保留下来有两个理由：
 * 1. **5 个业务 Service 注入的是这个令牌**（`upload` / `user/play` /
 *    `user/search` / `user/content` / `user/interaction`），改名要动
 *    5 个文件 + 它们的 spec，收益为零。
 * 2. 读 env 这件事**属于进程级绑定**，不属于 driver ——
 *    driver 只认传进来的配置对象。
 */
@Injectable()
export class CosService implements ObjectStorage {
  private readonly logger = new Logger(CosService.name);
  private readonly impl: ObjectStorage;

  /** 由 `impl` 代理出来，供 `StsService` / `feedback-image` 分流 */
  readonly driver: StorageDriver;

  constructor() {
    const profile = resolveStorageProfile();
    this.driver = profile.driver;

    // ⚠️ **响亮失败：登记了驱动名、却没有数据面实现。**
    //    `STORAGE_DRIVERS` 是「允许的驱动」，`IMPLEMENTED_DRIVERS` 是「真的能分派到
    //    一份实现的驱动」—— 只有后者被登记时才能往下走。少了这道闸，
    //    未接实现的新 driver 会**静默落进下面的 COS 分支**：进程正常启动、
    //    页面显示新驱动、上传却全部打到 COS（或反过来），全程没有任何报错。
    //    这是编码错误（忘了接实现），不是环境错误，所以直接抛、不降级。
    if (!IMPLEMENTED_DRIVERS.includes(profile.driver)) {
      throw new Error(
        `存储驱动 "${profile.driver}" 已在 STORAGE_DRIVERS 登记，但数据面未接入：` +
          `要么在 CosService 里接上实现，要么把它从 IMPLEMENTED_DRIVERS / STORAGE_DRIVERS 里去掉`,
      );
    }

    if (isS3CompatibleDriver(profile.driver)) {
      // ⚠️ **`driver` 显式传给 driver 构造**：配置不完整时 config 是 `null`，
      //    但「当前是哪个 S3 协议 driver」仍必须答对 —— 否则未配置的阿里云
      //    部署会被报成 `aws-s3`（页面 / 日志全在说另一朵云）。
      // ⚠️ 密钥按 **profile 给出的变量名**读（`AWS_*` / `ALIYUN_OSS_*`）——
      //    不在这里写死任何一组，换云时漏改会「读错密钥 → 全部 403」。
      this.impl = new AwsS3Driver(
        profile.driver,
        profile.missing.length === 0 && profile.region && profile.bucket
          ? {
              driver: profile.driver,
              region: profile.region,
              bucket: profile.bucket,
              accessKeyId: readEnv(profile.credentialIdEnv),
              secretAccessKey: readEnv(profile.credentialKeyEnv),
              endpoint: profile.endpoint ?? '',
            }
          : null,
      );
    } else {
      this.impl = new TencentCosDriver(readCosConfig());
    }

    if (!this.impl.configured) {
      // ⚠️ 不抛错。**本地开发没配桶是常态**，启动就崩会逼着所有人先配好
      //    对象存储才能跑任何一个接口。改由调用时抛 `10414`（见各 driver 的
      //    `assertConfigured`），只让真正需要对象存储的接口报错。
      //    生产环境另有一道：`bootstrap.ts` 的 assertProductionConfig 直接拒绝启动。
      this.logger.warn(
        `对象存储未配置（driver=${profile.driver}，缺失：${profile.missing.join('、') || '未知'}），` +
          '需要对象存储的接口将返回 10414',
      );
    }
  }

  get region(): string {
    return this.impl.region;
  }

  get bucket(): string {
    return this.impl.bucket;
  }

  /** ⚠️ 仅 `tencent-cos` 有值：它是 `qcs::` 资源的桶名后缀（见 `StsService`） */
  get appId(): string {
    return this.impl instanceof TencentCosDriver ? this.impl.appId : '';
  }

  /**
   * 访问端点。S3 协议 driver 才可能有值：
   * · `aws-s3` → 自定义端点（MinIO / R2），空串 = AWS 官方端点；
   * · `aliyun-oss` → **派生值** `https://s3.oss-{region}.aliyuncs.com`（恒非空）；
   * · `tencent-cos` → 恒空串。
   *
   * ⚠️ 消费方是 `StsService.signPresignedPost`：预签名 POST 的 host / scheme /
   * path-style 全由它经 `resolveS3Target` 推导 —— 与 `AwsS3Driver` 的 GET
   * 预签名、`feedback-image` 的允许宿主**共用同一份寻址**（漂移的表现是
   * 「能下载、直传 404」）。
   */
  get endpoint(): string {
    return this.impl instanceof AwsS3Driver ? this.impl.endpoint : '';
  }

  get configured(): boolean {
    return this.impl.configured;
  }

  getSignedUrl(key: string, expires?: number): string {
    return this.impl.getSignedUrl(key, expires);
  }

  getObject(key: string, opts: { maxBytes?: number } = {}): Promise<Buffer> {
    return this.impl.getObject(key, opts);
  }

  tryGetObject(key: string, opts: { maxBytes?: number } = {}): Promise<Buffer | null> {
    return this.impl.tryGetObject(key, opts);
  }

  listObjects(prefix: string): Promise<CosObjectInfo[]> {
    return this.impl.listObjects(prefix);
  }

  headObject(key: string): Promise<{ size: number } | null> {
    return this.impl.headObject(key);
  }

  putObject(key: string, body: Buffer | string, contentType?: string): Promise<void> {
    return this.impl.putObject(key, body, contentType);
  }

  deleteObject(key: string): Promise<void> {
    return this.impl.deleteObject(key);
  }
}

/** 读环境变量并 trim（与 `storage-profile.ts` 的判空口径同源） */
function readEnv(name: string): string {
  return (process.env[name] ?? '').trim();
}
