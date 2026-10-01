import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BizException } from '../exceptions/biz.exception.js';
import { EC } from '../constants/error-code.js';

/**
 * `CosService` 单测。
 *
 * ⚠️ **这组测试补的是一个真实的覆盖空洞**（review 发现）：
 * `upload.service.spec.ts` 把 `CosService` 整个替换成了假对象，
 * 所以「真 `CosService` 的行为」此前**一条都没被测过** ——
 * 而它恰好是接触密钥与 CDN 写入的边界。
 *
 * 最典型的一条：`IsTruncated` 的**实测类型是字符串 `'true'`**，
 * 而 SDK 的类型声明写的是 `boolean`。把实现改成 `=== true`（恒为 false）后
 * 整个测试套件**依然全绿** —— 分页一旦失效，`listObjects` 会静默截断，
 * 直接击穿 `complete` 的「校验 4」。下面用桩 SDK 把它钉住。
 */

// ── 桩：把 cos-nodejs-sdk-v5 换成可编程的假实现 ──
//
// ⚠️ 必须在 import CosService **之前** mock —— ESM 的模块提升靠 `vi.mock`
//    处理，这里用工厂函数避免引用外部变量（vitest 的提升规则）
const calls = {
  getObject: [] as Array<Record<string, unknown>>,
  headObject: [] as Array<Record<string, unknown>>,
  getBucket: [] as Array<Record<string, unknown>>,
  putObject: [] as Array<Record<string, unknown>>,
  deleteObject: [] as Array<Record<string, unknown>>,
  getObjectUrl: [] as Array<Record<string, unknown>>,
};

type Cb<T> = (err: unknown, data: T) => void;

/**
 * 由各用例设置的应答器。
 *
 * ⚠️ 键集合**从 `calls` 派生**，不要手写一遍 —— 手写的话 `calls` 加了新方法
 * 而这里没跟，`invoke` 的 `handlers[name]` 会报 TS2551（实测踩过）。
 */
let handlers: Partial<
  Record<keyof typeof calls, (params: Record<string, unknown>) => Promise<unknown> | unknown>
> = {};

function invoke(name: keyof typeof calls, params: Record<string, unknown>, cb: Cb<unknown>) {
  calls[name].push(params);
  const h = handlers[name];
  if (!h) {
    cb(null, {});
    return;
  }
  Promise.resolve()
    .then(() => h(params))
    .then(
      (data) => cb(null, data),
      (err) => cb(err, undefined as never),
    );
}

vi.mock('cos-nodejs-sdk-v5', () => ({
  default: class {
    getObject(p: Record<string, unknown>, cb: Cb<unknown>) {
      invoke('getObject', p, cb);
    }
    getBucket(p: Record<string, unknown>, cb: Cb<unknown>) {
      invoke('getBucket', p, cb);
    }
    putObject(p: Record<string, unknown>, cb: Cb<unknown>) {
      invoke('putObject', p, cb);
    }
    deleteObject(p: Record<string, unknown>, cb: Cb<unknown>) {
      invoke('deleteObject', p, cb);
    }
    headObject(p: Record<string, unknown>, cb: Cb<unknown>) {
      invoke('headObject', p, cb);
    }
    /**
     * ⚠️ `getObjectUrl` 是**同步**的（无 callback，直接返回 string）——
     * 桩必须照这个形状写，否则测出来的行为与真实 SDK 不符。
     */
    getObjectUrl(p: Record<string, unknown>) {
      calls.getObjectUrl.push(p);
      return `https://stub.cos.example.com/${String(p.Key)}?sign=stub`;
    }
  },
}));

const { CosService } = await import('./cos.service.js');

/** 一份可用的 COS 配置 */
function configureEnv(): void {
  process.env['COS_REGION'] = 'ap-guangzhou';
  process.env['COS_BUCKET'] = 'hongguo-1300000000';
  process.env['COS_SECRET_ID'] = 'secret-id';
  process.env['COS_SECRET_KEY'] = 'secret-key';
}

function clearEnv(): void {
  for (const k of [
    'COS_REGION',
    'COS_BUCKET',
    'COS_SECRET_ID',
    'COS_SECRET_KEY',
  ]) {
    delete process.env[k];
  }
}

