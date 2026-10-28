/**
 * 反馈配图的**归属校验** —— 纯函数，不是 Service。
 *
 * ## 为什么不能只校验「是不是 URL」
 *
 * `feedback.images` 是客户端直传 COS 后回填的 URL 数组（走 `s01-upload` 的
 * `feedback_image` 场景，见 `docs/c02-account.md` 5.4）。客户端**能自由编造**
 * 这个数组，所以只判断 `new URL()` 能不能解析是不够的：
 *
 * | 攻击/误用 | 只校验「是 URL」 | 本文件的校验 |
 * |---|---|---|
 * | `https://evil.com/feedback/1/x.jpg` | ✅ 放行 | ❌ 宿主不在允许列表 |
 * | `https://<bucket>/feedback/2/x.jpg`（**别人的图**） | ✅ 放行 | ❌ 归属前缀不是 `feedback/1/` |
 * | `https://<bucket>/feedback/1/../2/x.jpg` | ✅ 放行 | ❌ 解码后含 `..` |
 * | `https://<bucket>/cover/1/x.jpg`（拿封面冒充反馈图） | ✅ 放行 | ❌ 归属前缀不匹配 |
 *
 * ## 前缀的事实来源
 *
 * `feedback/{userId}/` 是 **`s01-upload` 的 `UPLOAD_SCENES.feedback_image.prefix`**
 * 逐字相同的字符串（`src/modules/upload/upload-scene.ts`）。签发凭证时服务端按调用者
 * 身份拼这个前缀、客户端无从指定 —— 所以「URL 落在自己的前缀下」等价于
 * 「这张图确实是自己这个账号传上来的」。
 *
 * ⚠️ 不要从 upload 模块 import 那个函数：它算的是「写入前缀」（不带前导 `/`），
 *    本文件算的是「URL 路径前缀」。两处共用同一段字面量，改一处要同时改另一处，
 *    单测 `feedback-image.spec.ts` 钉住了这个字面量。
 */

import { resolveS3Target } from '../../../common/storage/s3-target.js';
import { resolveStorageProfile } from '../../../common/storage/storage-profile.js';
import { isS3CompatibleDriver } from '../../../common/storage/storage.types.js';

/** 单条反馈最多 3 张图（`docs/c02-account.md` 5.4） */
export const FEEDBACK_IMAGE_MAX = 3;

/** 归属前缀（**与 `upload-scene.ts` 的 `feedback_image.prefix` 同源**） */
export function feedbackImagePrefix(userId: number): string {
  return `feedback/${userId}/`;
}

/**
 * 允许的图片宿主：**当前 driver 的**对象存储默认域名 + `CDN_BASE` +
 * `PUBLIC_BASE_URL` 的主机名。
 *
 * ⚠️ **default 域名按 driver 分支，但推导统一走 `resolveS3Target`**：
 * S3 协议驱动（`aws-s3` / `aliyun-oss`）的 host 与「GET 预签名 URL」「浏览器
 * 直传 POST」**同源**（`s3-target.ts`，全项目唯一一份寻址推导）。自己再推导
 * 一遍就有了第二个事实来源 —— 漂移的表现是「图传上去了、提交反馈却被拒」。
 * · `aws-s3` → 官方端点 `<bucket>.s3[.<region>].amazonaws.com`；自定义端点则
 *   是端点的 hostname（MinIO）；
 * · `aliyun-oss` → `<bucket>.s3.oss-<region>.aliyuncs.com`；
 * · `tencent-cos` → `<bucket>.cos.<region>.myqcloud.com`（COS 不走 S3 寻址）。
 *
 * driver 一律取自 `resolveStorageProfile(env).driver` —— 与 `CosService`
 * 的分派**同一个函数**，不在这里自己解析 `STORAGE_DRIVER`（否则就有第二个
 * 事实来源，「非法值算哪一边」一漂移的表现就是图片被全拒或全放行）。
 *
 * ⚠️ **fail-closed**：所有来源都没配时返回空数组 —— 此时任何反馈图都会被拒
 * （而不是「不校验」）。生产环境的桶 / 地域（按 driver）与 `PUBLIC_BASE_URL`
 * 由 `assertProductionConfig()` 强制非空，不会走到这里。
 */
