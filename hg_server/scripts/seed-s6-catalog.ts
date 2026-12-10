/**
 * S6 测试数据：走**后台真实流程**造 15–30 部剧（含封面与可播放的 HLS 切片）。
 *
 * ## 为什么必须走后台流程
 * `09-agent-team-plan.md` 的 S6 要求「造 15–30 部剧 + 2–3 个 C 端用户」用于 App 体验验证。
 * 直连灌库能更快造出行，但（a）绕过了审核状态机，数据不能作为验收依据；
 * （b）本次还顺带要在**真实链路**上验证 2026-10 的两条新规则：
 *     ① **R1 剧不允许删除**（`DELETE /dramas/:id` 恒定 `20424`）
 *     ② **R2 已过审或播出过的集不允许删除**（`20413`）
 * 所以每部剧都按：**封面上传 → 建剧 → 建集 → 传切片 → 提交审核 → 审核通过 → 上架**。
 *
 * ## 需要什么
 *   1. `hg_server` 已在 `:3200` 运行（本脚本只发 HTTP，不进程内起应用 —— `tsx` 的
 *      esbuild 不产 `emitDecoratorMetadata`，Nest 容器解析不出守卫的构造参数）；
 *   2. 一个超管账号：`SEED_SUPER_USER`（默认 `superadmin`）+
 *      `SEED_SUPER_PASS` / `--super-pass=`。creator/auditor 由本脚本自行创建、
 *      随机口令、跑完禁用，仓库内不保存任何口令；
 *   3. `ffmpeg`（生成真实 HLS 夹具与封面图）。
 *
 * ⚠️ 会写测试数据：`--apply` / `--verify-only` 必须显式 `ALLOW_TEST_DATA=1`，
 *    且 `NODE_ENV` 不能是 production。
 *
 * ## 幂等
 *   每部剧标题带 `S6-<时间戳>` 后缀吗？**不带** —— 标题固定，重跑会再建一批
 *   （本脚本定位是「补数据」，不是「保证唯一」）。要重来请用 `--count=0 --verify-only` 只跑校验，
 *   或手工清理（剧不能删，只能下架，见 R1）。
 *
 * ## 用法
 *   npx tsx scripts/seed-s6-catalog.ts --count=20            # dry-run：只打印计划
 *   SEED_SUPER_PASS='<超管口令>' npx tsx scripts/seed-s6-catalog.ts --count=20 --apply
 *   npx tsx scripts/seed-s6-catalog.ts --verify-only         # 只跑 R1/R2 与目录校验
 */
import 'dotenv/config';

import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import bcrypt from 'bcryptjs';
import COS from 'cos-nodejs-sdk-v5';

import { BCRYPT_ROUNDS } from '../src/common/constants/password-policy.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { createPrismaAdapter } from '../src/prisma/prisma.adapter.js';
import { assertTestDataAllowed } from './_test-data-guard.js';

const APPLY = process.argv.includes('--apply');
const VERIFY_ONLY = process.argv.includes('--verify-only');
const arg = (name: string, fallback: string): string => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const COUNT = Number(arg('count', '20'));
/** 从目录第几条开始（用于「补跑」：第一次跑了 1 条，第二次 `--from=1 --count=19` 补完 20 条不重名） */
const FROM = Number(arg('from', '0'));
const BASE = arg('base', 'http://127.0.0.1:3200');
const FONT = '/System/Library/Fonts/Supplemental/Arial Unicode.ttf';

/** 超管是唯一需要外部注入的引导身份；creator/auditor 由脚本自建 */
const SUPER_USER = process.env['SEED_SUPER_USER'] ?? 'superadmin';
const SUPER_PASS = arg('super-pass', process.env['SEED_SUPER_PASS'] ?? '');
const CREATOR_USERNAME = 'e2e_s6_creator';
const AUDITOR_USERNAME = 'e2e_s6_auditor';

function randomPassword(): string {
  return `E2e${randomBytes(12).toString('hex')}9`;
}

