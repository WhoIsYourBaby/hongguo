import { Injectable } from '@nestjs/common';

import { BizException } from '../../../common/exceptions/biz.exception.js';
import { EC } from '../../../common/constants/error-code.js';
import type { PageResult } from '../../../common/dto/pagination.dto.js';
import { pageResult } from '../../../common/dto/pagination.dto.js';
import { CosService } from '../../../common/storage/cos.service.js';
import { isNotFound } from '../../../common/prisma-error.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import {
  BannerPosition,
  EnabledStatus,
  LinkType,
} from '../../../generated/prisma/enums.js';
import type {
  CreateBannerDto,
  ListBannersDto,
  UpdateBannerDto,
} from './dto/banner.dto.js';

/** `image` 必须是桶内相对路径，且落在 `banner/` 目录下（扁平，不带子目录） */
const IMAGE_PATTERN = /^banner\/[^/]+$/;

/**
 * `linkValue` 的长度上限，与 `banner.link_value` 的 `VARCHAR(512)` 和
 * DTO 的 `@MaxLength` 对齐。
 *
 * ⚠️ DTO 那道量的是**原始输入**，而 URL 会被归一化（百分号编码）后变长 ——
 * 所以 `resolveLink` 必须在归一化之后用本常量**再判一次**。见那里的注释。
 */
const LINK_VALUE_MAX = 512;

/**
 * 运营位（Banner）维护（`b03-content` 批 3）。
 *
 * 与分类/标签同属**纯运营配置**，所以 ADMIN 也能写。
 *
 * ---
 *
 * ## ⚠️ 三条容易做错的规则
 *
 * ### 1. `linkType` 与 `linkValue` 是**一对**，必须校验一致性
 *
 * | `linkType` | `linkValue` 要求 | 不校验会怎样 |
 * |---|---|---|
 * | `NONE` | **必须为空** | 存了一个不生效的链接，运营以为配上了 |
 * | `DRAMA` | **必须是真实存在的剧 id** | C 端点进去空白页 / 404 死链 |
 * | `URL` | **必须是 `http(s)://` 开头的合法地址** | C 端跳转到 `javascript:` 或外域 |
 *
 * ### 2. 部分更新要按**最终态**校验，不能只看请求体
 *
 * 只传 `linkType` 或只传 `linkValue` 都会得到自相矛盾的组合。
 * 所以先把「改动后长什么样」组装出来（`resolveLink`），再整体校验。
 *
 * ⚠️ 但有一个**例外**要特判：`linkType` 改成 `NONE` 时**自动清空** `linkValue`。
 * 否则运营想把「带链接的 banner」改成「纯图片」就必须先查出现有的
 * `linkValue` 再显式传一遍 —— 而那个值他根本不知道，也拿不到。
 *
 * ### 3. 时间窗
 *
 * `endAt` 必须晚于 `startAt`（`20422`）。写反的 banner **永远不会展示**，
 * 而管理端列表看起来一切正常 —— 这是最典型的「静默失效」。
 *
 * ---
 *
 * ## ⚠️ 已知缺口（写给后来的人）
 *
 * **运营位图没有上传通道** —— `s01-upload` 只签发 `episode` 场景。
 * 本批仍做了完整的 `banner/` 前缀 + COS 存在性校验（与 `drama.cover` 同构），
 * 因为「图片必须真实存在」是这个模块已确立的契约，放松会立刻产生
 * C 端裂图且管理端看不出来。**代价是运营目前需要手动把图放进桶的
 * `banner/` 目录**。等有了上传通道，这里不需要改。
 *
 * **`linkValue` 对剧是弱引用**（没有外键）。⚠️ 2026-10 起 **剧不允许删除**
 * （`DELETE /dramas/:id` 恒定 `20424`，见 b03-content 5.9），所以
 * 「`deleteDrama` 里把指向该剧的运营位降级为 `NONE`」那段兜底**已随之删除** ——
 * 剧删不掉，就不存在「剧没了但 banner 还指着它」这条路径。
 * 仍会留下死链的只有**直接改库 / 手工删除剧**这类运维手段 —— 那不在本模块。
 * 写路径的兜底：`resolveLink` 已校验 `linkType = DRAMA` 的目标存在性（`20421`）。
 */
