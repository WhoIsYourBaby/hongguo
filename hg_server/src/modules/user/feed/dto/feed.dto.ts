import { CursorQueryDto } from '../../../../common/dto/pagination.dto.js';

/**
 * `GET /api/user/feed` 的入参。
 *
 * 直接继承共享基类 `CursorQueryDto`（`s00-common.md:625`「各模块继承」）：
 * - `cursor`：不透明 base64 串，客户端原样回传（空串按首页处理）
 * - `limit`：默认 20、上限 100，**超出按上限截断而不报错**（`s00-common.md:621`）
 *
 * ⚠️ `c04-feed.md:21` 的示例写的是 `limit=10` —— 那是**请求示例**，
 *    不是默认值；全局游标分页的默认值是共享契约定的 20，这里不另设一套。
 */
export class FeedQueryDto extends CursorQueryDto {}