/** 一页 `getBucket` 的应答 */
function page(
  keys: string[],
  opts: { truncated?: boolean; nextMarker?: string } = {},
): unknown {
  return {
    Contents: keys.map((Key) => ({ Key, Size: '10', LastModified: '2026-09-29T00:00:00Z' })),
    // ⚠️ 常态是**字符串** —— 这正是本文件要钉住的那件事
    IsTruncated: opts.truncated ? 'true' : 'false',
    ...(opts.nextMarker ? { NextMarker: opts.nextMarker } : {}),
  };
}

beforeEach(() => {
  calls.getObject = [];
  calls.headObject = [];
  calls.getBucket = [];
  calls.putObject = [];
  calls.deleteObject = [];
  handlers = {};
  configureEnv();
});

afterEach(() => {
  clearEnv();
});

describe('CosService.listObjects', () => {
  it('⚠️ `IsTruncated` 是**字符串** `"true"`，不是布尔', async () => {
    // 这条是核心：把实现改成 `=== true` 会恒为 false → 第一页就返回，
    // 后续所有分页内容全部丢失
    let round = 0;
    handlers.getBucket = () => {
      round++;
      return round === 1
        ? page(['hls/1/1/a/seg_0.ts'], { truncated: true, nextMarker: 'M1' })
        : page(['hls/1/1/a/seg_1.ts']);
    };

    const svc = new CosService();
    const out = await svc.listObjects('hls/1/1/a/');

    expect(out.map((o) => o.key)).toEqual([
      'hls/1/1/a/seg_0.ts',
      'hls/1/1/a/seg_1.ts',
    ]);
    expect(calls.getBucket).toHaveLength(2);
  });

  it('⚠️ 布尔 `true` 也要认（不同版本 SDK 类型不一致）', async () => {
    let round = 0;
    handlers.getBucket = () => {
      round++;
      return round === 1
        ? { Contents: [{ Key: 'a', Size: '1', LastModified: '' }], IsTruncated: true as never, NextMarker: 'M' }
        : { Contents: [{ Key: 'b', Size: '1', LastModified: '' }], IsTruncated: false as never };
    };
    const svc = new CosService();
    expect((await svc.listObjects('p/')).map((o) => o.key)).toEqual(['a', 'b']);
  });

  it('第二页要带上第一页返回的 NextMarker', async () => {
    let round = 0;
    handlers.getBucket = () => {
      round++;
      return round === 1
        ? page(['a'], { truncated: true, nextMarker: 'MARK-X' })
        : page(['b']);
    };
    const svc = new CosService();
    await svc.listObjects('p/');
    expect(calls.getBucket[1]!['Marker']).toBe('MARK-X');
  });

  it('第一页不带 Marker', async () => {
    handlers.getBucket = () => page(['a']);
    const svc = new CosService();
    await svc.listObjects('p/');
    expect(calls.getBucket[0]!['Marker']).toBeUndefined();
  });

  it('⚠️ 截断却没给 NextMarker → 返回已拿到的部分，**不无界循环**', async () => {
    // 不给 marker 时再取一页会拿到同样的内容 → 无限循环。宁可少列也不能挂住进程
    handlers.getBucket = () => page(['a'], { truncated: true });
    const svc = new CosService();
    const out = await svc.listObjects('p/');
    expect(out.map((o) => o.key)).toEqual(['a']);
    expect(calls.getBucket).toHaveLength(1);
  });

  it('⚠️ 页数撞上限 → **抛错**，不静默返回半份清单', async () => {
    // 半份清单会让「校验 4」把已上传的切片判成"缺失"（或反之），
    // 校验失去意义却没有任何信号
    handlers.getBucket = () => page(['a'], { truncated: true, nextMarker: 'M' });
    const svc = new CosService();
    await expect(svc.listObjects('p/')).rejects.toThrow(/分页超过/);
  });

  it('过滤掉目录占位对象（key 以 / 结尾）', async () => {
    handlers.getBucket = () => page(['hls/1/1/a/', 'hls/1/1/a/seg.ts']);
    const svc = new CosService();
    expect((await svc.listObjects('hls/1/1/a/')).map((o) => o.key)).toEqual([
      'hls/1/1/a/seg.ts',
    ]);
  });

  it('Size 是字符串 → 转成 number', async () => {
    handlers.getBucket = () => page(['a']);
    const svc = new CosService();
    const [first] = await svc.listObjects('p/');
    expect(first!.size).toBe(10);
    expect(typeof first!.size).toBe('number');
  });

  it('Contents 缺失（空目录）→ 空数组，不崩', async () => {
    handlers.getBucket = () => ({ IsTruncated: 'false' });
    const svc = new CosService();
    expect(await svc.listObjects('p/')).toEqual([]);
  });
});

