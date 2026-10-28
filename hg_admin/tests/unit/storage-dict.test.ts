import { describe, expect, it } from "vitest";

import { DRIVER_OPTIONS, driverLabel } from "@/views/system/_shared/dict";

describe("存储驱动展示字典", () => {
  it("三个 driver 都有中文名与一句话说明（顺序即展示顺序）", () => {
    expect(DRIVER_OPTIONS.map(o => o.value)).toEqual([
      "tencent-cos",
      "aws-s3",
      "aliyun-oss"
    ]);
    for (const o of DRIVER_OPTIONS) {
      expect(o.label.length).toBeGreaterThan(0);
      expect(o.hint.length).toBeGreaterThan(0);
    }
  });

  it("已知 driver 取到标签", () => {
    expect(driverLabel("tencent-cos")).toBe("腾讯云 COS");
    expect(driverLabel("aws-s3")).toBe("AWS S3");
    expect(driverLabel("aliyun-oss")).toBe("阿里云 OSS（国际站）");
  });

  it("⚠️ 未知 driver 不白屏：回落成原值", () => {
    expect(driverLabel("s3-compatible")).toBe("s3-compatible");
  });
});
