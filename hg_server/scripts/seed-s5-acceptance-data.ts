/**
 * S5 验收数据一次性脚本：为后台「交易管理」与「评论与举报」两页准备**真实数据**。
 *
 * ⚠️ **会写 `DATABASE_URL` 指向的库**（默认本地/测试；生产禁止）。
 *   纪律同 `scripts/seed-paid-test-data.ts`：
 *   - **默认 dry-run**：只查接口、打印将要写入的内容，**不做任何写入**；
 *   - 必须显式 `--apply` 才写；
 *   - **全部走真实 HTTP 接口**（c01 注册 / c07 下单与 mock 支付 / c06 评论与举报），
 *     不直连灌库 —— 这样造出来的数据才带完整的业务副作用（计数、快照、唯一索引）。
 *
 * ## 为什么不用 Nest 进程内起应用
 * `tsx`（esbuild）**不产 `emitDecoratorMetadata`**，Nest 容器解析不出守卫的
 * 构造参数（`ThrottlerGuard` 的 `Reflector` 直接抛错）。e2e 能进程内起是因为
 * vitest 的 transform 支持装饰器元数据。所以本脚本改为**对着已启动的
 * `:3200` 发真实 HTTP** —— 顺带把真实链路（全局前缀、守卫、信封）也验了。
 *
 * 前置：`npm run start`（或 `start:dev`）已在 `:3200` 运行。
 *
 * ## 造什么（`09-agent-team-plan.md` 的 S5-1 / S5-2 验收）
 *   - S5-1 要求 `GET /api/admin/trade/vip-orders?status=PAID` 得 **非空 list**，
 *     而库里 `vip_order` / `coin_order` 原本都是 0 → 必须先经 c07 的 `mock-pay` 造单；
 *   - S5-2 要求「一条评论被 5 人举报，处理其中一条后其余同态」，库里 `comment` /
 *     `report` 原本也都是 0 → 需要 1 条评论 + 5 条同目标举报 + 1 条剧举报。
 *
 * 账号（新增 6 个 C 端账号，`s5_*` 前缀便于事后清理）：
 *   - `s5_author`        ：发评论 + 买 VIP / 金币各 1 单并支付（下单人）
 *   - `s5_reporter_1..5` ：对同一条评论各举报一次
 *   - 剧举报用 `s5_reporter_1`（`targetType` 不同，不撞唯一索引）
 *
 * ## 幂等
 *   - 账号：注册；已存在（`20004`）则改走登录；
 *   - 订单：每次执行**新增**一单（订单是流水，重复造单本就是正常业务行为）；
 *   - 评论：内容固定，重跑会**再发一条**（评论允许重复内容）；
 *   - 举报：撞 `20903`（同一用户已举报过该目标）视为已完成，跳过。
 *
 * 用法：
 *   npx tsx scripts/seed-s5-acceptance-data.ts              # dry-run 预览
 *   S5_ACCEPTANCE_PASSWORD='<强口令>' npx tsx scripts/seed-s5-acceptance-data.ts --apply
 *
 * ⚠️ 会写测试数据：APPLY 时必须显式 `ALLOW_TEST_DATA=1`，且 `NODE_ENV` 不能是 production。
 *    已存在的 `s5_*` 账号不会自动改密 —— 换口令前请先删除或重置它们。
 */
import 'dotenv/config';

import {
  checkPassword,
  passwordProblemMessage,
} from '../src/common/constants/password-policy.js';
import { assertTestDataAllowed } from './_test-data-guard.js';

const APPLY = process.argv.includes('--apply');
const BASE = process.env.S5_BASE_URL ?? 'http://127.0.0.1:3200';

/** 全库唯一有真实切片的剧（与 S0-6 一致） */
const DRAMA_ID = 4485;
/** 该剧第 1 集：APPROVED + ONLINE，评论挂它 */
const EPISODE_ID = 7279;

