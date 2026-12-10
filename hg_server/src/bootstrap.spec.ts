import { describe, expect, it } from 'vitest';

import { assertProductionConfig } from './bootstrap.js';

/**
 * `assertProductionConfig` 单测。
 *
 * ⚠️ **补的是一个真实的覆盖空洞**（review 发现）：此前全仓库没有一条测试
 * 引用过这个函数，而它是「生产环境带着不完整配置上线」的唯一一道闸。
 * 漏配的表现是**静默的** —— 切片全 403、密钥取不到、上传全 10414，
 * 都要等线上出问题才发现。
 */

/** 一份「生产环境该有的」完整配置 */
const FULL: NodeJS.ProcessEnv = {
  NODE_ENV: 'production',
  COS_BUCKET: 'hongguo-1300000000',
  COS_REGION: 'ap-guangzhou',
  COS_APP_ID: '1300000000',
  COS_SECRET_ID: 'id',
  COS_SECRET_KEY: 'key',
  STS_SECRET_ID: 'sts-id',
  STS_SECRET_KEY: 'sts-key',
  CDN_BASE: 'https://cdn.example.com',
  CDN_AUTH_KEY: 'cdn-key',
  PUBLIC_BASE_URL: 'https://api.example.com',
};

/** 六个必填项 —— 与 `bootstrap.ts` 的清单一一对应（`STS_*` 与 CDN 都是可选的） */
const REQUIRED = [
  'COS_BUCKET',
  'COS_REGION',
  'COS_APP_ID',
  'COS_SECRET_ID',
  'COS_SECRET_KEY',
  // ⚠️ `CDN_BASE` / `CDN_AUTH_KEY` **不在必填清单里** —— CDN 是可选的，
  //    没配时切片走 COS 预签名（见 `common/play/slice-url.ts`）
  'PUBLIC_BASE_URL',
] as const;

function envWithout(...keys: string[]): NodeJS.ProcessEnv {
  const env = { ...FULL };
  for (const k of keys) delete env[k];
  return env;
}

/** `STORAGE_DRIVER=aws-s3` 的完整生产配置（COS_* 一个都不给：这就是「海外部署」） */
const FULL_AWS: NodeJS.ProcessEnv = {
  NODE_ENV: 'production',
  PUBLIC_BASE_URL: 'https://api.example.com',
  STORAGE_DRIVER: 'aws-s3',
  AWS_REGION: 'ap-northeast-1',
  AWS_S3_BUCKET: 'hongguo-media',
  AWS_ACCESS_KEY_ID: 'AKIA',
  AWS_SECRET_ACCESS_KEY: 'secret',
};

/**
 * AWS 分支的必填项 —— 与 `bootstrap.ts` 里 `driver === 'aws-s3'` 的清单一一对应。
 *
 * ⚠️ **只加常量是不够的**：它是 `it.each` 的入参，逐项删一个就会红。
 * 先前 AWS 侧只有一条手写用例（只覆盖 `AWS_S3_BUCKET`），
 * 于是把 `AWS_REGION` / `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`
 * 从断言清单里删掉**不会有任何用例变红** —— 生产环境会带着残缺配置起来，
 * 表现是「上传 10414 / 读不了 m3u8」，而且只在真桶上暴露。
 */
const AWS_REQUIRED = [
  'AWS_REGION',
  'AWS_S3_BUCKET',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
] as const;

function awsEnvWithout(...keys: string[]): NodeJS.ProcessEnv {
  const env = { ...FULL_AWS };
  for (const k of keys) delete env[k];
  return env;
}

/** `STORAGE_DRIVER=aliyun-oss` 的完整生产配置（COS_* / AWS_* 一个都不给） */
const FULL_ALIYUN: NodeJS.ProcessEnv = {
  NODE_ENV: 'production',
  PUBLIC_BASE_URL: 'https://api.example.com',
  STORAGE_DRIVER: 'aliyun-oss',
  ALIYUN_OSS_REGION: 'ap-southeast-1',
  ALIYUN_OSS_BUCKET: 'hongguo-media',
  ALIYUN_OSS_ACCESS_KEY_ID: 'LTAI5tExample1234',
  ALIYUN_OSS_ACCESS_KEY_SECRET: 'aliyun-secret',
};

/**
 * 阿里云分支的必填项 —— 与 `bootstrap.ts` 里 `driver === 'aliyun-oss'` 的清单
 * 一一对应。⚠️ **只加常量不够**：它是 `it.each` 的入参，逐项删一个就会红；
 * 手写单个用例会漏掉其余三项（AWS 侧就踩过这个坑）。
 */
const ALIYUN_REQUIRED = [
  'ALIYUN_OSS_REGION',
  'ALIYUN_OSS_BUCKET',
  'ALIYUN_OSS_ACCESS_KEY_ID',
  'ALIYUN_OSS_ACCESS_KEY_SECRET',
] as const;

