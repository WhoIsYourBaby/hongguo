import { describe, expect, it } from 'vitest';

import {
  FEEDBACK_IMAGE_MAX,
  feedbackImageAllowedHosts,
  feedbackImagePrefix,
  feedbackImageProblem,
  feedbackImageProblems,
} from './feedback-image.js';

/**
 * 反馈配图归属校验的单测 —— 对应 `docs/c02-account.md` 5.4 与 S2-2 硬验收 #2。
 *
 * ⚠️ 这里**不需要数据库、不需要 Nest**：校验逻辑必须是纯函数，
 * 否则「前缀校验」这类安全规则就只能靠 e2e 覆盖，回归成本过高。
 */
describe('feedbackImagePrefix', () => {
  it('与 upload-scene 的 feedback_image 前缀逐字一致', () => {
    // ⚠️ 这个字面量是 `src/modules/upload/upload-scene.ts` 里
    //    `prefix: (userId) => \`feedback/${userId}/\`` 的镜像 ——
    //    改一处必须同时改另一处，这条断言就是那道闸。
    expect(feedbackImagePrefix(42)).toBe('feedback/42/');
  });
});

describe('feedbackImageProblem（单张）', () => {
  const HOSTS = ['hongguo-media-1300000000.cos.ap-shanghai.myqcloud.com'];
  const mine = `https://${HOSTS[0]}/feedback/7/shot-1.jpg`;

  it('本人前缀 + 本桶宿主 → 通过', () => {
    expect(feedbackImageProblem(mine, 7, HOSTS)).toBeNull();
  });

  it('本人前缀 + 带签名 query → 通过（COS 预签名读同样合法）', () => {
    const signed = `${mine}?q-sign-algorithm=sha1&q-signature=abc`;
    expect(feedbackImageProblem(signed, 7, HOSTS)).toBeNull();
  });

  it('⚠️ 别人的目录 → 拒绝（这是归属校验的核心）', () => {
    const others = `https://${HOSTS[0]}/feedback/8/shot-1.jpg`;
    expect(feedbackImageProblem(others, 7, HOSTS)).toContain('自己的目录');
  });

  it('⚠️ 站外地址 → 拒绝（即使路径前缀对）', () => {
    const offSite = 'https://evil.example.com/feedback/7/shot-1.jpg';
    expect(feedbackImageProblem(offSite, 7, HOSTS)).toContain('对象存储');
  });

  it('⚠️ 编码绕过（`..%2f`）→ 命中上级跳转', () => {
    // `%2f` 不会被 URL 解析器当成路径分隔符，所以 `..%2f` 这一段会留在 pathname 里；
    // 解码后出现 `..` → 必须拒（这正是「解码后再判」的意义）
    const escaped = `https://${HOSTS[0]}/feedback/7/..%2f8/shot-1.jpg`;
    expect(feedbackImageProblem(escaped, 7, HOSTS)).toContain('上级跳转');
  });

  it('⚠️ `%2e%2e` 形态的绕过 → 也被拒（URL 解析器先归一化，落到前缀校验）', () => {
    // WHATWG URL 解析会把 `%2e%2e` 当作 `..` 段并**归一化掉** →
    // pathname 变成 `/feedback/8/...` → 前缀校验拦住（两层防线任一都够）
    const escaped = `https://${HOSTS[0]}/feedback/7/%2e%2e/8/shot-1.jpg`;
    expect(feedbackImageProblem(escaped, 7, HOSTS)).not.toBeNull();
  });

  it('明文 `..` → 拒绝', () => {
    const escaped = `https://${HOSTS[0]}/feedback/7/../8/shot-1.jpg`;
    expect(feedbackImageProblem(escaped, 7, HOSTS)).not.toBeNull();
  });

  it('拿别的目录冒充（cover/）→ 拒绝', () => {
    const cover = `https://${HOSTS[0]}/cover/7/shot-1.jpg`;
    expect(feedbackImageProblem(cover, 7, HOSTS)).not.toBeNull();
  });

  it('相对路径 / 非 URL → 拒绝', () => {
    for (const bad of ['/feedback/7/a.jpg', 'feedback/7/a.jpg', 'not a url', '']) {
      expect(feedbackImageProblem(bad, 7, HOSTS), bad).not.toBeNull();
    }
  });

  it('非 http(s) 协议 → 拒绝', () => {
    expect(feedbackImageProblem('javascript:alert(1)', 7, HOSTS)).not.toBeNull();
    expect(feedbackImageProblem('ftp://host/feedback/7/a.jpg', 7, HOSTS)).not.toBeNull();
  });

  it('非字符串（数字 / null / 对象）→ 拒绝而不是崩', () => {
    for (const bad of [123, null, undefined, { url: mine }, [mine]]) {
      expect(feedbackImageProblem(bad, 7, HOSTS)).not.toBeNull();
    }
  });

  it('宿主允许列表为空（配置缺失）→ fail-closed 全拒', () => {
    expect(feedbackImageProblem(mine, 7, [])).not.toBeNull();
  });

  it('宿主比较不区分大小写', () => {
    const upper = `https://${HOSTS[0].toUpperCase()}/feedback/7/a.jpg`;
    expect(feedbackImageProblem(upper, 7, HOSTS)).toBeNull();
  });
});

