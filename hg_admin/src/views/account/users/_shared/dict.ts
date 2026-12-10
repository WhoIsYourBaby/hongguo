import type {
  AccountStatus,
  CoinLedgerType,
  OrderStatus,
  UnlockType
} from "@/api/enums";

/**
 * C 端用户管理（`b05-user`）的枚举 → 展示文案 / 标签颜色。
 *
 * 为什么本模块自己一份（不并进 `views/content/_shared/dict.ts`）：
 * 项目约定就是「各模块 `_shared/` 各自集中」（见 CLAUDE.md 第八节），
 * 并进去会让「改剧库文案」和「改用户页文案」变成同一个文件的写冲突点。
 *
 * ⚠️ 字典的 key 用 `Record<T, …>` 而不是 `Partial<Record<T, …>>` ——
 * 服务端加了枚举成员时 TS 会直接报错，而不是运行时显示空白标签。
 *
 * ⚠️ 这里的 `AccountStatus` 与 `b02-account` 的**同名同值**（都是
 * `ACTIVE` / `DISABLED`），但**语义不同**：那边是「能不能登录后台」，
 * 这边是「App 账号能不能用」。文案要体现出来（「禁用」后 App 侧下一个
 * 请求即被拒），所以不复用 `account` 模块的字典。
 */

type TagType = "primary" | "success" | "warning" | "danger" | "info";

export interface DictItem {
  label: string;
  type: TagType;
}

/** C 端账号状态。封禁立即生效（`UserAuthGuard` 每次请求回查 `status`） */
export const USER_STATUS: Record<AccountStatus, DictItem> = {
  ACTIVE: { label: "正常", type: "success" },
  DISABLED: { label: "已封禁", type: "danger" }
};

/** 订单类型。合并列表里用它区分 VIP 单与金币单 */
export const ORDER_TYPE: Record<"VIP" | "COIN", DictItem> = {
  VIP: { label: "会员", type: "warning" },
  COIN: { label: "金币", type: "primary" }
};

/**
 * 订单状态。
 *
 * ⚠️ `CREATED` 是**未支付**（`c07-trade` 的状态机：先建单再 mock 支付），
 * 不是「已下单成功」。文案写「待支付」而不是「已创建」——后者运营看不懂。
 */
export const ORDER_STATUS: Record<OrderStatus, DictItem> = {
  CREATED: { label: "待支付", type: "info" },
  PAID: { label: "已支付", type: "success" },
  CANCELLED: { label: "已取消", type: "info" }
};

/**
 * 解锁方式。
 *
 * ⚠️ `VIP` 是**会员免费观看**留下的记录，`COIN` 才是花金币解锁的。
 * 但注意：**VIP 观看不写 `episode_unlock`**（`schema.prisma` 的设计约定），
 * 所以实践中这里几乎只会出现 `COIN` —— `VIP` 是历史/其它渠道可能产生的值，
 * 保留它是因为枚举存在，不代表前端要给出对应入口。
 */
export const UNLOCK_TYPE: Record<UnlockType, DictItem> = {
  COIN: { label: "金币解锁", type: "primary" },
  VIP: { label: "会员观看", type: "warning" }
};

/**
 * 金币流水类型。
 *
 * ⚠️ **`ADMIN_ADJUST` 是管理员补偿**（`b05` §5.2）—— 阶段 2 才会有数据，
 * 但字典现在就写全：老数据/直连改库产生的行也要能正常显示。
 */
export const LEDGER_TYPE: Record<CoinLedgerType, DictItem> = {
  RECHARGE: { label: "充值", type: "success" },
  UNLOCK: { label: "解锁消耗", type: "primary" },
  REFUND: { label: "退款", type: "warning" },
  ADMIN_ADJUST: { label: "管理员调整", type: "danger" }
};

/**
 * 取字典项，**取不到时返回一个安全的占位**。
 *
 * ⚠️ 服务端加了新枚举成员而前端字典没跟上的话，直接 `dict[value].label`
 * 会抛 `Cannot read property 'label' of undefined` —— 整页白屏。
 * 返回占位符至少能让运营看到「有个不认识的状态叫 XXX」。
 */
export function dictOf(
  dict: Record<string, DictItem>,
  value: string
): DictItem {
  return dict[value] ?? { label: value, type: "info" };
}

/** 字典 → `el-select` 的 `el-option` 列表 */
export function toOptions<T extends string>(
  dict: Record<T, DictItem>
): Array<{ label: string; value: T }> {
  return (Object.keys(dict) as T[]).map(value => ({
    label: dict[value].label,
    value
  }));
}