export function feedbackImageAllowedHosts(
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const hosts = new Set<string>();

  const bucket = env['COS_BUCKET']?.trim();
  const region = env['COS_REGION']?.trim();

  // ⚠️ 用 `resolveStorageProfile(env).driver` —— 与 `CosService` 的分派**同一个函数**。
  //    自己再解析一遍 `STORAGE_DRIVER` 就有了第二个事实来源，
  //    而「非法值算哪一边」这种细节一漂移，表现就是图片被全拒或全放行。
  const profile = resolveStorageProfile(env);

  if (isS3CompatibleDriver(profile.driver)) {
    // ⚠️ 桶 / 地域缺任一项时**不推导**任何 host（fail-closed，与旧行为一致）：
    //    带着空值调 `resolveS3Target` 会拼出 `.s3..amazonaws.com` 这种垃圾域名，
    //    放进允许列表毫无意义 —— 缺失项本身已由状态页 / 生产断言暴露。
    //    （CDN_BASE / PUBLIC_BASE_URL 的 host 不受影响，下面照常收集。）
    if (profile.bucket && profile.region) {
      try {
        const target = resolveS3Target({
          driver: profile.driver,
          region: profile.region,
          bucket: profile.bucket,
          endpoint: profile.endpoint ?? '',
        });
        // ⚠️ 允许列表要与 `URL.hostname` 比（**不带端口**），所以这里也取 hostname：
        //    MinIO 端点 `minio.local:9000` 的 hostname 是 `minio.local`。
        hosts.add(
          new URL(`${target.scheme}://${target.host}`).hostname.toLowerCase(),
        );
      } catch {
        // 端点非法（AWS 自定义端点写错 / aliyun 端点缺失）就不把它当允许来源
        // —— fail-closed，与下面 CDN_BASE 的处理同一口径（生产由启动断言兜底）
      }
    }
  } else if (bucket && region) {
    // 腾讯云 COS 默认域名：<bucket>.cos.<region>.myqcloud.com
    hosts.add(`${bucket}.cos.${region}.myqcloud.com`.toLowerCase());
  }

  for (const raw of [env['CDN_BASE'], env['PUBLIC_BASE_URL']]) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    try {
      hosts.add(new URL(trimmed).hostname.toLowerCase());
    } catch {
      // 配置写错就不把它当允许来源；**不抛** —— 否则一个坏的环境变量会让
      // 提交反馈整条链路 500，而正确行为只是「这张图不被信任」
    }
  }

  return [...hosts];
}

/** 百分号解码；解码失败（非法转义）返回 null */
function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/**
 * 单张图的校验：返回**问题描述**（`null` = 通过）。
 *
 * 判定顺序（每条都对应上表的一行）：
 * 1. 非空字符串
 * 2. 能被 `URL` 解析（拒绝相对路径、`javascript:` 之类）
 * 3. 协议是 http / https
 * 4. 宿主在允许列表（拒绝站外地址）
 * 5. 路径**解码后**没有 `..`（拒绝编码绕过）
 * 6. 路径解码后以 `/feedback/{userId}/` 开头（拒绝别人的图 / 非反馈图）
 */
export function feedbackImageProblem(
  raw: unknown,
  userId: number,
  allowedHosts: readonly string[],
): string | null {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return '图片地址必须是非空字符串';
  }

  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return '图片地址不是合法 URL';
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return `图片地址协议不受支持（${url.protocol}）`;
  }

  if (!allowedHosts.includes(url.hostname.toLowerCase())) {
    return `图片不是本站对象存储的地址（${url.hostname}）`;
  }

  const path = safeDecode(url.pathname);
  if (path === null) return '图片地址的路径含非法转义';
  if (path.includes('..')) return '图片地址的路径含上级跳转';

  if (!path.startsWith(`/${feedbackImagePrefix(userId)}`)) {
    return `图片必须位于自己的目录 ${feedbackImagePrefix(userId)} 下`;
  }

  return null;
}

/**
 * 校验整个数组，返回**字段级错误**（形状与 `ValidationPipe` 的
 * `validation.factory.ts` 一致：`{ 字段: [文案] }`，前端可直接绑定到表单项）。
 *
 * 返回空对象 = 全部通过。
 */
export function feedbackImageProblems(
  images: readonly unknown[],
  userId: number,
  allowedHosts: readonly string[],
): Record<string, string[]> {
  const out: Record<string, string[]> = {};

  if (images.length > FEEDBACK_IMAGE_MAX) {
    out['images'] = [`最多上传 ${FEEDBACK_IMAGE_MAX} 张图片`];
  }

  images.forEach((image, index) => {
    const problem = feedbackImageProblem(image, userId, allowedHosts);
    if (problem !== null) {
      out[`images[${index}]`] = [problem];
    }
  });

  return out;
}