function aliyunEnvWithout(...keys: string[]): NodeJS.ProcessEnv {
  const env = { ...FULL_ALIYUN };
  for (const k of keys) delete env[k];
  return env;
}

describe('assertProductionConfig', () => {
  it('配置齐全 → 不抛', () => {
    expect(() => assertProductionConfig(FULL)).not.toThrow();
  });

  describe('⚠️ 每一项都是必需的（参数化，漏加一项就会红）', () => {
    it.each(REQUIRED)('缺 %s → 抛错，且错误信息里点名了它', (key) => {
      let caught: Error | null = null;
      try {
        assertProductionConfig(envWithout(key));
      } catch (e) {
        caught = e as Error;
      }
      expect(caught, `缺 ${key} 时没有抛错`).not.toBeNull();
      expect(caught!.message).toContain(key);
    });

    it('缺多项 → 一次性列全（不是报一个改一个）', () => {
      let caught: Error | null = null;
      try {
        assertProductionConfig(envWithout('COS_BUCKET', 'PUBLIC_BASE_URL'));
      } catch (e) {
        caught = e as Error;
      }
      expect(caught!.message).toContain('COS_BUCKET');
      expect(caught!.message).toContain('PUBLIC_BASE_URL');
    });
  });

  describe('⚠️ 空值口径必须与消费方同源（trim）', () => {
    /**
     * `CosService` 构造时是 `.trim()` 过的。断言若用 `!env[k]` 判空，
     * `COS_BUCKET=" "` 会**通过启动断言** —— 生产环境成功启动，
     * 然后所有需要对象存储的接口返回 10414。这正是这条断言想避免的状态。
     */
    it.each(REQUIRED)('%s 全是空格 → 视为缺失', (key) => {
      const env = { ...FULL, [key]: '   ' };
      expect(() => assertProductionConfig(env), `${key} 全空格却放行了`).toThrow();
    });

    it('空串 → 视为缺失', () => {
      expect(() => assertProductionConfig({ ...FULL, COS_BUCKET: '' })).toThrow();
    });
  });

  describe('只对生产环境生效', () => {
    it.each(['development', 'test', 'staging'] as const)(
      '%s 环境缺配置也放行（本地开发不该被拦住）',
      (nodeEnv) => {
        const env = { ...envWithout(...REQUIRED), NODE_ENV: nodeEnv };
        expect(() => assertProductionConfig(env)).not.toThrow();
      },
    );

    it('⚠️ NODE_ENV 缺失 → 抛错（读不出环境就不能假设它不是生产）', () => {
      // `readAppEnv` 拒绝未设置的值，这正是要的行为：
      // 静默当成非生产会让全部生产断言失效
      const env = { ...FULL };
      delete env['NODE_ENV'];
      expect(() => assertProductionConfig(env)).toThrow(/NODE_ENV/);
    });

    it('⚠️ NODE_ENV 拼错（prod）→ 抛错，不静默降级', () => {
      expect(() =>
        assertProductionConfig({ ...FULL, NODE_ENV: 'prod' }),
      ).toThrow(/NODE_ENV/);
    });
  });
});

