import { describe, expect, it, vi } from "vitest";

/**
 * 只测**纯函数**（对象名生成与图片白名单）。
 * `cos-js-sdk-v5` 是浏览器 SDK，模块顶层就引它 —— 按本仓惯例切断这条边
 * （见 `review.test.ts` 的说明：不是把浏览器环境搬进来，而是 mock 掉重的那条）。
 */
vi.mock("cos-js-sdk-v5", () => ({ default: class {} }));

import {
  IMAGE_EXT,
  IMAGE_MAX_BYTES,
  buildImageObjectName,
  pickUploader
} from "@/utils/cos-upload";
import { buildPostFormFields, postExpiresAt } from "@/utils/s3-upload";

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
  });

  it("driver 缺省 / 未知时报错，而不是默默按 COS 传（换云时会全 403）", () => {
    expect(() => pickUploader(undefined as unknown as string)).toThrow();
    expect(() => pickUploader("aliyun-oss")).toThrow();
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
      buildPostFormFields({ ...post, fields: { ...post.fields, key: "" } }, "a.ts")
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
    expect(postExpiresAt({ url, fields: { policy: "!!!not-base64!!!" } })).toBeNull();
    expect(
      postExpiresAt({ url, fields: { policy: btoa("not json") } })
    ).toBeNull();
    // JSON 合法但没有 expiration / 类型不对
    expect(postExpiresAt({ url, fields: { policy: policyB64({}) } })).toBeNull();
    expect(
      postExpiresAt({ url, fields: { policy: policyB64({ expiration: 123 }) } })
    ).toBeNull();
    // expiration 不是合法时间
    expect(
      postExpiresAt({ url, fields: { policy: policyB64({ expiration: "x" }) } })
    ).toBeNull();
  });
});
