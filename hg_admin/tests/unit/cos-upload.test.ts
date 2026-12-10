import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 只测**纯函数**（对象名生成与图片白名单）。
 * `cos-js-sdk-v5` 是浏览器 SDK，模块顶层就引它 —— 按本仓惯例切断这条边
 * （见 `review.test.ts` 的说明：不是把浏览器环境搬进来，而是 mock 掉重的那条）。
 */
vi.mock("cos-js-sdk-v5", () => ({ default: class {} }));

import type { PresignedPostVo } from "@/api/upload";
import {
  IMAGE_EXT,
  IMAGE_MAX_BYTES,
  buildImageObjectName,
  pickUploader,
  type UploadOptions,
  type UploadProgress
} from "@/utils/cos-upload";
import {
  buildPostFormFields,
  decodeBase64Utf8,
  postExpiresAt,
  uploadViaPresignedPost
} from "@/utils/s3-upload";

/**
 * `buildImageObjectName` —— 封面的对象名。
 *
 * ⚠️ 它不只是「起个名」：扩展名必须与 `hg_server` 的 `IMAGE_TYPES`
 * 同源且**小写**，否则 STS 凭证 policy 的后缀白名单会把上传 403 掉。
 */
describe("buildImageObjectName", () => {
  it("三种白名单 MIME 各给对应小写扩展名", () => {
    expect(buildImageObjectName("image/jpeg", 1000, "abc123")).toBe(
      "rs-abc123.jpg"
    );
    expect(buildImageObjectName("image/png", 1000, "abc123")).toBe(
      "rs-abc123.png"
    );
    expect(buildImageObjectName("image/webp", 1000, "abc123")).toBe(
      "rs-abc123.webp"
    );
  });

  it("MIME 大小写不敏感（浏览器给的是小写，但别依赖它）", () => {
    expect(buildImageObjectName("IMAGE/JPEG", 1000, "x")).toBe("rs-x.jpg");
  });

  it("不在白名单的 MIME → null（调用方给可读提示，别硬传）", () => {
    expect(buildImageObjectName("image/gif")).toBeNull();
    expect(buildImageObjectName("image/jpg")).toBeNull();
    expect(buildImageObjectName("")).toBeNull();
  });

  it("⚠️ 不命中 Object.prototype 的键（constructor / __proto__ 必须也是 null）", () => {
    // 裸下标 `IMAGE_EXT[mime]` 会把原型上的键当成扩展名（返回函数/对象），
    // 拼出垃圾对象名直传 —— 契约是「不在白名单 → null」
    expect(buildImageObjectName("constructor", 1000, "x")).toBeNull();
    expect(buildImageObjectName("__proto__", 1000, "x")).toBeNull();
    expect(buildImageObjectName("toString", 1000, "x")).toBeNull();
    expect(buildImageObjectName("hasOwnProperty", 1000, "x")).toBeNull();
  });

  it("默认参数下的形状：时间戳36进制-随机36进制.扩展名", () => {
    // Math.random().toString(36).slice(2, 8) 可能短于 6 位（尾零被截）
    expect(buildImageObjectName("image/jpeg")).toMatch(
      /^[0-9a-z]+-[0-9a-z]{1,6}\.(jpg|png|webp)$/
    );
  });

  it("两次调用不撞名（时间戳+随机）", () => {
    const a = buildImageObjectName("image/png");
    const b = buildImageObjectName("image/png");
    expect(a).not.toBe(b);
  });
});

describe("图片白名单常量", () => {
  it("与 hg_server 的 IMAGE_TYPES 同源：jpeg/png/webp", () => {
    expect(Object.keys(IMAGE_EXT).sort()).toEqual([
      "image/jpeg",
      "image/png",
      "image/webp"
    ]);
  });

  it("大小上限 5 MB（与 hg_server 的 IMAGE_MAX_SIZE 同源）", () => {
    expect(IMAGE_MAX_BYTES).toBe(5 * 1024 * 1024);
  });
});