async function ensureFixtureAdmin(
  prisma: PrismaClient,
  username: string,
  role: 'CREATOR' | 'ADMIN',
  password: string,
): Promise<number> {
  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  const changes = {
    passwordHash,
    role,
    status: 'ACTIVE' as const,
    passwordChangedAt: new Date(),
    remark: 's6 seed fixture',
  };

  const admin = await prisma.adminUser.upsert({
    where: { username },
    create: { username, nickname: `S6 ${role}`, ...changes },
    update: changes,
    select: { id: true },
  });
  return admin.id;
}

async function disableFixtureAdmins(
  prisma: PrismaClient,
  ids: number[],
): Promise<void> {
  const valid = ids.filter((id) => id > 0);
  if (valid.length === 0) return;
  await prisma.adminUser.updateMany({
    where: { id: { in: valid } },
    data: {
      status: 'DISABLED',
      passwordHash: `disabled-by-seed-${Date.now()}`,
    },
  });
}

// ══════════════════════════ 目录（20 部，覆盖 10 个分类） ══════════════════════════

interface Entry {
  title: string;
  categoryId: number;
  description: string;
  price: number;
  episodes: number;
}

const CATALOG: Entry[] = [
  {
    title: '夜色正浓',
    categoryId: 1,
    description: '加班到凌晨的白领，在一场雨夜重新认识了自己的人生。',
    price: 38,
    episodes: 3,
  },
  {
    title: '城市之光',
    categoryId: 1,
    description: '外卖骑手与外科医生，两个陌生人在同一条街上互相照亮。',
    price: 38,
    episodes: 2,
  },
  {
    title: '归来仍是巅峰',
    categoryId: 2,
    description: '被逐出师门的少年，三年后带着一身本事回来了。',
    price: 48,
    episodes: 3,
  },
  {
    title: '废柴的逆袭',
    categoryId: 2,
    description: '所有人都笑他不行，直到那份匿名代码公开。',
    price: 38,
    episodes: 1,
  },
  {
    title: '甜妻驾到',
    categoryId: 3,
    description: '闪婚第一天，她发现丈夫是公司新总裁。',
    price: 38,
    episodes: 2,
  },
  {
    title: '一吻定情',
    categoryId: 3,
    description: '一场乌龙告白，把两个冤家绑在了一起。',
    price: 48,
    episodes: 1,
  },
  {
    title: '战神归来',
    categoryId: 4,
    description: '边境归来的老兵，只想过普通日子，麻烦却自己找上门。',
    price: 68,
    episodes: 3,
  },
  {
    title: '最强兵王',
    categoryId: 4,
    description: '退役兵王重回都市，护女总裁一路平安。',
    price: 48,
    episodes: 2,
  },
  {
    title: '凤鸣天下',
    categoryId: 5,
    description: '冷宫弃妃一朝翻盘，从宫墙之内走到万人之上。',
    price: 48,
    episodes: 3,
  },
  {
    title: '锦衣春秋',
    categoryId: 5,
    description: '锦衣卫小旗的十年，牵出朝堂上一桩旧案。',
    price: 38,
    episodes: 1,
  },
  {
    title: '迷雾追凶',
    categoryId: 6,
    description: '一桩旧案，七个证人，每个人都在说谎。',
    price: 68,
    episodes: 3,
  },
  {
    title: '第七个证人',
    categoryId: 6,
    description: '唯一没作证的人，成了唯一说真话的人。',
    price: 48,
    episodes: 2,
  },
  {
    title: '重生八零',
    categoryId: 7,
    description: '一睁眼回到 1985，这次她要把失去的一件件拿回来。',
    price: 38,
    episodes: 3,
  },
  {
    title: '再世为商',
    categoryId: 7,
    description: '带着二十年记忆重生，从一台缝纫机做起。',
    price: 48,
    episodes: 2,
  },
  {
    title: '宝贝驾到',
    categoryId: 8,
    description: '三岁小奶包一句话，把爸爸妈妈重新说回了一起。',
    price: 38,
    episodes: 2,
  },
  {
    title: '奶爸当家',
    categoryId: 8,
    description: '单亲奶爸的日常：煮糊的粥和永远哄不好的觉。',
    price: 38,
    episodes: 1,
  },
  {
    title: '神豪从签到开始',
    categoryId: 9,
    description: '随手一签，账户里多了一串零。',
    price: 48,
    episodes: 3,
  },
  {
    title: '低调首富',
    categoryId: 9,
    description: '公司楼下那个扫地的大爷，其实是她最大的股东。',
    price: 68,
    episodes: 2,
  },
  {
    title: '岁月长歌',
    categoryId: 10,
    description: '老厂拆迁前的最后一年，三代人的选择。',
    price: 38,
    episodes: 2,
  },
  {
    title: '我的创业年代',
    categoryId: 10,
    description: '从租下那间八平米门面开始，他们把日子过成了事业。',
    price: 48,
    episodes: 3,
  },
];

