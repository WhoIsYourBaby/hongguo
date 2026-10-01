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

/** 九个必填项 —— 与 `bootstrap.ts` 的清单一一对应（CDN 是可选的） */
const REQUIRED = [
  'COS_BUCKET',
  'COS_REGION',
  'COS_APP_ID',
  'COS_SECRET_ID',
  'COS_SECRET_KEY',
  'STS_SECRET_ID',
  'STS_SECRET_KEY',
  // ⚠️ `CDN_BASE` / `CDN_AUTH_KEY` **不在必填清单里** —— CDN 是可选的，
  //    没配时切片走 COS 预签名（见 `common/play/slice-url.ts`）
  'PUBLIC_BASE_URL',
] as const;

function envWithout(...keys: string[]): NodeJS.ProcessEnv {
  const env = { ...FULL };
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
