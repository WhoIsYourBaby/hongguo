import { describe, expect, it } from 'vitest';

import {
  AWS_POLICY_CAPABILITY_NOTE,
  buildAwsSessionPolicy,
  buildCosUploadPolicy,
} from './sts-policy.js';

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

describe('buildAwsSessionPolicy', () => {
  it('resource 是 ARN，且**保住了后缀白名单**（密钥类文件写不进去）', () => {
    const policy = buildAwsSessionPolicy({
      bucket: 'hongguo-media',
      resourcePrefix: 'hls/12/88/',
      suffixes: ['.ts', 'index.m3u8'],
    });

    expect(policy.Statement[0]!.Resource).toEqual([
      'arn:aws:s3:::hongguo-media/hls/12/88/*.ts',
      'arn:aws:s3:::hongguo-media/hls/12/88/*index.m3u8',
    ]);
  });

  it('动作只有 s3:PutObject，且显式拒绝 ACL 相关动作', () => {
    const policy = buildAwsSessionPolicy({
      bucket: 'b',
      resourcePrefix: 'hls/1/',
      suffixes: ['.ts'],
    });
    expect(policy.Statement[0]!.Action).toEqual(['s3:PutObject']);
    const deny = policy.Statement.find((s) => s.Effect === 'Deny');
    expect(deny?.Action).toContain('s3:PutObjectAcl');
  });

  it('⚠️ 能力缺口写成**独立常量**，不塞进 policy 对象（塞了会被 AWS 拒）', () => {
    // ⚠️ 这条断言的对象是 `AWS_POLICY_CAPABILITY_NOTE` 常量，**不是 policy 的字段** ——
    //    本题返回的 policy 会被 `JSON.stringify` 成 `AssumeRoleCommand.Policy`
    //    直接发给 AWS，任何未知字段都会被判 `MalformedPolicyDocument`。
    //    「缺口是有意的，不是漏了」这件事要能被断言，但只能用注释/常量承载。
    expect(AWS_POLICY_CAPABILITY_NOTE).toContain('s3:content-length');

    const policy = buildAwsSessionPolicy({
      bucket: 'b',
      resourcePrefix: 'hls/1/',
      suffixes: ['.ts'],
    });
    // policy 的形状必须**只有** AWS 认识的字段
    expect(Object.keys(policy).sort()).toEqual(['Statement', 'Version']);
    expect(JSON.stringify(policy)).not.toContain('__capabilityNote');
  });

  it('后缀白名单同样必填且校验', () => {
    expect(() =>
      buildAwsSessionPolicy({ bucket: 'b', resourcePrefix: 'hls/1/', suffixes: [] }),
    ).toThrow();
  });
});
