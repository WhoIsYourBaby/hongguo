/**
 * S0-6 一次性脚本：为 c05-play（S1-3）的四步验收准备**最小付费测试数据**。
 *
 * ⚠️ **本脚本会写 `DATABASE_URL` 指向的库**（默认本地/测试；生产禁止）。
 *   - **默认 dry-run**：只 SELECT + 打印将要写入的内容，**不做任何写入**；
 *   - 必须显式 `--apply` 才会写，且必须设置 `ALLOW_TEST_DATA=1`；
 *   - **绝不打印任何密码 hash 或明文口令**（`hls_key` 是 16 字节 AES 密钥，同样不回显）；
 *   - **绝不动** 剧 4485 的 `freeEpisodeCount`（必须保持 1）与 `episodePriceCoin`（38）。
 *
 * 为什么需要它（S0-6 卡片，`hg_app/docs/09-agent-team-plan.md` 第四节）：
 *   全库只有剧 4485 有真实切片，而它的第 1 集（episode 7279）是免费集 ——
 *   没有付费集，c05 的「付费墙 / VIP 过期 / 免费 token 越权」三步**无数据可验**，
 *   而 `src/` 里 c05 尚未实现，不能靠造数据以外的路子。
 *
 * 数据设计（①–④）：
 *   ① 剧 4485 追加付费集 `epNo=2`，`videoUrl` / `hlsKey` **复制自 7279**
 *      （同目录 → 切片真实可播；内容与第 1 集相同，**仅测试数据**，已获授权）。
 *      `drama_episode` 的默认值**全部落在「不可播」**（mediaStatus=PENDING、
 *      videoUrl=null、durationMs=0、auditStatus=PENDING、shelfStatus=OFFLINE），
 *      所以下面**逐个显式写**，漏一个就会以 20801/20802 假绿。
 *   ② 剧 4485：`totalEpisodes=2`；`freeEpisodeCount` **保持 1 不动**。
 *      ⚠️ 判据是 `epNo <= freeEpisodeCount`（`admin-content.service.ts` 的
 *      `syncFreeFlags`）—— 一旦 freeEpisodeCount=2，新集会在下次同步时被改成
 *      `isFree=true`，整个 S1-3 验收**假绿**。故本脚本只断言、绝不写这一列。
 *   ③ C 端用户 3 个，每个都在**同一事务**里连 `coin_account` 一起建
 *      （否则是「没有钱包的孤儿用户」，后续下单直接崩）：
 *      A=无币、B=`vipExpireAt` 已过期、C=持解锁。
 *   ④ `episode_unlock` **一行**，挂 **C**：`unlockType=COIN`、`coinCost=38`。
 *      ⚠️ **绝不能挂 A 或 B** —— 挂 A 反证第 b 步（无币却能看）、挂 B 反证第 c 步
 *      （VIP 过期却能看），两步验收会同时失效。
 *
 * 幂等：每个步骤先 SELECT 再决定动作，重复执行不会造重复数据；
 *       `episode_unlock` 走 `@@unique([userId, episodeId])` + `skipDuplicates`，
 *       冲突即报「已造过」而不是抛错。
 *
 * 用法：
 *   npx tsx scripts/seed-paid-test-data.ts                    # dry-run，只看预览
 *   PAID_TEST_USER_PASSWORD='xxx' npx tsx scripts/seed-paid-test-data.ts --apply
 *   npx tsx scripts/seed-paid-test-data.ts --apply --password='xxx'
 */
import 'dotenv/config';

import bcrypt from 'bcryptjs';

import {
  BCRYPT_ROUNDS,
  checkPassword,
} from '../src/common/constants/password-policy.js';
import { generateInviteCode } from '../src/modules/user/auth/invite-code.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { createPrismaAdapter } from '../src/prisma/prisma.adapter.js';
import { assertTestDataAllowed } from './_test-data-guard.js';

const prisma = new PrismaClient({ adapter: createPrismaAdapter() });

type Tx = Prisma.TransactionClient;

// ══════════════════════════ 目标（S0-6 卡片 · 唯一事实来源） ══════════════════════════

/** 全库唯一有真实切片的剧 */
const DRAMA_ID = 4485;

/** 剧 4485 的免费集（epNo=1），新付费集的 videoUrl / hlsKey 复制自它 */
const SOURCE_EPISODE_ID = 7279;

/** 要追加的付费集集号 */
const PAID_EP_NO = 2;

/**
 * ⚠️ **本列的 live 值，schema 默认是 2。**
 * 本脚本只断言、绝不写 —— 见文件头「数据设计 ②」。
 */
const EXPECTED_FREE_EPISODE_COUNT = 1;

/** ⚠️ 同样只断言不写。解锁快照的金币定价必须与剧一致 */
const EXPECTED_EPISODE_PRICE_COIN = 38;

