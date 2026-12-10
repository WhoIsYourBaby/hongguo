import { describe, expect, it, vi } from 'vitest';

import { AdminBannerService } from './admin-banner.service.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import { EC } from '../../../common/constants/error-code.js';
import type { CosService } from '../../../common/storage/cos.service.js';
import type { PrismaService } from '../../../prisma/prisma.service.js';
import type { BannerPosition, EnabledStatus, LinkType } from '../../../generated/prisma/enums.js';
import type { ListBannersDto } from './dto/banner.dto.js';

/**
 * `AdminBannerService` 单测。
 *
 * ⚠️ **这里测的东西端到端很难测到**：
 *
 * 1. **部分更新下的 `linkType` / `linkValue` 组合** —— 三个 `linkType` ×
 *    「传了 / 没传 `linkValue`」共 6 种组合，端到端要写 6 条用例才能覆盖，
 *    而其中最容易漏的是「只把 `linkType` 改成 `NONE`，指望 `linkValue` 被清掉」。
 * 2. **时间窗的边界**（单边为空 vs 两边相等）—— 都返回同一个码，
 *    分不出是"漏校验"还是"过度拦截"。
 * 3. **图片存在性**只对变化的 `image` 复核 —— 省一次 COS 往返，
 *    而端到端看不出区别（都成功），只有 COS 抖动时才会显现成误报。
 */

const CREATED = new Date('2026-01-01T00:00:00Z');

interface FakeBanner {
  id: number;
  title: string;
  image: string;
  position: BannerPosition;
  linkType: LinkType;
  linkValue: string | null;
  sort: number;
  status: EnabledStatus;
  startAt: Date | null;
  endAt: Date | null;
  createdAt: Date;
}

function bannerRow(over: Partial<FakeBanner> = {}): FakeBanner {
  return {
    id: 3,
    title: '新春活动',
    image: 'banner/new-year.jpg',
    position: 'HOME',
    linkType: 'NONE',
    linkValue: null,
    sort: 0,
    status: 'ENABLED',
    startAt: null,
    endAt: null,
    createdAt: CREATED,
    ...over,
  };
}

function query(over: Partial<ListBannersDto> = {}): ListBannersDto {
  return { page: 1, pageSize: 20, skip: 0, take: 20, ...over } as ListBannersDto;
}

function makeService(
  opts: {
    banner?: FakeBanner | null;
    banners?: FakeBanner[];
    /** `headObject` 的返回值（图片是否存在） */
    objectExists?: boolean;
    /** 跳转目标剧是否存在 */
    dramaExists?: boolean;
    /** 让 update 抛出指定错误（测并发兜底） */
    updateThrows?: unknown;
    /** 让 delete 抛出指定错误 */
    deleteThrows?: unknown;
  } = {},
) {
  const create = vi.fn(async (args: { data: Record<string, unknown> }) =>
    bannerRow(args.data as Partial<FakeBanner>),
  );
  const update = vi.fn(async (args: { data: Record<string, unknown> }) => {
    if (opts.updateThrows) throw opts.updateThrows;
    return bannerRow({ ...opts.banner, ...(args.data as Partial<FakeBanner>) });
  });
  const remove = vi.fn(async () => {
    if (opts.deleteThrows) throw opts.deleteThrows;
    return bannerRow();
  });
  const headObject = vi.fn(async () => opts.objectExists ?? true);

  const prisma = {
    banner: {
      findMany: vi.fn(async () => opts.banners ?? []),
      count: vi.fn(async () => (opts.banners ?? []).length),
      findUnique: vi.fn(async () => opts.banner ?? null),
      create,
      update,
      delete: remove,
    },
    drama: {
      count: vi.fn(async () => (opts.dramaExists ?? true ? 1 : 0)),
    },
  } as unknown as PrismaService;

  const cos = { headObject } as unknown as CosService;
  return {
    service: new AdminBannerService(prisma, cos),
    create,
    update,
    remove,
    headObject,
  };
}

/**
 * 断言抛出的业务码。
 *
 * ⚠️ **只调用被测函数一次** —— 写成两条 `await expect(fn()).rejects.…`
 * 会把它跑两遍。对这些纯校验函数无害，但换成有副作用的函数就会骗人。
 */
async function expectCode(fn: () => Promise<unknown>, code: number): Promise<void> {
  const error = await fn().then(
    () => null,
    (e: unknown) => e,
  );
  expect(error, '应当抛错').toBeInstanceOf(BizException);
  expect(error).toMatchObject({ code });
}