@Injectable()
export class AdminBannerService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cos: CosService,
  ) {}

  async listBanners(query: ListBannersDto): Promise<PageResult<BannerVo>> {
    const where = {
      ...(query.position ? { position: query.position } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.linkType ? { linkType: query.linkType } : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.banner.findMany({
        where,
        // ⚠️ **升序** —— 与 `drama.sort`（推荐加权，降序）方向相反，
        //    本表的 `sort` 是**展示位**，同分类/标签
        orderBy: [{ sort: 'asc' }, { id: 'asc' }],
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.banner.count({ where }),
    ]);

    return pageResult(rows.map(toBannerVo), total, query);
  }

  async createBanner(dto: CreateBannerDto): Promise<BannerVo> {
    await this.assertImageUsable(dto.image);
    const link = await this.resolveLink(dto.linkType ?? LinkType.NONE, dto.linkValue);
    this.assertTimeRange(dto.startAt ?? null, dto.endAt ?? null);

    const row = await this.prisma.banner.create({
      data: {
        title: dto.title,
        image: dto.image,
        position: dto.position,
        linkType: link.linkType,
        linkValue: link.linkValue,
        ...(dto.sort !== undefined ? { sort: dto.sort } : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        startAt: dto.startAt ?? null,
        endAt: dto.endAt ?? null,
      },
    });
    return toBannerVo(row);
  }

  async updateBanner(id: number, dto: UpdateBannerDto): Promise<BannerVo> {
    const current = await this.prisma.banner.findUnique({ where: { id } });
    if (!current) {
      throw new BizException(EC.BANNER_NOT_FOUND, `运营位不存在：${id}`);
    }

    if (dto.image !== undefined && dto.image !== current.image) {
      await this.assertImageUsable(dto.image);
    }

    // ⚠️ 按**最终态**组装，而不是只看请求体 —— 只传 `linkType` 或只传
    //    `linkValue` 都会得到自相矛盾的组合（见类注释第 2 条）
    const nextType = dto.linkType ?? current.linkType;
    const nextValue = resolveNextLinkValue(dto, current, nextType);
    const link = await this.resolveLink(nextType, nextValue);

    const startAt = dto.startAt !== undefined ? dto.startAt : current.startAt;
    const endAt = dto.endAt !== undefined ? dto.endAt : current.endAt;
    this.assertTimeRange(startAt, endAt);

    const row = await this.writeOrNotFound(() =>
      this.prisma.banner.update({
        where: { id },
          data: {
            ...(dto.title !== undefined ? { title: dto.title } : {}),
            ...(dto.image !== undefined ? { image: dto.image } : {}),
            ...(dto.position !== undefined ? { position: dto.position } : {}),
            linkType: link.linkType,
            linkValue: link.linkValue,
            ...(dto.sort !== undefined ? { sort: dto.sort } : {}),
            ...(dto.status !== undefined ? { status: dto.status } : {}),
            ...(dto.startAt !== undefined ? { startAt: dto.startAt } : {}),
            ...(dto.endAt !== undefined ? { endAt: dto.endAt } : {}),
          },
        }),
      );
    return toBannerVo(row);
  }

  /** 删除运营位。**没有引用保护** —— 它不被任何表引用，删掉不影响内容 */
  async deleteBanner(id: number): Promise<void> {
    const current = await this.prisma.banner.findUnique({ where: { id } });
    if (!current) {
      throw new BizException(EC.BANNER_NOT_FOUND, `运营位不存在：${id}`);
    }
    // ⚠️ 走 `writeOrNotFound` —— `findUnique` 与 `delete` 之间那行可能
    //    已被并发删除（两个运营同时操作），Prisma 会抛 `P2025`，
    //    不翻译就是 `90002` + HTTP 500，而正确答案是 `20420`
    await this.writeOrNotFound(() => this.prisma.banner.delete({ where: { id } }));
  }

  // ══════════════════════════ 内部 ══════════════════════════

  /**
   * 把 Prisma 的 `P2025`（记录不存在）映射成 `20420`。
   *
   * ⚠️ 与 `AdminContentService.writeOrNotFound` 同构 —— 本模块的
   * `findUnique`（存在性检查）与真正的 `update` / `delete` 之间隔着一次
   * 数据库往返，两个运营同时操作时后者可能已被删掉。
   * 不翻译的话它是 `90002`「数据库操作异常」+ HTTP 500，
   * 而正确答案是「运营位不存在」——客户端刷新一下列表即可。
   */
  private async writeOrNotFound<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (isNotFound(e)) {
        throw new BizException(EC.BANNER_NOT_FOUND);
      }
      throw e;
    }
  }

  /**
   * 图片校验。**两道缺一不可**（与 `drama.cover` 的 `assertCoverUsable` 同构）：
   *
   * | 只做哪一道 | 会怎样 |
   * |---|---|
   * | 只校验格式 | 填一个不存在的对象能过 → C 端裂图，而管理端**看不出来** |
   * | 只校验存在性 | 能填 `https://evil.example.com/x.jpg` → C 端 `<img src>` 直接渲染外域（追踪像素 / 混合内容） |
   *
   * ⚠️ 与封面不同，这里**不按 admin 分目录**：运营位是全平台的编排资源，
   * 不像剧那样有归属。前缀统一是 `banner/`。
   */
  private async assertImageUsable(image: string): Promise<void> {
    if (!IMAGE_PATTERN.test(image)) {
      throw new BizException(
        EC.BANNER_IMAGE_INVALID,
        `图片必须是桶内相对路径，形如 banner/{文件名}，实际为 "${image}"`,
      );
    }
    if (!(await this.cos.headObject(image))) {
      throw new BizException(
        EC.BANNER_IMAGE_INVALID,
        `图片文件不存在：${image}（请先上传到桶的 banner/ 目录）`,
      );
    }
  }

  /**
   * 校验 `linkType` × `linkValue` 的一致性，并返回**归一后**的一对值。
   *
   * ⚠️ `DRAMA` 时**必须查库确认剧存在**：`linkValue` 是弱引用（没有外键），
   * 填一个不存在的 id 不会报任何错，直到用户点了 banner 才发现是空白页。
   */
  private async resolveLink(
    linkType: LinkType,
    rawValue: string | null | undefined,
  ): Promise<{ linkType: LinkType; linkValue: string | null }> {
    const value = (rawValue ?? '').trim();

    if (linkType === LinkType.NONE) {
      if (value !== '') {
        throw new BizException(
          EC.BANNER_LINK_INVALID,
          '跳转类型为「无跳转」时不能填跳转值',
        );
      }
      return { linkType, linkValue: null };
    }

    if (value === '') {
      throw new BizException(EC.BANNER_LINK_INVALID, '跳转类型不是「无跳转」时必须填跳转值');
    }

    if (linkType === LinkType.DRAMA) {
      // ⚠️ 必须整体是数字 —— `parseInt('12abc')` 会得到 12，
      //    那样 `12abc` 会被当成剧 12 存下来，看着能用但语义是错的
      if (!/^\d+$/.test(value)) {
        throw new BizException(
          EC.BANNER_LINK_INVALID,
          `跳转类型为「剧集」时跳转值必须是剧 id，实际为 "${value}"`,
        );
      }
      const dramaId = Number(value);
      const found = await this.prisma.drama.count({ where: { id: dramaId } });
      if (found === 0) {
        throw new BizException(EC.BANNER_LINK_INVALID, `跳转的剧不存在：${dramaId}`);
      }
      return { linkType, linkValue: String(dramaId) };
    }

    // URL
    const url = parseHttpUrl(value);
    if (url === null) {
      throw new BizException(
        EC.BANNER_LINK_INVALID,
        `跳转类型为「链接」时必须是 http(s) 地址，实际为 "${value}"`,
      );
    }
    // ⚠️ **长度必须在归一化之后**再判一次。
    //
    //    DTO 的 `@MaxLength(512)` 量的是**原始输入**，而 `new URL().toString()`
    //    会把非 ASCII 百分号编码 —— 一个汉字 3 字节 → **9 个字符**。
    //    实测：入参 74 字符（含 60 个汉字）→ 归一化后 **554 字符**，
    //    超过 `link_value VARCHAR(512)` → MariaDB `LengthMismatch` →
    //    Prisma 映射为 `P2000` → 全局过滤器压成 **`90002` + HTTP 500**。
    //    运营看到的是「系统坏了」，而正确答案是「这个链接太长」。
    if (url.length > LINK_VALUE_MAX) {
      throw new BizException(
        EC.BANNER_LINK_INVALID,
        `链接过长：编码后 ${url.length} 字符，上限 ${LINK_VALUE_MAX}`,
      );
    }
    return { linkType, linkValue: url };
  }

  /**
   * 时间窗校验。
   *
   * ⚠️ 只拒绝「两个都给了且反了」的情况。单边为空是**合法**的：
   * `startAt = null` 表示立即生效，`endAt = null` 表示长期有效。
   */
  private assertTimeRange(startAt: Date | null, endAt: Date | null): void {
    if (startAt !== null && endAt !== null && endAt.getTime() <= startAt.getTime()) {
      throw new BizException(EC.BANNER_TIME_RANGE_INVALID);
    }
  }
}

