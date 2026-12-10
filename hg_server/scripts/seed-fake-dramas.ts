/**
 * 灌「30 部剧 × 10 集」假数据 —— **全程走真实业务 API**，不直接写数据库。
 *
 * 覆盖的业务链路（与前端真实操作完全一致）：
 *   封面上传（scene=drama_cover 的预签名 POST）
 *   → 建剧（b03 POST /admin/content/dramas，含三档定价字段）
 *   → 逐集建行（b03 POST /dramas/:id/episodes）
 *   → 上传 init（s01）→ 浏览器同款预签名 POST 直传 OSS → complete（s01 全套校验）
 *   → 提交审核（b03）→ 审核通过（b04 approve，落 publishedAt 并上线）
 *   → 标记完结 → 公开接口抽查（免费集/VIP 窗口/付费集）
 *
 * 前置条件：
 *   1. 服务端已起（默认 http://localhost:3200），数据库已执行 migrate + `pnpm seed`（分类）；
 *      超管通过 `pnpm bootstrap:super-admin` 创建，本脚本用 `SEED_ADMIN_PASSWORD` 登录；
 *   2. 假媒体素材已生成：`tmp/fake-media/`（见该目录 README / generate.py）；
 *   3. 当前 `.env` 指向的存储驱动是 `aliyun-oss`（或任何返回预签名 POST 的 S3 协议驱动）。
 *
 * ⚠️ 会写测试数据：必须显式 `ALLOW_TEST_DATA=1`，且 `NODE_ENV` 不能是 production。
 *
 * 用法：
 *   cd hg_server
 *   npx tsx scripts/seed-fake-dramas.ts                 # 全量 30 部
 *   SEED_LIMIT=1 npx tsx scripts/seed-fake-dramas.ts    # 只跑第 1 部（冒烟）
 *   SEED_ONLY=d01 npx tsx scripts/seed-fake-dramas.ts   # 只跑指定 dramaCode
 *
 * 幂等：按剧名判断已存在；已存在的剧会跳过封面/建剧，只补缺失的集与上传、
 * 以及未完成的提交/审核。已全部上线的剧直接跳过。
 *
 * ⚠️ 全局限流是 300 请求/分钟（`app.module.ts` 的 ThrottlerModule），
 * 本脚本对**服务端 API** 调用做了 ~230ms 的最小间隔（≈260/min），并对 429
 * 自动退避重试；直传 OSS 的请求不受该限流影响。
 */

import 'dotenv/config';

import { readFile, stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertTestDataAllowed } from './_test-data-guard.js';

// ────────────────────────── 配置 ──────────────────────────

const API_BASE = (
  process.env['SEED_API_BASE'] ?? 'http://localhost:3200/api'
).replace(/\/+$/, '');
const ADMIN_USERNAME = process.env['SEED_ADMIN_USERNAME'] ?? 'superadmin';
const ADMIN_PASSWORD = process.env['SEED_ADMIN_PASSWORD'] ?? '';
const SCRIPT_DIR = fileURLToPath(new URL('.', import.meta.url));
const WORKSPACE = resolve(SCRIPT_DIR, '../..');
const MEDIA_DIR = resolve(
  process.env['SEED_MEDIA_DIR'] ?? join(WORKSPACE, 'tmp/fake-media'),
);

/** 需求冻结的三档定价：1-2 免费 / 3-4 VIP 免费 / 5-10 每人 88 金币 */
const PRICE_COIN = 88;
const FREE_EPISODES = 2;
const VIP_FREE_EPISODES = 4;
const EPISODES_PER_DRAMA = 10;

/** 服务端 API 的最小间隔（毫秒）—— 约 260 req/min，留出余量给重试 */
const API_MIN_INTERVAL_MS = 230;
/** 单集内文件上传并发（不占服务端限流） */
const FILE_UPLOAD_CONCURRENCY = 4;

const CATEGORY_CYCLE = [
  '都市',
  '逆袭',
  '甜宠',
  '战神',
  '古装',
  '悬疑',
  '重生',
  '萌宝',
  '神豪',
  '年代',
] as const;