describe('feedbackImageProblems（数组）', () => {
  const HOSTS = ['cdn.example.com'];
  const ok = (n: number, userId = 7) =>
    `https://${HOSTS[0]}/feedback/${userId}/a-${n}.jpg`;

  it('空数组 → 无错误（图片是可选字段）', () => {
    expect(feedbackImageProblems([], 7, HOSTS)).toEqual({});
  });

  it('3 张本人图 → 无错误', () => {
    expect(
      feedbackImageProblems([ok(1), ok(2), ok(3)], 7, HOSTS),
    ).toEqual({});
  });

  it('超过 3 张 → `images` 字段级错误', () => {
    const problems = feedbackImageProblems(
      [ok(1), ok(2), ok(3), ok(4)],
      7,
      HOSTS,
    );
    expect(Object.keys(problems)).toEqual(['images']);
    expect(problems['images']?.[0]).toContain(String(FEEDBACK_IMAGE_MAX));
  });

  it('逐张报错并带下标，前端能定位到第几张', () => {
    const problems = feedbackImageProblems(
      // 第 2 张站外、第 3 张是**别人（8 号）目录**下的图
      [ok(1), 'https://evil.example.com/feedback/7/b.jpg', ok(1, 8)],
      7,
      HOSTS,
    );
    expect(Object.keys(problems).sort()).toEqual(['images[1]', 'images[2]']);
  });
});