/** `episode_unlock.coinCost`。默认 0 会把这次解锁记成「零成本」 */
const UNLOCK_COIN_COST = 38;
const UNLOCK_TYPE = 'COIN' as const;

/** B 的 `vipExpireAt`：改为「过去」。用「24 小时前」而非固定日期，避免被时间追上 */
const EXPIRED_VIP_AGO_MS = 24 * 60 * 60 * 1000;

interface UserSpec {
  key: 'A' | 'B' | 'C';
  username: string;
  nickname: string;
  /** 这份用户存在的理由，打印出来便于人工核对 */
  purpose: string;
  /** 期望的 `vipExpireAt`：null = 从未开通；Date = 必须早于 now */
  vipExpireAt: Date | null;
}

const USER_SPECS: UserSpec[] = [
  {
    key: 'A',
    username: 'paid_test_a',
    nickname: '付费测试A(无币)',
    purpose: '无币：余额 0，用于验证「余额不足余额不变报 21001」',
    vipExpireAt: null,
  },
  {
    key: 'B',
    username: 'paid_test_b',
    nickname: '付费测试B(VIP过期)',
    purpose:
      'vipExpireAt 已过期：对同一付费集必须 canPlay:false（S1-3 第 3 步）',
    vipExpireAt: new Date(Date.now() - EXPIRED_VIP_AGO_MS),
  },
  {
    key: 'C',
    username: 'paid_test_c',
    nickname: '付费测试C(持解锁)',
    purpose: '持解锁：唯一持有 episode_unlock 的用户（S1-3 付费后放行）',
    vipExpireAt: null,
  },
];

// ══════════════════════════ 执行计划（dry-run 与 apply 共用） ══════════════════════════

type ActionKind = 'CREATE' | 'UPDATE' | 'REPAIR' | 'SKIP' | 'WARN';

interface PlannedStep {
  step: string;
  table: string;
  kind: ActionKind;
  detail: string;
  /** 返回受影响行数；dry-run 模式下永不调用 */
  run?: (tx: Tx, ctx: ApplyCtx) => Promise<number>;
  /** 期望受影响行数（仅 apply 校验用） */
  expect?: number;
}

interface ApplyCtx {
  passwordHash: string;
}

