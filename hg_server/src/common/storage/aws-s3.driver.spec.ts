import { describe, expect, it, vi } from 'vitest';

const sent: Array<Record<string, unknown>> = [];
let handler: (cmd: unknown) => Promise<unknown> = async () => ({});

/**
 * 每次 `new S3Client(cfg)` 的构造入参。
 *
 * ⚠️ **必须有它**：driver 的构造选项（`region` / `credentials` / `endpoint` /
 * `forcePathStyle`）是「本地能跑、线上跑的是另一个账号」与「自定义端点 path-style」
 * 这两条关键行为的唯一落点，而它们**只体现在构造参数上** ——
 * 早先的 mock 是个没有构造器的 class，参数被整个丢弃，于是从这四项里
 * 删掉任何一项，本文件都照样全绿。
 */
const clientConfigs: Array<Record<string, unknown>> = [];

vi.mock('@aws-sdk/client-s3', () => {
  class Cmd {
    constructor(public input: Record<string, unknown>) {}
  }
  return {
    S3Client: class {
      constructor(public readonly config?: Record<string, unknown>) {
        clientConfigs.push(config ?? {});
      }
      async send(cmd: { input: Record<string, unknown>; __name?: string }) {
        sent.push({ name: cmd.__name, ...cmd.input });
        return handler(cmd);
      }
    },
    GetObjectCommand: class extends Cmd {
      __name = 'GetObject';
    },
    HeadObjectCommand: class extends Cmd {
      __name = 'HeadObject';
    },
    PutObjectCommand: class extends Cmd {
      __name = 'PutObject';
    },
    DeleteObjectCommand: class extends Cmd {
      __name = 'DeleteObject';
    },
    ListObjectsV2Command: class extends Cmd {
      __name = 'ListObjectsV2';
    },
  };
});

const { AwsS3Driver } = await import('./aws-s3.driver.js');
const { resolveS3Target } = await import('./s3-target.js');

const CONFIG = {
  driver: 'aws-s3' as const,
  region: 'ap-northeast-1',
  bucket: 'hongguo-media',
  accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  endpoint: '',
};

/** 阿里云 OSS 国际站的 S3 兼容配置（端点由 region 派生） */
const ALIYUN_CONFIG = {
  driver: 'aliyun-oss' as const,
  region: 'ap-southeast-1',
  bucket: 'hongguo-media',
  accessKeyId: 'LTAI5tExample1234',
  secretAccessKey: 'aliyun-secret-value',
  endpoint: 'https://s3.oss-ap-southeast-1.aliyuncs.com',
};