/**
 * 账号口令：必须由调用方注入，仓库里不留默认值。
 *
 * 已存在的 `s5_*` 账号不会被改密 —— 换口令前请先删除或重置这些账号。
 */
const PASSWORD =
  process.argv
    .find((a) => a.startsWith('--password='))
    ?.slice('--password='.length) ??
  process.env['S5_ACCEPTANCE_PASSWORD'] ??
  '';
const AUTHOR = 's5_author';
const REPORTERS = [
  's5_reporter_1',
  's5_reporter_2',
  's5_reporter_3',
  's5_reporter_4',
  's5_reporter_5',
];
const COMMENT_TEXT =
  'S5 验收数据：这条评论用于验证举报处置（5 人举报，一并结案）。';

let planned = 0;
let doneSteps = 0;

function preview(step: string, detail: string) {
  planned++;
  console.log(`  [PLAN] ${step} — ${detail}`);
}
function applied(step: string, detail: string) {
  doneSteps++;
  console.log(`  [DONE] ${step} — ${detail}`);
}

interface Envelope<T> {
  code: number;
  message: string;
  data: T;
  success?: boolean;
}

async function call<T>(
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body?: object,
  token?: string,
): Promise<Envelope<T>> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = (await res.json()) as Envelope<T>;
  // 业务失败也是 HTTP 200；只有框架级失败（400/429/5xx）走不到这里
  return json;
}

function ok<T>(env: Envelope<T>, what: string): T {
  if (env.code !== 0)
    throw new Error(`${what} 失败：code=${env.code} message=${env.message}`);
  return env.data;
}

