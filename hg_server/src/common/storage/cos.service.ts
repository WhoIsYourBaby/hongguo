import { Injectable, Logger } from '@nestjs/common';

import { TencentCosDriver, readCosConfig } from './tencent-cos.driver.js';

// ② 供消费方使用 —— 导出名与原来完全一致（`CosConfig` 原本就定义在本文件，
//    `CosObjectInfo` 亦然），所以 5 个消费方一字不改：
//    `upload.service.ts` 的 `import { CosService, type CosObjectInfo }`、
//    `upload.e2e-spec.ts` 的 `import { readCosConfig }`、`sts.service.ts`
//    的 `CosConfig` 引用，等等。
//
//    ⚠️ P1-2 搬移后 `CosConfig` 与 `readCosConfig` 的实现都落在
//    `tencent-cos.driver.ts`，这里只是 re-export；`CosConfig` 走
//    `storage.types.js`（P1-1 起类型就定义在那里，零 import），
//    `readCosConfig` 走本行上面的 import。
export type {
  CosConfig,
  CosObjectInfo,
  ObjectStorage,
  StorageDriverConfig,
} from './storage.types.js';
export { readCosConfig } from './tencent-cos.driver.js';

/**
 * COS 客户端的 **DI 令牌**（`@Global` 的 `CommonModule` 提供）。
 *
 * ⚠️ P1 之后本类**没有自己的实现** —— 全部行为在 `TencentCosDriver`。
 *    它保留下来有两个理由：
 *
 * 1. **5 个业务 Service 注入的是这个令牌**（`upload` / `user/play` /
 *    `user/search` / `user/content` / `user/interaction`），改名要动
 *    5 个文件 + 它们的 spec，收益为零。
 * 2. `readCosConfig()` 读 env 这件事**属于进程级绑定**，不属于 driver ——
 *    driver 只认传进来的配置对象（P2 要按 profile 造不同 driver）。
 *
 * ⚠️ 环境变量在**构造时**读一次。运行中变更不会生效，这是刻意的：
 * 读一半旧一半新会产生「桶 A 写、桶 B 读」这种极难排查的状态（D4：重启生效）。
 */
@Injectable()
export class CosService extends TencentCosDriver {
  // ⚠️ 字段名**不能**叫 `logger`：基类 `TencentCosDriver` 已有同名 `private`
  //    字段，派生类再声明一个会报 TS2415（"separate declarations of a private
  //    property"）。context 仍是 `CosService`，所以告警日志的格式与 P1 之前一致。
  private readonly shellLogger = new Logger(CosService.name);

  constructor() {
    super(readCosConfig());

    if (!this.configured) {
      // ⚠️ 不抛错。**本地开发没配桶是常态**，启动就崩会逼着所有人先配 COS 才能
      //    跑任何一个接口。改由调用时抛 `10414`（见 `assertConfigured`），
      //    只让真正需要对象存储的接口报错。
      //    生产环境另有一道：`bootstrap.ts` 的 assertProductionConfig 直接拒绝启动。
      this.shellLogger.warn(
        'COS 未配置（COS_REGION / COS_BUCKET / COS_APP_ID / COS_SECRET_ID / COS_SECRET_KEY 需全部就位），' +
          '需要对象存储的接口将返回 10414',
      );
    }
  }
}
