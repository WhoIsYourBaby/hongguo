import { IsString } from 'class-validator';

import { PageQueryDto } from '../../../../common/dto/pagination.dto.js';

/**
 * `GET /api/user/search` 的查询参数。
 *
 * ⚠️ `q` **必传**（缺失 → `10001`）：App 的搜索框是「提交式」的，
 *    空词在前端就被拦下不发请求（`content_search.yaml` acceptance 第 1 条）。
 *
 * ⚠️ 这里**故意不加 `@MaxLength`** —— 契约规定「长度 > 50 由**服务端处理**
 *    （截断或拒绝）」（`c08-search.md` §5.5 / App spec `data_model.inputs`），
 *    那不是「参数不合法」，不该被管道拦成通用的 `10001`。
 *    超长与「空词 / 纯符号」的判定都在 `SearchService.normalizeKeyword()` 里，
 *    对应的错误码语义（`21102`）也归 c08 自己。
 *
 * `page` / `pageSize` 继承 `PageQueryDto`：默认 1 / 20，上限 100，**越界夹取不报错**。
 */
export class SearchQueryDto extends PageQueryDto {
  @IsString()
  q!: string;
}