// ══════════════════════════ HTTP ══════════════════════════

interface Envelope<T> {
  code: number;
  message: string;
  data: T;
}

async function call<T>(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  route: string,
  body?: object,
  token?: string,
): Promise<Envelope<T>> {
  const res = await fetch(`${BASE}${route}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return (await res.json()) as Envelope<T>;
}

function ok<T>(env: Envelope<T>, what: string): T {
  if (env.code !== 0)
    throw new Error(`${what} 失败：code=${env.code} message=${env.message}`);
  return env.data;
}

async function login(account: {
  username: string;
  password: string;
}): Promise<string> {
  const data = ok(
    await call<{ token: string; admin: { role: string } }>(
      'POST',
      '/api/admin/auth/login',
      account,
    ),
    `登录 ${account.username}`,
  );
  console.log(`  ✓ 登录 ${account.username}（${data.admin.role}）`);
  return data.token;
}

// ══════════════════════════ 媒体夹具（ffmpeg） ══════════════════════════

interface HlsFixture {
  playlist: string;
  segments: Record<string, Buffer>;
}

/**
 * 生成一份**真实**的 HLS 夹具（未加密），全剧集复用。
 *
 * ⚠️ 不用 `Buffer.alloc(2048, 7)` 那种假分片 —— 服务器只校验清单形态，
 * 假分片能过，但 App 里 hvc/hls 拿到会解析失败，「画面出不来」。
 * 这份夹具用 ffmpeg 现生成，并在本地自检 MPEG-TS 同步字节（`0x47`）。
 */
function makeHlsFixture(): HlsFixture {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 's6-hls-'));
  execFileSync('ffmpeg', [
    '-y',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc=duration=12:size=540x960:rate=15',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-g',
    '15',
    '-f',
    'hls',
    '-hls_time',
    '6',
    '-hls_playlist_type',
    'vod',
    '-hls_segment_filename',
    path.join(dir, 'seg_%04d.ts'),
    path.join(dir, 'index.m3u8'),
  ]);
  const playlist = fs.readFileSync(path.join(dir, 'index.m3u8'), 'utf8');
  const segments: Record<string, Buffer> = {};
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.ts')) continue;
    const buf = fs.readFileSync(path.join(dir, name));
    if (buf[0] !== 0x47)
      throw new Error(`夹具不是 MPEG-TS（首字节 ${buf[0]}）：${name}`);
    segments[name] = buf;
  }
  if (Object.keys(segments).length === 0)
    throw new Error('夹具没有生成任何分片');
  // 服务器 `complete` 的硬校验：VOD 类型 + ENDLIST + 切片行是**纯文件名**
  for (const required of ['#EXT-X-PLAYLIST-TYPE:VOD', '#EXT-X-ENDLIST']) {
    if (!playlist.includes(required)) throw new Error(`夹具清单缺 ${required}`);
  }
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(
    `  ✓ HLS 夹具：${Object.keys(segments).length} 片，清单 ${playlist.split('\n').filter(Boolean).length} 行`,
  );
  return { playlist, segments };
}

/** 生成一张 3:4 封面（底色随序号变化 + 剧名居中；drawtext 不可用时退回纯色块） */
function makeCover(index: number, title: string): Buffer {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 's6-cover-'));
  const out = path.join(dir, 'cover.jpg');
  const textFile = path.join(dir, 'title.txt');
  fs.writeFileSync(textFile, title, 'utf8');
  const hue = Math.round((index * 37) % 360);
  const base = `color=c=${hslToHex(hue, 0.35, 0.22)}:s=540x720`;
  const build = (vf?: string): string[] => [
    '-y',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    base,
    ...(vf ? ['-vf', vf] : []),
    '-frames:v',
    '1',
    out,
  ];
  const textVf = `drawtext=fontfile=${FONT}:textfile=${textFile}:fontcolor=0xF2E9EC:fontsize=44:x=(w-text_w)/2:y=(h-text_h)/2`;
  try {
    execFileSync('ffmpeg', build(fs.existsSync(FONT) ? textVf : undefined));
  } catch {
    execFileSync('ffmpeg', build());
  }
  const buf = fs.readFileSync(out);
  fs.rmSync(dir, { recursive: true, force: true });
  return buf;
}

function hslToHex(h: number, s: number, l: number): string {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] =
    h < 60
      ? [c, x, 0]
      : h < 120
        ? [x, c, 0]
        : h < 180
          ? [0, c, x]
          : h < 240
            ? [0, x, c]
            : h < 300
              ? [x, 0, c]
              : [c, 0, x];
  const to = (v: number): string =>
    Math.round((v + m) * 255)
      .toString(16)
      .padStart(2, '0');
  return `0x${to(r)}${to(g)}${to(b)}`;
}

// ══════════════════════════ COS ══════════════════════════

interface CosTicket {
  bucket: string;
  region: string;
  credentials: {
    tmpSecretId: string;
    tmpSecretKey: string;
    sessionToken: string;
  };
}

async function putObjects(
  ticket: CosTicket,
  files: Array<[string, Buffer]>,
): Promise<void> {
  const cos = new COS({
    SecretId: ticket.credentials.tmpSecretId,
    SecretKey: ticket.credentials.tmpSecretKey,
    SecurityToken: ticket.credentials.sessionToken,
  });
  for (const [key, body] of files) {
    await new Promise<void>((resolve, reject) => {
      cos.putObject(
        { Bucket: ticket.bucket, Region: ticket.region, Key: key, Body: body },
        (err) =>
          err
            ? reject(
                new Error(`上传 ${key} 失败：${err.statusCode ?? err.message}`),
              )
            : resolve(),
      );
    });
  }
}

// ══════════════════════════ 主流程 ══════════════════════════

interface Created {
  dramaId: number;
  title: string;
  episodeIds: number[];
  cover: string;
}

async function createDrama(
  index: number,
  entry: Entry,
  creatorToken: string,
  hls: HlsFixture,
): Promise<Created> {
  // ① 封面：STS 只签发凭证；图片没有 complete 步骤（见 b03 5.3.1）
  const cover = makeCover(index, entry.title);
  const sts = ok(
    await call<{ prefix: string } & CosTicket>(
      'POST',
      '/api/admin/upload/sts',
      { scene: 'drama_cover', contentType: 'image/jpeg', size: cover.length },
      creatorToken,
    ),
    '封面 STS',
  );
  const coverKey = `${sts.prefix}s6_${String(index).padStart(2, '0')}.jpg`;
  await putObjects(sts, [[coverKey, cover]]);

  // ② 建剧（草稿）
  const drama = ok(
    await call<{ id: number }>(
      'POST',
      '/api/admin/content/dramas',
      {
        title: entry.title,
        description: entry.description,
        cover: coverKey,
        categoryId: entry.categoryId,
        episodePriceCoin: entry.price,
        freeEpisodeCount: 1,
      },
      creatorToken,
    ),
    `建剧 ${entry.title}`,
  );

  // ③ 逐集：建集 → 传切片（临时凭证）→ complete
  const episodeIds: number[] = [];
  for (let e = 0; e < entry.episodes; e += 1) {
    const episodeId = ok(
      await call<{ id: number }>(
        'POST',
        `/api/admin/content/dramas/${drama.id}/episodes`,
        undefined,
        creatorToken,
      ),
      `建集 ${entry.title}#${e + 1}`,
    ).id;
    const init = ok(
      await call<{ prefix: string; uploadToken: string } & CosTicket>(
        'POST',
        '/api/admin/upload/episode/init',
        { episodeId },
        creatorToken,
      ),
      `切片 init ${entry.title}#${e + 1}`,
    );
    await putObjects(init, [
      [`${init.prefix}index.m3u8`, Buffer.from(hls.playlist)],
      ...Object.entries(hls.segments).map(([name, body]): [string, Buffer] => [
        `${init.prefix}${name}`,
        body,
      ]),
    ]);
    ok(
      await call(
        'POST',
        '/api/admin/upload/episode/complete',
        { uploadToken: init.uploadToken },
        creatorToken,
      ),
      `切片 complete ${entry.title}#${e + 1}`,
    );
    episodeIds.push(episodeId);
  }

  // ④ 提交审核（剧 + 全部草稿集 → PENDING）
  ok(
    await call(
      'POST',
      `/api/admin/content/dramas/${drama.id}/submit`,
      undefined,
      creatorToken,
    ),
    `提交 ${entry.title}`,
  );

  return { dramaId: drama.id, title: entry.title, episodeIds, cover: coverKey };
}