describe("上传引擎 · driver 分派", () => {
  it("⚠️ driver=tencent-cos 时不碰 S3 那条路（反之亦然）", () => {
    // 断言的是「选了哪条实现」，不是实现内部 —— 两条路的网络行为完全不同，
    // 走错的表现是整批 403 AccessDenied，看起来像权限没配好
    expect(pickUploader("tencent-cos")).toBe("cos");
    // D9 已定：走预签名 POST + 裸 fetch（不是 AssumeRole 临时凭证）
    expect(pickUploader("aws-s3")).toBe("presigned-post");
    // 阿里云 OSS（国际站）走 S3 兼容协议，预签名 POST 表单同形 —— 复用同一条路
    expect(pickUploader("aliyun-oss")).toBe("presigned-post");
  });

  it("driver 缺省 / 未知时报错，而不是默默按 COS 传（换云时会全 403）", () => {
    expect(() => pickUploader(undefined as unknown as string)).toThrow();
    expect(() => pickUploader("s3-compatible")).toThrow();
    expect(() => pickUploader("oss")).toThrow();
  });
});

/**
 * `buildPostFormFields` —— 预签名 POST 的表单字段（`driver = aws-s3`）。
 *
 * ⚠️ 服务端给的 `fields.key` 是**字面量** `"<prefix>${filename}"`，客户端要
 * **替换**占位符。写成拼接（`prefix + "${filename}" + name`）不会报错 ——
 * 它会在桶里创建一个真名叫 `${filename}` 的对象，只有 `complete` 的清单校验
 * 能看到「名字不对」，定位不到漏了这一步。
 */
describe("buildPostFormFields", () => {
  /** 服务端下发的最小表单：除了 key 还有 policy / signature（少一个都签名不符） */
  const post = {
    url: "https://bucket.s3.us-east-1.amazonaws.com/",
    fields: {
      key: "hls/7/12/v1-ab12cd/${filename}",
      policy: "BASE64POLICY",
      "x-amz-signature": "deadbeef",
      "x-amz-credential": "AKIA/20261013/us-east-1/s3/aws4_request"
    }
  };

  it("⚠️ ${filename} 被替换成真实文件名，且**不是拼接**", () => {
    const pairs = buildPostFormFields(post, "seg_001.ts");
    expect(pairs).toContainEqual(["key", "hls/7/12/v1-ab12cd/seg_001.ts"]);
    // 拼接的实现会得到 "…/${filename}seg_001.ts"：占位符还在
    expect(pairs.find(([k]) => k === "key")?.[1]).not.toContain("${filename}");
  });

  it("fields 键数正确，其余字段**原样照搬**（改了任何一个都会签名不符）", () => {
    const pairs = buildPostFormFields(post, "index.m3u8");
    expect(pairs).toHaveLength(Object.keys(post.fields).length);
    expect(pairs).toContainEqual(["policy", "BASE64POLICY"]);
    expect(pairs).toContainEqual(["x-amz-signature", "deadbeef"]);
    expect(pairs).toContainEqual([
      "x-amz-credential",
      "AKIA/20261013/us-east-1/s3/aws4_request"
    ]);
  });

  it("⚠️ fields 里没有 key 时抛错（放过去会传出一个键名错的对象）", () => {
    expect(() =>
      buildPostFormFields(
        { ...post, fields: { policy: "P", "x-amz-signature": "S" } },
        "a.ts"
      )
    ).toThrow();
  });

  it("空串 key 也算「不完整」（真值判断会把它和缺失混为一谈）", () => {
    expect(() =>
      buildPostFormFields(
        { ...post, fields: { ...post.fields, key: "" } },
        "a.ts"
      )
    ).toThrow();
  });

  it("文件名里含特殊字符时只替占位符，不做转义/改写", () => {
    const pairs = buildPostFormFields(post, "我的 封面.png");
    expect(pairs).toContainEqual(["key", "hls/7/12/v1-ab12cd/我的 封面.png"]);
  });
});

