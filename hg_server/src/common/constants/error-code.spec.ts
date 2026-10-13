import { describe, expect, it } from 'vitest';

import { EC, ERROR_MESSAGE } from './error-code.js';

/**
 * 这组断言的意义：`EC` 与 `ERROR_MESSAGE` 是两份手写数据，
 * 加码值时极易只改一处。没有测试的话，漏改的表现是
 * 线上返回「操作失败」这种无意义文案，很难被发现。
 */
describe('错误码表', () => {
  it('每个 EC 常量都有对应文案', () => {
    const missing = Object.entries(EC)
      .filter(([, code]) => code !== EC.OK)
      .filter(([, code]) => ERROR_MESSAGE[code] === undefined)
      .map(([name, code]) => `${name} (${code})`);

    expect(missing, `以下错误码缺少文案：${missing.join(', ')}`).toEqual([]);
  });

  it('每条文案都能在 EC 里找到对应常量', () => {
    const codes = new Set<number>(Object.values(EC));
    const orphans = Object.keys(ERROR_MESSAGE)
      .map(Number)
      .filter((code) => !codes.has(code));

    expect(orphans, `以下文案没有对应的 EC 常量：${orphans.join(', ')}`).toEqual([]);
  });

  it('错误码不重复', () => {
    const values = Object.entries(EC)
      .filter(([name]) => name !== 'OK')
      .map(([, code]) => code);
    const dupes = values.filter((v, i) => values.indexOf(v) !== i);
    expect(dupes, `重复的码值：${dupes.join(', ')}`).toEqual([]);
  });

  it('各模块落在自己登记的区间内', () => {
    const ranges: Array<[string, (c: number) => boolean]> = [
      ['通用', (c) => c >= 10000 && c < 10400],
      ['上传', (c) => c >= 10400 && c < 10500],
      ['C 端认证', (c) => c >= 20000 && c < 20100],
      ['B 端认证', (c) => c >= 20100 && c < 20200],
      ['C 端账号', (c) => c >= 20200 && c < 20300],
      ['B 端账号', (c) => c >= 20300 && c < 20400],
      ['B 端内容', (c) => c >= 20400 && c < 20500],
      ['B 端审核', (c) => c >= 20500 && c < 20600],
      ['C 端内容', (c) => c >= 20600 && c < 20700],
      ['C 端推荐', (c) => c >= 20700 && c < 20800],
      ['C 端播放', (c) => c >= 20800 && c < 20900],
      ['C 端互动', (c) => c >= 20900 && c < 21000],
      ['C 端交易', (c) => c >= 21000 && c < 21100],
      ['C 端搜索', (c) => c >= 21100 && c < 21200],
      ['B 端用户', (c) => c >= 21200 && c < 21300],
      ['B 端订单', (c) => c >= 21300 && c < 21400],
      ['B 端互动', (c) => c >= 21400 && c < 21500],
      ['B 端系统', (c) => c >= 21500 && c < 21600],
      ['系统级', (c) => c >= 90000 && c < 100000],
    ];

    const outsides = Object.entries(EC)
      .filter(([name]) => name !== 'OK')
      .filter(([, code]) => !ranges.some(([, inRange]) => inRange(code)))
      .map(([name, code]) => `${name} (${code})`);

    expect(outsides, `以下码值不在任何已登记区间：${outsides.join(', ')}`).toEqual(
      [],
    );
  });
});

describe('对象存储配置码位（b08，2026-10-13）', () => {
  it('四个码都在 21500-21599 且都有文案', () => {
    const codes: Array<[string, number]> = [
      ['STORAGE_CONFIG_INVALID', EC.STORAGE_CONFIG_INVALID],
      ['STORAGE_CHECK_FAILED', EC.STORAGE_CHECK_FAILED],
      ['STORAGE_CONFIG_IMMUTABLE', EC.STORAGE_CONFIG_IMMUTABLE],
      ['STORAGE_DRIVER_UNSUPPORTED', EC.STORAGE_DRIVER_UNSUPPORTED],
    ];
    for (const [name, code] of codes) {
      expect(code, name).toBeGreaterThanOrEqual(21500);
      expect(code, name).toBeLessThan(21600);
      expect(ERROR_MESSAGE[code], name).toBeTruthy();
    }
  });
});