describe('feedbackImageAllowedHosts', () => {
  it('由 COS_BUCKET + COS_REGION 推出默认域名，并收 CDN / 公网基址的 host', () => {
    const hosts = feedbackImageAllowedHosts({
      COS_BUCKET: 'hongguo-media-1300000000',
      COS_REGION: 'ap-shanghai',
      CDN_BASE: 'https://cdn.example.com/',
      PUBLIC_BASE_URL: 'https://api.example.com',
    } as NodeJS.ProcessEnv);
    expect(hosts).toContain(
      'hongguo-media-1300000000.cos.ap-shanghai.myqcloud.com',
    );
    expect(hosts).toContain('cdn.example.com');
    expect(hosts).toContain('api.example.com');
  });

  it('三项都没配 → 返回空（fail-closed，而不是"不校验"）', () => {
    expect(feedbackImageAllowedHosts({} as NodeJS.ProcessEnv)).toEqual([]);
  });

  it('坏掉的 URL 配置被忽略，不抛异常', () => {
    const hosts = feedbackImageAllowedHosts({
      COS_BUCKET: 'b-1',
      COS_REGION: 'ap-guangzhou',
      CDN_BASE: 'not-a-url',
    } as NodeJS.ProcessEnv);
    expect(hosts).toEqual(['b-1.cos.ap-guangzhou.myqcloud.com']);
  });

  it('driver=aws-s3 → 默认域名是 <bucket>.s3.<region>.amazonaws.com，且不再收 myqcloud', () => {
    const env = {
      STORAGE_DRIVER: 'aws-s3',
      AWS_S3_BUCKET: 'hongguo-media',
      AWS_REGION: 'ap-northeast-1',
    } as NodeJS.ProcessEnv;

    expect(feedbackImageAllowedHosts(env)).toEqual([
      'hongguo-media.s3.ap-northeast-1.amazonaws.com',
    ]);
  });

  it('us-east-1 的默认域名**不带地域**（S3 的历史行为）', () => {
    const env = {
      STORAGE_DRIVER: 'aws-s3',
      AWS_S3_BUCKET: 'b-1',
      AWS_REGION: 'us-east-1',
    } as NodeJS.ProcessEnv;

    expect(feedbackImageAllowedHosts(env)).toEqual(['b-1.s3.amazonaws.com']);
  });

  it('自定义端点（MinIO）→ 收端点的 hostname', () => {
    const env = {
      STORAGE_DRIVER: 'aws-s3',
      AWS_S3_BUCKET: 'b-1',
      AWS_REGION: 'us-east-1',
      AWS_S3_ENDPOINT: 'https://minio.local:9000',
    } as NodeJS.ProcessEnv;

    expect(feedbackImageAllowedHosts(env)).toContain('minio.local');
  });

  it('driver=aliyun-oss → 默认域名是 <bucket>.s3.oss-<region>.aliyuncs.com', () => {
    const env = {
      STORAGE_DRIVER: 'aliyun-oss',
      ALIYUN_OSS_REGION: 'ap-southeast-1',
      ALIYUN_OSS_BUCKET: 'hongguo-media',
    } as NodeJS.ProcessEnv;

    // 与预签名 host / 直传 host **同源**（都走 resolveS3Target），且不掺 myqcloud
    expect(feedbackImageAllowedHosts(env)).toEqual([
      'hongguo-media.s3.oss-ap-southeast-1.aliyuncs.com',
    ]);
  });

  it('⚠️ aliyun host 放行（正确前缀）；其余归属规则不放宽', () => {
    const env = {
      STORAGE_DRIVER: 'aliyun-oss',
      ALIYUN_OSS_REGION: 'ap-southeast-1',
      ALIYUN_OSS_BUCKET: 'hongguo-media',
    } as NodeJS.ProcessEnv;
    const hosts = feedbackImageAllowedHosts(env);
    const host = hosts[0]!;

    const mine = `https://${host}/feedback/7/shot-1.jpg?X-Amz-Signature=abc`;
    expect(feedbackImageProblem(mine, 7, hosts)).toBeNull();

    // 不放宽：别人的目录 / 站外 host / 拿封面冒充，照旧全拒
    expect(
      feedbackImageProblem(`https://${host}/feedback/8/shot-1.jpg`, 7, hosts),
    ).toContain('自己的目录');
    expect(
      feedbackImageProblem(`https://${host}/cover/7/shot-1.jpg`, 7, hosts),
    ).not.toBeNull();
    expect(
      feedbackImageProblem('https://evil.example.com/feedback/7/a.jpg', 7, hosts),
    ).toContain('对象存储');
    // 允许列表恰好只有这一个 host —— 不许因为换云而变宽
    expect(hosts).toHaveLength(1);
  });

  it('⚠️ aliyun 配置残缺（缺 region → 派生不出端点）→ fail-closed', () => {
    const env = {
      STORAGE_DRIVER: 'aliyun-oss',
      ALIYUN_OSS_BUCKET: 'hongguo-media',
    } as NodeJS.ProcessEnv;

    // 端点由 region 派生，region 缺失时推导抛错 → 忽略该来源（不抛异常）
    expect(feedbackImageAllowedHosts(env)).toEqual([]);
  });
});