async function approve(created: Created, auditorToken: string): Promise<void> {
  ok(
    await call(
      'POST',
      '/api/admin/audit/review',
      {
        episodeIds: created.episodeIds,
        action: 'approve',
        remark: 'S6 测试数据批量通过',
      },
      auditorToken,
    ),
    `审核通过 ${created.title}`,
  );
}

async function shelfOnline(
  created: Created,
  superToken: string,
): Promise<void> {
  ok(
    await call(
      'PUT',
      `/api/admin/content/dramas/${created.dramaId}/shelf`,
      { shelfStatus: 'ONLINE' },
      superToken,
    ),
    `上架 ${created.title}`,
  );
}

/**
 * 目录与新规则的**只读 + 两个删除探针**校验。
 *
 * ⚠️ 两个探针都是**写请求**（DELETE），但按新规则它们**必然被拒**，所以不会改库态 ——
 *    R1 与 R2 正是本次要在真实链路上验证的两条规则。
 */
async function verify(
  dramaId: number,
  episodeId: number | undefined,
  creatorToken: string,
): Promise<void> {
  console.log('\n⑤ 目录与新规则校验');

  const list = ok(
    await call<{ total: number }>(
      'GET',
      '/api/user/content/dramas?page=1&pageSize=50',
    ),
    'C 端剧列表',
  );
  console.log(`  · C 端可见剧（APPROVED+ONLINE）: total=${list.total}`);

  const r1 = await call(
    'DELETE',
    `/api/admin/content/dramas/${dramaId}`,
    undefined,
    creatorToken,
  );
  console.log(
    `  · R1 删剧（drama=${dramaId}）→ code=${r1.code}${r1.code === 20424 ? ' ✓ 恒定拒绝，符合新规则' : ' ✗ 期望 20424'}`,
  );

  if (episodeId === undefined) {
    console.log('  · R2 跳过（没有可探针的集）');
    return;
  }
  const r2 = await call(
    'DELETE',
    `/api/admin/content/episodes/${episodeId}`,
    undefined,
    creatorToken,
  );
  console.log(
    `  · R2 删已过审的集（episode=${episodeId}）→ code=${r2.code}${r2.code === 20413 ? ' ✓ 恒定拒绝，符合新规则' : ' ✗ 期望 20413'}`,
  );
}

