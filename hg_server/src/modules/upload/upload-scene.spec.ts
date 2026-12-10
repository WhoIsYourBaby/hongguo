import { describe, expect, it } from 'vitest';

import { BizException } from '../../common/exceptions/biz.exception.js';
import { EC } from '../../common/constants/error-code.js';
import { AdminRole } from '../../generated/prisma/enums.js';
import { UPLOAD_SCENES, resolveScene } from './upload-scene.js';

function codeOf(fn: () => unknown): number | 'no-throw' {
  try {
    fn();
    return 'no-throw';
  } catch (e) {
    if (e instanceof BizException) return e.code;
    throw e;
  }
}

const CREATOR = {
  end: 'admin' as const,
  id: 42,
  role: AdminRole.CREATOR,
};
const ADMIN = { end: 'admin' as const, id: 7, role: AdminRole.ADMIN };
const SUPER = { end: 'admin' as const, id: 1, role: AdminRole.SUPER_ADMIN };
const USER = { end: 'user' as const, id: 99 };

describe('resolveScene', () => {
  describe('drama_cover（B 端）', () => {
    it('CREATOR 可以传，前缀按 adminId 分配', () => {
      const r = resolveScene('drama_cover', 'image/jpeg', 1024, CREATOR);
      expect(r.prefix).toBe('cover/42/');
      expect(r.ext).toBe('jpg');
    });

    it('SUPER_ADMIN 可以传', () => {
      expect(
        resolveScene('drama_cover', 'image/png', 0, SUPER).prefix,
      ).toBe('cover/1/');
    });

    it('⚠️ ADMIN 被拒（有审核权就不能有上传权）→ 10403', () => {
      expect(codeOf(() => resolveScene('drama_cover', 'image/jpeg', 1, ADMIN))).toBe(
        EC.UPLOAD_SCENE_FORBIDDEN,
      );
    });

    it('⚠️ C 端用户拿它来签 → 10403（端不匹配）', () => {
      // 否则任意登录用户能往 cover/ 下写文件
      expect(
        codeOf(() => resolveScene('drama_cover', 'image/jpeg', 1, USER)),
      ).toBe(EC.UPLOAD_SCENE_FORBIDDEN);
    });
  });

  describe('feedback_image（C 端）', () => {
    it('任意登录用户可传，前缀按 userId 分配', () => {
      const r = resolveScene('feedback_image', 'image/webp', 1024, USER);
      expect(r.prefix).toBe('feedback/99/');
      expect(r.ext).toBe('webp');
    });

    it('⚠️ 后台角色拿它来签 → 10403（跨端）', () => {
      expect(
        codeOf(() => resolveScene('feedback_image', 'image/png', 1, SUPER)),
      ).toBe(EC.UPLOAD_SCENE_FORBIDDEN);
    });

    it('⚠️ 带 role 但没有 end:user 的场景表项不会误放行', () => {
      // 反向确认：如果 `spec.roles === null` 的分支被写成无条件放行，
      // 上面那条跨端用例会挂；这条独立钉住 "end 先判" 的顺序
      const asAdmin = { end: 'admin' as const, id: 99, role: AdminRole.SUPER_ADMIN };
      expect(codeOf(() => resolveScene('feedback_image', 'image/png', 1, asAdmin))).toBe(
        EC.UPLOAD_SCENE_FORBIDDEN,
      );
    });
  });

  describe('scene 白名单', () => {
    it('不存在的 scene → 10403', () => {
      expect(codeOf(() => resolveScene('nope', 'image/png', 1, SUPER))).toBe(
        EC.UPLOAD_SCENE_FORBIDDEN,
      );
    });

    it('⚠️ episode_video 走本接口 → 10403（它的前缀由 episode/init 分配）', () => {
      expect(
        codeOf(() => resolveScene('episode_video', 'video/mp4', 1, SUPER)),
      ).toBe(EC.UPLOAD_SCENE_FORBIDDEN);
    });

    it('⚠️ user_avatar 本期未实现 → 10403', () => {
      expect(
        codeOf(() => resolveScene('user_avatar', 'image/png', 1, USER)),
      ).toBe(EC.UPLOAD_SCENE_FORBIDDEN);
    });

    it('所有失败文案一致，不泄露 scene 枚举', () => {
      const msgs = ['nope', 'episode_video', 'user_avatar'].map((s) => {
        try {
          resolveScene(s, 'image/png', 1, SUPER);
          return '';
        } catch (e) {
          return (e as BizException).message;
        }
      });
      expect(new Set(msgs).size).toBe(1);
    });
  });

  describe('声明式校验（10401 / 10402）', () => {
    it('contentType 不在白名单 → 10401', () => {
      expect(
        codeOf(() => resolveScene('drama_cover', 'application/pdf', 1, SUPER)),
      ).toBe(EC.UNSUPPORTED_FILE_TYPE);
    });

    it('contentType 大小写不匹配也拒（不做归一化）', () => {
      // 归一化会让 'IMAGE/PNG' 与 'image/png' 都合法，进而在
      // `contentTypes` 里出现两个键指向同一个扩展名
      expect(
        codeOf(() => resolveScene('drama_cover', 'IMAGE/PNG', 1, SUPER)),
      ).toBe(EC.UNSUPPORTED_FILE_TYPE);
    });

    it('size 超限 → 10402，且文案里带上两个数字', () => {
      const limit = UPLOAD_SCENES['drama_cover']!.maxSize;
      try {
        resolveScene('drama_cover', 'image/jpeg', limit + 1, SUPER);
        expect.unreachable('应当抛错');
      } catch (e) {
        expect((e as BizException).code).toBe(EC.FILE_TOO_LARGE);
        expect((e as BizException).message).toContain(String(limit));
        expect((e as BizException).message).toContain(String(limit + 1));
      }
    });

    it('size 正好等于上限 → 放行（边界是闭区间）', () => {
      const limit = UPLOAD_SCENES['drama_cover']!.maxSize;
      expect(codeOf(() => resolveScene('drama_cover', 'image/jpeg', limit, SUPER))).toBe(
        'no-throw',
      );
    });

    it('⚠️ 越权判定先于声明式校验：ADMIN 传非法类型报 10403 而不是 10401', () => {
      // 顺序反了会让未授权者能通过错误码差异探测出合法 contentType 列表
      expect(
        codeOf(() => resolveScene('drama_cover', 'application/pdf', 1, ADMIN)),
      ).toBe(EC.UPLOAD_SCENE_FORBIDDEN);
    });
  });

  describe('场景表不变量', () => {
    it('前缀都以 / 结尾（否则 cover/42 与 cover/420 会撞）', () => {
      for (const [name, spec] of Object.entries(UPLOAD_SCENES)) {
        expect(spec.prefix(42), name).toMatch(/\/$/);
      }
    });

    it('B 端场景的 roles 必须非 null（否则任意后台角色可写）', () => {
      for (const [name, spec] of Object.entries(UPLOAD_SCENES)) {
        if (spec.end === 'admin') {
          expect(spec.roles, name).not.toBeNull();
        }
      }
    });

    it('没有任何场景把 ADMIN 放进 roles', () => {
      for (const [name, spec] of Object.entries(UPLOAD_SCENES)) {
        expect(spec.roles ?? [], name).not.toContain(AdminRole.ADMIN);
      }
    });

    /**
     * ⚠️ 凭证的**后缀白名单**由 `contentTypes` 推导（`resolveScene` 返回，
     * `signSceneInternal` 原样交给 `signUpload`）—— 这条把「改表即改 policy」
     * 钉在纯函数层：将来新增 scene 或改扩展名时写错值（空串、带前导点），
     * 必须在这里红，而不是让客户端拿着必 403 的凭证去撞 COS。
     */
    it('⚠️ suffixes 由 contentTypes 同源推导，且每个都形如 ".ext"', () => {
      for (const [name, spec] of Object.entries(UPLOAD_SCENES)) {
        // 从表自身造一个合法调用者，新场景无需在这里登记
        const actor =
          spec.end === 'admin'
            ? { end: 'admin' as const, id: 1, role: spec.roles![0]! }
            : { end: 'user' as const, id: 99 };
        const contentType = Object.keys(spec.contentTypes)[0]!;
        const r = resolveScene(name, contentType, 0, actor);

        expect(r.suffixes, name).toEqual(
          Object.values(spec.contentTypes).map((e) => `.${e}`),
        );
        for (const s of r.suffixes) {
          // 空串会让 policy 退化成裸 `{base}*`；`..png` 这类会被 signUpload 抛错
          expect(s, name).toMatch(/^\.\w+$/);
        }
      }
    });
  });
});