async function main() {
  console.log(`目标服务：${BASE}`);
  console.log(
    APPLY ? '== 执行模式（--apply）==' : '== DRY-RUN（只预览，不写）==',
  );

  if (APPLY) {
    assertTestDataAllowed('seed-s5-acceptance-data');
    if (!PASSWORD) {
      throw new Error(
        'APPLY 模式必须提供账号口令：--password=<口令> 或 S5_ACCEPTANCE_PASSWORD',
      );
    }
    const problem = checkPassword(PASSWORD);
    if (problem) {
      throw new Error(
        `S5_ACCEPTANCE_PASSWORD 强度不足：${passwordProblemMessage(problem)}`,
      );
    }
  }

  // ① 账号
  console.log('\n① 账号（c01）');
  const tokens: Record<string, string> = {};
  for (const username of [AUTHOR, ...REPORTERS]) {
    // ⚠️ **dry-run 一律不发注册请求** —— 注册是写操作。
    //    （第一版为了探测「是否已存在」在 dry-run 里也 register，结果真建了 5 个用户。）
    if (!APPLY) {
      preview(
        `注册或复用 ${username}`,
        '已存在则改走登录；dry-run 不探测，避免写库',
      );
      continue;
    }
    const reg = await call<{ token: string; user: { id: number } }>(
      'POST',
      '/api/user/auth/register',
      {
        username,
        password: PASSWORD,
        nickname: username,
      },
    );
    if (reg.code === 0) {
      tokens[username] = reg.data.token;
      applied('注册', `${username} id=${reg.data.user.id}`);
      continue;
    }
    // ⚠️ `20001` = `USERNAME_TAKEN`（**不是** 20004，那个是 `USER_DISABLED`）。
    //    用户名已存在时改走登录，让脚本可重复执行。
    if (reg.code === 20001) {
      // 已存在 → 登录
      const login = ok(
        await call<{ token: string }>('POST', '/api/user/auth/login', {
          username,
          password: PASSWORD,
        }),
        `登录 ${username}`,
      );
      tokens[username] = login.token;
      applied('复用（登录）', username);
      continue;
    }
    throw new Error(
      `注册 ${username} 意外失败：code=${reg.code} message=${reg.message}`,
    );
  }

  // ② PAID 订单
  console.log('\n② PAID 订单（c07：下单 → mock-pay）');
  // ⚠️ c07 的 9 个接口**全部需要登录**（没有 `@Public()`），所以两处预览也不用真取套餐 ——
  //    dry-run 不探测账号，拿不到 token。
  for (const label of ['VIP', '金币'] as const) {
    preview(
      `PAID ${label} 订单`,
      `下单人=${AUTHOR}，套餐取 /${label === 'VIP' ? 'vip-plans' : 'coin-plans'} 第一条 → mock-pay`,
    );
  }
  if (APPLY) {
    const vipPlan = ok(
      await call<Array<{ id: number; name: string }>>(
        'GET',
        '/api/user/trade/vip-plans',
        undefined,
        tokens[AUTHOR],
      ),
      'vip-plans',
    )[0];
    const coinPlan = ok(
      await call<Array<{ id: number; name: string }>>(
        'GET',
        '/api/user/trade/coin-plans',
        undefined,
        tokens[AUTHOR],
      ),
      'coin-plans',
    )[0];
    if (!vipPlan || !coinPlan)
      throw new Error('库里没有可用套餐/档位，先跑 prisma seed');

    for (const [label, createPath, plan] of [
      ['VIP', '/api/user/trade/vip-orders', vipPlan],
      ['金币', '/api/user/trade/coin-orders', coinPlan],
    ] as const) {
      const order = ok(
        await call<{ orderNo: string }>(
          'POST',
          createPath,
          { planId: plan.id },
          tokens[AUTHOR],
        ),
        `创建${label}订单`,
      );
      const paid = ok(
        await call<{ status: string; paidAt: string | null }>(
          'POST',
          `/api/user/trade/orders/${order.orderNo}/mock-pay`,
          {},
          tokens[AUTHOR],
        ),
        `${label} mock-pay`,
      );
      applied(
        `PAID ${label} 订单`,
        `orderNo=${order.orderNo} plan=${plan.name} status=${paid.status}`,
      );
    }
  }

  // ③ 评论
  console.log('\n③ 评论（c06）');
  let commentId = 0;
  preview('发评论', `episodeId=${EPISODE_ID} 作者=${AUTHOR}`);
  if (APPLY) {
    const created = ok(
      await call<{ id: number }>(
        'POST',
        '/api/user/interaction/comments',
        { episodeId: EPISODE_ID, content: COMMENT_TEXT },
        tokens[AUTHOR],
      ),
      '发评论',
    );
    commentId = created.id;
    applied('发评论', `id=${commentId}`);
  }

  // ④ 举报：5 条同目标 + 1 条剧
  console.log('\n④ 举报（c06）');
  for (const reporter of REPORTERS) {
    preview('评论举报', `${reporter} → targetType=COMMENT, targetId=<评论 id>`);
    if (!APPLY) continue;
    const res = await call<{ id: number }>(
      'POST',
      '/api/user/interaction/reports',
      { targetType: 'COMMENT', targetId: commentId, reason: '违规内容' },
      tokens[reporter],
    );
    if (res.code === 20903) {
      applied('评论举报（已存在，跳过）', reporter);
    } else {
      ok(res, `${reporter} 举报评论`);
      applied('评论举报', `${reporter} → comment=${commentId}`);
    }
  }
  preview('剧举报', `${REPORTERS[0]} → targetType=DRAMA, targetId=${DRAMA_ID}`);
  if (APPLY) {
    const res = await call<{ id: number }>(
      'POST',
      '/api/user/interaction/reports',
      { targetType: 'DRAMA', targetId: DRAMA_ID, reason: '内容违规' },
      tokens[REPORTERS[0]],
    );
    if (res.code === 20903)
      applied('剧举报（已存在，跳过）', `drama=${DRAMA_ID}`);
    else {
      ok(res, '举报剧');
      applied('剧举报', `${REPORTERS[0]} → drama=${DRAMA_ID}`);
    }
  }

  console.log(
    APPLY
      ? `\n✓ 已执行 ${doneSteps} 步（全部走真实 HTTP 接口）。`
      : `\n(dry-run 结束：共 ${planned} 步待执行；加 --apply 才写)`,
  );
}

await main();