describe('⚠️ CosService.getObject 的 maxBytes（走 HTTP Range）', () => {
  /**
   * 「先用 `ListObjects` 的 `Size` 判一下、再整个读进来」是**先检查后使用** ——
   * 两次调用之间对象可以被覆盖（上传凭证 30 分钟有效、权限边界是整集目录）。
   * 带 `Range` 之后读到的字节数由**这次请求自己**决定，与之前看过什么无关。
   */
  it('给了 maxBytes 就带 `Range: bytes=0-N`（闭区间）', async () => {
    handlers.getObject = () => ({ Body: Buffer.from('abc') });
    const svc = new CosService();
    await svc.getObject('k', { maxBytes: 100 });
    expect(calls.getObject[0]!['Range']).toBe('bytes=0-100');
  });

  it('⚠️ 不给 maxBytes 时**不带** Range（不改变原有语义）', async () => {
    handlers.getObject = () => ({ Body: Buffer.from('abc') });
    const svc = new CosService();
    await svc.getObject('k');
    expect(calls.getObject[0]).not.toHaveProperty('Range');
  });

  it('tryGetObject 透传 maxBytes', async () => {
    handlers.getObject = () => ({ Body: Buffer.from('abc') });
    const svc = new CosService();
    await svc.tryGetObject('k', { maxBytes: 8 });
    expect(calls.getObject[0]!['Range']).toBe('bytes=0-8');
  });

  it('maxBytes 为 0 也要带上（`bytes=0-0` 恰好取 1 字节）', async () => {
    handlers.getObject = () => ({ Body: Buffer.from('a') });
    const svc = new CosService();
    await svc.getObject('k', { maxBytes: 0 });
    expect(calls.getObject[0]!['Range']).toBe('bytes=0-0');
  });
});

describe('CosService.getObject / tryGetObject', () => {
  it('返回 Buffer（SDK 给 Uint8Array 时也转成 Buffer）', async () => {
    handlers.getObject = () => ({ Body: new Uint8Array([1, 2, 3]) });
    const svc = new CosService();
    const buf = await svc.getObject('k');
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect([...buf]).toEqual([1, 2, 3]);
  });

  it('⚠️ `NoSuchKey` → tryGetObject 返回 null（不抛）', async () => {
    handlers.getObject = () => {
      throw { code: 'NoSuchKey', message: 'not found', statusCode: 404 };
    };
    const svc = new CosService();
    expect(await svc.tryGetObject('k')).toBeNull();
  });

  it('⚠️ 其它 COS 错误**不能**被 tryGetObject 吞成 null', async () => {
    // 桶不存在 / 密钥错 也会返回 404。吞成 null 会让「校验 1 未找到 m3u8」
    // 这种业务结论掩盖掉一个配置事故
    handlers.getObject = () => {
      throw { code: 'NoSuchBucket', message: 'bucket not found', statusCode: 404 };
    };
    const svc = new CosService();
    await expect(svc.tryGetObject('k')).rejects.toThrow(/NoSuchBucket/);
  });

  it('Body 为 undefined → 抛错（不能把空对象当成功）', async () => {
    handlers.getObject = () => ({});
    const svc = new CosService();
    await expect(svc.getObject('k')).rejects.toThrow(/空 Body/);
  });

  it('SDK 的错误对象被转成 Error 且**保留 code**', async () => {
    handlers.getObject = () => {
      throw { code: 'AccessDenied', message: 'denied' };
    };
    const svc = new CosService();
    await expect(svc.getObject('k')).rejects.toThrow(/AccessDenied/);
  });
});

