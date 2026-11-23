import { Injectable, Logger } from '@nestjs/common';

import { EC } from '../../../common/constants/error-code.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';

const TOKEN_API = 'http://api.appmeta.cn';
const DOWNLOAD_API = 'http://download.appmeta.cn';

/**
 * 官网 Android 安装包直链（fir / betaqr）。
 *
 * 文档：https://www.betaqr.com.cn/docs/install
 * 密钥只读环境变量，不下发前端。
 */
@Injectable()
export class UserAppService {
  private readonly logger = new Logger(UserAppService.name);

  /**
   * 向 fir 换取带短期 auth_key 的 APK URL。
   * 失败统一 `90003`，避免把 fir 原始错误细节暴露给浏览器。
   */
  async resolveAndroidApkUrl(): Promise<string> {
    const apiToken = process.env['FIR_API_TOKEN']?.trim() ?? '';
    const appId = process.env['FIR_APP_ID']?.trim() ?? '';
    const releaseId = process.env['FIR_RELEASE_ID']?.trim() || undefined;

    if (!apiToken || !appId) {
      this.logger.error('FIR_API_TOKEN / FIR_APP_ID missing');
      throw new BizException(EC.EXTERNAL_SERVICE_ERROR, 'Android 下载暂不可用');
    }

    try {
      const tokenUrl =
        `${TOKEN_API}/apps/${encodeURIComponent(appId)}/download_token` +
        `?api_token=${encodeURIComponent(apiToken)}`;
      const tokenRes = await fetch(tokenUrl);
      const tokenBody = (await tokenRes.json().catch(() => ({}))) as {
        download_token?: string;
      };
      if (!tokenRes.ok || !tokenBody.download_token) {
        this.logger.error(
          `fir download_token failed: ${tokenRes.status} ${JSON.stringify(tokenBody)}`,
        );
        throw new BizException(EC.EXTERNAL_SERVICE_ERROR, 'Android 下载暂不可用');
      }

      const qs = new URLSearchParams({
        download_token: tokenBody.download_token,
      });
      if (releaseId) qs.set('release_id', releaseId);

      const installUrl =
        `${DOWNLOAD_API}/apps/${encodeURIComponent(appId)}/install?${qs}`;
      const installRes = await fetch(installUrl, { method: 'POST' });
      const installBody = (await installRes.json().catch(() => ({}))) as {
        url?: string;
      };
      if (!installRes.ok || !installBody.url) {
        this.logger.error(
          `fir install failed: ${installRes.status} ${JSON.stringify(installBody)}`,
        );
        throw new BizException(EC.EXTERNAL_SERVICE_ERROR, 'Android 下载暂不可用');
      }

      return installBody.url;
    } catch (err) {
      if (err instanceof BizException) throw err;
      this.logger.error('fir resolve failed', err as Error);
      throw new BizException(EC.EXTERNAL_SERVICE_ERROR, 'Android 下载暂不可用');
    }
  }
}
