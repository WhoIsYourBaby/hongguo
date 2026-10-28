import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EC } from '../constants/error-code.js';
import { BizException } from '../exceptions/biz.exception.js';
import type { CosService } from './cos.service.js';
import { StorageStatusService } from './storage-status.service.js';

/**
 * ⚠️ **不用真的 COS**：`CosService` 整体换成可编程的桩。
 *    探针的顺序、短路行为、错误摘要才是本文件的断言对象 ——
 *    真桶连通性由页面上的手工自检覆盖（那是运维动作，不是单测）。
 */

const FULL_COS: Record<string, string> = {
  COS_REGION: 'ap-guangzhou',
  COS_BUCKET: 'hongguo-1300000000',
  COS_APP_ID: '1300000000',
  COS_SECRET_ID: 'AKID-abcdefgh1234',
  COS_SECRET_KEY: 'super-secret-key-value',
};

const MANAGED = [
  ...Object.keys(FULL_COS),
  'STORAGE_DRIVER',
  'AWS_REGION',
  'AWS_S3_BUCKET',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'ALIYUN_OSS_REGION',
  'ALIYUN_OSS_BUCKET',
  'ALIYUN_OSS_ACCESS_KEY_ID',
  'ALIYUN_OSS_ACCESS_KEY_SECRET',
  'CDN_BASE',
  'PUBLIC_BASE_URL',
] as const;

/** `STORAGE_DRIVER=aliyun-oss` 的完整配置（端点是派生值，没有 env 入口） */
const FULL_ALIYUN: Record<string, string> = {
  STORAGE_DRIVER: 'aliyun-oss',
  ALIYUN_OSS_REGION: 'ap-southeast-1',
  ALIYUN_OSS_BUCKET: 'hongguo-media',
  ALIYUN_OSS_ACCESS_KEY_ID: 'LTAI5tExample1234',
  ALIYUN_OSS_ACCESS_KEY_SECRET: 'aliyun-secret-value',
};

function cosStub(over: Partial<Record<keyof CosService, unknown>> = {}) {
  const calls: string[] = [];
  const stub = {
    putObject: vi.fn(async () => void calls.push('put')),
    headObject: vi.fn(async () => {
      calls.push('head');
      return { size: 24 };
    }),
    getObject: vi.fn(async () => {
      calls.push('get');
      return Buffer.from('hongguo-storage-probe');
    }),
    deleteObject: vi.fn(async () => void calls.push('delete')),
    ...over,
  };
  return { stub: stub as unknown as CosService, calls, spies: stub };
}

function serviceWith(cos: CosService): StorageStatusService {
  return new StorageStatusService(cos);
}

beforeEach(() => {
  for (const k of MANAGED) delete process.env[k];
  Object.assign(process.env, FULL_COS);
});

afterEach(() => {
  for (const k of MANAGED) delete process.env[k];
});

describe('StorageStatusService · info', () => {
  it('把解析结果原样带出，并附上 CDN / 公网基址', () => {
    process.env['CDN_BASE'] = 'https://cdn.example.com';
    process.env['PUBLIC_BASE_URL'] = 'https://api.example.com';
    const cos = cosStub();
    const vo = serviceWith(cos.stub).info();

    expect(vo.driver).toBe('tencent-cos');
    expect(vo.driverEnv).toBeNull();
    expect(vo.ready).toBe(true);
    expect(vo.bucket).toBe('hongguo-1300000000');
    expect(vo.appId).toBe('1300000000');
    expect(vo.credentialIdFingerprint).toBe('…1234');
    expect(vo.secretConfigured).toBe(true);
    expect(vo.cdnBase).toBe('https://cdn.example.com');
    expect(vo.publicBaseUrl).toBe('https://api.example.com');
    expect(vo.driverSupported).toBe(true);
    expect(vo.editable).toBe(false);
    expect(vo.editableReason).toContain('环境变量');
  });

  it('⚠️ 序列化后不含任何密钥值', () => {
    const vo = serviceWith(cosStub().stub).info();
    expect(JSON.stringify(vo)).not.toContain('super-secret-key-value');
  });

  it('缺失时 ready=false，missing 透传', () => {
    delete process.env['COS_SECRET_KEY'];
    const vo = serviceWith(cosStub().stub).info();
    expect(vo.ready).toBe(false);
    expect(vo.missing).toEqual(['COS_SECRET_KEY 未配置']);
    expect(vo.secretConfigured).toBe(false);
  });

  it('STORAGE_DRIVER=aws-s3 时 driverSupported=true（S3 数据面 P2 已接入）', () => {
    process.env['STORAGE_DRIVER'] = 'aws-s3';
    const vo = serviceWith(cosStub().stub).info();
    expect(vo.driver).toBe('aws-s3');
    expect(vo.driverEnv).toBe('aws-s3');
    expect(vo.driverSupported).toBe(true);
  });

  it('⚠️ STORAGE_DRIVER 是非法值时 driverSupported 绝不报 true（回落口径不谎报）', () => {
    // ⚠️ 非法示例用 `aliyun-cos`（`aliyun-oss` 已是合法驱动，见下面那条）
    process.env['STORAGE_DRIVER'] = 'aliyun-cos';
    const vo = serviceWith(cosStub().stub).info();

    // 页面显示的 driver 是**回落**后的默认值（总得有东西可显示）……
    expect(vo.driver).toBe('tencent-cos');
    // ……但它只是显示用的：`STORAGE_DRIVER` 非法 = 服务端未就绪，
    // 报 true 会让后台页面显示「驱动已接入」而实际分派根本没发生
    expect(vo.driverEnv).toBe('aliyun-cos');
    expect(vo.driverSupported).toBe(false);
    expect(vo.ready).toBe(false);
    expect(vo.missing.join()).toContain('aliyun-cos');
  });

  it('⚠️ STORAGE_DRIVER=aliyun-oss → driverSupported=true，endpoint 是派生值', () => {
    for (const k of Object.keys(FULL_COS)) delete process.env[k];
    Object.assign(process.env, FULL_ALIYUN);

    const vo = serviceWith(cosStub().stub).info();

    expect(vo.driver).toBe('aliyun-oss');
    expect(vo.driverEnv).toBe('aliyun-oss');
    // 数据面已接入（IMPLEMENTED_DRIVERS 里登记了），页面按钮不能禁用
    expect(vo.driverSupported).toBe(true);
    expect(vo.ready).toBe(true);
    expect(vo.region).toBe('ap-southeast-1');
    expect(vo.bucket).toBe('hongguo-media');
    // OSS 桶名无 appid 后缀
    expect(vo.appId).toBeNull();
    // ⚠️ 端点**派生**、没有环境变量入口：`https://s3.oss-{region}.aliyuncs.com`
    expect(vo.endpoint).toBe('https://s3.oss-ap-southeast-1.aliyuncs.com');
    expect(vo.missing).toEqual([]);
  });
});