describe('⚠️ CosService.headObject（封面存在性校验用）', () => {
  /**
   * ⚠️ **`headObject` 与 `getObject` 的「不存在」判定不一样，这里钉住它。**
   *
   * 实测（打真实 COS）：
   *   · `getObject` 对不存在的 key → `{ code: 'NoSuchKey', statusCode: 404 }`
   *   · `headObject` 对不存在的 key → `{ code: '404',      statusCode: 404 }`
   *
   * HEAD 没有响应体，COS 拿不到 `<Code>NoSuchKey</Code>`，只能返回泛化的 404。
   * 照抄 `getObject` 的判定会让封面校验把 404 当成服务端错误（500）。
   */
  it('⚠️ `{ code: "404" }` → 返回 null（HEAD 的真实形态）', async () => {
    handlers.headObject = () => {
      throw { code: '404', name: '404', message: 'Not Found', statusCode: 404 };
    };
    const svc = new CosService();
    expect(await svc.headObject('cover/1/nope.jpg')).toBeNull();
  });

  it('⚠️ 只有 `statusCode: 404`（没有 code）→ 也返回 null', async () => {
    // 这条钉住 `toError` 必须保留 statusCode —— 早期它只复制 code，
    // 于是这个判定永远不成立
    handlers.headObject = () => {
      throw { statusCode: 404, message: 'Not Found' };
    };
    const svc = new CosService();
    expect(await svc.headObject('cover/1/nope.jpg')).toBeNull();
  });

  it('⚠️ 只给 `code: "NoSuchKey"`（**没有 statusCode**）也认', async () => {
    // ⚠️ 这里**刻意不带 `statusCode`** —— 带了的话 `statusCode === 404`
    //    那条分支会先命中，这条用例就**钉不住 `isNoSuchKey`**
    //    （变异掉它仍然全绿）。这是本项目第二次踩到的「假守卫」。
    handlers.headObject = () => {
      throw { code: 'NoSuchKey' };
    };
    const svc = new CosService();
    expect(await svc.headObject('k')).toBeNull();
  });

  it('⚠️ 其它错误**不能**被吞成 null（403 是权限问题，不是文件不存在）', async () => {
    handlers.headObject = () => {
      throw { code: 'AccessDenied', message: 'denied', statusCode: 403 };
    };
    const svc = new CosService();
    await expect(svc.headObject('k')).rejects.toThrow(/AccessDenied/);
  });

  it('对象存在 → 返回 size（从 content-length 读）', async () => {
    handlers.headObject = () => ({
      statusCode: 200,
      headers: { 'content-length': '20480' },
    });
    const svc = new CosService();
    expect(await svc.headObject('cover/1/a.jpg')).toEqual({ size: 20480 });
  });

  it('⚠️ **不下载内容** —— 只发 head 请求（封面可能几 MB）', async () => {
    handlers.headObject = () => ({ statusCode: 200, headers: {} });
    const svc = new CosService();
    await svc.headObject('cover/1/a.jpg');
    expect(calls.headObject).toHaveLength(1);
    expect(calls.getObject).toHaveLength(0);
  });

  it('未配置 COS → 10414（与其它方法一致）', async () => {
    clearEnv();
    const svc = new CosService();
    await expect(svc.headObject('k')).rejects.toBeInstanceOf(BizException);
  });
});

describe('CosService.putObject / deleteObject', () => {
  it('deleteObject 把 Key 透传给 SDK', async () => {
    const svc = new CosService();
    await svc.deleteObject('hls/12/88/x/a.key');
    expect(calls.deleteObject[0]!['Key']).toBe('hls/12/88/x/a.key');
  });

  it('putObject 带上 ContentType（给了才带）', async () => {
    const svc = new CosService();
    await svc.putObject('k', 'body', 'text/plain');
    expect(calls.putObject[0]!['ContentType']).toBe('text/plain');

    await svc.putObject('k', 'body');
    expect(calls.putObject[1]).not.toHaveProperty('ContentType');
  });

  it('deleteObject 失败 → 抛 Error（调用方要能区分成败）', async () => {
    handlers.deleteObject = () => {
      throw { code: 'AccessDenied', message: 'no delete permission' };
    };
    const svc = new CosService();
    await expect(svc.deleteObject('k')).rejects.toThrow(/AccessDenied/);
  });
});