/** 一个合法的创建入参 */
const BASE = {
  title: '新春活动',
  image: 'banner/new-year.jpg',
  position: 'HOME' as BannerPosition,
};

describe('AdminBannerService', () => {
  // ══════════════════════════ linkType × linkValue ══════════════════════════

  describe('⚠️ `linkType` × `linkValue` 一致性（20421）', () => {
    it('`NONE` + 空值 → 通过，且落 null', async () => {
      const { service, create } = makeService();
      await service.createBanner({ ...BASE, linkType: 'NONE' });

      const data = (create.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
      expect(data).toMatchObject({ linkType: 'NONE', linkValue: null });
    });

    it('⚠️ `NONE` + 有值 → `20421`（不拦就是一个配了却不生效的链接）', async () => {
      const { service, create } = makeService();
      await expectCode(
        () => service.createBanner({ ...BASE, linkType: 'NONE', linkValue: 'https://x.com' }),
        EC.BANNER_LINK_INVALID,
      );
      expect(create).not.toHaveBeenCalled();
    });

    it('`DRAMA` + 存在的剧 id → 通过', async () => {
      const { service, create } = makeService({ dramaExists: true });
      await service.createBanner({ ...BASE, linkType: 'DRAMA', linkValue: '12' });

      const data = (create.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
      expect(data).toMatchObject({ linkType: 'DRAMA', linkValue: '12' });
    });

    it('⚠️ `DRAMA` + 不存在的剧 → `20421`（不查库就是 C 端的死链）', async () => {
      const { service, create } = makeService({ dramaExists: false });
      await expectCode(
        () => service.createBanner({ ...BASE, linkType: 'DRAMA', linkValue: '999' }),
        EC.BANNER_LINK_INVALID,
      );
      expect(create).not.toHaveBeenCalled();
    });

    it('⚠️ `DRAMA` + `12abc` → `20421`（`parseInt` 会把它当成 12 存下来）', async () => {
      // 用 `parseInt` 的话 `12abc` → 12，看着能用但语义是错的，
      // 而运营以为配的是别的东西
      const { service, create } = makeService({ dramaExists: true });
      await expectCode(
        () => service.createBanner({ ...BASE, linkType: 'DRAMA', linkValue: '12abc' }),
        EC.BANNER_LINK_INVALID,
      );
      expect(create).not.toHaveBeenCalled();
    });

    it('`DRAMA` + 空值 → `20421`（非 NONE 却不填跳转值）', async () => {
      const { service } = makeService();
      await expectCode(
        () => service.createBanner({ ...BASE, linkType: 'DRAMA' }),
        EC.BANNER_LINK_INVALID,
      );
    });

    it('`URL` + 合法 https → 通过', async () => {
      const { service, create } = makeService();
      await service.createBanner({ ...BASE, linkType: 'URL', linkValue: 'https://x.com/a' });

      const data = (create.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
      expect(data).toMatchObject({ linkType: 'URL', linkValue: 'https://x.com/a' });
    });

    it('⚠️ `URL` + `javascript:` → `20421`（`new URL()` 能解析它，放过去就是存储型 XSS）', async () => {
      // ⚠️ 这条是白名单协议的理由：`new URL('javascript:alert(1)')` **不抛错**，
      //    只判断「能不能解析」会把它放行，C 端把它塞进 href 就是一个 XSS
      const { service, create } = makeService();
      await expectCode(
        () => service.createBanner({ ...BASE, linkType: 'URL', linkValue: 'javascript:alert(1)' }),
        EC.BANNER_LINK_INVALID,
      );
      expect(create).not.toHaveBeenCalled();
    });

    it('`URL` + 相对路径 `/a/b` → `20421`', async () => {
      const { service } = makeService();
      await expectCode(
        () => service.createBanner({ ...BASE, linkType: 'URL', linkValue: '/a/b' }),
        EC.BANNER_LINK_INVALID,
      );
    });

    it('`URL` + 空值 → `20421`', async () => {
      const { service } = makeService();
      await expectCode(
        () => service.createBanner({ ...BASE, linkType: 'URL' }),
        EC.BANNER_LINK_INVALID,
      );
    });

    it('⚠️ `URL` 归一化后超长 → `20421`（不是 `90002` + 500）', async () => {
      // ⚠️ DTO 的 `@MaxLength(512)` 量的是**原始输入**，而 `new URL().toString()`
      //    会把汉字百分号编码：1 个汉字 → 9 个字符。入参 74 字符（60 个汉字）
      //    归一化后是 **554 字符**，超过 `link_value VARCHAR(512)` →
      //    MariaDB `LengthMismatch` → `P2000` → **`90002` + HTTP 500**。
      //    运营看到「系统坏了」，而正确答案是「链接太长」。
      const { service, create } = makeService();
      const long = `https://e.com/${'中'.repeat(60)}`;
      expect(long.length).toBeLessThan(512); // 入参确实能过 DTO

      await expectCode(
        () => service.createBanner({ ...BASE, linkType: 'URL', linkValue: long }),
        EC.BANNER_LINK_INVALID,
      );
      expect(create).not.toHaveBeenCalled();
    });

    it('⚠️ 归一化后**恰好 512** 字符 → 放行（边界是 `<=`，不是 `<`）', async () => {
      // ⚠️ 必须**顶着边界**测。写一个 414 字符的输入再断言
      //    `length <= 512` 是恒真的 —— 把 `>` 改成 `>=`（上限悄悄变成 511）
      //    也照样全绿，等于没有守卫。
      const { service, create } = makeService();
      const ok = `https://e.com/${'a'.repeat(498)}`; // 14 + 498 = 恰好 512
      expect(ok.length).toBe(512);

      await service.createBanner({ ...BASE, linkType: 'URL', linkValue: ok });

      const data = (create.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
      expect(data['linkValue']).toBe(ok);
      expect((data['linkValue'] as string).length).toBe(512);
    });

    it('⚠️ 归一化后 **513** 字符 → `20421`（边界另一侧）', async () => {
      const { service, create } = makeService();
      const tooLong = `https://e.com/${'a'.repeat(499)}`; // 14 + 499 = 513
      expect(tooLong.length).toBe(513);

      await expectCode(
        () => service.createBanner({ ...BASE, linkType: 'URL', linkValue: tooLong }),
        EC.BANNER_LINK_INVALID,
      );
      expect(create).not.toHaveBeenCalled();
    });

    it('不传 `linkType` → 默认 `NONE`，`linkValue` 落 null', async () => {
      const { service, create } = makeService();
      await service.createBanner({ ...BASE });

      const data = (create.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
      expect(data).toMatchObject({ linkType: 'NONE', linkValue: null });
    });
  });

  // ══════════════════════════ 部分更新的组装 ══════════════════════════

  describe('⚠️ 部分更新：按**最终态**校验，不是只看请求体', () => {
    it('⚠️ 只传 `linkType: NONE` → **自动清空**旧的 `linkValue`', async () => {
      // ⚠️ 不特判的话，运营想把「带链接的 banner」改成「纯图片」会撞上
      //    「NONE 时不能填跳转值」—— 因为库里那个旧值被当成"本次要写的值"，
      //    而运营**根本不知道那个旧值是什么**
      const { service, update } = makeService({
        banner: bannerRow({ linkType: 'URL', linkValue: 'https://old.com/x' }),
      });

      await service.updateBanner(3, { linkType: 'NONE' });

      const data = (update.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
      expect(data).toMatchObject({ linkType: 'NONE', linkValue: null });
    });

    it('⚠️ 只传 `linkValue` → 用**库里现有的** `linkType` 校验', async () => {
      // 库里是 URL 类型，本次换一个链接：这是合法操作，不该被拒
      const { service, update } = makeService({
        banner: bannerRow({ linkType: 'URL', linkValue: 'https://old.com/x' }),
      });

      await service.updateBanner(3, { linkValue: 'https://new.com/y' });

      const data = (update.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
      expect(data).toMatchObject({ linkType: 'URL', linkValue: 'https://new.com/y' });
    });

    it('⚠️ 库里是 `NONE`，只传 `linkValue` → `20421`（组合自相矛盾）', async () => {
      const { service, update } = makeService({ banner: bannerRow({ linkType: 'NONE' }) });

      await expectCode(
        () => service.updateBanner(3, { linkValue: 'https://x.com' }),
        EC.BANNER_LINK_INVALID,
      );
      expect(update).not.toHaveBeenCalled();
    });

    it('只改标题时，`linkType` / `linkValue` 原样保留', async () => {
      const { service, update } = makeService({
        banner: bannerRow({ linkType: 'URL', linkValue: 'https://old.com/x' }),
      });

      await service.updateBanner(3, { title: '新标题' });

      const data = (update.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
      expect(data).toMatchObject({ title: '新标题', linkValue: 'https://old.com/x' });
    });

    it('更新不存在的运营位 → `20420`，且没有写库', async () => {
      const { service, update } = makeService({ banner: null });
      await expectCode(() => service.updateBanner(999, { title: 'x' }), EC.BANNER_NOT_FOUND);
      expect(update).not.toHaveBeenCalled();
    });

    it('⚠️ 并发窗口：`findUnique` 之后被删走 → `P2025` 翻译成 `20420`', async () => {
      // ⚠️ 两个运营同时操作：A 删掉了运营位，B 的页面还停在编辑弹窗。
      //    存在性检查通过，`update` 却撞上已被删的行 → `P2025`。
      //    不翻译就是 `90002`「数据库操作异常」+ HTTP 500
      const { service } = makeService({
        banner: bannerRow(),
        updateThrows: { code: 'P2025', message: 'record not found' },
      });

      await expectCode(
        () => service.updateBanner(3, { title: 'x' }),
        EC.BANNER_NOT_FOUND,
      );
    });

    it('⚠️ `P2025` 之外的错误**原样抛出**（不吞成 20420）', async () => {
      const { service } = makeService({
        banner: bannerRow(),
        updateThrows: { code: 'P2024', message: 'pool timeout' },
      });
      await expect(service.updateBanner(3, { title: 'x' })).rejects.toMatchObject({
        code: 'P2024',
      });
    });
  });

  // ══════════════════════════ 时间窗 ══════════════════════════

  describe('时间窗（20422）', () => {
    it('⚠️ `endAt` 早于 `startAt` → `20422`（写反的 banner 永远不展示）', async () => {
      const { service, create } = makeService();
      await expectCode(
        () =>
          service.createBanner({
            ...BASE,
            startAt: new Date('2026-06-01T00:00:00Z'),
            endAt: new Date('2026-05-01T00:00:00Z'),
          }),
        EC.BANNER_TIME_RANGE_INVALID,
      );
      expect(create).not.toHaveBeenCalled();
    });

    it('⚠️ `endAt` **等于** `startAt` → 也 `20422`（零长度区间等于不展示）', async () => {
      const at = new Date('2026-06-01T00:00:00Z');
      const { service } = makeService();
      await expectCode(
        () => service.createBanner({ ...BASE, startAt: at, endAt: at }),
        EC.BANNER_TIME_RANGE_INVALID,
      );
    });

    it('只给 `startAt` → 合法（长期有效）', async () => {
      const { service, create } = makeService();
      await service.createBanner({ ...BASE, startAt: new Date('2026-06-01T00:00:00Z') });
      expect(create).toHaveBeenCalled();
    });

    it('只给 `endAt` → 合法（立即生效）', async () => {
      const { service, create } = makeService();
      await service.createBanner({ ...BASE, endAt: new Date('2026-06-01T00:00:00Z') });
      expect(create).toHaveBeenCalled();
    });

    it('⚠️ 更新时用**最终态**判时间窗（只传 `endAt` 也要和库里的 `startAt` 比）', async () => {
      const { service, update } = makeService({
        banner: bannerRow({ startAt: new Date('2026-06-01T00:00:00Z') }),
      });

      await expectCode(
        () => service.updateBanner(3, { endAt: new Date('2026-05-01T00:00:00Z') }),
        EC.BANNER_TIME_RANGE_INVALID,
      );
      expect(update).not.toHaveBeenCalled();
    });
  });

  // ══════════════════════════ 图片 ══════════════════════════

  describe('图片两道校验（与 `drama.cover` 同构）', () => {
    it('⚠️ 外域地址 → `20423`（否则 C 端 `<img src>` 渲染外域）', async () => {
      const { service, create } = makeService();
      await expectCode(
        () => service.createBanner({ ...BASE, image: 'https://evil.example.com/x.jpg' }),
        EC.BANNER_IMAGE_INVALID,
      );
      expect(create).not.toHaveBeenCalled();
    });

    it('⚠️ 前缀不是 `banner/` → `20423`（比如误填了封面的路径）', async () => {
      const { service } = makeService();
      await expectCode(
        () => service.createBanner({ ...BASE, image: 'cover/42/a.jpg' }),
        EC.BANNER_IMAGE_INVALID,
      );
    });

    it('⚠️ 格式对但对象不存在 → `20423`（**真的问了 COS**）', async () => {
      const { service, create, headObject } = makeService({ objectExists: false });
      await expectCode(() => service.createBanner({ ...BASE }), EC.BANNER_IMAGE_INVALID);

      expect(headObject).toHaveBeenCalledWith('banner/new-year.jpg');
      expect(create).not.toHaveBeenCalled();
    });

    it('⚠️ 图片错误码落在 **b03 段**，不复用通用的 `10001`', async () => {
      // ⚠️ `10001` 在 DTO 校验失败时是 HTTP **400**、在 Service 里抛时是
      //    HTTP **200** —— 按状态码分派的客户端会在同一个码上走错分支，
      //    而「图片不可用」两种情况（格式错、对象不存在）本该是同一种处理。
      //    它跨了模块段（b03 拥有 20400-20499），所以不复用
      expect(EC.BANNER_IMAGE_INVALID).toBeGreaterThanOrEqual(20400);
      expect(EC.BANNER_IMAGE_INVALID).toBeLessThanOrEqual(20499);

      const { service } = makeService();
      await expectCode(
        () => service.createBanner({ ...BASE, image: 'nope.jpg' }),
        EC.BANNER_IMAGE_INVALID,
      );
    });

    it('⚠️ 更新时 `image` **没变** → 不重新问 COS', async () => {
      // 省一次 COS 往返，也避免 COS 抖动时「改个标题」被误报成「图片不存在」
      const { service, headObject } = makeService({
        banner: bannerRow({ image: 'banner/new-year.jpg' }),
      });

      await service.updateBanner(3, {
        title: '新标题',
        image: 'banner/new-year.jpg',
      });

      expect(headObject).not.toHaveBeenCalled();
    });

    it('⚠️ 更新时 `image` **变了** → 必须重新问 COS', async () => {
      const { service, headObject } = makeService({
        banner: bannerRow({ image: 'banner/old.jpg' }),
      });

      await service.updateBanner(3, { image: 'banner/new.jpg' });

      expect(headObject).toHaveBeenCalledWith('banner/new.jpg');
    });
  });

  // ══════════════════════════ 列表与删除 ══════════════════════════

  describe('列表与删除', () => {
    it('⚠️ 列表按 `sort ASC`（与 `drama.sort` 的降序相反）', async () => {
      const { service } = makeService({ banners: [] });
      const prisma = (
        service as unknown as { prisma: { banner: { findMany: ReturnType<typeof vi.fn> } } }
      ).prisma;
      await service.listBanners(query());

      const args = prisma.banner.findMany.mock.calls[0]![0] as { orderBy: unknown };
      expect(args.orderBy).toEqual([{ sort: 'asc' }, { id: 'asc' }]);
    });

    it('⚠️ 不带 `status` 时返回**全部**（含已过期、DISABLED）', async () => {
      // 管理端要看全量排期，否则运营改不了一个已经过期的 banner
      const { service } = makeService({ banners: [] });
      const prisma = (
        service as unknown as { prisma: { banner: { findMany: ReturnType<typeof vi.fn> } } }
      ).prisma;
      await service.listBanners(query());

      const args = prisma.banner.findMany.mock.calls[0]![0] as {
        where: Record<string, unknown>;
      };
      expect(args.where).not.toHaveProperty('status');
      expect(args.where).not.toHaveProperty('startAt');
    });

    it('按 `position` 过滤', async () => {
      const { service } = makeService({ banners: [] });
      const prisma = (
        service as unknown as { prisma: { banner: { findMany: ReturnType<typeof vi.fn> } } }
      ).prisma;
      await service.listBanners(query({ position: 'SPLASH' }));

      const args = prisma.banner.findMany.mock.calls[0]![0] as {
        where: Record<string, unknown>;
      };
      expect(args.where).toMatchObject({ position: 'SPLASH' });
    });

    it('删除运营位 → 直接删（它不被任何表引用）', async () => {
      const { service, remove } = makeService({ banner: bannerRow() });
      await service.deleteBanner(3);
      expect(remove).toHaveBeenCalledWith({ where: { id: 3 } });
    });

    it('删除不存在的运营位 → `20420`', async () => {
      const { service, remove } = makeService({ banner: null });
      await expectCode(() => service.deleteBanner(999), EC.BANNER_NOT_FOUND);
      expect(remove).not.toHaveBeenCalled();
    });
  });
});
