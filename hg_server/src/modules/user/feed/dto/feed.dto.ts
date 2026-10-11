import { Transform } from 'class-transformer';
import { IsInt, IsOptional } from 'class-validator';

import { CursorQueryDto } from '../../../../common/dto/pagination.dto.js';
import { MAX_FEED_SEED } from '../feed-shuffle.js';

/**
 * `GET /api/user/feed` 的入参。
 *
 * 直接继承共享基类 `CursorQueryDto`（`s00-common.md:625`「各模块继承」）：
 * - `cursor`：不透明 base64 串，客户端原样回传（空串按首页处理）
 * - `limit`：默认 20、上限 100，**超出按上限截断而不报错**（`s00-common.md:621`）
 *
 * ⚠️ `c04-feed.md` §二 的示例写的是 `limit=10` —— 那是**请求示例**，
 *    不是默认值；全局游标分页的默认值是共享契约定的 20，这里不另设一套。
 *
 * 本模块自己加的 `seed`：会话种子（`c04-feed.md` §5.10）。
 */
export class FeedQueryDto extends CursorQueryDto {
  /**
   * 会话种子（uint32，可选）：**同一个 App 会话内所有请求复用同一个值**，
   * 不同会话（冷启动 / 下拉刷新）换新值 → 首屏不同。
   *
   * ⚠️ **缺省 = 不打散**（与加这个参数之前逐项一致）—— 老客户端零影响，
   *    也是线上回滚开关，见 `feed-shuffle.ts` 的告示。
   *
   * ⚠️ **只有首页看它**：带 `cursor` 的翻页请求以**游标内的 `s`** 为准，
   *    否则客户端漏传 / 传错就会把翻页打乱（`feed.service.ts` 的 `getFeed`）。
   *
   * 取值口径沿用本仓库「**夹取而不报错**」的惯例（`pagination.dto.ts` 的 `clampInt`）：
   * 非法值按 0 处理，不返回参数错误 —— 一个笔误不该让整个信息流打不开。
   * 夹取范围是 uint32，与 `hash32` 的入参域一致。
   *
   * ⚠️ 夹取逻辑**故意写在本文件**而不是复用 `pagination.dto.ts` 的 `clampInt`：
   *    那个函数没有导出，而 `pagination.dto.ts` 是全项目共用的共享文件（其它模块也在继承
   *    `CursorQueryDto`），为一个模块的入参去改它的导出面不划算。
   */
  @IsOptional()
  @Transform(({ value }) =>
    value === undefined || value === null || value === ''
      ? undefined
      : clampSeed(value),
  )
  @IsInt()
  seed?: number;
}

/** 夹到 `[0, MAX_FEED_SEED]`；非数字按 0（等价于一个确定的合法种子） */
function clampSeed(value: unknown): number {
  const n = Number.parseInt(String(value), 10);
  if (Number.isNaN(n)) return 0;
  return Math.min(Math.max(n, 0), MAX_FEED_SEED);
}