describe('⚠️ 未配置 COS 时', () => {
  it('每个方法都抛 10414，而不是崩或静默', async () => {
    clearEnv();
    const svc = new CosService();

    for (const call of [
      () => svc.getObject('k'),
      () => svc.tryGetObject('k'),
      () => svc.listObjects('p/'),
      () => svc.putObject('k', 'b'),
      () => svc.deleteObject('k'),
      // ⚠️ 同步方法也在这一组里 —— `getSignedUrl` 与 `getSignedPutUrl` 是
      //    同步返回 string 的（见它们的注释），漏在枚举外会让新增的
      //    失败路径没有护栏
      async () => svc.getSignedUrl('k'),
      async () => svc.getSignedPutUrl('k', 60),
    ]) {
      const e = await call().then(
        () => null,
        (err: unknown) => err,
      );
      expect(e).toBeInstanceOf(BizException);
      expect((e as BizException).code).toBe(EC.OBJECT_STORAGE_NOT_CONFIGURED);
    }
  });

  it('⚠️ 只配了一半（缺 SECRET_KEY）也算未配置', async () => {
    delete process.env['COS_SECRET_KEY'];
    const svc = new CosService();
    expect(svc.configured).toBe(false);
    await expect(svc.getObject('k')).rejects.toBeInstanceOf(BizException);
  });

  it('⚠️ 全是空格也算未配置（trim 过）', async () => {
    process.env['COS_BUCKET'] = '   ';
    const svc = new CosService();
    expect(svc.configured).toBe(false);
  });

  it('配置齐全时 configured 为 true，且构造不抛', () => {
    const svc = new CosService();
    expect(svc.configured).toBe(true);
    expect(svc.bucket).toBe('hongguo-1300000000');
  });
});

/**
 * ⚠️ 这一组补的是**比 `IsTruncated` 更早就存在的空洞**：
 * `getSignedUrl` 从写下来那天起就没有任何用例（`upload.service.spec.ts`
 * 把整个 `CosService` 换成了假对象）。而它是**上传侧唯一凭证机制**的落点。
 */
describe('⚠️ CosService.getSignedPutUrl（上传侧唯一凭证）', () => {
  beforeEach(() => {
    clearEnv();
    configureEnv();
    for (const k of Object.keys(calls) as Array<keyof typeof calls>) calls[k].length = 0;
  });

  it('传给 SDK 的 `Method` 必须是 `PUT`', () => {
    const svc = new CosService();
    svc.getSignedPutUrl('hls/1/2/abc/seg_0000.ts', 1800);

    const p = calls.getObjectUrl.at(-1)!;
    // ⚠️ 少了它签出来的是 **GET** 授权：客户端 PUT 会 403，而 URL 看起来
    //    完全正常 —— 这类错误只能靠这一条断言发现
    expect(p['Method']).toBe('PUT');
    expect(p['Sign']).toBe(true);
  });

  it('Key / Expires / 桶信息原样透传', () => {
    const svc = new CosService();
    svc.getSignedPutUrl('cover/42/x.jpg', 600);

    const p = calls.getObjectUrl.at(-1)!;
    expect(p['Key']).toBe('cover/42/x.jpg');
    expect(p['Expires']).toBe(600);
    expect(p['Bucket']).toBe('hongguo-1300000000');
    expect(p['Region']).toBe('ap-guangzhou');
  });

  it('同步返回 string（调用方把它塞进同步的 map，不能变成 Promise）', () => {
    const svc = new CosService();
    const url = svc.getSignedPutUrl('a.ts', 60);
    expect(typeof url).toBe('string');
    expect(url).toContain('a.ts');
  });

  it('⚠️ 下载用的 `getSignedUrl` **不能**带 `Method: PUT`', () => {
    const svc = new CosService();
    svc.getSignedUrl('hls/1/2/abc/index.m3u8');

    const p = calls.getObjectUrl.at(-1)!;
    // 缺省即 GET。若有人「顺手」把两个方法合并成一个，这条会红
    expect(p['Method']).toBeUndefined();
    expect(p['Sign']).toBe(true);
  });
});
