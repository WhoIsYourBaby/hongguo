import { randomBytes } from 'node:crypto';

import { Injectable } from '@nestjs/common';

import { EC } from '../constants/error-code.js';
import { BizException } from '../exceptions/biz.exception.js';
import { CosService } from './cos.service.js';
import {
  IMPLEMENTED_DRIVERS,
  readStorageDriver,
  resolveStorageProfile,
  type StorageDriver,
} from './storage-profile.js';

/** 探针对象里写的字节。⚠️ 与 `get` 步的比对必须用同一个常量，不许两处各写一遍 */
const PROBE_BODY = 'hongguo-storage-probe';

/** 探针对象的前缀。可读性 + 便于运维在桶里一眼认出「这是自检留下的」 */
const PROBE_PREFIX = '__storage_probe__/';

export interface StorageInfoVo {
  driver: StorageDriver;
  /** `STORAGE_DRIVER` 原样回显；`null` = 未设（走默认） */
  driverEnv: string | null;
  ready: boolean;
  region: string | null;
  bucket: string | null;
  appId: string | null;
  endpoint: string | null;
  credentialIdEnv: string;
  credentialIdFingerprint: string | null;
  credentialKeyEnv: string;
  /** ⚠️ 密钥值**永不**出现在本结构里 */
  secretConfigured: boolean;
  missing: string[];
  cdnBase: string | null;
  publicBaseUrl: string | null;
  /**
   * 该 driver 的数据面是否已接入。判据是 `storage-profile.ts` 的
   * `IMPLEMENTED_DRIVERS`（**不是**「允许的驱动」`STORAGE_DRIVERS`）——
   * 两者混用会让新接上的 driver 被谎报成 `false`，页面按钮被禁用。
   */
  driverSupported: boolean;
  /** 本页是否允许改配置。P0 恒 `false`（D1 + D5：配置来自环境变量） */
  editable: boolean;
  editableReason: string | null;
}

export interface StorageCheckStepVo {
  name: 'put' | 'head' | 'get' | 'delete';
  ok: boolean;
  ms: number;
  error: string | null;
}

export interface StorageCheckVo {
  ok: boolean;
  driver: StorageDriver;
  probeKey: string;
  steps: StorageCheckStepVo[];
}

/**
 * 对象存储的**状态与自检** —— 只服务后台 `/#/system/cos` 页面。
 *
 * ## 与 `CosService` 的分工
 *
 * | | 职责 |
 * |---|---|
 * | `CosService` | 业务读写（上传校验、播放改写、封面签名） |
 * | 本服务 | **诊断**：当前生效配置是什么、四项自检过不过 |
 *
 * ⚠️ `info()` **不读 `CosService` 的构造快照**，而是每次现读进程环境 ——
 * 状态页的用途就是「和部署配置核对」，读快照反而会把「改了 env 没重启」
 * 这件事故意藏起来。真要生效仍需重启（`CosService` 构造时读一次，D4）。
 *
 * ⚠️ `info()` 是**同步**的：它只读环境变量，不碰网络。页面刷新不该等 IO。
 */
@Injectable()
export class StorageStatusService {
  constructor(private readonly cos: CosService) {}

  info(): StorageInfoVo {
    const profile = resolveStorageProfile();

    // ⚠️ **`STORAGE_DRIVER` 非法时 `driverSupported` 必须是 `false`。**
    //    `resolveStorageProfile` 对非法值会**回落**成默认 driver（页面总得有东西
    //    可显示，见它的说明），而默认 driver 恰好是已接入的那个 —— 只看
    //    `profile.driver` 会把 `STORAGE_DRIVER=aliyun-cos` 的部署报成
    //    「驱动已接入」（生产启动断言已经拒了它；非生产则显示了骗人的状态）。
    //    「什么算合法」只由 `readStorageDriver` 判定，这里不另写一份。
    const declaredDriver = readStorageDriver();

    return {
      driver: profile.driver,
      driverEnv: (process.env['STORAGE_DRIVER'] ?? '').trim() || null,
      ready: profile.missing.length === 0,
      region: profile.region,
      bucket: profile.bucket,
      appId: profile.appId,
      endpoint: profile.endpoint,
      credentialIdEnv: profile.credentialIdEnv,
      credentialIdFingerprint: profile.credentialIdFingerprint,
      credentialKeyEnv: profile.credentialKeyEnv,
      secretConfigured: profile.secretConfigured,
      missing: profile.missing,
      cdnBase: (process.env['CDN_BASE'] ?? '').trim() || null,
      publicBaseUrl: (process.env['PUBLIC_BASE_URL'] ?? '').trim() || null,
      driverSupported:
        declaredDriver !== null && IMPLEMENTED_DRIVERS.includes(profile.driver),
      editable: false,
      editableReason:
        '存储配置由环境变量提供（一个部署环境固定一种云）。要换驱动 / 换桶请改部署环境变量并重启服务。',
    };
  }

