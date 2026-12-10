import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Max,
  Min,
} from 'class-validator';

import { IsOptionalButNotNull } from '../../../../common/dto/optional.decorator.js';
import { PageQueryDto } from '../../../../common/dto/pagination.dto.js';
import { EnabledStatus } from '../../../../generated/prisma/enums.js';

/**
 * VIP 套餐 / 金币档位的配置入参（`docs/b06-trade.md` §二 · 套餐配置）。
 *
 * ## ⚠️ 金额一律整数「分」，绝不浮点（§5.6）
 *
 * `priceCents` / `coinAmount` / `bonusCoin` 三个字段全用 `@IsInt()` 把住 ——
 * `100.5` 这种「元」被误当「分」传进来时直接 `10001`，
 * 而不是让 `Int` 列被静默截断成 `100`。
 *
 * ## ⚠️ 价格 / 天数的「业务」判定**不在这里**
 *
 * `b06` §六 给这两条配了专门的错误码（`21304` 价格不能为负、`21305` 天数必须大于 0）。
 * 把 `@Min(0)` / `@Min(1)` 写进 DTO 的话，请求会被 `ValidationPipe` 拦成
 * 通用的 `10001`（HTTP 400），**客户端拿不到具体原因** ——
 * 这是 `content.dto.ts` / `taxonomy.dto.ts` 反复记过的同一条规则。
 *
 * 所以：`priceCents` / `days` 只做 `@IsInt()`，符号与取值由 Service 判并抛 21304 / 21305。
 *
 * ## 唯一的例外：`coinAmount`
 *
 * 金币档位没有天数，而 `b06` §六 **没有**给「到账金币 ≤ 0」分配错误码，
 * 且跨模块复用错误码被明令禁止（`error-code.ts` 的模块区间注释）。
 * 因此它只能落在**参数形态**这一层：`@Min(1)` → `10001`。
 * `bonusCoin` 是赠送，允许 `0`，`@Min(0)`。
 */

/** 名称归一：先去首尾空白，**在 `@Length` 之前**执行（理由同 `taxonomy.dto.ts`） */
const Trim = (): PropertyDecorator =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );

/** 列表的 `status` 过滤：空串视为「未选择」 */
const BlankToUndefined = (): PropertyDecorator =>
  Transform(({ value }: { value: unknown }) => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  });

/**
 * 套餐 / 档位列表查询。
 *
 * ⚠️ **不带 `status` 时返回全部（含 `DISABLED`）** —— 这是管理端：
 * 运营要能看到被停用的套餐并**重新启用**它。C 端口径（只返回 `ENABLED`）
 * 在 `c07-trade` 侧，本模块不重复表达。
 */
export class ListPlansDto extends PageQueryDto {
  @IsOptional()
  @BlankToUndefined()
  @IsEnum(EnabledStatus)
  status?: EnabledStatus;
}

export class CreateVipPlanDto {
  @Trim()
  @IsString()
  @Length(1, 64, { message: '套餐名称长度需在 1–64 字符之间' })
  name!: string;

  /** 会员天数。`<= 0` → `21305`（Service 判） */
  @IsInt()
  days!: number;

  /** 价格（分）。`< 0` → `21304`（Service 判） */
  @IsInt()
  priceCents!: number;

  @IsOptionalButNotNull()
  @IsInt()
  @Min(-9999)
  @Max(9999)
  sort?: number;

  @IsOptionalButNotNull()
  @IsEnum(EnabledStatus)
  status?: EnabledStatus;
}

/**
 * 编辑 VIP 套餐。**部分更新** —— 只传要改的字段。
 *
 * ⚠️ **这里没有 `status`** —— 停用 / 启用走专门的
 * `PUT /vip-plans/:id/status`（§二 接口清单）。一个字段只有一个入口，
 * 日志里才不会同时出现「编辑套餐」和「切换状态」两种语义。
 */
export class UpdateVipPlanDto {
  @IsOptionalButNotNull()
  @Trim()
  @IsString()
  @Length(1, 64, { message: '套餐名称长度需在 1–64 字符之间' })
  name?: string;

  @IsOptionalButNotNull()
  @IsInt()
  days?: number;

  @IsOptionalButNotNull()
  @IsInt()
  priceCents?: number;

  @IsOptionalButNotNull()
  @IsInt()
  @Min(-9999)
  @Max(9999)
  sort?: number;
}

/** 启用 / 停用。**没有删除** —— `vip_order.planId` 是外键，见 §5.1 */
export class UpdatePlanStatusDto {
  @IsEnum(EnabledStatus)
  status!: EnabledStatus;
}

export class CreateCoinPlanDto {
  @Trim()
  @IsString()
  @Length(1, 64, { message: '档位名称长度需在 1–64 字符之间' })
  name!: string;

  /** 基础金币数。`<= 0` 属参数形态错误 → `10001`（理由见文件头） */
  @IsInt()
  @Min(1)
  coinAmount!: number;

  /** 赠送金币，`0` = 无赠送 */
  @IsOptionalButNotNull()
  @IsInt()
  @Min(0)
  bonusCoin?: number;

  /** 价格（分）。`< 0` → `21304`（Service 判） */
  @IsInt()
  priceCents!: number;

  @IsOptionalButNotNull()
  @IsInt()
  @Min(-9999)
  @Max(9999)
  sort?: number;

  @IsOptionalButNotNull()
  @IsEnum(EnabledStatus)
  status?: EnabledStatus;
}

/**
 * 编辑金币档位。**部分更新**。
 *
 * ⚠️ 与 VIP 套餐不同，这里**带 `status`** —— `b06` §二 只给金币档位留了
 * `GET/POST/PUT` 三条路由，**没有** `/coin-plans/:id/status`。
 * 所以停用金币档位的唯一入口就是本接口；`status` 的变更同样记进
 * `UPDATE_COIN_PLAN` 日志的 before/after 里。
 */
export class UpdateCoinPlanDto {
  @IsOptionalButNotNull()
  @Trim()
  @IsString()
  @Length(1, 64, { message: '档位名称长度需在 1–64 字符之间' })
  name?: string;

  @IsOptionalButNotNull()
  @IsInt()
  @Min(1)
  coinAmount?: number;

  @IsOptionalButNotNull()
  @IsInt()
  @Min(0)
  bonusCoin?: number;

  @IsOptionalButNotNull()
  @IsInt()
  priceCents?: number;

  @IsOptionalButNotNull()
  @IsInt()
  @Min(-9999)
  @Max(9999)
  sort?: number;

  @IsOptionalButNotNull()
  @IsEnum(EnabledStatus)
  status?: EnabledStatus;
}
