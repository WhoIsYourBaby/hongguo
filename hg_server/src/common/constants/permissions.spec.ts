import { describe, expect, it } from 'vitest';

import {
  PERM,
  PERMISSIONS_NEVER_FOR_ADMIN,
  permissionsOf,
  roleHasPermission,
} from './permissions.js';

describe('权限矩阵', () => {
  it('超管拥有一切具体权限', () => {
    for (const p of Object.values(PERM)) {
      expect(roleHasPermission('SUPER_ADMIN', p), `超管缺少 ${p}`).toBe(true);
    }
  });

  /**
   * 这条是**职责分离的核心断言** ——
   * ADMIN 有审核权，若同时能建剧/传片/下架，就会出现「自己传、自己审」。
   */
  it('ADMIN 不得拥有任何内容写权限与下架权限', () => {
    for (const p of PERMISSIONS_NEVER_FOR_ADMIN) {
      expect(
        roleHasPermission('ADMIN', p),
        `ADMIN 不该拥有 ${p} —— 会破坏「审核与生产分离」`,
      ).toBe(false);
    }
  });

  it('ADMIN 拥有审核权与内容只读', () => {
    expect(roleHasPermission('ADMIN', PERM.AUDIT_REVIEW)).toBe(true);
    expect(roleHasPermission('ADMIN', PERM.CONTENT_READ)).toBe(true);
    expect(roleHasPermission('ADMIN', PERM.INTERACTION_MANAGE)).toBe(true);
  });

  /**
   * 资金与运营分离（产品裁定 2026-10-13）。
   *
   * ⚠️ 这三条断言是**跨模块**的：`stats:revenue` 的消费方是
   * `b06 /trade/stats`、`b09 /income/*`、`b08` 看板的资金字段。
   * 谁把它加进 ADMIN 的数组，就必须同时改那三处的 `@RequireRole` /
   * `SCOPE_BY_ROLE` 与前端 `CAP`，否则会出现「菜单看得见、接口 20102」。
   */
  it('ADMIN 不得拥有资金视角（`stats:revenue`）', () => {
    expect(roleHasPermission('ADMIN', PERM.STATS_REVENUE)).toBe(false);
    expect(PERMISSIONS_NEVER_FOR_ADMIN).toContain(PERM.STATS_REVENUE);
  });

  it('`stats:revenue` 只有超管拥有（通配符展开）', () => {
    expect(roleHasPermission('SUPER_ADMIN', PERM.STATS_REVENUE)).toBe(true);
    expect(roleHasPermission('CREATOR', PERM.STATS_REVENUE)).toBe(false);
  });

  it('资金串与内容串是**两条**：ADMIN 有 `stats:review`、没有 `stats:revenue`', () => {
    expect(roleHasPermission('ADMIN', PERM.STATS_REVIEW)).toBe(true);
    expect(roleHasPermission('CREATOR', PERM.STATS_REVIEW)).toBe(false);
    // CREATOR 的收入是「只看自己」，走 stats:own（b09 的 scopeWhere 收窄）
    expect(roleHasPermission('CREATOR', PERM.STATS_OWN)).toBe(true);
  });

  it('ADMIN 可维护纯运营配置（不涉及内容生产）', () => {
    expect(roleHasPermission('ADMIN', PERM.CATEGORY_WRITE)).toBe(true);
    expect(roleHasPermission('ADMIN', PERM.HOTWORD_WRITE)).toBe(true);
  });

  it('CREATOR 拥有内容生产权，但没有审核权', () => {
    expect(roleHasPermission('CREATOR', PERM.DRAMA_WRITE_OWN)).toBe(true);
    expect(roleHasPermission('CREATOR', PERM.EPISODE_WRITE_OWN)).toBe(true);
    expect(roleHasPermission('CREATOR', PERM.DRAMA_SUBMIT)).toBe(true);
    expect(roleHasPermission('CREATOR', PERM.AUDIT_REVIEW)).toBe(false);
  });

  it('CREATOR 不能维护运营配置', () => {
    expect(roleHasPermission('CREATOR', PERM.CATEGORY_WRITE)).toBe(false);
    expect(roleHasPermission('CREATOR', PERM.BANNER_WRITE)).toBe(false);
  });

  it('permissionsOf(超管) 展开为全部具体权限，不含通配符', () => {
    const perms = permissionsOf('SUPER_ADMIN');
    expect(perms).not.toContain('*');
    expect(perms.length).toBe(Object.values(PERM).length);
  });

  it('permissionsOf 对其他角色原样返回', () => {
    expect(permissionsOf('ADMIN')).toContain(PERM.AUDIT_REVIEW);
    expect(permissionsOf('CREATOR')).toContain(PERM.DRAMA_SUBMIT);
  });
});