describe("postExpiresAt —— 从 POST policy 里读到期时刻", () => {
  /** 造一个 base64 policy（与真实 `fields.policy` 同形） */
  const policyB64 = (obj: unknown) => btoa(JSON.stringify(obj));

  it("小写 policy：解出 expiration 对应的 Unix 秒", () => {
    const seconds = postExpiresAt({
      url: "https://b.s3.amazonaws.com/",
      fields: { policy: policyB64({ expiration: "2026-10-13T11:00:00Z" }) }
    });
    expect(seconds).toBe(Math.floor(Date.parse("2026-10-13T11:00:00Z") / 1000));
  });

  it("⚠️ 大写 `Policy` 也认（官方 JS SDK 用大写，S3 对字段名大小写不敏感）", () => {
    const seconds = postExpiresAt({
      url: "https://b.s3.amazonaws.com/",
      fields: { Policy: policyB64({ expiration: "2026-10-13T11:00:00Z" }) }
    });
    expect(seconds).toBe(Math.floor(Date.parse("2026-10-13T11:00:00Z") / 1000));
  });

  it("⚠️ 解不出来一律返回 null（调用方按「未过期」处理，绝不因此重新 init）", () => {
    const url = "https://b.s3.amazonaws.com/";
    expect(postExpiresAt(null)).toBeNull();
    expect(postExpiresAt(undefined)).toBeNull();
    expect(postExpiresAt({ url, fields: {} })).toBeNull();
    // 非法 base64 / 非法 JSON
    expect(
      postExpiresAt({ url, fields: { policy: "!!!not-base64!!!" } })
    ).toBeNull();
    expect(
      postExpiresAt({ url, fields: { policy: btoa("not json") } })
    ).toBeNull();
    // JSON 合法但没有 expiration / 类型不对
    expect(
      postExpiresAt({ url, fields: { policy: policyB64({}) } })
    ).toBeNull();
    expect(
      postExpiresAt({ url, fields: { policy: policyB64({ expiration: 123 }) } })
    ).toBeNull();
    // expiration 不是合法时间
    expect(
      postExpiresAt({ url, fields: { policy: policyB64({ expiration: "x" }) } })
    ).toBeNull();
  });

  it("⚠️ 含非 ASCII 的 policy 必须按 UTF-8 解出来（atob 会静默乱码）", () => {
    // 服务端是 `Buffer.from(policyJson, 'utf8').toString('base64')` ——
    // policy 里一旦有中文（例如 `starts-with` 的中文前缀），
    // `atob` 出的是 Latin-1 字节串（`æ¡¶-æµè¯`）而不是 `桶-测试`。
    const expiration = "2026-10-13T11:00:00Z";
    const policyJson = JSON.stringify({
      expiration,
      conditions: [
        { bucket: "hongguo-media" },
        // 与 hg_server 的 `buildS3PostPolicy` 同形的条件
        ["starts-with", "$key", "剧集/1/"],
        ["content-length-range", 1, 64 * 1024 * 1024]
      ]
    });
    const b64 = Buffer.from(policyJson, "utf8").toString("base64");
    // 前置断言：`atob` 在这份 policy 上确实**静默**解错（不抛错，只是乱码）
    expect(atob(b64)).not.toBe(policyJson);
    expect(atob(b64)).not.toContain("剧集");

    // ⚠️ 直接钉住解码语义：`atob` 实现会让这条失败
    expect(decodeBase64Utf8(b64)).toBe(policyJson);
    expect(decodeBase64Utf8(b64)).toContain("剧集/1/");

    // 端到端：仍然解出正确的 Unix 秒（不是 null）
    const seconds = postExpiresAt({
      url: "https://hongguo-media.s3.us-east-1.amazonaws.com/",
      fields: { policy: b64 }
    });
    expect(seconds).not.toBeNull();
    expect(seconds).toBe(Math.floor(Date.parse(expiration) / 1000));
  });
});

// ══════════════════════ 预签名 POST 直传（网络路径） ══════════════════════

/** 与服务端 `buildS3PostPolicy` **同形**的最小预签名 POST */
function makePost(over: Partial<PresignedPostVo> = {}): PresignedPostVo {
  const policyJson = JSON.stringify({
    expiration: "2026-10-13T11:00:00Z",
    conditions: [
      { bucket: "hongguo-media" },
      ["starts-with", "$key", "hls/7/12/v1-ab12cd/"],
      ["content-length-range", 1, 64 * 1024 * 1024]
    ]
  });
  return {
    url: "https://hongguo-media.s3.us-east-1.amazonaws.com/",
    fields: {
      bucket: "hongguo-media",
      key: "hls/7/12/v1-ab12cd/${filename}",
      policy: Buffer.from(policyJson, "utf8").toString("base64"),
      "x-amz-algorithm": "AWS4-HMAC-SHA256",
      "x-amz-credential": "AKIA/20261013/us-east-1/s3/aws4_request",
      "x-amz-signature": "deadbeef"
    },
    ...over
  };
}

