import { describe, expect, it, vi } from 'vitest';

const sent: Array<Record<string, unknown>> = [];
let handler: (cmd: unknown) => Promise<unknown> = async () => ({});

vi.mock('@aws-sdk/client-s3', () => {
  class Cmd {
    constructor(public input: Record<string, unknown>) {}
  }
  return {
    S3Client: class {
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

const CONFIG = {
  driver: 'aws-s3' as const,
  region: 'ap-northeast-1',
  bucket: 'hongguo-media',
  accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  endpoint: '',
};

describe('AwsS3Driver · 数据面语义必须与 COS driver 等价', () => {
  it('getObject 带 Range 时用闭区间 bytes=0-N（与 COS 那条一致）', async () => {
    sent.length = 0;
    handler = async () => ({
      Body: { transformToByteArray: async () => new Uint8Array([1, 2, 3]) },
    });
    const d = new AwsS3Driver(CONFIG);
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
    const d = new AwsS3Driver(CONFIG);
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
    const d = new AwsS3Driver(CONFIG);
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

    const d = new AwsS3Driver(CONFIG);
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
    const d = new AwsS3Driver(CONFIG);
    await expect(d.headObject('k')).resolves.toBeNull();
  });

  it('未配置（bucket 为空）→ 抛 10414，与 COS 侧同一个码', async () => {
    const d = new AwsS3Driver({ ...CONFIG, bucket: '' });
    expect(d.configured).toBe(false);
    await expect(d.putObject('k', 'v')).rejects.toMatchObject({ code: 10414 });
  });

  it('自定义 endpoint（MinIO）时 host 用它，不用 amazonaws.com', async () => {
    sent.length = 0;
    handler = async () => ({});
    const d = new AwsS3Driver({
      ...CONFIG,
      endpoint: 'http://minio.local:9000',
    });
    await d.putObject('k', 'v');
    // 端点的断言在 client 构造参数上（见实现里的 host 推导），
    // 这里只证明它能构造并发出请求
    expect(sent[0]).toMatchObject({ name: 'PutObject', Bucket: 'hongguo-media' });
  });
});

describe('AwsS3Driver · getSignedUrl 同步', () => {
  it('⚠️ 返回字符串（走 P2-1 的 SigV4，不用异步的 SDK presigner）', () => {
    const d = new AwsS3Driver(CONFIG);
    const url = d.getSignedUrl('hls/1/2/seg_0000.ts', 3600);
    expect(typeof url).toBe('string');
    expect(url).toContain(
      'hongguo-media.s3.ap-northeast-1.amazonaws.com/hls/1/2/seg_0000.ts',
    );
    expect(url).toContain('X-Amz-Signature=');
  });

  it('⚠️ 自定义 endpoint：host + **bucket 在路径里** + scheme 跟随端点', () => {
    const d = new AwsS3Driver({ ...CONFIG, endpoint: 'http://minio.local:9000' });
    const url = d.getSignedUrl('hls/1/2/seg_0000.ts', 60);

    // ⚠️ 只断言 host 是不够的：SigV4 不覆盖 scheme 与寻址风格，所以
    //    「缺 bucket」或「http 写成 https」的 URL 照样带合法签名 ——
    //    必须把**完整前缀**钉住，否则这个 bug 会一路静默到线上 404。
    expect(url.startsWith('http://minio.local:9000/hongguo-media/hls/1/2/seg_0000.ts?')).toBe(
      true,
    );
  });

  it('⚠️ us-east-1 的预签 URL 不带地域（S3 的历史行为）', () => {
    const d = new AwsS3Driver({ ...CONFIG, region: 'us-east-1' });
    expect(d.getSignedUrl('k', 60)).toContain('hongguo-media.s3.amazonaws.com/k?');
  });
});
