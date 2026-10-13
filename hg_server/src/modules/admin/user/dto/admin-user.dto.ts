import {
  IsBoolean,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

import { PageQueryDto } from '../../../../common/dto/pagination.dto.js';
import {
  BlankToUndefined,
  OptionalBooleanQuery,
} from '../../../../common/dto/query-transforms.js';
import { AccountStatus } from '../../../../generated/prisma/enums.js';

/**
 * C 端用户列表查询入参（`docs/b05-user.md` §二）。
 *
 * 三个筛选维度：`keyword`（用户名**或**昵称）/ `status` / `isVip`。
 *
 * ⚠️ **分页字段是 `page`，不是 `currentPage`** —— 用通用 `PageQueryDto`。
 *
 * ⚠️ **业务判定不写在 DTO 里** —— `isVip` 的判据是 `vip_expire_at > NOW()`，
 * 只能由 Service 在查询时算（`b05` §5.6），DTO 只负责把 `"true"` / `"false"`
 * 变成真布尔。
 */
export class ListUsersDto extends PageQueryDto {
  /** 对 `username` 或 `nickname` 模糊匹配（`b05` §5.5，前缀匹配优先由索引决定） */
  @IsOptional()
  @BlankToUndefined()
  @IsString()
  @MaxLength(64)
  keyword?: string;

  /** `ACTIVE` / `DISABLED`。空串按「未选择」处理 */
  @IsOptional()
  @BlankToUndefined()
  @IsEnum(AccountStatus)
  status?: AccountStatus;

  /**
   * 是否会员。`b05` §5.6：这是**计算字段**（`vip_expire_at > NOW()`），
   * 不是数据库里的列。
   *
   * ⚠️⚠️ **必须用 `OptionalBooleanQuery()`，不能只写 `@IsOptional() @IsBoolean()`。**
   *
   * 全局管道开了 `enableImplicitConversion`，class-transformer 对 Boolean
   * 走的是 `Boolean(value)` —— 字符串 `'false'` 是非空字符串，
   * 于是 `?isVip=false` 会变成 **`true`**，**筛选条件整个反过来**；
   * 而前端清空筛选时发的 `?isVip=` 会变成 `false`（悄悄筛成「非会员」）。
   *
   * 更糟的是 `@Transform` 救不了：隐式转换发生在自定义 transform **之前**，
   * `@IsBoolean()` 也拦不住（`true` 是合法布尔）。完整实测矩阵见
   * `common/dto/query-transforms.ts` 的 `OptionalBooleanQuery`。
   */
  @IsOptional()
  @OptionalBooleanQuery()
  @IsBoolean()
  isVip?: boolean;
}

/**
 * 封禁 / 解封（`PUT /users/:id/status`）。
 *
 * ⚠️ `b05` 的接口清单只写了「封禁 / 解封」，**没有规定 body 形状**。
 * 这里选了与 `b02-account` 的 `UpdateStatusDto` **完全一致**的
 * `{ status }` 形态（而不是无 body 的 toggle），理由有两个：
 *
 * 1. **幂等** —— 重复封禁 / 重复解封都返回成功，不会互相翻转状态；
 * 2. **可审计** —— 请求体里就有目标状态，日志与客诉复盘时不用反推。
 */
export class UpdateUserStatusDto {
  @IsEnum(AccountStatus)
  status!: AccountStatus;
}

/**
 * 三个只读子列表的分页入参。
 *
 * ## ⚠️⚠️ 为什么必须各写一个类，而不是直接在控制器上写 `PageQueryDto`
 *
 * 这是一次**真实的线上 500**：控制器里写成
 *
 * ```ts
 * import type { PageQueryDto } from '...';       // ← 错的
 * @Get('users/:id/orders')
 * listOrders(@Query() query: PageQueryDto) {}
 * ```
 *
 * `import type` 在**运行时被完全擦除**，于是 `emitDecoratorMetadata` 为
 * 该参数发出的 `design:paramtypes` 是 `Object` —— 而 Nest 的
 * `ValidationPipe.toValidate()` 对 `Object` **直接返回 false，跳过转换**。
 * 结果：`query` 还是那个裸的 `{ page: '1', pageSize: '2' }` 普通对象，
 * 原型上的 `skip` / `take` **取值器根本不存在**，`query.take` 是 `undefined`，
 * Prisma 报 `Argument 'take' is missing`，接口 **HTTP 500**。
 *
 * ⚠️ 而 `page` / `pageSize` 两个字段本身**照样有值**（只是没转成数字），
 * 所以「参数像是传进来了」，很难一眼看出是 DTO 根本没生效。
 * `pnpm typecheck`、`pnpm lint`、全部 vitest 用例**都不会报** ——
 * vitest 走 esbuild，压根不产出 `design:paramtypes`。
 *
 * 结论：**凡是出现在 `@Query()` / `@Body()` 参数位置上的 DTO 类，
 * 必须是值导入（不能 `import type`）**。各写一个具名类既符合本仓库
 * 「每个列表接口一个 DTO」的惯例，也让「值导入」成为默认写法。
 * 回归守卫见 `admin-user.controller.spec.ts` 的源码断言。
 */
export class ListUserOrdersDto extends PageQueryDto {}

/** 解锁记录分页入参（暂无额外筛选，独立成类的原因同上） */
export class ListUserUnlocksDto extends PageQueryDto {}

/** 金币流水分页入参（暂无额外筛选，独立成类的原因同上） */
export class ListUserLedgerDto extends PageQueryDto {}