describe('StorageStatusService · check', () => {
  it('四步全过 → ok=true，顺序是 put → head → get → delete', async () => {
    const { stub, calls } = cosStub();
    const vo = await serviceWith(stub).check();

    expect(vo.ok).toBe(true);
    expect(calls).toEqual(['put', 'head', 'get', 'delete']);
    expect(vo.steps.map((s) => s.name)).toEqual(['put', 'head', 'get', 'delete']);
    expect(vo.steps.every((s) => s.ok)).toBe(true);
    expect(vo.probeKey.startsWith('__storage_probe__/')).toBe(true);
    expect(typeof vo.steps[0]!.ms).toBe('number');
  });

  it('⚠️ 往桶里写的内容与读回来的一致（否则不是"连通"，是"能写不能读"）', async () => {
    const put = vi.fn(async () => undefined);
    const get = vi.fn(async () => Buffer.from('别的东西'));
    const { stub } = cosStub({ putObject: put, getObject: get });
    const vo = await serviceWith(stub).check();

    expect(vo.ok).toBe(false);
    expect(vo.steps.find((s) => s.name === 'get')!.error).toContain('不一致');
  });

  it('⚠️ put 失败即短路：后续步骤标 skipped，不再发请求', async () => {
    const put = vi.fn(async () => {
      throw new Error('AccessDenied');
    });
    const head = vi.fn(async () => ({ size: 1 }));
    const del = vi.fn(async () => undefined);
    const { stub } = cosStub({ putObject: put, headObject: head, deleteObject: del });

    const vo = await serviceWith(stub).check();

    expect(vo.ok).toBe(false);
    expect(put).toHaveBeenCalledTimes(1);
    expect(head).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
    expect(vo.steps.find((s) => s.name === 'put')!.error).toContain('AccessDenied');
    expect(vo.steps.find((s) => s.name === 'head')!.error).toContain('跳过');
  });

  it('⚠️ put 成功但 delete 失败时 ok=false（说明凭证缺 DeleteObject，是真的没配好）', async () => {
    const del = vi.fn(async () => {
      throw new Error('Denied');
    });
    const { stub } = cosStub({ deleteObject: del });
    const vo = await serviceWith(stub).check();
    expect(vo.ok).toBe(false);
    expect(vo.steps.find((s) => s.name === 'delete')!.ok).toBe(false);
  });

  it('未配置时把 10414 的文案带进第一步的错误里（不是抛 500）', async () => {
    delete process.env['COS_SECRET_KEY'];
    const put = vi.fn(async () => {
      throw new BizException(EC.OBJECT_STORAGE_NOT_CONFIGURED);
    });
    const { stub } = cosStub({ putObject: put });
    const vo = await serviceWith(stub).check();
    expect(vo.ok).toBe(false);
    expect(vo.steps[0]!.error).toBe('对象存储未配置');
  });

  it('driver=aliyun-oss → 同样照常跑四步探针（S3 协议数据面已接入）', async () => {
    for (const k of Object.keys(FULL_COS)) delete process.env[k];
    Object.assign(process.env, FULL_ALIYUN);
    const { stub, calls } = cosStub();

    const vo = await serviceWith(stub).check();

    expect(vo.driver).toBe('aliyun-oss');
    expect(calls).toEqual(['put', 'head', 'get', 'delete']);
    expect(vo.ok).toBe(true);
  });

  it('driver=aws-s3 → **不再**抛 21508，而是照常跑四步探针（S3 数据面已接入）', async () => {
    process.env['STORAGE_DRIVER'] = 'aws-s3';
    const { stub, calls } = cosStub();

    const vo = await serviceWith(stub).check();

    // 判据是 `IMPLEMENTED_DRIVERS`（数据面集合）而不是 `STORAGE_DRIVERS`：
    // 只要 driver 已接入，自检就该跑 —— 曾经把它锁在 21508 上，
    // 等于让 AWS 部署**永远做不了连通性自检**（页面按钮也是禁用的）
    expect(vo.driver).toBe('aws-s3');
    expect(calls).toEqual(['put', 'head', 'get', 'delete']);
    expect(vo.steps.map((s) => s.name)).toEqual(['put', 'head', 'get', 'delete']);
    expect(vo.ok).toBe(true);
  });
});