function baseOpts(post: PresignedPostVo): UploadOptions {
  return {
    driver: "aws-s3",
    post,
    region: "us-east-1",
    bucket: "hongguo-media",
    prefix: "hls/7/12/v1-ab12cd/"
  };
}

const makeFile = (name: string, content = "x") => new File([content], name);

/** 只做 `uploadViaPresignedPost` 用到的两个方法（`ok` 与 `text`） */
const okResponse = () => ({ ok: true, status: 200 }) as Response;
const errResponse = (status: number) =>
  ({
    ok: false,
    status,
    text: async () =>
      "<Error><Code>AccessDenied</Code><Message>denied</Message></Error>"
  }) as Response;

interface FetchCall {
  url: string;
  init: RequestInit;
}

/**
 * `uploadViaPresignedPost` 的网络路径用例。
 *
 * ⚠️ 这 181 行（`uploadViaPresignedPost` / `runPool` / `withRetry` /
 * `isRetryable`）此前**零直接用例** —— 同名文件互相覆盖、`atob` 乱码、
 * 403 白重试、`signal` 不生效这些都不是类型能拦住的。
 */
describe("uploadViaPresignedPost —— 预签名 POST 直传", () => {
  let calls: FetchCall[];

  beforeEach(() => {
    calls = [];
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function stubFetch(
    impl: (url: string, init: RequestInit) => Response | Promise<Response>
  ) {
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return Promise.resolve(impl(url, init));
    });
  }

  it("成功路径：POST 到 post.url、字段齐全、key 已替换、file 排在最后", async () => {
    const post = makePost();
    stubFetch(() => okResponse());
    const file = makeFile("seg_0001.ts", "content");

    const outcomes = await uploadViaPresignedPost([file], baseOpts(post));

    expect(outcomes).toEqual([{ name: "seg_0001.ts", ok: true, attempts: 1 }]);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(post.url);
    expect(calls[0].init.method).toBe("POST");
    // ⚠️ 绝不手动设 `Content-Type`（约束 1）：boundary 由浏览器生成
    expect(calls[0].init.headers).toBeUndefined();

    const form = calls[0].init.body as FormData;
    // 每个 `fields` 键值都在；`key` 是**替换**后的真实文件名
    for (const [k, v] of Object.entries(post.fields)) {
      if (k === "key") {
        expect(form.get(k)).toBe("hls/7/12/v1-ab12cd/seg_0001.ts");
        expect(String(form.get(k))).not.toContain("${filename}");
      } else {
        expect(form.get(k)).toBe(v);
      }
    }
    // 文件字段名固定 `file`，且必须在所有表单字段**之后**
    expect(form.get("file")).toBe(file);
    expect([...form.keys()]).toEqual([...Object.keys(post.fields), "file"]);
  });

  it("⚠️ 403 只发 1 次（post 过期 / policy 不符，重试不会好）", async () => {
    stubFetch(() => errResponse(403));

    const outcomes = await uploadViaPresignedPost(
      [makeFile("index.m3u8")],
      baseOpts(makePost())
    );

    expect(calls).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({ ok: false, attempts: 1 });
    // S3 的 XML 错误要转成可读文案，不能只说「上传失败」
    expect(outcomes[0].message).toContain("AccessDenied");
  });

  it("500 → 最多发 3 次（retries 默认 2）；退避用假定时器推进，不真等", async () => {
    vi.useFakeTimers();
    stubFetch(() => errResponse(500));

    const promise = uploadViaPresignedPost(
      [makeFile("seg_0001.ts")],
      baseOpts(makePost())
    );
    // 两次退避共 300 + 600 = 900ms；不推进定时器这个 promise 永远不 settle
    await vi.advanceTimersByTimeAsync(1000);
    const outcomes = await promise;

    expect(calls).toHaveLength(3);
    expect(outcomes[0]).toMatchObject({ ok: false, attempts: 3 });
  });

  it("429（限流）也重试：同样最多 3 次", async () => {
    vi.useFakeTimers();
    stubFetch(() => errResponse(429));

    const promise = uploadViaPresignedPost(
      [makeFile("seg_0001.ts")],
      baseOpts(makePost())
    );
    await vi.advanceTimersByTimeAsync(1000);
    await promise;

    expect(calls).toHaveLength(3);
  });

  it("⚠️ 404 只发 1 次（与 403 同类：地址/签名不对，重试不会好）", async () => {
    stubFetch(() => errResponse(404));

    const outcomes = await uploadViaPresignedPost(
      [makeFile("seg_0001.ts")],
      baseOpts(makePost())
    );

    expect(calls).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({ ok: false, attempts: 1 });
  });

  it("⚠️ 每次重试都重建 FormData（被 fetch 消费过的 body 不能复用）", async () => {
    vi.useFakeTimers();
    stubFetch(() => errResponse(500));

    const promise = uploadViaPresignedPost(
      [makeFile("seg_0001.ts")],
      baseOpts(makePost())
    );
    await vi.advanceTimersByTimeAsync(1000);
    await promise;

    expect(calls).toHaveLength(3);
    const forms = calls.map(c => c.init.body as FormData);
    // 三个**不同**的 FormData 实例，且每个都还带着文件字段
    expect(new Set(forms).size).toBe(3);
    for (const form of forms) expect(form.get("file")).toBeInstanceOf(File);
  });

  it("⚠️ opts.signal 透传给 fetch（取消上传要能中断在途请求）", async () => {
    const controller = new AbortController();
    stubFetch(() => okResponse());

    await uploadViaPresignedPost([makeFile("seg_0001.ts")], {
      ...baseOpts(makePost()),
      signal: controller.signal
    });

    expect(calls[0].init.signal).toBe(controller.signal);
  });

  it("⚠️ 批内**同名文件**按输入下标回填：一个成功一个失败，不许互相覆盖", async () => {
    // 用户选到父目录时，两集各有 `index.m3u8` / `seg_0000.ts` 是正常形态
    const good = makeFile("index.m3u8", "good");
    const bad = makeFile("index.m3u8", "bad");
    stubFetch((_url, init) =>
      (init.body as FormData).get("file") === bad
        ? errResponse(403)
        : okResponse()
    );

    const outcomes = await uploadViaPresignedPost(
      [good, bad],
      baseOpts(makePost())
    );

    expect(outcomes).toHaveLength(2);
    expect(outcomes.map(o => o.name)).toEqual(["index.m3u8", "index.m3u8"]);
    // 状态必须各归各位（老实现按文件名 `Map` 回填，两条会一模一样）
    expect(outcomes[0].ok).toBe(true);
    expect(outcomes[1].ok).toBe(false);
    expect(outcomes[0].ok).not.toBe(outcomes[1].ok);
  });

  it("⚠️ 「正在传」按唯一键区分：两个同名文件要显示两条", async () => {
    const files = [makeFile("seg_0000.ts", "a"), makeFile("seg_0000.ts", "b")];
    const pending: Array<() => void> = [];
    const seenCurrent: string[][] = [];
    let latest: UploadProgress | null = null;

    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      calls.push({ url, init });
      seenCurrent.push([...(latest?.current ?? [])]);
      return new Promise<Response>(resolve => {
        pending.push(() => resolve(okResponse()));
      });
    });

    const promise = uploadViaPresignedPost(files, {
      ...baseOpts(makePost()),
      concurrency: 2,
      onProgress: p => (latest = p)
    });
    await vi.waitFor(() => expect(pending).toHaveLength(2));

    // 老实现用 `Set<string>` → 同名只会剩一条
    expect(seenCurrent[1]).toEqual(["seg_0000.ts", "seg_0000.ts"]);

    pending.forEach(resolve => resolve());
    const outcomes = await promise;
    expect(outcomes.map(o => o.ok)).toEqual([true, true]);
  });
});