  /**
   * 连通性自检：**写 → 读元信息 → 读内容 → 删**。
   *
   * ⚠️ **四步缺一不可**，且顺序固定：
   * · 只 `put` 不 `get` → 签出去的凭证可能「能写不能读」而毫无察觉
   * · 只 `get` 不 `delete` → 权限不足会留下垃圾对象（且删不掉）
   * · 只 `head` 不 `get` → 只证明元数据可达，不证明内容可读
   *
   * ⚠️ **一步失败即短路**，后续步骤标 `skipped`：拿已失败的环境继续跑
   * 只会产出三条同因噪音（真实事故里这会把「凭证过期」淹没）。
   *
   * ⚠️ **不抛 `21506`**：自检失败是**正常结果**（配置错就是该失败），
   * 页面上要逐步骤展示；只有「驱动压根没接入」（21508）才是错误 ——
   * 判据是 `IMPLEMENTED_DRIVERS`（数据面集合），不是 `STORAGE_DRIVERS`
   * （允许的驱动集合）：两者混用会把**已接入**的驱动（`aws-s3`）误锁在 21508 上。
   */
  async check(): Promise<StorageCheckVo> {
    const { driver } = resolveStorageProfile();

    if (!IMPLEMENTED_DRIVERS.includes(driver)) {
      throw new BizException(
        EC.STORAGE_DRIVER_UNSUPPORTED,
        `存储驱动 ${driver} 的读写尚未接入` +
          `（已接入：${IMPLEMENTED_DRIVERS.join(' / ')}）`,
      );
    }

    // 时间戳 + 随机后缀：并发自检不会互相覆盖，审计里也能对上具体一次
    const probeKey = `${PROBE_PREFIX}${Date.now()}-${randomBytes(4).toString('hex')}.txt`;
    const steps: StorageCheckStepVo[] = [];

    const task: Array<[StorageCheckStepVo['name'], () => Promise<void>]> = [
      ['put', async () => void (await this.cos.putObject(probeKey, PROBE_BODY, 'text/plain'))],
      [
        'head',
        async () => {
          const head = await this.cos.headObject(probeKey);
          if (head === null) throw new Error('对象写进去了但 HEAD 取不到');
        },
      ],
      [
        'get',
        async () => {
          const body = await this.cos.getObject(probeKey);
          if (body.toString('utf8') !== PROBE_BODY) {
            throw new Error('读回来的内容与写入不一致（可能命中了同名旧对象或走了错误的桶）');
          }
        },
      ],
      ['delete', async () => void (await this.cos.deleteObject(probeKey))],
    ];

    let broken = false;
    for (const [name, run] of task) {
      if (broken) {
        steps.push({ name, ok: false, ms: 0, error: '前一步失败，已跳过' });
        continue;
      }
      const startedAt = Date.now();
      try {
        await run();
        steps.push({ name, ok: true, ms: Date.now() - startedAt, error: null });
      } catch (e) {
        broken = true;
        steps.push({
          name,
          ok: false,
          ms: Date.now() - startedAt,
          error: e instanceof Error ? e.message : String(e),
        });
      }
    }

    return { ok: steps.every((s) => s.ok), driver, probeKey, steps };
  }
}
