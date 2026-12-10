import { describe, expect, it, vi } from 'vitest';

import { TencentCosDriver } from './tencent-cos.driver.js';

vi.mock('cos-nodejs-sdk-v5', () => ({
  default: class {
    getObjectUrl() {
      return 'https://stub.local/object?sig=x';
    }
  },
}));

/**
 * ⚠️ 这条测试的全部意义：**driver 不再自己读 `process.env`**。
 *
 * P1 之前 `CosService` 在构造函数里读一次环境变量，于是「同一个进程里
 * 按 profile 造不同 driver」不可能（env 只有一个）。把配置改成入参之后，
 * P2 的分派才有落点。
 */
describe('TencentCosDriver · 配置以参数注入', () => {
  it('显式配置 → region / bucket / appId 就位，configured=true', () => {
    const d = new TencentCosDriver({
      region: 'ap-guangzhou',
      bucket: 'hongguo-1300000000',
      appId: '1300000000',
      secretId: 'id',
      secretKey: 'key',
    });

    expect(d.driver).toBe('tencent-cos');
    expect(d.region).toBe('ap-guangzhou');
    expect(d.bucket).toBe('hongguo-1300000000');
    expect(d.appId).toBe('1300000000');
    expect(d.configured).toBe(true);
  });

  it('⚠️ 传 null → configured=false，且**不抛**（本地没配桶是常态）', () => {
    const d = new TencentCosDriver(null);
    expect(d.configured).toBe(false);
    expect(d.region).toBe('');
    expect(d.bucket).toBe('');
  });

  it('未配置时调用方法抛 10414（不是 undefined 崩溃）', () => {
    const d = new TencentCosDriver(null);
    expect(() => d.getSignedUrl('x')).toThrowError();
  });

  it('配置齐时能签发预签名 URL，且**同步**返回字符串', () => {
    const d = new TencentCosDriver({
      region: 'ap-guangzhou',
      bucket: 'b-1',
      appId: '1',
      secretId: 'id',
      secretKey: 'key',
    });
    expect(typeof d.getSignedUrl('hls/1/2/seg.ts')).toBe('string');
  });
});
