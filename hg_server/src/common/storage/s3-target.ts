/**
 * S3 兼容协议的**寻址推导** —— 全项目唯一一份实现。
 *
 * 覆盖两个 S3 协议 driver（`aws-s3` / `aliyun-oss`），但**只依赖纯函数模块**
 * （`storage-profile.ts` 的 `isHttpEndpoint` 与 `aliyunOssEndpoint`），
 * 所以 `feedback-image.ts` 这类不该 import AWS SDK 的模块也能用它推导 host。
 *
 * ## 为什么必须收敛到一份
 *
 * SigV4 **不覆盖 scheme 与寻址风格**（host 属于 `SignedHeaders`，但「host 该是什么」
 * 是调用方算的）。所以 host 少一段、bucket 没进路径、`http` 写成 `https`，
 * 算出来的都是**完全合法的签名** —— 表现是「预签名 URL 能下载，直传 POST 却 404」，
 * 而两侧各自看起来都正常。
 *
 * 本文件有三个消费方，三者必须逐字同源：
 * 1. `AwsS3Driver.presignTarget` —— GET 预签名 URL；
 * 2. `StsService.signPresignedPost` —— 浏览器直传的预签名 POST；
 * 3. `feedback-image.ts` —— 反馈图 URL 的允许宿主列表。
 *
 * ## 两条 driver 的寻址规则（差异极大，不能互相复用）
 *
 * | driver | 端点 | 寻址 |
 * |---|---|---|
 * | `aws-s3` 官方端点 | 空 | 虚拟主机 `<bucket>.s3[.<region>].amazonaws.com` |
 * | `aws-s3` 自定义端点 | MinIO / R2 | **path-style**：`host` = 端点 host，bucket 进路径 |
 * | `aliyun-oss` | 派生值（必非空） | **只支持虚拟主机**：`<bucket>.s3.oss-<region>.aliyuncs.com` |
 *
 * ⚠️ **OSS 只支持虚拟主机风格**（阿里云官方明确：path-style 会被拒）。
 * 所以阿里云分支**绝不能**套用 AWS 的「自定义端点 → path-style」逻辑 ——
 * 那会把 bucket 拼进 URL 路径，请求必然 404，而签名本身合法。
 */

import { aliyunOssEndpoint, isHttpEndpoint } from './storage-profile.js';
import type { S3CompatibleDriver } from './storage.types.js';

/** `resolveS3Target` 的入参。`driver` 决定寻址风格，`endpoint` 的含义随 driver 变 */
export interface S3TargetInput {
  driver: S3CompatibleDriver;
  region: string;
  bucket: string;
  /** aws-s3：`AWS_S3_ENDPOINT` 或空；aliyun-oss：派生端点（必非空） */
  endpoint: string;
}

export interface S3Target {
  /** 端点的 host，**不含 scheme**（虚拟主机风格时已带上 bucket 前缀） */
  host: string;
  /** 跟随端点的 scheme（MinIO 常见 `http`）；官方 / 阿里云端点恒 `https` */
  scheme: 'http' | 'https';
  /** bucket 是否在 **URL 路径**里（path-style）。虚拟主机风格恒 `false` */
  bucketInPath: boolean;
}

/**
 * 推导 S3 协议的端址与寻址风格。
 *
 * ⚠️ **全部响亮失败**：配置残缺 / 形态非法时抛错，绝不静默退化 ——
 * 阿里云分支退化成 AWS 官方端点意味着「签名合法、网络可达，对象却读写到另一朵云上」。
 */
export function resolveS3Target(input: S3TargetInput): S3Target {
  if (input.driver === 'aliyun-oss') {
    // ⚠️ **空端点必须响亮失败，绝不能落进下面的 AWS 官方端点分支。**
    //    `new S3Client({ region, credentials })` 不传 endpoint 时会打向
    //    `s3.<region>.amazonaws.com` —— 签名合法、网络可达，只是把对象
    //    读写到了 AWS 上。典型的静默跨云。
    if (input.endpoint.trim() === '') {
      throw new Error(
        'driver=aliyun-oss 的 S3 端点为空：端点必须由 region 派生' +
          `（${aliyunOssEndpoint('{region}')}），空值说明配置解析或 driver 分派有 bug`,
      );
    }
    assertHttpEndpoint(input.endpoint);
    const url = new URL(input.endpoint);
    // ⚠️ **虚拟主机风格**：bucket 是 host 的第一段。OSS 只支持这一种寻址，
    //    path-style（`.../bucket/key`）会被直接拒绝。
    return {
      host: `${input.bucket}.${url.host}`,
      scheme: url.protocol === 'http:' ? 'http' : 'https',
      bucketInPath: false,
    };
  }

  // ── 以下为 aws-s3 分支：行为逐字保持（自定义端点 → path-style）──
  if (input.endpoint) {
    // ⚠️ **必须显式校验，不能只 `new URL()`。** SigV4 不覆盖 host，所以
    //    「host 为空」与「host 写错」算出来的都是**合法签名**：
    //    `endpoint='minio.local:9000'` 会被 `new URL` 当成 scheme（**不抛**），
    //    于是返回 `{host:'', scheme:'https'}`，最终产出
    //    `https:///bucket/key?...&X-Amz-Signature=…` —— 形状像 URL、请求必失败，
    //    而失败现象发生在浏览器侧（404 / DNS），服务端一片安静。
    //    判定与配置层同源（`isHttpEndpoint`），不在这里再写一份。
    assertHttpEndpoint(input.endpoint);
    const url = new URL(input.endpoint);
    return {
      host: url.host,
      scheme: url.protocol === 'http:' ? 'http' : 'https',
      bucketInPath: true,
    };
  }

  // ⚠️ us-east-1 的默认域名**不带地域**（S3 的历史行为）
  const regionPart = input.region === 'us-east-1' ? '' : `.${input.region}`;
  return {
    host: `${input.bucket}.s3${regionPart}.amazonaws.com`,
    scheme: 'https',
    bucketInPath: false,
  };
}

/** 端点形态校验 —— 判定口径在 `storage-profile.ts`（配置层与实现层同源） */
function assertHttpEndpoint(endpoint: string): void {
  if (!isHttpEndpoint(endpoint)) {
    throw new Error(
      `非法的 S3 端点 "${endpoint}"：必须写成 http(s)://host[:port]` +
        '（缺 scheme 会算出 host 为空的签名 URL）',
    );
  }
}
