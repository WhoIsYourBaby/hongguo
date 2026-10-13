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
    // D6 已定：走 AssumeRole + 单对象 PutObject（不是预签名 POST）
    expect(pickUploader("aws-s3")).toBe("aws-sdk");
  });

  it("driver 缺省 / 未知时报错，而不是默默按 COS 传（换云时会全 403）", () => {
    expect(() => pickUploader(undefined as unknown as string)).toThrow();
    expect(() => pickUploader("aliyun-oss")).toThrow();
  });
});
