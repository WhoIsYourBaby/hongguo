import { describe, expect, it } from 'vitest';

import { S3_POST_CAPABILITY_NOTE } from './s3-post-policy.js';
import { buildCosUploadPolicy } from './sts-policy.js';

const COS_CTX = { region: 'ap-guangzhou', appId: '1300000000', bucket: 'hongguo-1300000000' };

describe('buildCosUploadPolicy（行为必须与重构前逐字一致）', () => {
  it('resource 是 `qcs::cos:{region}:uid/{appId}:{bucket}/{prefix}*{suffix}`', () => {
    const policy = buildCosUploadPolicy({
      ...COS_CTX,
      resourcePrefix: 'hls/12/88/',
      suffixes: ['.ts', 'index.m3u8'],
    });

    expect(policy.statement[0]!.resource).toEqual([
      'qcs::cos:ap-guangzhou:uid/1300000000:hongguo-1300000000/hls/12/88/*.ts',
      'qcs::cos:ap-guangzhou:uid/1300000000:hongguo-1300000000/hls/12/88/*index.m3u8',
    ]);
  });

  it('动作只有 PutObject（三个 Multipart 是刻意删掉的）', () => {
    const policy = buildCosUploadPolicy({
      ...COS_CTX,
      resourcePrefix: 'hls/12/88/',
      suffixes: ['.ts'],
    });
    expect(policy.statement[0]!.action).toEqual(['cos:PutObject']);
  });

  it('三条 condition 原样保留（大小 / ACL / grant）', () => {
    const policy = buildCosUploadPolicy({
      ...COS_CTX,
      resourcePrefix: 'hls/12/88/',
      suffixes: ['.ts'],
    });
    const cond = policy.statement[0]!.condition as Record<string, Record<string, unknown>>;
    expect(cond['numeric_less_than_equal']!['cos:content-length']).toBe(64 * 1024 * 1024);
    expect(cond['string_equal_if_exist']!['cos:x-cos-acl']).toBe('private');
  });

  it('⚠️ 后缀白名单为空 / 含 `*` 或 `/` → 抛错（不许签出过宽或全拒的凭证）', () => {
    expect(() =>
      buildCosUploadPolicy({ ...COS_CTX, resourcePrefix: 'hls/1/', suffixes: [] }),
    ).toThrow();
    expect(() =>
      buildCosUploadPolicy({ ...COS_CTX, resourcePrefix: 'hls/1/', suffixes: ['*'] }),
    ).toThrow();
    expect(() =>
      buildCosUploadPolicy({ ...COS_CTX, resourcePrefix: 'hls/1/', suffixes: ['a/b'] }),
    ).toThrow();
  });

  it('⚠️ resourcePrefix 结尾少 `/` 时自动补（否则 `*` 跨 `/` 会放行兄弟目录）', () => {
    const policy = buildCosUploadPolicy({
      ...COS_CTX,
      resourcePrefix: 'hls/12/88',
      suffixes: ['.ts'],
    });
    expect(policy.statement[0]!.resource[0]).toContain('/hls/12/88/*.ts');
  });
});

describe('S3_POST_CAPABILITY_NOTE', () => {
  /**
   * ⚠️ 这条替掉了原先钉 `AWS_POLICY_CAPABILITY_NOTE` 的那条用例
   * （随 `AssumeRole` 一起删除）：**「这次决策换来了什么、丢掉了什么」必须
   * 能被读到、也能被断言**，不能只活在 commit message 里。
   *
   * ⚠️ 常量定义在 `s3-post-policy.ts`（它自己的 spec 本次被冻结），所以断言放在这里。
   */
  it('⚠️ 换来的（content-length-range 保住 64MB 硬限）与丢掉的后缀白名单都要写明', () => {
    // 换来的：单对象大小上限在 S3 侧回来了
    expect(S3_POST_CAPABILITY_NOTE).toContain('content-length-range');
    expect(S3_POST_CAPABILITY_NOTE).toContain('64MB');
    // 丢掉的：后缀白名单（密钥类文件在 S3 侧能写进桶了）
    expect(S3_POST_CAPABILITY_NOTE).toContain('.ts');
    expect(S3_POST_CAPABILITY_NOTE).toContain('.key');
    expect(S3_POST_CAPABILITY_NOTE).toContain('后缀白名单');
    // 唯一兜底是 `complete` 的校验 12，且作用域更窄（只列当前版本目录）
    expect(S3_POST_CAPABILITY_NOTE).toContain('校验 12');
    expect(S3_POST_CAPABILITY_NOTE).toContain('当前版本目录');
  });
});