// ────────────────────────── 内部类型与映射 ──────────────────────────

interface BannerRow {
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

export interface BannerVo {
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

function toBannerVo(b: BannerRow): BannerVo {
  return {
    id: b.id,
    title: b.title,
    image: b.image,
    position: b.position,
    linkType: b.linkType,
    linkValue: b.linkValue,
    sort: b.sort,
    status: b.status,
    startAt: b.startAt,
    endAt: b.endAt,
    createdAt: b.createdAt,
  };
}

/**
 * 部分更新时算出「改动后的 `linkValue`」。
 *
 * ⚠️ 这里有个**必须特判**的分支：`linkType` 被显式改成 `NONE` 且这一次
 * 没传 `linkValue` → **自动清空**。
 *
 * 不特判的话，运营想把「带链接的 banner」改成「纯图片」会撞上
 * 「跳转类型为『无跳转』时不能填跳转值」—— 因为库里那个旧的 `linkValue`
 * 会被当成"本次要写的值"。而运营**根本不知道那个旧值是什么**，
 * 只能先查一次再原样传空，纯属折磨。
 */
function resolveNextLinkValue(
  dto: UpdateBannerDto,
  current: { linkType: LinkType; linkValue: string | null },
  nextType: LinkType,
): string | null {
  if (dto.linkValue !== undefined) return dto.linkValue;
  if (nextType === LinkType.NONE && current.linkType !== LinkType.NONE) {
    return null;
  }
  return current.linkValue;
}

/**
 * 解析并归一一个 http(s) 地址，非法返回 `null`。
 *
 * ⚠️ 用 `new URL()` 而不是「`startsWith('http')`」—— 后者会放过
 * `http://` 后面什么都没有的串，也会放过 `javascript:` 之外的一堆
 * 畸形输入。而且必须**显式白名单协议**：`new URL()` 对 `javascript:alert(1)`
 * 也能解析成功，放它过去就是一个存储型 XSS。
 */
function parseHttpUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  // 归一成标准形式（去掉首尾空白、补全 host 大小写等）
  return url.toString();
}