const SEED_LIMIT = Number.parseInt(process.env['SEED_LIMIT'] ?? '', 10);
const SEED_ONLY = (process.env['SEED_ONLY'] ?? '').trim();
/** 并发灌几部剧（本机→远端库经隧道时 RTT 不低，2-3 能显著缩短总时长） */
const SEED_CONCURRENCY = Math.max(
  1,
  Number.parseInt(process.env['SEED_CONCURRENCY'] ?? '1', 10) || 1,
);

// ────────────────────────── 类型 ──────────────────────────

interface Envelope<T> {
  code: number;
  message: string;
  data: T;
}

interface AdminLoginVo {
  token: string;
  admin: { id: number; username: string; nickname: string; role: string };
}

interface PresignedPostVo {
  url: string;
  fields: Record<string, string>;
}

interface SceneVo {
  driver: string;
  prefix: string;
  post: PresignedPostVo | null;
}

interface InitEpisodeUploadVo {
  episodeId: number;
  driver: string;
  prefix: string;
  uploadToken: string;
  post: PresignedPostVo | null;
}

interface PageVo<T> {
  list: T[];
  total: number;
  page: number;
  pageSize: number;
}

interface AdminDramaVo {
  id: number;
  title: string;
  auditStatus: string;
  shelfStatus: string;
  publishedAt: string | null;
  freeEpisodeCount: number;
  vipFreeEpisodeCount: number;
  episodePriceCoin: number;
  vipDiscount: number;
  totalEpisodes: number;
}

interface AdminEpisodeVo {
  id: number;
  epNo: number;
  mediaStatus: string;
  auditStatus: string;
  videoUrl: string | null;
}

interface AuditDramaDetailVo {
  dramaId: number;
  episodes: Array<{ episodeId: number; auditStatus: string }>;
}

interface ReviewVo {
  processed: number;
  skipped: number;
}

interface PublicDramaDetailVo {
  id: number;
  title: string;
  freeEpisodeCount: number;
  vipFreeEpisodeCount: number;
  episodePriceCoin: number;
  vipDiscount: number;
  vipPriceCoin: number;
  episodes: Array<{
    id: number;
    epNo: number;
    isFree: boolean;
    canPlay: boolean;
  }>;
}

interface PlayCredentialVo {
  episodeId: number;
  canPlay: boolean;
  playUrl: string | null;
  paywall: { priceCoin: number } | null;
}

// 假媒体素材的 manifest（由 tmp/fake-media/generate.py 产出）
interface ManifestEpisode {
  episodeIndex: number;
  episodeCode: string;
  dir: string;
  playlist: string;
  segments: string[];
  keyBase64: string;
  ivHex: string;
  durationMs: number;
  segmentCount: number;
  videoSize: number;
}

interface ManifestDrama {
  dramaIndex: number;
  dramaCode: string;
  title: string;
  cover: string;
  episodes: ManifestEpisode[];
}

interface Manifest {
  dramaCount: number;
  episodeCount: number;
  dramas: ManifestDrama[];
}

interface SeededDrama {
  dramaId: number;
  dramaCode: string;
  title: string;
  created: boolean;
  episodes: number;
}

// ────────────────────────── 基础设施 ──────────────────────────

const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

let adminToken = '';
let lastApiAt = 0;

