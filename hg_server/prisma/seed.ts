/**
 * 初始化数据。
 *
 * 幂等：全部使用 upsert，可重复执行。
 * 运行：npm run seed  （或 npx prisma db seed）
 */
import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { createPrismaAdapter } from '../src/prisma/prisma.adapter.js';

const prisma = new PrismaClient({ adapter: createPrismaAdapter() });

/** 超级管理员初始账号 —— 首次登录后必须改密 */
const SUPER_ADMIN_USERNAME = 'superadmin';
const SUPER_ADMIN_PASSWORD = 'Admin123456';

async function seedSysConfig(): Promise<void> {
  const items = [
    { key: 'platform_name', value: '黄瓜短剧', description: '平台名称' },
    {
      key: 'default_free_episode_count',
      value: '2',
      description: '新建剧的默认免费试看集数',
    },
    {
      key: 'default_episode_price_coin',
      value: '8',
      description: '新建剧的默认单集售价（金币）',
    },
    {
      key: 'default_vip_discount',
      value: '0',
      description: '新建剧的默认会员折扣（折，0 = 会员免费，10 = 全额付费）',
    },
    {
      key: 'coin_per_yuan',
      value: '10',
      description: '充值汇率：1 元 = N 金币',
    },
    {
      key: 'register_enabled',
      value: 'true',
      description: '是否开放 C 端自助注册',
    },
    {
      key: 'comment_enabled',
      value: 'true',
      description: '是否开放评论',
    },
    {
      key: 'comment_max_length',
      value: '1000',
      description: '评论最大长度',
    },
  ];

  for (const item of items) {
    await prisma.sysConfig.upsert({
      where: { key: item.key },
      update: { description: item.description },
      create: item,
    });
  }
  console.log(`  ✓ sys_config        ${items.length} 条`);
}

/**
 * 遗留超管账号 —— 早期 seed 建过 `admin / admin123456` 与 `ligun123 / Ligun5815`。
 *
 * 换账号后如果不清掉，旧凭据在跑过旧 seed 的环境里仍是一条可用的旁路：
 * 新 seed 只会「新增」superadmin；既有的 admin / ligun123 不改密码，但会被置为 DISABLED。
 */
const LEGACY_SUPER_ADMIN_USERNAMES = ['admin', 'ligun123'];

async function seedSuperAdmin(): Promise<void> {
  const existing = await prisma.adminUser.findUnique({
    where: { username: SUPER_ADMIN_USERNAME },
  });

  if (existing) {
    // 刻意不更新任何字段：保护用户已改过的密码。
    // 代价是 role/status 被改坏时 seed 不会自愈，故日志如实说明「未写入」。
    console.log(
      `  = admin_user        超管 ${SUPER_ADMIN_USERNAME} 已存在，保持原样`,
    );
  } else {
    await prisma.adminUser.create({
      data: {
        username: SUPER_ADMIN_USERNAME,
        passwordHash: await bcrypt.hash(SUPER_ADMIN_PASSWORD, 10),
        nickname: '超级管理员',
        role: 'SUPER_ADMIN',
        remark: '系统初始化创建',
      },
    });
    console.log(`  ✓ admin_user        超管 ${SUPER_ADMIN_USERNAME}`);
  }

  await disableLegacySuperAdmins();
}

async function disableLegacySuperAdmins(): Promise<void> {
  for (const username of LEGACY_SUPER_ADMIN_USERNAMES) {
    if (username === SUPER_ADMIN_USERNAME) continue;

    const legacy = await prisma.adminUser.findUnique({ where: { username } });
    if (!legacy || legacy.status === 'DISABLED') continue;

    // 引用表（admin_operation_log / drama / drama_audit_log）是 ON DELETE RESTRICT，
    // 有引用时硬删会报错，所以统一禁用而非删除 —— 效果一致：旧密码登不进去。
    await prisma.adminUser.update({
      where: { id: legacy.id },
      data: { status: 'DISABLED' },
    });
    console.log(
      `  ⚠ admin_user        遗留超管 ${username} 已禁用（不再能登录）`,
    );
  }
}

async function seedCategories(): Promise<void> {
  const names = [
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
  ];

  for (const [i, name] of names.entries()) {
    const existing = await prisma.category.findFirst({ where: { name } });
    if (existing) {
      await prisma.category.update({
        where: { id: existing.id },
        data: { sort: i },
      });
    } else {
      await prisma.category.create({ data: { name, sort: i } });
    }
  }
  console.log(`  ✓ category          ${names.length} 个分类`);
}

async function seedPlans(): Promise<void> {
  // 会员月卡：100 元
  const vip = await prisma.vipPlan.findFirst({ where: { name: '会员月卡' } });
  if (vip) {
    await prisma.vipPlan.update({
      where: { id: vip.id },
      data: { days: 30, priceCents: 10000, sort: 0 },
    });
  } else {
    await prisma.vipPlan.create({
      data: { name: '会员月卡', days: 30, priceCents: 10000, sort: 0 },
    });
  }

  // 金币充值：MVP 仅一档，60 元 = 600 金币
  const coin = await prisma.coinPlan.findFirst({ where: { name: '600金币' } });
  if (coin) {
    await prisma.coinPlan.update({
      where: { id: coin.id },
      data: { coinAmount: 600, bonusCoin: 0, priceCents: 6000, sort: 0 },
    });
  } else {
    await prisma.coinPlan.create({
      data: {
        name: '600金币',
        coinAmount: 600,
        bonusCoin: 0,
        priceCents: 6000,
        sort: 0,
      },
    });
  }

  console.log('  ✓ vip_plan          会员月卡 100 元 / 30 天');
  console.log('  ✓ coin_plan         60 元 = 600 金币（仅一档）');
}

async function seedSensitiveWords(): Promise<void> {
  // 示例占位词，上线前需替换为完整词库
  const words = [
    '加微信',
    '加QQ',
    '代购',
    '刷单',
    '兼职日结',
    '博彩',
    '赌博',
    '诈骗',
  ];

  for (const word of words) {
    await prisma.sensitiveWord.upsert({
      where: { word },
      update: {},
      create: { word, level: 'BLOCK' },
    });
  }
  console.log(`  ✓ sensitive_word    ${words.length} 个示例词（占位）`);
}

async function seedHotWords(): Promise<void> {
  const words = ['都市逆袭', '战神归来', '甜宠', '重生复仇', '萌宝'];

  for (const [i, word] of words.entries()) {
    const existing = await prisma.searchHotWord.findFirst({ where: { word } });
    if (existing) {
      await prisma.searchHotWord.update({
        where: { id: existing.id },
        data: { sort: i },
      });
    } else {
      await prisma.searchHotWord.create({ data: { word, sort: i } });
    }
  }
  console.log(`  ✓ search_hot_word   ${words.length} 个热搜词`);
}

async function main(): Promise<void> {
  console.log('\n开始初始化数据...\n');

  await seedSysConfig();
  await seedSuperAdmin();
  await seedCategories();
  await seedPlans();
  await seedSensitiveWords();
  await seedHotWords();

  console.log('\n初始化完成。');
  console.log(
    `\n⚠️  超级管理员初始账号：${SUPER_ADMIN_USERNAME} / ${SUPER_ADMIN_PASSWORD}`,
  );
  console.log('   请首次登录后立即修改密码。\n');
}

main()
  .catch((error: unknown) => {
    console.error('\n初始化失败：', error);
    process.exitCode = 1;
  })
  .finally(() => {
    void prisma.$disconnect();
  });