function readArg(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

/** 打印连接串时抹掉密码 —— 本脚本的输出会被贴进报告 */
function redactDbUrl(raw: string | undefined): string {
  if (!raw) return '（DATABASE_URL 未配置）';
  return raw.replace(/\/\/([^:@/]+):([^@]*)@/, '//$1:***@');
}

function fmtDate(d: Date | null): string {
  return d ? d.toISOString() : 'NULL';
}

function sameBytes(a: Uint8Array | null, b: Uint8Array | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.byteLength !== b.byteLength) return false;
  return Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  if (apply) assertTestDataAllowed('seed-paid-test-data');
  const password =
    readArg('password') ?? process.env['PAID_TEST_USER_PASSWORD'] ?? '';

  console.log(
    `\n=== S0-6 最小付费测试数据（${apply ? '⚠️ APPLY 模式' : 'DRY-RUN 模式'}）===\n`,
  );
  console.log(`目标库：${redactDbUrl(process.env['DATABASE_URL'])}`);
  console.log(
    apply
      ? '⚠️ APPLY：本模式会写库。以下内容已在 dry-run 中被人工确认过才应执行。'
      : 'DRY-RUN：只读。必须显式 --apply 才会写入任何数据。',
  );

  const steps: PlannedStep[] = [];

  // ────────────────────────── 前置核对（全部只读） ──────────────────────────

  console.log('\n── 前置核对（SELECT） ──');

  const drama = await prisma.drama.findUnique({
    where: { id: DRAMA_ID },
    select: {
      id: true,
      title: true,
      auditStatus: true,
      shelfStatus: true,
      freeEpisodeCount: true,
      episodePriceCoin: true,
      totalEpisodes: true,
      creatorId: true,
    },
  });

  if (!drama) {
    console.error(`\n✗ 找不到剧 ${DRAMA_ID} —— 不要继续，也不要改用别的剧。`);
    process.exitCode = 1;
    return;
  }

  console.log('剧 target：');
  console.table({
    id: drama.id,
    title: drama.title,
    auditStatus: drama.auditStatus,
    shelfStatus: drama.shelfStatus,
    freeEpisodeCount: drama.freeEpisodeCount,
    episodePriceCoin: drama.episodePriceCoin,
    totalEpisodes: drama.totalEpisodes,
    creatorId: drama.creatorId,
  });

  // ⚠️ 这两条是「拒绝执行」级别的断言：值不对说明前提已变，
  //    照原样往下写会造出一个**看起来通过、实际假绿**的数据集。
  if (drama.freeEpisodeCount !== EXPECTED_FREE_EPISODE_COUNT) {
    console.error(
      `\n✗ 拒绝执行：剧 ${DRAMA_ID} 的 freeEpisodeCount=${drama.freeEpisodeCount}，` +
        `期望 ${EXPECTED_FREE_EPISODE_COUNT}。`,
    );
    console.error(
      '  该列必须保持 1（新集 epNo=2 > 1 才是付费集）。' +
        '脚本绝不改写它 —— 请人工确认后再跑。',
    );
    process.exitCode = 1;
    return;
  }
  if (drama.episodePriceCoin !== EXPECTED_EPISODE_PRICE_COIN) {
    console.error(
      `\n✗ 拒绝执行：剧 ${DRAMA_ID} 的 episodePriceCoin=${drama.episodePriceCoin}，` +
        `期望 ${EXPECTED_EPISODE_PRICE_COIN}。`,
    );
    console.error(
      '  解锁快照 coinCost 与剧定价必须一致，脚本绝不改写定价列 —— 请人工确认。',
    );
    process.exitCode = 1;
    return;
  }

  const source = await prisma.dramaEpisode.findUnique({
    where: { id: SOURCE_EPISODE_ID },
    select: {
      id: true,
      dramaId: true,
      epNo: true,
      isFree: true,
      durationMs: true,
      videoUrl: true,
      hlsKey: true,
      videoSize: true,
      segmentCount: true,
      mediaStatus: true,
      auditStatus: true,
      shelfStatus: true,
    },
  });

  if (!source) {
    console.error(
      `\n✗ 找不到源集 ${SOURCE_EPISODE_ID} —— 不要拿别的集当事实来源。`,
    );
    process.exitCode = 1;
    return;
  }

  console.log('\n源集 source（videoUrl / hlsKey 的唯一来源）：');
  console.table({
    id: source.id,
    dramaId: source.dramaId,
    epNo: source.epNo,
    isFree: source.isFree,
    durationMs: source.durationMs,
    mediaStatus: source.mediaStatus,
    auditStatus: source.auditStatus,
    shelfStatus: source.shelfStatus,
    segmentCount: source.segmentCount,
    videoSize: source.videoSize === null ? 'NULL' : String(source.videoSize),
    videoUrl: source.videoUrl ?? 'NULL',
    hlsKey:
      source.hlsKey === null
        ? 'NULL'
        : `${source.hlsKey.byteLength} 字节（不回显）`,
  });

  if (source.dramaId !== DRAMA_ID) {
    console.error(
      `\n✗ 拒绝执行：源集 ${SOURCE_EPISODE_ID} 属于剧 ${source.dramaId}，不是剧 ${DRAMA_ID}。`,
    );
    console.error('  「同目录 → 切片真实可播」的前提不成立。');
    process.exitCode = 1;
    return;
  }
  if (!source.videoUrl || source.hlsKey === null) {
    console.error(
      `\n✗ 拒绝执行：源集 ${SOURCE_EPISODE_ID} 的 videoUrl/hlsKey 为空，复制不出可播的付费集。`,
    );
    process.exitCode = 1;
    return;
  }
  if (source.durationMs <= 0) {
    console.error(
      `\n✗ 拒绝执行：源集 ${SOURCE_EPISODE_ID} 的 durationMs=${source.durationMs}。` +
        '留 0 会撞 POST /play/history 的 10001。',
    );
    process.exitCode = 1;
    return;
  }

  // ────────────────────────── ① 追加付费集 epNo=2 ──────────────────────────

  console.log('\n── ① 付费集 ──');

  /**
   * `drama_episode` 的默认值全部落在「不可播」，所以这里**逐个显式写**。
   * `shelfStatus` / `auditStatus` 是播放链路的可见性判据（APPROVED + ONLINE）。
   */
  const desiredEpisode = {
    dramaId: DRAMA_ID,
    epNo: PAID_EP_NO,
    title: `第 ${PAID_EP_NO} 集`,
    durationMs: source.durationMs,
    videoUrl: source.videoUrl,
    hlsKey: Buffer.from(source.hlsKey),
    videoSize: source.videoSize,
    segmentCount: source.segmentCount,
    mediaStatus: 'READY',
    isFree: false,
    auditStatus: 'APPROVED',
    shelfStatus: 'ONLINE',
  } as const;

  const existingEpisode = await prisma.dramaEpisode.findUnique({
    where: { dramaId_epNo: { dramaId: DRAMA_ID, epNo: PAID_EP_NO } },
    select: {
      id: true,
      isFree: true,
      durationMs: true,
      videoUrl: true,
      hlsKey: true,
      videoSize: true,
      segmentCount: true,
      mediaStatus: true,
      auditStatus: true,
      shelfStatus: true,
    },
  });

  /**
   * 付费集 id。
   *
   * dry-run 且集尚不存在时这里是 null —— autoincrement 的 id 只有 INSERT 之后才知道，
   * 所以 ④（解锁记录）的 `episodeId` 在 apply 模式下**在事务内于 ① 之后才解析**。
   */
  let paidEpisodeId: number | null = existingEpisode?.id ?? null;

  if (!existingEpisode) {
    console.log(
      `  [CREATE] drama_episode  dramaId=${DRAMA_ID} epNo=${PAID_EP_NO}` +
        ` isFree=false mediaStatus=READY auditStatus=APPROVED shelfStatus=ONLINE`,
    );
    console.log(
      `           durationMs=${desiredEpisode.durationMs}` +
        `  segmentCount=${desiredEpisode.segmentCount}` +
        `  videoSize=${desiredEpisode.videoSize === null ? 'NULL' : String(desiredEpisode.videoSize)}`,
    );
    console.log(
      `           videoUrl=${desiredEpisode.videoUrl}（复制自 ${SOURCE_EPISODE_ID}）`,
    );
    console.log('           hlsKey  =16 字节（复制自源集，不回显）');

    steps.push({
      step: '①',
      table: 'drama_episode',
      kind: 'CREATE',
      detail: `epNo=${PAID_EP_NO} 付费集`,
      expect: 1,
      run: async (tx) => {
        const created = await tx.dramaEpisode.create({
          data: desiredEpisode,
          select: { id: true },
        });
        paidEpisodeId = created.id;
        return 1;
      },
    });
  } else {
    paidEpisodeId = existingEpisode.id;

    // 幂等：已存在就**不重复插入**；但字段可能被上一次跑坏（或被人手工改过），
    // 所以做一次漂移比对 —— 有漂移只在 apply 模式下按目标值修复这几列。
    const drift: string[] = [];
    if (existingEpisode.isFree !== false)
      drift.push(`isFree=${existingEpisode.isFree}≠false`);
    if (existingEpisode.mediaStatus !== 'READY')
      drift.push(`mediaStatus=${existingEpisode.mediaStatus}≠READY`);
    if (existingEpisode.auditStatus !== 'APPROVED')
      drift.push(`auditStatus=${existingEpisode.auditStatus}≠APPROVED`);
    if (existingEpisode.shelfStatus !== 'ONLINE')
      drift.push(`shelfStatus=${existingEpisode.shelfStatus}≠ONLINE`);
    if (existingEpisode.durationMs !== source.durationMs)
      drift.push(
        `durationMs=${existingEpisode.durationMs}≠${source.durationMs}`,
      );
    if (existingEpisode.videoUrl !== source.videoUrl)
      drift.push(`videoUrl≠源集(${source.videoUrl})`);
    if (!sameBytes(existingEpisode.hlsKey, source.hlsKey))
      drift.push('hlsKey≠源集');
    if (existingEpisode.videoSize !== source.videoSize)
      drift.push('videoSize≠源集');
    if (existingEpisode.segmentCount !== source.segmentCount)
      drift.push(
        `segmentCount=${existingEpisode.segmentCount}≠${source.segmentCount}`,
      );

    if (drift.length === 0) {
      console.log(
        `  [SKIP]   drama_episode  id=${existingEpisode.id} epNo=${PAID_EP_NO} 已存在且字段全部匹配（已造过）`,
      );
      steps.push({
        step: '①',
        table: 'drama_episode',
        kind: 'SKIP',
        detail: `id=${existingEpisode.id} 已存在，字段匹配`,
      });
    } else {
      console.log(
        `  [REPAIR] drama_episode  id=${existingEpisode.id} 已存在但字段漂移：${drift.join('; ')}`,
      );
      steps.push({
        step: '①',
        table: 'drama_episode',
        kind: 'REPAIR',
        detail: `id=${existingEpisode.id} 修复：${drift.join('; ')}`,
        expect: 1,
        run: async (tx) =>
          (
            await tx.dramaEpisode.updateMany({
              where: { id: existingEpisode.id },
              data: desiredEpisode,
            })
          ).count,
      });
    }
  }

  // ────────────────────────── ② 剧 4485 的 totalEpisodes ──────────────────────────

  console.log('\n── ② 剧 totalEpisodes ──');
  console.log(
    `  freeEpisodeCount 保持 ${drama.freeEpisodeCount} 不动（⚠️ 改成 2 会让新集被 syncFreeFlags 同步成免费集）；` +
      `episodePriceCoin 保持 ${drama.episodePriceCoin} 不动。`,
  );

  if (drama.totalEpisodes === 2) {
    console.log(
      `  [SKIP]   drama          id=${DRAMA_ID} totalEpisodes 已是 2`,
    );
    steps.push({
      step: '②',
      table: 'drama',
      kind: 'SKIP',
      detail: 'totalEpisodes 已是 2',
    });
  } else {
    console.log(
      `  [UPDATE] drama          id=${DRAMA_ID} totalEpisodes: ${drama.totalEpisodes} → 2`,
    );
    steps.push({
      step: '②',
      table: 'drama',
      kind: 'UPDATE',
      detail: `totalEpisodes ${drama.totalEpisodes} → 2`,
      expect: 1,
      run: async (tx) =>
        (
          await tx.drama.updateMany({
            where: { id: DRAMA_ID },
            // 刻意只写这一列：freeEpisodeCount / episodePriceCoin 不在 data 里
            data: { totalEpisodes: 2 },
          })
        ).count,
    });
  }

  // ────────────────────────── ③ 三个 C 端用户 + coin_account ──────────────────────────

  console.log('\n── ③ C 端用户（user + coin_account 同一事务） ──');

  if (!apply && password.length === 0) {
    console.log(
      '  ℹ️ 未提供密码（--password= 或 PAID_TEST_USER_PASSWORD）—— dry-run 无需密码；' +
        'APPLY 模式必须提供（≥8 位、非纯数字），**本脚本不回显它**。',
    );
  }

  const userIds = new Map<UserSpec['key'], number>();

  for (const spec of USER_SPECS) {
    const existing = await prisma.user.findUnique({
      where: { username: spec.username },
      select: {
        id: true,
        nickname: true,
        vipExpireAt: true,
        status: true,
        coinAccount: {
          select: { balance: true, totalRecharged: true, totalConsumed: true },
        },
      },
    });

    if (!existing) {
      console.log(
        `  [CREATE] user + coin_account  username=${spec.username}` +
          ` nickname=${spec.nickname} vipExpireAt=${fmtDate(spec.vipExpireAt)} balance=0`,
      );
      console.log(`           └ ${spec.purpose}`);
      console.log(
        `           └ password_hash = bcrypt(密码, ${BCRYPT_ROUNDS})（不回显）`,
      );

      steps.push({
        step: '③',
        table: 'user + coin_account',
        kind: 'CREATE',
        detail: `${spec.key} / ${spec.username}`,
        expect: 2,
        run: async (tx, ctx) => {
          const created = await tx.user.create({
            data: {
              username: spec.username,
              passwordHash: ctx.passwordHash,
              nickname: spec.nickname,
              // 与 c01 注册接口一致：注册时生成邀请码
              inviteCode: generateInviteCode(),
              vipExpireAt: spec.vipExpireAt,
            },
            select: { id: true },
          });
          await tx.coinAccount.create({
            data: { userId: created.id, balance: 0 },
          });
          userIds.set(spec.key, created.id);
          return 2;
        },
      });
      continue;
    }

    userIds.set(spec.key, existing.id);
    console.log(
      `  [SKIP]   user            username=${spec.username} 已存在（id=${existing.id}，status=${existing.status}，不改口令）`,
    );
    steps.push({
      step: '③',
      table: 'user',
      kind: 'SKIP',
      detail: `${spec.key} / ${spec.username} 已存在 id=${existing.id}`,
    });

    // 孤儿用户修复：注册接口在同一事务里建这两张表，历史脚本可能漏建
    if (!existing.coinAccount) {
      console.log(
        `  [REPAIR] coin_account    userId=${existing.id} 缺行（孤儿用户）→ 补建 balance=0`,
      );
      steps.push({
        step: '③',
        table: 'coin_account',
        kind: 'REPAIR',
        detail: `${spec.key} 补建 coin_account`,
        expect: 1,
        run: async (tx) => {
          await tx.coinAccount.create({
            data: { userId: existing.id, balance: 0 },
          });
          return 1;
        },
      });
    } else {
      console.log(
        `           └ coin_account balance=${existing.coinAccount.balance}` +
          ` totalRecharged=${existing.coinAccount.totalRecharged}` +
          ` totalConsumed=${existing.coinAccount.totalConsumed}`,
      );
      if (spec.key === 'A' && existing.coinAccount.balance !== 0) {
        // ⚠️ 不自动清零：清余额是破坏性写入。只报告，交人工决定。
        console.log(
          `  [!WARN]  coin_account    用户 A 期望「无币」，实际 balance=${existing.coinAccount.balance} —— 本脚本不自动清零，请人工确认。`,
        );
        steps.push({
          step: '③',
          table: 'coin_account',
          kind: 'WARN',
          detail: `A 的 balance=${existing.coinAccount.balance}≠0，未自动清零`,
        });
      }
    }

    // B 必须处于「VIP 已过期」，否则 S1-3 第 3 步无数据可验
    if (spec.key === 'B') {
      const now = new Date();
      if (existing.vipExpireAt !== null && existing.vipExpireAt < now) {
        console.log(
          `  [SKIP]   user            B vipExpireAt=${fmtDate(existing.vipExpireAt)} 已过期，符合预期`,
        );
        steps.push({
          step: '③',
          table: 'user',
          kind: 'SKIP',
          detail: 'B vipExpireAt 已过期',
        });
      } else {
        console.log(
          `  [UPDATE] user            B vipExpireAt: ${fmtDate(existing.vipExpireAt)} → ${fmtDate(spec.vipExpireAt)}`,
        );
        steps.push({
          step: '③',
          table: 'user',
          kind: 'UPDATE',
          detail: `B vipExpireAt → ${fmtDate(spec.vipExpireAt)}`,
          expect: 1,
          run: async (tx) =>
            (
              await tx.user.updateMany({
                where: { id: existing.id },
                data: { vipExpireAt: spec.vipExpireAt },
              })
            ).count,
        });
      }
    }
  }

  // ────────────────────────── ④ episode_unlock 挂 C ──────────────────────────

  console.log('\n── ④ episode_unlock（只能挂 C） ──');

  // C 的 id：dry-run 且 C 尚不存在时为 undefined（id 由 ③ 的 INSERT 生成）
  const userC = userIds.get('C') ?? null;
  /** 展示用：付费集尚未建出来时如实说明 id 由 ① 生成，不编造 */
  const epLabel =
    paidEpisodeId === null ? '（新建，id 由 ① 生成）' : String(paidEpisodeId);

  // 防御性检查：解锁记录一旦挂在 A/B 上，S1-3 的第 b/c 步就被反证了。
  // 集还不存在时不可能有引用它的解锁行，跳过即可。
  if (paidEpisodeId !== null) {
    const nonCUserIds = USER_SPECS.filter((s) => s.key !== 'C')
      .map((s) => userIds.get(s.key))
      .filter((id): id is number => id !== undefined);

    if (nonCUserIds.length > 0) {
      const strayUnlocks = await prisma.episodeUnlock.findMany({
        where: { episodeId: paidEpisodeId, userId: { in: nonCUserIds } },
        select: { id: true, userId: true },
      });
      for (const stray of strayUnlocks) {
        const who =
          USER_SPECS.find((s) => userIds.get(s.key) === stray.userId)?.key ??
          '?';
        console.log(
          `  [!WARN]  episode_unlock  id=${stray.id} 挂在用户 ${who} 上 —— 会反证 S1-3 验收，请人工处理（本脚本不删）。`,
        );
        steps.push({
          step: '④',
          table: 'episode_unlock',
          kind: 'WARN',
          detail: `id=${stray.id} 挂在用户 ${who} 上（未删除）`,
        });
      }
    }
  }

  const existingUnlock =
    userC === null || paidEpisodeId === null
      ? null
      : await prisma.episodeUnlock.findUnique({
          where: {
            userId_episodeId: { userId: userC, episodeId: paidEpisodeId },
          },
          select: {
            id: true,
            dramaId: true,
            unlockType: true,
            coinCost: true,
            createdAt: true,
          },
        });

  if (existingUnlock) {
    console.log(
      `  [SKIP]   episode_unlock  已造过（id=${existingUnlock.id} userId=C dramaId=${existingUnlock.dramaId}` +
        ` unlockType=${existingUnlock.unlockType} coinCost=${existingUnlock.coinCost} createdAt=${fmtDate(existingUnlock.createdAt)}）`,
    );
    if (existingUnlock.coinCost !== UNLOCK_COIN_COST) {
      console.log(
        `  [!WARN]  episode_unlock  coinCost=${existingUnlock.coinCost}≠${UNLOCK_COIN_COST}（历史行，未改写）`,
      );
      steps.push({
        step: '④',
        table: 'episode_unlock',
        kind: 'WARN',
        detail: `coinCost=${existingUnlock.coinCost}≠${UNLOCK_COIN_COST}`,
      });
    } else {
      steps.push({
        step: '④',
        table: 'episode_unlock',
        kind: 'SKIP',
        detail: `已造过 id=${existingUnlock.id}`,
      });
    }
  } else {
    console.log(
      `  [CREATE] episode_unlock  userId=C(${userC ?? '新建，id 由 ③ 生成'}) dramaId=${DRAMA_ID}` +
        ` episodeId=${epLabel} unlockType=${UNLOCK_TYPE} coinCost=${UNLOCK_COIN_COST}`,
    );
    if (paidEpisodeId === null) {
      console.log(
        '           └ ⚠️ 付费集 id 此刻未知（autoincrement），apply 时在同一事务内于 ① 之后取值；' +
          'dry-run 无法预知该 id，这是正常的。',
      );
    }
    steps.push({
      step: '④',
      table: 'episode_unlock',
      kind: 'CREATE',
      detail: `挂 C（episodeId=${epLabel}）`,
      expect: 1,
      // `@@unique([userId, episodeId])` 冲突用 skipDuplicates 优雅处理：
      // 不发 INSERT 报错，返回 count=0 即「已造过」。
      // ⚠️ episodeId / userId 在此**运行时**才读：① 与 ③ 在同一个事务里先跑。
      run: async (tx) => {
        const epId = paidEpisodeId;
        const cId = userIds.get('C');
        if (epId === null || cId === undefined) {
          throw new Error(
            '内部错误：付费集 id 或 C 的 userId 未解析（①/③ 未按序执行）',
          );
        }
        return (
          await tx.episodeUnlock.createMany({
            data: [
              {
                userId: cId,
                dramaId: DRAMA_ID,
                episodeId: epId,
                unlockType: UNLOCK_TYPE,
                coinCost: UNLOCK_COIN_COST,
              },
            ],
            skipDuplicates: true,
          })
        ).count;
      },
    });
  }

  // ────────────────────────── 计划汇总 ──────────────────────────

  const writes = steps.filter((s) => s.run !== undefined);
  const skips = steps.filter((s) => s.kind === 'SKIP');
  const warns = steps.filter((s) => s.kind === 'WARN');

  console.log('\n── 计划汇总 ──');
  console.table(
    steps.map((s) => ({
      step: s.step,
      action: s.kind,
      table: s.table,
      detail: s.detail,
    })),
  );
  console.log(
    `将写入 ${writes.length} 个动作 / 跳过 ${skips.length} 个（已造过）/ 告警 ${warns.length} 个。`,
  );

  if (!apply) {
    console.log('\n✓ DRY-RUN 结束，未写入任何数据。');
    console.log('  确认无误后由 Lead 执行（密码不写进仓库、不回显）：');
    console.log(
      "    PAID_TEST_USER_PASSWORD='<测试口令>' npx tsx scripts/seed-paid-test-data.ts --apply\n",
    );
    return;
  }

  // ────────────────────────── APPLY ──────────────────────────

  if (!password) {
    console.error(
      '\n✗ APPLY 模式必须提供测试用户口令：--password=<口令> 或 PAID_TEST_USER_PASSWORD。',
    );
    process.exitCode = 1;
    return;
  }
  const problem = checkPassword(password);
  if (problem) {
    console.error(
      `\n✗ 口令不符合 c01 密码策略（${problem}）：至少 8 位、且不能全是数字。`,
    );
    process.exitCode = 1;
    return;
  }

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  const ctx: ApplyCtx = { passwordHash };

  console.log('\n── 开始写入（单个事务，全部成功或全部回滚） ──');

  const affected = await prisma.$transaction(async (tx) => {
    let total = 0;
    for (const step of steps) {
      if (!step.run) continue;
      const count = await step.run(tx, ctx);
      console.log(
        `  ✓ ${step.step} ${step.table}  ${step.detail} → 影响行数 ${count}`,
      );
      if (step.expect !== undefined && count !== step.expect) {
        throw new Error(
          `${step.step} ${step.table} 影响行数 = ${count}，期望 ${step.expect} —— 已回滚`,
        );
      }
      total += count;
    }
    return total;
  });

  console.log(`\n✓ 写入完成，合计影响行数 = ${affected}`);

  // ────────────────────────── 写后校验（只读） ──────────────────────────

  console.log('\n── 写后校验（SELECT） ──');

  // apply 成功后这两个值一定已解析（① 与 ③ 已跑完）
  const finalEpisodeId = paidEpisodeId;
  const finalUserC = userIds.get('C') ?? null;
  if (finalEpisodeId === null || finalUserC === null) {
    console.error('✗ 内部错误：写入后仍未解析出付费集 id 或 C 的 userId。');
    process.exitCode = 1;
    return;
  }

  const [episodeAfter, dramaAfter, usersAfter, unlockAfter, unlockCount] =
    await Promise.all([
      prisma.dramaEpisode.findUnique({
        where: { dramaId_epNo: { dramaId: DRAMA_ID, epNo: PAID_EP_NO } },
        select: {
          id: true,
          epNo: true,
          isFree: true,
          durationMs: true,
          mediaStatus: true,
          auditStatus: true,
          shelfStatus: true,
          videoUrl: true,
          hlsKey: true,
        },
      }),
      prisma.drama.findUnique({
        where: { id: DRAMA_ID },
        select: {
          totalEpisodes: true,
          freeEpisodeCount: true,
          episodePriceCoin: true,
        },
      }),
      prisma.user.findMany({
        where: { username: { in: USER_SPECS.map((s) => s.username) } },
        select: {
          id: true,
          username: true,
          vipExpireAt: true,
          coinAccount: { select: { balance: true } },
        },
        orderBy: { username: 'asc' },
      }),
      prisma.episodeUnlock.findFirst({
        where: { userId: finalUserC, episodeId: finalEpisodeId },
        select: { id: true, dramaId: true, unlockType: true, coinCost: true },
      }),
      prisma.episodeUnlock.count({ where: { episodeId: finalEpisodeId } }),
    ]);

  console.log('付费集：');
  console.table({
    id: episodeAfter?.id ?? 'MISSING',
    epNo: episodeAfter?.epNo ?? '-',
    isFree: episodeAfter?.isFree ?? '-',
    mediaStatus: episodeAfter?.mediaStatus ?? '-',
    auditStatus: episodeAfter?.auditStatus ?? '-',
    shelfStatus: episodeAfter?.shelfStatus ?? '-',
    durationMs: episodeAfter?.durationMs ?? '-',
    videoUrl: episodeAfter?.videoUrl ?? '-',
    hlsKey: episodeAfter?.hlsKey
      ? `${episodeAfter.hlsKey.byteLength} 字节`
      : 'NULL',
  });

  console.log('剧 4485：');
  console.table({
    totalEpisodes: dramaAfter?.totalEpisodes ?? '-',
    freeEpisodeCount: dramaAfter?.freeEpisodeCount ?? '-',
    episodePriceCoin: dramaAfter?.episodePriceCoin ?? '-',
  });

  console.log('C 端用户（A=无币 / B=VIP 过期 / C=持解锁）：');
  console.table(
    usersAfter.map((u) => ({
      id: u.id,
      username: u.username,
      vipExpireAt: fmtDate(u.vipExpireAt),
      vipExpired:
        u.vipExpireAt !== null && u.vipExpireAt < new Date() ? 'YES' : 'NO',
      coinBalance: u.coinAccount?.balance ?? 'MISSING(孤儿用户!)',
    })),
  );

  console.log('解锁记录（必须只有 C 一行，且挂在 C 上）：');
  console.table({
    id: unlockAfter?.id ?? 'MISSING',
    userId: finalUserC,
    dramaId: unlockAfter?.dramaId ?? '-',
    unlockType: unlockAfter?.unlockType ?? '-',
    coinCost: unlockAfter?.coinCost ?? '-',
    episodeUnlockRows: unlockCount,
  });

  const problems: string[] = [];
  if (!episodeAfter || episodeAfter.isFree !== false)
    problems.push('付费集缺失或 isFree≠false');
  if (episodeAfter?.mediaStatus !== 'READY') problems.push('mediaStatus≠READY');
  if (episodeAfter?.auditStatus !== 'APPROVED')
    problems.push('auditStatus≠APPROVED');
  if (episodeAfter?.shelfStatus !== 'ONLINE')
    problems.push('shelfStatus≠ONLINE');
  if ((episodeAfter?.durationMs ?? 0) <= 0) problems.push('durationMs≤0');
  if (!episodeAfter?.videoUrl) problems.push('videoUrl 为空');
  if (!episodeAfter?.hlsKey) problems.push('hlsKey 为空');
  if (dramaAfter?.totalEpisodes !== 2) problems.push('totalEpisodes≠2');
  if (dramaAfter?.freeEpisodeCount !== EXPECTED_FREE_EPISODE_COUNT)
    problems.push(
      `freeEpisodeCount≠${EXPECTED_FREE_EPISODE_COUNT}（免费集判据被破坏）`,
    );
  if (dramaAfter?.episodePriceCoin !== EXPECTED_EPISODE_PRICE_COIN)
    problems.push('episodePriceCoin 被改动');
  if (usersAfter.length !== 3) problems.push(`用户数 ${usersAfter.length}≠3`);
  if (usersAfter.some((u) => !u.coinAccount))
    problems.push('存在没有 coin_account 的孤儿用户');
  if (!unlockAfter) problems.push('C 的解锁记录缺失');
  if (unlockAfter && unlockAfter.coinCost !== UNLOCK_COIN_COST)
    problems.push('coinCost≠38');
  if (unlockCount !== 1) problems.push(`该集解锁记录 ${unlockCount} 行 ≠ 1`);

  if (problems.length > 0) {
    console.error(`\n✗ 写后校验未通过：${problems.join('；')}`);
    process.exitCode = 1;
    return;
  }

  console.log('\n✓ 写后校验全部通过。');
  console.log('  数据只用于**播放闸门**类断言，不能证明上下架/审核流程。');
  console.log('  下一步（S1-3 四步验收）依赖 c05 落地后才可跑。\n');
}

main()
  .catch((e: unknown) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    void prisma.$disconnect();
  });