/** 调服务端 API：处理信封、限速、429 退避。业务失败也抛（code !== 0） */
async function api<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  for (let attempt = 1; attempt <= 8; attempt++) {
    const wait = lastApiAt + API_MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastApiAt = Date.now();

    const headers: Record<string, string> = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    // ⚠️ 只有 admin 路由带 Bearer；C 端 `/user/*` 的 `@OptionalAuth` 接口
    //    收到「admin token」会直接 20003（两端密钥物理隔离），匿名反而正常。
    if (adminToken && path.startsWith('/admin/')) {
      headers['authorization'] = `Bearer ${adminToken}`;
    }

    let res: Response;
    try {
      res = await fetch(`${API_BASE}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (e) {
      // 网络层抖动重试
      if (attempt === 8) throw e;
      await sleep(500 * attempt);
      continue;
    }

    const text = await res.text();
    if (res.status === 429) {
      await sleep(1500 * attempt);
      continue;
    }

    let json: Envelope<T>;
    try {
      json = JSON.parse(text) as Envelope<T>;
    } catch {
      throw new Error(
        `${method} ${path} 返回非 JSON（HTTP ${res.status}）：${text.slice(0, 200)}`,
      );
    }
    if (!res.ok) {
      throw new Error(
        `${method} ${path} HTTP ${res.status}：${json.message ?? text.slice(0, 200)}`,
      );
    }
    if (json.code !== 0) {
      throw new Error(
        `${method} ${path} 业务失败 code=${json.code}：${json.message}`,
      );
    }
    return json.data;
  }
  throw new Error(`${method} ${path} 重试耗尽（持续 429）`);
}

/** 上传单个文件到预签名 POST 目标。⚠️ 每次重试必须重建 FormData（body 只能消费一次） */
async function uploadToOss(
  post: PresignedPostVo,
  filePath: string,
  objectName: string,
  contentType = 'application/octet-stream',
): Promise<void> {
  const buf = await readFile(filePath);
  for (let attempt = 1; attempt <= 4; attempt++) {
    const form = new FormData();
    for (const [k, v] of Object.entries(post.fields)) {
      form.append(k, k === 'key' ? v.replace('${filename}', objectName) : v);
    }
    form.append('file', new Blob([buf], { type: contentType }), objectName);

    let res: Response;
    try {
      res = await fetch(post.url, { method: 'POST', body: form });
    } catch (e) {
      if (attempt === 4) throw e;
      await sleep(400 * attempt);
      continue;
    }
    if (res.ok) return;
    const detail = (await res.text().catch(() => '')).slice(0, 200);
    if (res.status >= 500 || res.status === 429) {
      await sleep(500 * attempt);
      continue;
    }
    throw new Error(
      `OSS 直传失败（HTTP ${res.status}）：${objectName} ${detail}`,
    );
  }
  throw new Error(`OSS 直传重试耗尽：${objectName}`);
}

async function runPool<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  const runners = Array.from(
    { length: Math.min(concurrency, items.length) },
    async () => {
      for (;;) {
        const idx = cursor++;
        if (idx >= items.length) return;
        await worker(items[idx] as T);
      }
    },
  );
  await Promise.all(runners);
}

function descriptionOf(title: string, category: string): string {
  return (
    `${title}：${category}题材高能短剧，全集共 ${EPISODES_PER_DRAMA} 集。` +
    `第 1-2 集免费试看，第 3-4 集会员免费，第 5 集起每集 ${PRICE_COIN} 金币解锁。` +
    `剧情反转不断，一口气看完——本数据为本地联调生成的假数据。`
  );
}

// ────────────────────────── 业务步骤 ──────────────────────────

async function listAllDramas(): Promise<AdminDramaVo[]> {
  const all: AdminDramaVo[] = [];
  for (let page = 1; page <= 20; page++) {
    const res = await api<PageVo<AdminDramaVo>>(
      'GET',
      `/admin/content/dramas?page=${page}&pageSize=100`,
    );
    all.push(...res.list);
    if (res.list.length < res.pageSize || all.length >= res.total) break;
  }
  return all;
}

async function listEpisodes(dramaId: number): Promise<AdminEpisodeVo[]> {
  const res = await api<PageVo<AdminEpisodeVo>>(
    'GET',
    `/admin/content/dramas/${dramaId}/episodes?page=1&pageSize=100`,
  );
  return res.list;
}

async function uploadCover(drama: ManifestDrama): Promise<string> {
  const filePath = join(MEDIA_DIR, drama.cover);
  const size = (await stat(filePath)).size;
  const scene = await api<SceneVo>('POST', '/admin/upload/sts', {
    scene: 'drama_cover',
    contentType: 'image/jpeg',
    size,
  });
  if (!scene.post) {
    throw new Error(
      `封面直传只支持预签名 POST（当前 driver=${scene.driver}；本脚本面向 aliyun-oss / aws-s3）`,
    );
  }
  const name = basename(filePath);
  await uploadToOss(scene.post, filePath, name, 'image/jpeg');
  return `${scene.prefix}${name}`;
}

/** 单集：init → 并发直传 m3u8+ts → complete（带 AES key/IV） */
async function uploadEpisode(
  episodeId: number,
  ep: ManifestEpisode,
): Promise<void> {
  const init = await api<InitEpisodeUploadVo>(
    'POST',
    '/admin/upload/episode/init',
    { episodeId },
  );
  if (!init.post) {
    throw new Error(`episode/init 未返回预签名 POST（driver=${init.driver}）`);
  }

  const files = [
    join(MEDIA_DIR, ep.playlist),
    ...ep.segments.map((s) => join(MEDIA_DIR, s)),
  ];
  await runPool(files, FILE_UPLOAD_CONCURRENCY, async (filePath) => {
    const name = basename(filePath);
    const contentType = name.endsWith('.m3u8')
      ? 'application/vnd.apple.mpegurl'
      : 'video/mp2t';
    await uploadToOss(
      init.post as PresignedPostVo,
      filePath,
      name,
      contentType,
    );
  });

  await api('POST', '/admin/upload/episode/complete', {
    uploadToken: init.uploadToken,
    key: {
      videoId: ep.episodeCode,
      keyBase64: ep.keyBase64,
      ivHex: ep.ivHex,
    },
  });
}

/** 公开详情：断言三档定价与逐集可见性（匿名视角） */
async function verifyDrama(dramaId: number, dramaCode: string): Promise<void> {
  const detail = await api<PublicDramaDetailVo>(
    'GET',
    `/user/content/dramas/${dramaId}`,
  );

  const problems: string[] = [];
  const expect = (ok: boolean, msg: string): void => {
    if (!ok) problems.push(msg);
  };
  expect(
    detail.freeEpisodeCount === FREE_EPISODES,
    `freeEpisodeCount=${detail.freeEpisodeCount}`,
  );
  expect(
    detail.vipFreeEpisodeCount === VIP_FREE_EPISODES,
    `vipFreeEpisodeCount=${detail.vipFreeEpisodeCount}`,
  );
  expect(
    detail.episodePriceCoin === PRICE_COIN,
    `episodePriceCoin=${detail.episodePriceCoin}`,
  );
  expect(detail.vipDiscount === 10, `vipDiscount=${detail.vipDiscount}`);
  expect(
    detail.vipPriceCoin === PRICE_COIN,
    `vipPriceCoin=${detail.vipPriceCoin}`,
  );
  expect(
    detail.episodes.length === EPISODES_PER_DRAMA,
    `集数=${detail.episodes.length}`,
  );

  for (const ep of detail.episodes) {
    // 匿名视角：只有前 freeEpisodeCount 集能播；3-4 是「VIP 免费」，匿名仍被挡
    const shouldPlay = ep.epNo <= FREE_EPISODES;
    expect(
      ep.isFree === ep.epNo <= FREE_EPISODES,
      `ep${ep.epNo}.isFree=${ep.isFree}`,
    );
    expect(
      ep.canPlay === shouldPlay,
      `ep${ep.epNo}.canPlay=${ep.canPlay}（期望 ${shouldPlay}）`,
    );
  }

  // 播放凭证接口抽查：第 1 集（免费）能拿 playUrl；第 3 集（VIP 窗口）匿名付费墙
  const freeEp = detail.episodes.find((e) => e.epNo === 1);
  if (freeEp) {
    const play = await api<PlayCredentialVo>(
      'GET',
      `/user/play/episodes/${freeEp.id}`,
    );
    expect(play.canPlay === true, `ep1 播放凭证 canPlay=${play.canPlay}`);
    expect(typeof play.playUrl === 'string', 'ep1 播放凭证没有 playUrl');
  }
  const vipEp = detail.episodes.find((e) => e.epNo === 3);
  if (vipEp) {
    const play = await api<PlayCredentialVo>(
      'GET',
      `/user/play/episodes/${vipEp.id}`,
    );
    expect(
      play.canPlay === false,
      `ep3 匿名 canPlay 应为 false（VIP 窗口只对 VIP 生效），实际 ${play.canPlay}`,
    );
    expect(
      play.paywall?.priceCoin === PRICE_COIN,
      `ep3 paywall.priceCoin=${play.paywall?.priceCoin}`,
    );
  }

  if (problems.length > 0) {
    throw new Error(`[${dramaCode}] 公开接口抽查失败：${problems.join('；')}`);
  }
}

async function seedOneDrama(
  drama: ManifestDrama,
  categoryId: number,
  existingByTitle: Map<string, AdminDramaVo>,
): Promise<SeededDrama> {
  let adminDrama = existingByTitle.get(drama.title) ?? null;
  let created = false;

  if (!adminDrama) {
    const cover = await uploadCover(drama);
    adminDrama = await api<AdminDramaVo>('POST', '/admin/content/dramas', {
      title: drama.title,
      cover,
      description: descriptionOf(
        drama.title,
        CATEGORY_CYCLE[(drama.dramaIndex - 1) % CATEGORY_CYCLE.length],
      ),
      categoryId,
      episodePriceCoin: PRICE_COIN,
      vipDiscount: 10,
      freeEpisodeCount: FREE_EPISODES,
      vipFreeEpisodeCount: VIP_FREE_EPISODES,
    });
    created = true;
  }

  const dramaId = adminDrama.id;
  let episodes = await listEpisodes(dramaId);

  for (const ep of drama.episodes) {
    const epNo = ep.episodeIndex;
    let row = episodes.find((e) => e.epNo === epNo) ?? null;
    if (!row) {
      row = await api<AdminEpisodeVo>(
        'POST',
        `/admin/content/dramas/${dramaId}/episodes`,
        { title: `第 ${epNo} 集` },
      );
      episodes.push(row);
    }
    if (row.mediaStatus !== 'READY') {
      await uploadEpisode(row.id, ep);
    }
  }

  // 状态机：草稿/驳回 → 提交 → 待审；待审 → 审核通过；已是上线态则跳过
  let current = await api<AdminDramaVo>(
    'GET',
    `/admin/content/dramas/${dramaId}`,
  );
  if (current.auditStatus === 'DRAFT' || current.auditStatus === 'REJECTED') {
    await api('POST', `/admin/content/dramas/${dramaId}/submit`);
    current = await api<AdminDramaVo>(
      'GET',
      `/admin/content/dramas/${dramaId}`,
    );
  }
  if (current.auditStatus === 'PENDING') {
    const detail = await api<AuditDramaDetailVo>(
      'GET',
      `/admin/audit/dramas/${dramaId}`,
    );
    const pendingIds = detail.episodes
      .filter((e) => e.auditStatus === 'PENDING')
      .map((e) => e.episodeId);
    if (pendingIds.length > 0) {
      await api<ReviewVo>('POST', '/admin/audit/review', {
        episodeIds: pendingIds,
        action: 'approve',
      });
    }
    current = await api<AdminDramaVo>(
      'GET',
      `/admin/content/dramas/${dramaId}`,
    );
  }
  if (current.auditStatus !== 'APPROVED' || current.publishedAt === null) {
    throw new Error(
      `审核后状态异常：auditStatus=${current.auditStatus} publishedAt=${current.publishedAt}`,
    );
  }
  if (current.shelfStatus !== 'ONLINE') {
    throw new Error(`审核后 shelfStatus=${current.shelfStatus}（期望 ONLINE）`);
  }

  // 10 集已齐，标记完结（不影响鉴权判定，任何状态可改）。
  // ⚠️ best-effort：这条只是展示态，失败不应让整部剧的数据判失败
  //    （隧道/网络抖动时这里最容易先炸，重跑会补上）。
  try {
    await api('PUT', `/admin/content/dramas/${dramaId}/finish`, {
      finishStatus: 'FINISHED',
    });
  } catch (e) {
    console.warn(
      `  ⚠️ ${drama.dramaCode} 标记完结失败（不影响数据）：${e instanceof Error ? e.message : String(e)}`,
    );
  }

  await verifyDrama(dramaId, drama.dramaCode);

  return {
    dramaId,
    dramaCode: drama.dramaCode,
    title: drama.title,
    created,
    episodes: episodes.length,
  };
}

// ────────────────────────── main ──────────────────────────

async function main(): Promise<void> {
  assertTestDataAllowed('seed-fake-dramas');
  if (!ADMIN_PASSWORD) {
    throw new Error(
      '必须提供超管口令：SEED_ADMIN_PASSWORD（seed 不再创建默认超管，见 scripts/bootstrap-super-admin.ts）',
    );
  }

  const raw = await readFile(join(MEDIA_DIR, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(raw) as Manifest;
  const dramas = manifest.dramas
    .filter((d) => (SEED_ONLY ? d.dramaCode === SEED_ONLY : true))
    .slice(0, Number.isNaN(SEED_LIMIT) ? undefined : SEED_LIMIT);
  if (dramas.length === 0)
    throw new Error('没有可灌的剧（检查 SEED_ONLY / SEED_LIMIT）');

  console.log(
    `素材：${MEDIA_DIR}，本次灌 ${dramas.length}/${manifest.dramaCount} 部，` +
      `每部 ${EPISODES_PER_DRAMA} 集；` +
      `定价：免费 ${FREE_EPISODES} 集 / VIP 免费 ${VIP_FREE_EPISODES} 集 / 每集 ${PRICE_COIN} 金币`,
  );

  const login = await api<AdminLoginVo>('POST', '/admin/auth/login', {
    username: ADMIN_USERNAME,
    password: ADMIN_PASSWORD,
  });
  adminToken = login.token;
  console.log(`登录成功：${login.admin.username}（${login.admin.role}）`);

  const categories = await api<Array<{ id: number; name: string }>>(
    'GET',
    '/user/content/categories',
  );
  const cats = new Map(categories.map((c) => [c.name, c.id]));
  for (const name of CATEGORY_CYCLE) {
    if (!cats.has(name)) {
      throw new Error(`分类「${name}」不存在 —— 先执行 pnpm seed`);
    }
  }

  const existing = await listAllDramas();
  const existingByTitle = new Map(existing.map((d) => [d.title, d]));
  console.log(`库里已有 ${existing.length} 部剧（同名剧会复用）`);

  const seeded: SeededDrama[] = [];
  const failures: Array<{ dramaCode: string; title: string; error: string }> =
    [];
  const startedAt = Date.now();

  let doneCount = 0;
  await runPool(dramas, SEED_CONCURRENCY, async (drama) => {
    const label = `[${drama.dramaCode}] ${drama.title}`;
    try {
      const categoryId = cats.get(
        CATEGORY_CYCLE[(drama.dramaIndex - 1) % CATEGORY_CYCLE.length],
      ) as number;
      const result = await seedOneDrama(drama, categoryId, existingByTitle);
      seeded.push(result);
      doneCount += 1;
      console.log(
        `${label} ✅ ${result.created ? '新建' : '复用'} id=${result.dramaId} ` +
          `集数=${result.episodes}（完成 ${doneCount}/${dramas.length}，累计 ${((Date.now() - startedAt) / 1000).toFixed(0)}s）`,
      );
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      failures.push({ dramaCode: drama.dramaCode, title: drama.title, error });
      console.error(`${label} ❌ ${error}`);
    }
  });

  const report = {
    generatedAt: new Date().toISOString(),
    apiBase: API_BASE,
    price: {
      episodePriceCoin: PRICE_COIN,
      vipDiscount: 10,
      freeEpisodeCount: FREE_EPISODES,
      vipFreeEpisodeCount: VIP_FREE_EPISODES,
    },
    seeded,
    failures,
    elapsedSeconds: Math.round((Date.now() - startedAt) / 1000),
  };
  const reportPath = join(MEDIA_DIR, 'seed-result.json');
  const { writeFile } = await import('node:fs/promises');
  await writeFile(reportPath, JSON.stringify(report, null, 2), 'utf8');

  console.log(
    `\n完成：成功 ${seeded.length} 部（${seeded.reduce((n, s) => n + s.episodes, 0)} 集），` +
      `失败 ${failures.length} 部，总耗时 ${report.elapsedSeconds}s`,
  );
  console.log(`报告：${reportPath}`);
  if (failures.length > 0) {
    console.error('失败明细：');
    for (const f of failures)
      console.error(`  - ${f.dramaCode} ${f.title}: ${f.error}`);
    process.exitCode = 1;
  }
}

await main();