describe('AwsS3Driver · 数据面语义必须与 COS driver 等价', () => {
  it('getObject 带 Range 时用闭区间 bytes=0-N（与 COS 那条一致）', async () => {
    sent.length = 0;
    handler = async () => ({
      Body: { transformToByteArray: async () => new Uint8Array([1, 2, 3]) },
    });
    const d = new AwsS3Driver('aws-s3', CONFIG);
    await d.getObject('hls/1/2/index.m3u8', { maxBytes: 100 });

    expect(sent[0]).toMatchObject({
      name: 'GetObject',
      Bucket: 'hongguo-media',
      Key: 'hls/1/2/index.m3u8',
      Range: 'bytes=0-100',
    });
  });

  it('⚠️ Body 是流：必须读成 Buffer（下游的 .length / m3u8 解析依赖它）', async () => {
    handler = async () => ({
      Body: { transformToByteArray: async () => new Uint8Array([104, 105]) },
    });
    const d = new AwsS3Driver('aws-s3', CONFIG);
    const out = await d.getObject('k');
    expect(Buffer.isBuffer(out)).toBe(true);
    expect(out.toString('utf8')).toBe('hi');
  });

  it('⚠️ tryGetObject 只把 NoSuchKey 吞成 null，其它错误照抛', async () => {
    handler = async () => {
      const e = new Error('nope') as Error & { name: string };
      e.name = 'NoSuchKey';
      throw e;
    };
    const d = new AwsS3Driver('aws-s3', CONFIG);
    await expect(d.tryGetObject('k')).resolves.toBeNull();

    handler = async () => {
      const e = new Error('denied') as Error & { name: string };
      e.name = 'AccessDenied';
      throw e;
    };
    await expect(d.tryGetObject('k')).rejects.toThrow('denied');
  });

  it('listObjects 走 ListObjectsV2 分页，且跳过 `/` 结尾的占位对象', async () => {
    sent.length = 0;
    const pages = [
      {
        Contents: [
          { Key: 'hls/1/', Size: 0 },
          { Key: 'hls/1/a.ts', Size: 10 },
        ],
        IsTruncated: true,
        NextContinuationToken: 'T2',
      },
      { Contents: [{ Key: 'hls/1/b.ts', Size: 20 }], IsTruncated: false },
    ];
    let i = 0;
    handler = async () => pages[i++];

    const d = new AwsS3Driver('aws-s3', CONFIG);
    const list = await d.listObjects('hls/1/');

    expect(list.map((o) => o.key)).toEqual(['hls/1/a.ts', 'hls/1/b.ts']);
    expect(sent[1]).toMatchObject({ name: 'ListObjectsV2', ContinuationToken: 'T2' });
  });

  it('⚠️ headObject 对 404 返回 null（S3 的 name 是 NotFound，不是 NoSuchKey）', async () => {
    handler = async () => {
      const e = new Error('nf') as Error & { name: string; $metadata: unknown };
      e.name = 'NotFound';
      e.$metadata = { httpStatusCode: 404 };
      throw e;
    };
    const d = new AwsS3Driver('aws-s3', CONFIG);
    await expect(d.headObject('k')).resolves.toBeNull();
  });

  it('未配置（bucket 为空）→ 抛 10414，与 COS 侧同一个码', async () => {
    const d = new AwsS3Driver('aws-s3', { ...CONFIG, bucket: '' });
    expect(d.configured).toBe(false);
    await expect(d.putObject('k', 'v')).rejects.toMatchObject({ code: 10414 });
  });

  it('自定义 endpoint（MinIO）时能正常发出请求（寻址断言见下面两条）', async () => {
    sent.length = 0;
    handler = async () => ({});
    const d = new AwsS3Driver('aws-s3', {
      ...CONFIG,
      endpoint: 'http://minio.local:9000',
    });
    await d.putObject('k', 'v');
    // ⚠️ 这条只证明「配了自定义端点后请求发得出去」：端点如何影响寻址由
    //    `resolveS3Target` / `getSignedUrl` 的用例钉住，client 构造参数由
    //    下一节的三条用例钉住（本 driver 的 host 推导不靠 SDK）
    expect(sent[0]).toMatchObject({ name: 'PutObject', Bucket: 'hongguo-media' });
  });
});

