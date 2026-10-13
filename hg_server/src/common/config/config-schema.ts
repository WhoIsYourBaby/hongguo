/**
 * `sys_config` 的取值类型与边界 —— 单一事实来源。
 *
 * `sys_config` 表的 value 是 Text，读出来全是字符串。
 * 本表负责：① 转型 ② 边界校验 ③ 库里缺 key 时给默认值。
 *
 * ⚠️ **每个配置项都必须有消费方**，否则不要放进来 ——
 * 后台表单给了运营「能改」的预期，实际不生效比没有这个开关更糟。
 * 消费位置见文档 b08-system 5.1 的表格。
 */

interface IntDef {
  type: 'int';
  default: number;
  min?: number;
  max?: number;
  description: string;
}
interface BoolDef {
  type: 'bool';
  default: boolean;
  description: string;
}
interface StringDef {
  type: 'string';
  default: string;
  description: string;
}

export type ConfigDef = IntDef | BoolDef | StringDef;

export const CONFIG_SCHEMA = {

  default_free_episode_count: {
    type: 'int',
    default: 2,
    min: 0,
    max: 50,
    description: '新建剧的默认免费试看集数',
  },

  default_episode_price_coin: {
    type: 'int',
    default: 8,
    min: 1,
    max: 10_000,
    description: '新建剧的默认单集售价（金币）',
  },

  default_vip_discount: {
    type: 'int',
    default: 0,
    min: 0,
    max: 10,
    description: '新建剧的默认会员折扣（折，0 = 会员免费，10 = 全额付费）',
  },

  coin_per_yuan: {
    type: 'int',
    default: 10,
    min: 1,
    max: 1_000,
    description: '充值汇率：1 元 = N 金币',
  },

  register_enabled: {
    type: 'bool',
    default: true,
    description: '是否开放 C 端自助注册（刷号攻击时一键关闭）',
  },

  comment_enabled: {
    type: 'bool',
    default: true,
    description: '是否开放评论（违规潮时一键关闭）',
  },

  comment_max_length: {
    type: 'int',
    default: 1000,
    min: 10,
    max: 5000,
    description: '评论最大长度',
  },
} as const satisfies Record<string, ConfigDef>;

export type ConfigKey = keyof typeof CONFIG_SCHEMA;

/** 配置项 key → 转型后的值类型 */
export type ConfigValue<K extends ConfigKey> =
  (typeof CONFIG_SCHEMA)[K] extends { type: 'int' }
    ? number
    : (typeof CONFIG_SCHEMA)[K] extends { type: 'bool' }
      ? boolean
      : string;

/** 把库里的字符串按 schema 转型；非法或缺失时返回默认值 */
export function coerceConfig<K extends ConfigKey>(
  key: K,
  raw: string | null | undefined,
): ConfigValue<K> {
  const def = CONFIG_SCHEMA[key];

  if (def.type === 'bool') {
    // ⚠️ 只认这四种写法。**其余一律回落默认值，不能当成 false** ——
    //    早期实现是 `raw === 'true' || raw === '1'`，于是库里任何一个
    //    脏值（`TRUE` / `yes` / 误写的文案）都会静默变成 false，
    //    对 `register_enabled` 这种默认为 true 的开关就是**悄悄关掉一个功能**。
    //    本函数的契约是「非法或缺失时返回默认值」，这里必须名副其实。
    if (raw === 'true' || raw === '1') return true as ConfigValue<K>;
    if (raw === 'false' || raw === '0') return false as ConfigValue<K>;
    return def.default as ConfigValue<K>;
  }

  if (def.type === 'int') {
    // ⚠️ `parseInt` 只认前缀，`'12abc'` 会静默变成 12；写路径有
    //    `validateConfigValue` 把关，但**直连数据库改出来的值绕过了它**。
    //    所以读路径只接受「整串都是数字」，并对 min/max 夹紧 ——
    //    一个多打了两个 0 的汇率不该让整个经济系统按它跑。
    const text = (raw ?? '').trim();
    if (!/^-?\d+$/.test(text)) return def.default as ConfigValue<K>;

    const n = Number.parseInt(text, 10);
    if (def.min !== undefined && n < def.min) return def.default as ConfigValue<K>;
    if (def.max !== undefined && n > def.max) return def.default as ConfigValue<K>;
    return n as ConfigValue<K>;
  }

  // 当前没有 `type: 'string'` 的配置项（唯一的 `platform_name` 因无消费方被删，
  // 见 b08 5.1），所以 `def` 在这里已被收窄成 `never`。
  // 转型分支保留 —— 将来加回字符串型配置时不必再动这里。
  return (raw ?? (def as StringDef).default) as ConfigValue<K>;
}

/**
 * 校验一个待写入的值是否合法。不合法返回错误原因，合法返回 null。
 * `b08-system` 的 `PUT /configs/:key` 用它。
 */
export function validateConfigValue(
  key: string,
  value: unknown,
): string | null {
  const def = CONFIG_SCHEMA[key as ConfigKey];
  if (!def) return '配置项不存在';

  if (def.type === 'bool') {
    if (value !== 'true' && value !== 'false') return '取值必须是 true 或 false';
    return null;
  }

  if (def.type === 'int') {
    // ⚠️ **不能只判 `Number.parseInt` 的结果** —— `parseInt('12abc')` 是 12，
    //    于是「12abc」会被判为合法并原样写进库；而读路径的 `coerceConfig`
    //    只认整串数字，会**静默回落到默认值**：运营看到保存成功、页面刷新
    //    后却变回默认值，是极难自查的静默失败。写路径必须与读路径同口径。
    const text = String(value).trim();
    if (!/^-?\d+$/.test(text)) return '取值必须是整数';
    const n = Number.parseInt(text, 10);
    if (def.min !== undefined && n < def.min) return `取值不能小于 ${def.min}`;
    if (def.max !== undefined && n > def.max) return `取值不能大于 ${def.max}`;
    return null;
  }

  const s = String(value);
  if (s.length === 0) return '取值不能为空';
  if (s.length > 255) return '取值过长';
  return null;
}

/** 是否是本模块登记的配置项 */
export function isKnownConfigKey(key: string): key is ConfigKey {
  return Object.hasOwn(CONFIG_SCHEMA, key);
}

/** 全部配置项（供后台列表页用） */
export function listConfigDefs() {
  return Object.entries(CONFIG_SCHEMA).map(([key, def]) => ({
    key,
    type: def.type,
    default: def.default,
    description: def.description,
    ...(def.type === 'int'
      ? { min: def.min ?? null, max: def.max ?? null }
      : {}),
  }));
}
