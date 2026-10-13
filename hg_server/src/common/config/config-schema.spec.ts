import { describe, expect, it } from 'vitest';

import {
  CONFIG_SCHEMA,
  coerceConfig,
  isKnownConfigKey,
  listConfigDefs,
  validateConfigValue,
} from './config-schema.js';

describe('coerceConfig', () => {
  it('int：正常转型', () => {
    expect(coerceConfig('default_free_episode_count', '5')).toBe(5);
  });

  it('int：非法或缺失时回落默认值', () => {
    expect(coerceConfig('default_free_episode_count', 'abc')).toBe(2);
    expect(coerceConfig('default_free_episode_count', null)).toBe(2);
    expect(coerceConfig('default_free_episode_count', undefined)).toBe(2);
    expect(coerceConfig('default_free_episode_count', '')).toBe(2);
  });

  it('default_vip_discount：默认 0、边界 0–10', () => {
    expect(coerceConfig('default_vip_discount', null)).toBe(0);
    expect(coerceConfig('default_vip_discount', '9')).toBe(9);
    // 越界回落默认值（与其它 int 配置同口径）
    expect(coerceConfig('default_vip_discount', '11')).toBe(0);
    expect(coerceConfig('default_vip_discount', '-1')).toBe(0);
  });

  it('bool：多种真值写法', () => {
    expect(coerceConfig('register_enabled', 'true')).toBe(true);
    expect(coerceConfig('register_enabled', '1')).toBe(true);
    expect(coerceConfig('register_enabled', 'false')).toBe(false);
    expect(coerceConfig('register_enabled', '0')).toBe(false);
  });

  it('bool：缺失时回落默认值', () => {
    expect(coerceConfig('comment_enabled', null)).toBe(true);
  });

  it('string：缺失时回落默认值', () => {
  });
});

describe('validateConfigValue', () => {
  it('int 超出上下界被拒', () => {
    expect(validateConfigValue('default_free_episode_count', '999')).toContain(
      '不能大于',
    );
    expect(validateConfigValue('default_free_episode_count', '-1')).toContain(
      '不能小于',
    );
  });

  it('int 非数字被拒', () => {
    expect(validateConfigValue('coin_per_yuan', 'abc')).toBe('取值必须是整数');
  });

  it('int 必须是**整串**数字，前缀匹配不算（写路径不能宽于读路径）', () => {
    // ⚠️ `Number.parseInt('12abc')` 是 12。早期实现只判 NaN，于是这个值
    //    会被判合法、原样写进库，而读路径 `coerceConfig` 只认整串数字 →
    //    **静默回落到默认值**：运营看到保存成功，刷新后却变回默认值。
    expect(validateConfigValue('comment_max_length', '12abc')).toBe(
      '取值必须是整数',
    );
    expect(validateConfigValue('comment_max_length', '12.5')).toBe(
      '取值必须是整数',
    );
    expect(validateConfigValue('comment_max_length', '')).toBe(
      '取值必须是整数',
    );
    // 两端空白可容忍（与读路径同口径）
    expect(validateConfigValue('comment_max_length', ' 12 ')).toBeNull();
  });

  it('bool 非法值被拒', () => {
    expect(validateConfigValue('register_enabled', 'yes')).toContain('true');
  });

  it('合法取值通过', () => {
    expect(validateConfigValue('default_free_episode_count', '5')).toBeNull();
    expect(validateConfigValue('register_enabled', 'false')).toBeNull();
  });

  it('未登记的 key 被拒', () => {
    expect(validateConfigValue('not_a_real_key', '1')).toBe('配置项不存在');
  });
});

describe('schema 自身', () => {
  it('每个 int 项都有 min 与 max（避免运营误填极端值）', () => {
    for (const [key, def] of Object.entries(CONFIG_SCHEMA)) {
      if (def.type !== 'int') continue;
      expect(def.min, `${key} 缺少 min`).toBeTypeOf('number');
      expect(def.max, `${key} 缺少 max`).toBeTypeOf('number');
    }
  });

  it('每项都有 description（后台表单要展示）', () => {
    for (const [key, def] of Object.entries(CONFIG_SCHEMA)) {
      expect(def.description, `${key} 缺少 description`).toBeTruthy();
    }
  });

  it('默认值都合法', () => {
    for (const key of Object.keys(CONFIG_SCHEMA)) {
      const def = CONFIG_SCHEMA[key as keyof typeof CONFIG_SCHEMA];
      expect(
        validateConfigValue(key, String(def.default)),
        `${key} 的默认值没通过自身校验`,
      ).toBeNull();
    }
  });

  it('isKnownConfigKey', () => {
    expect(isKnownConfigKey('nope')).toBe(false);
  });

  it('listConfigDefs 覆盖全部项', () => {
    expect(listConfigDefs()).toHaveLength(Object.keys(CONFIG_SCHEMA).length);
  });
});

/**
 * ⚠️ **读路径也必须夹紧边界**。
 *
 * 写路径有 `validateConfigValue` 把关，但**直连数据库改出来的值绕过了它**。
 * 早期 `coerceConfig` 只做 `parseInt`，于是：
 *   - `'12abc'` 静默变成 `12`（parseInt 只认前缀）
 *   - `default_episode_price_coin='9999999'` 原样返回
 * 一个多打了两个 0 的汇率会被整个经济系统照着跑。
 */
describe('coerceConfig 读路径的边界校验', () => {
  it('整串必须是数字，前缀匹配不算', () => {
    expect(coerceConfig('comment_max_length', '12abc')).toBe(1000); // 默认值
    expect(coerceConfig('comment_max_length', '12')).toBe(12);
    expect(coerceConfig('comment_max_length', ' 12 ')).toBe(12); // 两端空白可容忍
    expect(coerceConfig('comment_max_length', '')).toBe(1000);
    expect(coerceConfig('comment_max_length', 'abc')).toBe(1000);
  });

  it('超出 max 回落默认值', () => {
    // 5 倍于上界，典型的「多打了两个 0」
    expect(coerceConfig('default_episode_price_coin', '9999999')).toBe(8);
    expect(coerceConfig('coin_per_yuan', '10000')).toBe(10);
  });

  it('低于 min 回落默认值', () => {
    expect(coerceConfig('coin_per_yuan', '0')).toBe(10);
    expect(coerceConfig('coin_per_yuan', '-5')).toBe(10);
  });

  it('边界值本身是合法的', () => {
    expect(coerceConfig('coin_per_yuan', '1')).toBe(1);
    expect(coerceConfig('coin_per_yuan', '1000')).toBe(1000);
  });
});