describe('AwsS3Driver · S3Client 构造参数（客户端配置**必须有断言**）', () => {
  it('⚠️ 自定义端点：显式凭据 + endpoint + forcePathStyle 一个都不能少', () => {
    clientConfigs.length = 0;
    new AwsS3Driver('aws-s3', { ...CONFIG, endpoint: 'http://minio.local:9000' });

    // · credentials：不显式传的话 SDK 会去读 ~/.aws/credentials 或实例角色，
    //   于是「本地能跑、线上跑的是另一个账号」——只在真桶上暴露
    // · endpoint + forcePathStyle：MinIO 通常不做虚拟主机风格的 DNS 解析
    //   （`<bucket>.minio.local` 根本不存在），漏了必然 404
    expect(clientConfigs[0]).toEqual({
      region: CONFIG.region,
      credentials: {
        accessKeyId: CONFIG.accessKeyId,
        secretAccessKey: CONFIG.secretAccessKey,
      },
      endpoint: 'http://minio.local:9000',
      forcePathStyle: true,
    });
  });

  it('⚠️ 官方端点（endpoint 空）：**不带** endpoint / forcePathStyle', () => {
    clientConfigs.length = 0;
    new AwsS3Driver('aws-s3', CONFIG);

    expect(clientConfigs[0]).toEqual({
      region: CONFIG.region,
      credentials: {
        accessKeyId: CONFIG.accessKeyId,
        secretAccessKey: CONFIG.secretAccessKey,
      },
    });
    // `endpoint: ''` 也好、`forcePathStyle: false` 也好，都会覆盖 SDK 的默认寻址
    //（官方端点给空串会让 SDK 拿不到基址，path-style 会拼出
    // `<endpoint>/<bucket>` 这种 404 形状）—— 所以是「这两个键根本不出现」
    expect(clientConfigs[0]).not.toHaveProperty('endpoint');
    expect(clientConfigs[0]).not.toHaveProperty('forcePathStyle');
  });

  it('未配置（缺密钥）→ 根本不构造 client（省掉一次无意义的 SDK 初始化）', () => {
    clientConfigs.length = 0;
    new AwsS3Driver('aws-s3', { ...CONFIG, secretAccessKey: '' });
    expect(clientConfigs).toHaveLength(0);
  });

  it('⚠️ aliyun-oss：端点显式传入 + 虚拟主机（forcePathStyle=false）+ 关掉默认 CRC32 校验头', () => {
    clientConfigs.length = 0;
    const d = new AwsS3Driver('aliyun-oss', ALIYUN_CONFIG);

    expect(d.driver).toBe('aliyun-oss');
    // ⚠️ OSS 的 S3 兼容层**不保证接受** AWS SDK v3 默认加的
    //    `x-amz-sdk-checksum-algorithm: CRC32` / `x-amz-checksum-crc32`，
    //    而这两个头是 SDK 自动加的、签名形状不受影响 —— 失败只发生在真实 PUT 上。
    //    决策 A7：两个选项都设成 WHEN_REQUIRED（= 协议要求才加）。
    expect(clientConfigs[0]).toEqual({
      region: ALIYUN_CONFIG.region,
      credentials: {
        accessKeyId: ALIYUN_CONFIG.accessKeyId,
        secretAccessKey: ALIYUN_CONFIG.secretAccessKey,
      },
      endpoint: ALIYUN_CONFIG.endpoint,
      forcePathStyle: false,
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  });

  it('⚠️ aliyun-oss 端点为空 → 判**未配置**，绝不退化成 AWS 官方端点', () => {
    // 只按 region/bucket/密钥判就绪的话，`new S3Client({ region, credentials })`
    // 会打向 `s3.<region>.amazonaws.com`：签名合法、网络可达，对象却读写到
    // 另一朵云上 —— 典型的静默跨云。必须在这里就判未配置（调用时抛 10414）。
    clientConfigs.length = 0;
    const d = new AwsS3Driver('aliyun-oss', { ...ALIYUN_CONFIG, endpoint: '' });

    expect(d.configured).toBe(false);
    expect(clientConfigs).toHaveLength(0);
    expect(d.driver).toBe('aliyun-oss');
  });

  it('⚠️ 未配置时 driver 仍然是**传进来的那个**（不许回落成 aws-s3）', () => {
    // 配置不完整时 `CosService` 传 `null`；driver 必须照实回答，
    // 否则未配置的阿里云部署会被页面/日志报成另一朵云。
    const aliyun = new AwsS3Driver('aliyun-oss', null);
    expect(aliyun.driver).toBe('aliyun-oss');
    expect(aliyun.configured).toBe(false);

    const aws = new AwsS3Driver('aws-s3', null);
    expect(aws.driver).toBe('aws-s3');
  });
});

describe('resolveS3Target · 寻址推导（全项目唯一一份）', () => {
  it('⚠️ 端点漏写 scheme → 抛错，绝不返回 host=""', () => {
    const input = {
      driver: 'aws-s3' as const,
      region: 'ap-northeast-1',
      bucket: 'hongguo-media',
    };

    // 实测：`new URL('minio.local:9000')` **不抛**（`minio.local:` 被当成 scheme），
    // 于是旧的实现返回 `{host:'', scheme:'https'}` 并签出
    // `https:///hongguo-media/hls/...&X-Amz-Signature=…`（签名合法、host 为空）
    expect(() => resolveS3Target({ ...input, endpoint: 'minio.local:9000' })).toThrow(
      /http\(s\):\/\/host/,
    );
    // 这种写法则在 `new URL` 处抛裸 `Invalid URL` —— 文案必须可读
    expect(() => resolveS3Target({ ...input, endpoint: 's3.example.com' })).toThrow(
      /非法的 S3 端点/,
    );
    expect(() => resolveS3Target({ ...input, endpoint: 'ftp://minio.local' })).toThrow(
      /非法的 S3 端点/,
    );
  });

  it('合法端点 → host 去 scheme + path-style；空端点 → 官方虚拟主机域名', () => {
    expect(
      resolveS3Target({
        driver: 'aws-s3',
        region: 'ap-northeast-1',
        bucket: 'hongguo-media',
        endpoint: 'http://minio.local:9000',
      }),
    ).toEqual({ host: 'minio.local:9000', scheme: 'http', bucketInPath: true });

    expect(
      resolveS3Target({
        driver: 'aws-s3',
        region: 'us-east-1',
        bucket: 'hongguo-media',
        endpoint: '',
      }),
    ).toEqual({
      host: 'hongguo-media.s3.amazonaws.com',
      scheme: 'https',
      bucketInPath: false,
    });
  });

  it('aliyun-oss → **虚拟主机**（bucket 在 host 里，绝不 path-style）', () => {
    // ⚠️ OSS 官方明确只支持 virtual-hosted style；path-style 会被拒。
    //    这里钉住「bucket 是 host 第一段、bucketInPath 恒 false」——
    //    套用 aws 自定义端点的 path-style 逻辑会签出 404 形状的 URL。
    expect(
      resolveS3Target({
        driver: 'aliyun-oss',
        region: 'ap-southeast-1',
        bucket: 'hongguo-media',
        endpoint: 'https://s3.oss-ap-southeast-1.aliyuncs.com',
      }),
    ).toEqual({
      host: 'hongguo-media.s3.oss-ap-southeast-1.aliyuncs.com',
      scheme: 'https',
      bucketInPath: false,
    });
  });

  it('⚠️ aliyun-oss 端点为空 → 抛错（绝不静默退化成 AWS 官方端点）', () => {
    // 退化成 AWS 官方端点的后果：签名合法、网络可达，对象却读写到另一朵云上
    expect(() =>
      resolveS3Target({
        driver: 'aliyun-oss',
        region: 'ap-southeast-1',
        bucket: 'hongguo-media',
        endpoint: '',
      }),
    ).toThrow(/aliyun-oss/);
  });
});

describe('AwsS3Driver · getSignedUrl 同步', () => {
  it('⚠️ 返回字符串（走 P2-1 的 SigV4，不用异步的 SDK presigner）', () => {
    const d = new AwsS3Driver('aws-s3', CONFIG);
    const url = d.getSignedUrl('hls/1/2/seg_0000.ts', 3600);
    expect(typeof url).toBe('string');
    expect(url).toContain(
      'hongguo-media.s3.ap-northeast-1.amazonaws.com/hls/1/2/seg_0000.ts',
    );
    expect(url).toContain('X-Amz-Signature=');
  });

  it('⚠️ 自定义 endpoint：host + **bucket 在路径里** + scheme 跟随端点', () => {
    const d = new AwsS3Driver('aws-s3', { ...CONFIG, endpoint: 'http://minio.local:9000' });
    const url = d.getSignedUrl('hls/1/2/seg_0000.ts', 60);

    // ⚠️ 只断言 host 是不够的：SigV4 不覆盖 scheme 与寻址风格，所以
    //    「缺 bucket」或「http 写成 https」的 URL 照样带合法签名 ——
    //    必须把**完整前缀**钉住，否则这个 bug 会一路静默到线上 404。
    expect(url.startsWith('http://minio.local:9000/hongguo-media/hls/1/2/seg_0000.ts?')).toBe(
      true,
    );
  });

  it('⚠️ us-east-1 的预签 URL 不带地域（S3 的历史行为）', () => {
    const d = new AwsS3Driver('aws-s3', { ...CONFIG, region: 'us-east-1' });
    expect(d.getSignedUrl('k', 60)).toContain('hongguo-media.s3.amazonaws.com/k?');
  });

  it('⚠️ aliyun-oss：虚拟主机 URL + credential scope 用 OSS region', () => {
    const d = new AwsS3Driver('aliyun-oss', ALIYUN_CONFIG);
    const url = d.getSignedUrl('hls/1/2/seg_0000.ts', 3600);

    // bucket 必须在 host 里（虚拟主机），且**不能**出现在路径里（path-style 会被 OSS 拒）
    expect(
      url.startsWith(
        'https://hongguo-media.s3.oss-ap-southeast-1.aliyuncs.com/hls/1/2/seg_0000.ts?',
      ),
    ).toBe(true);
    expect(url).not.toContain('aliyuncs.com/hongguo-media/');
    // credential scope 里的 region 就是 OSS region ID（如 ap-southeast-1）——
    // ⚠️ query 里的 `/` 被编码成 `%2F`，所以先解码再断言
    expect(decodeURIComponent(url)).toContain('/ap-southeast-1/s3/aws4_request');
    expect(url).toContain('X-Amz-Signature=');
  });
});