describe('assertProductionConfig · 按 driver 断言（2026-10-13）', () => {
  it('driver 未设 → 仍要求 COS_* 五项（现有部署行为不变）', () => {
    const env = { ...FULL, COS_BUCKET: '' };
    expect(() => assertProductionConfig(env)).toThrow(/COS_BUCKET/);
  });

  it('driver=aws-s3 → 要求 AWS_* 四项，**不**要求 COS_*', () => {
    expect(() => assertProductionConfig(FULL_AWS)).not.toThrow();
  });

  it('driver=aws-s3 但缺 AWS_S3_BUCKET → 报 AWS_S3_BUCKET（不是 COS_BUCKET）', () => {
    expect(() => assertProductionConfig(awsEnvWithout('AWS_S3_BUCKET'))).toThrow(
      /AWS_S3_BUCKET/,
    );
  });

  it('⚠️ STORAGE_DRIVER 写了非法值 → 生产拒绝启动（不许静默按默认起）', () => {
    // ⚠️ 非法示例用 `aliyun-cos`（`aliyun-oss` 已是合法驱动，见下面阿里云那组）
    const env = { ...FULL, STORAGE_DRIVER: 'aliyun-cos' };
    expect(() => assertProductionConfig(env)).toThrow(/STORAGE_DRIVER/);
  });

  it('非生产环境一律不拦', () => {
    expect(() =>
      assertProductionConfig({ NODE_ENV: 'development', STORAGE_DRIVER: 'aliyun-cos' }),
    ).not.toThrow();
  });

  describe('⚠️ 阿里云 OSS 分支（aliyun-oss）', () => {
    it('driver=aliyun-oss → 要求 ALIYUN_OSS_* 四项，**不**要求 COS_* / AWS_* / STS_* / CDN_*', () => {
      // 端点由 region 派生（无环境变量入口）、直传走预签名 POST（无 STS）、
      // CDN 鉴权适配不在本期 —— 这四项齐了就该放行
      expect(() => assertProductionConfig(FULL_ALIYUN)).not.toThrow();
    });

    it.each(ALIYUN_REQUIRED)('缺 %s → 抛错，且错误信息里点名了它', (key) => {
      let caught: Error | null = null;
      try {
        assertProductionConfig(aliyunEnvWithout(key));
      } catch (e) {
        caught = e as Error;
      }
      expect(caught, `缺 ${key} 时没有抛错`).not.toBeNull();
      expect(caught!.message).toContain(key);
      // 不连带刷别的云的缺失项（错因要一眼可见）
      expect(caught!.message).not.toContain('COS_BUCKET');
      expect(caught!.message).not.toContain('AWS_S3_BUCKET');
    });

    it.each(ALIYUN_REQUIRED)('%s 全是空格 → 视为缺失（trim 口径与消费方同源）', (key) => {
      const env = { ...FULL_ALIYUN, [key]: '   ' };
      expect(() => assertProductionConfig(env), `${key} 全空格却放行了`).toThrow();
    });

    it('⚠️ 缺两项 → 一次性列全（不是报一个改一个）', () => {
      let caught: Error | null = null;
      try {
        assertProductionConfig(
          aliyunEnvWithout('ALIYUN_OSS_BUCKET', 'ALIYUN_OSS_ACCESS_KEY_SECRET'),
        );
      } catch (e) {
        caught = e as Error;
      }
      expect(caught!.message).toContain('ALIYUN_OSS_BUCKET');
      expect(caught!.message).toContain('ALIYUN_OSS_ACCESS_KEY_SECRET');
    });
  });

  describe('⚠️ AWS 分支：每一项都是必需的（与 COS 侧同形，缺一项就红）', () => {
    it.each(AWS_REQUIRED)('缺 %s → 抛错，且错误信息里点名了它', (key) => {
      let caught: Error | null = null;
      try {
        assertProductionConfig(awsEnvWithout(key));
      } catch (e) {
        caught = e as Error;
      }
      expect(caught, `缺 ${key} 时没有抛错`).not.toBeNull();
      expect(caught!.message).toContain(key);
    });

    it.each(AWS_REQUIRED)('%s 全是空格 → 视为缺失', (key) => {
      const env = { ...FULL_AWS, [key]: '   ' };
      expect(() => assertProductionConfig(env), `${key} 全空格却放行了`).toThrow();
    });
  });

  describe('⚠️ 「配了但非法」的项也要拦（静态清单查不出它们）', () => {
    /**
     * ⚠️ 这段钉的是一个**真实缺口**（review 时实测发现）：
     * `assertProductionConfig` 原来只看静态 `required` 清单，而
     * `AWS_S3_ENDPOINT` 是**可选**变量、不在清单里 —— 于是它写错时生产
     * **照样成功启动**，然后 `CosService` 判 unconfigured，所有需要对象存储的
     * 接口返回 `10414`。那正是本函数存在的理由（宁可起不来）。
     */
    it('⚠️ AWS_S3_ENDPOINT 漏写 scheme → 生产拒绝启动，并点名它', () => {
      const env: NodeJS.ProcessEnv = {
        ...FULL_AWS,
        AWS_S3_ENDPOINT: 'minio.local:9000',
      };
      expect(() => assertProductionConfig(env)).toThrow(/AWS_S3_ENDPOINT/);
    });

    it('AWS_S3_ENDPOINT 合法（http://host:port）→ 放行', () => {
      const env: NodeJS.ProcessEnv = {
        ...FULL_AWS,
        AWS_S3_ENDPOINT: 'http://minio.local:9000',
      };
      expect(() => assertProductionConfig(env)).not.toThrow();
    });

    it('⚠️ 非生产环境仍然一律不拦（这条新拦截不许把 development 也拦下）', () => {
      expect(() =>
        assertProductionConfig({
          NODE_ENV: 'development',
          STORAGE_DRIVER: 'aws-s3',
          AWS_REGION: 'ap-northeast-1',
          AWS_S3_BUCKET: 'b',
          AWS_ACCESS_KEY_ID: 'id',
          AWS_SECRET_ACCESS_KEY: 'key',
          AWS_S3_ENDPOINT: 'minio.local:9000',
          PUBLIC_BASE_URL: 'http://localhost:3200',
        }),
      ).not.toThrow();
    });
  });
});