async function main(): Promise<void> {
  console.log(`目标服务：${BASE}`);
  console.log(APPLY ? '== 执行模式（--apply）==' : '== DRY-RUN（只预览）==');
  if (VERIFY_ONLY) console.log('== 仅校验模式（--verify-only）==');

  if (!APPLY && !VERIFY_ONLY) {
    const end = Math.min(FROM + COUNT, CATALOG.length);
    console.log(
      `\n② 计划：按后台流程造目录第 ${FROM + 1}–${end} 条（封面 + 1~3 集真实切片 + 提交 + 审核 + 上架）`,
    );
    CATALOG.slice(FROM, end).forEach((e, i) =>
      console.log(
        `  [PLAN] ${String(FROM + i + 1).padStart(2, '0')} ${e.title}（分类 ${e.categoryId}，${e.episodes} 集，${e.price} 金币）`,
      ),
    );
    console.log('\n(dry-run 结束；加 --apply 才写)');
    return;
  }

  assertTestDataAllowed('seed-s6-catalog');
  if (!SUPER_PASS) {
    throw new Error(
      'APPLY / --verify-only 必须提供超管口令：--super-pass=<口令> 或 SEED_SUPER_PASS',
    );
  }

  const prisma = new PrismaClient({ adapter: createPrismaAdapter() });
  const creatorPassword = randomPassword();
  const auditorPassword = randomPassword();
  let creatorId = 0;
  let auditorId = 0;

  try {
    creatorId = await ensureFixtureAdmin(
      prisma,
      CREATOR_USERNAME,
      'CREATOR',
      creatorPassword,
    );
    auditorId = await ensureFixtureAdmin(
      prisma,
      AUDITOR_USERNAME,
      'ADMIN',
      auditorPassword,
    );

    console.log('\n① 账号（creator/auditor 为本轮临时夹具）');
    const creatorToken = await login({
      username: CREATOR_USERNAME,
      password: creatorPassword,
    });
    const auditorToken = await login({
      username: AUDITOR_USERNAME,
      password: auditorPassword,
    });
    const superToken = await login({
      username: SUPER_USER,
      password: SUPER_PASS,
    });

    if (VERIFY_ONLY) {
      const existing = ok(
        await call<{ list: Array<{ id: number; title: string }> }>(
          'GET',
          '/api/user/content/dramas?page=1&pageSize=50',
        ),
        'C 端剧列表',
      );
      const first = existing.list[0];
      if (!first) {
        console.log('  （库里没有可见的剧，无法做删除探针）');
        return;
      }
      const eps = ok(
        await call<{ list: Array<{ id: number; shelfStatus: string }> }>(
          'GET',
          `/api/admin/content/dramas/${first.id}/episodes?page=1&pageSize=5`,
          undefined,
          creatorToken,
        ),
        '剧集列表',
      );
      await verify(
        first.id,
        eps.list.find((e) => e.shelfStatus === 'ONLINE')?.id,
        creatorToken,
      );
      return;
    }

    console.log('\n② 媒体夹具');
    const hls = makeHlsFixture();

    console.log(
      `\n③ 造剧（目录第 ${FROM + 1} 条起，共 ${Math.min(COUNT, CATALOG.length - FROM)} 部）`,
    );
    const created: Created[] = [];
    const failures: string[] = [];
    for (let i = FROM; i < Math.min(FROM + COUNT, CATALOG.length); i += 1) {
      const entry = CATALOG[i]!;
      try {
        const drama = await createDrama(i, entry, creatorToken, hls);
        await approve(drama, auditorToken);
        await shelfOnline(drama, superToken);
        created.push(drama);
        console.log(
          `  ✓ ${String(i + 1).padStart(2, '0')}/${CATALOG.length} ${entry.title}  drama=${drama.dramaId} 集=${drama.episodeIds.join(',')}`,
        );
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        failures.push(`${entry.title}: ${msg}`);
        console.log(
          `  ✗ ${String(i + 1).padStart(2, '0')}/${CATALOG.length} ${entry.title} —— ${msg}`,
        );
      }
    }

    console.log('\n④ 结果');
    console.log(`  成功 ${created.length} 部，失败 ${failures.length} 部`);
    failures.forEach((f) => console.log(`   · ${f}`));

    const probe = created[0];
    if (!probe) {
      console.log('\n（没有成功造出的剧，跳过删除探针）');
      return;
    }
    await verify(probe.dramaId, probe.episodeIds[0], creatorToken);
  } finally {
    await disableFixtureAdmins(prisma, [creatorId, auditorId]);
    await prisma.$disconnect();
  }
}

await main();
