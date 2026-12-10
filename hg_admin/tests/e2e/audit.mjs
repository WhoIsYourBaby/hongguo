/**
 * 批 5：审核中心 —— 角色门控、队列切 tab、审核写路径、重算。
 *
 * ## 这份测试里几条**踩过坑才加**的断言
 *
 * - **队列切 tab 必须验「请求真的换了参数」**：曾经 `level` ref 绑 tab、
 *   而请求发的是 `query.level`（从没被写过）—— 切 tab 只换了渲染的列，
 *   请求恒为 `level=drama`。只断言「表头变了」抓不到，因为**表头本来就跟着
 *   tab 状态走**，旧代码也变。
 * - **「拒绝」不能用 HTTP 状态码判**：本项目业务失败**一律是 HTTP 200**
 *   （`{code,message}` 信封）。判据是响应体。
 * - **控制台错误要计入 pass/fail**，不能只打印 —— 否则页面报一堆异常照样「全绿」。
 */
import {
  api,
  createChecker,
  deleteDrama,
  disableAdminFixture,
  ensureAdminFixture,
  login,
  openBrowser,
  openCos,
  openDb,
  uploadEpisode,
  purgePrefix
} from "./lib.mjs";

const { check, summary } = createChecker();
const { get, post } = api();

const db = await openDb();
const cos = await openCos();

// 自建本轮夹具（固定用户名 + 随机口令），不依赖 seed / 预置账号
const adminFixture = await ensureAdminFixture(db, {
  username: "e2e_audit_super",
  role: "SUPER_ADMIN"
});
const creatorFixture = await ensureAdminFixture(db, {
  username: "e2e_audit_creator",
  role: "CREATOR"
});
const auditorFixture = await ensureAdminFixture(db, {
  username: "e2e_audit_auditor",
  role: "ADMIN"
});

const admin = await login(adminFixture.username, adminFixture.password);
const creator = await login(creatorFixture.username, creatorFixture.password);
const auditor = await login(auditorFixture.username, auditorFixture.password);

let dramaId = null;
let browser = null;
const prefixes = [];

try {
  // ── 夹具：一部待审剧 + 3 集 ──
  dramaId = (
    await post(
      "/api/admin/content/dramas",
      { title: `E2E审核-${Date.now()}` },
      creator.token
    )
  ).data.id;
  const eps = [];
  for (let i = 0; i < 3; i++) {
    const r = await uploadEpisode({
      dramaId,
      creatorToken: creator.token,
      playlist:
        [
          "#EXTM3U",
          "#EXT-X-VERSION:3",
          "#EXT-X-TARGETDURATION:6",
          "#EXT-X-PLAYLIST-TYPE:VOD",
          "#EXTINF:6.000,",
          "seg_0000.ts",
          "#EXT-X-ENDLIST"
        ].join("\n") + "\n",
      assets: { "seg_0000.ts": Buffer.alloc(2048, 7) }
    });
    eps.push(r.episodeId);
    prefixes.push(r.prefix);
  }
  await db.query("UPDATE drama SET audit_status='PENDING' WHERE id=?", [
    dramaId
  ]);
  await db.query(
    "UPDATE drama_episode SET audit_status='PENDING' WHERE drama_id=?",
    [dramaId]
  );
  console.log(`  夹具：剧 ${dramaId}，三集 ${eps.join("/")}\n`);

  // ══════════ 一、契约 ══════════
  console.log("═══ 一、契约 ═══");
  const q1 = await get(
    "/api/admin/audit/queue?level=drama&page=1&pageSize=50",
    admin.token
  );
  check(
    "queue?level=drama → 200 且形状对",
    q1.code === 0 && Array.isArray(q1.data?.list),
    `code=${q1.code}`
  );
  const mine = q1.data.list.find(x => x.dramaId === dramaId);
  check(
    "新造的待审剧出现在队列里",
    !!mine,
    JSON.stringify(q1.data.list.map(x => x.dramaId))
  );
  if (mine) {
    check(
      "DramaQueueVo 字段齐（含 waitHours 是数字 —— 前端直接 .toFixed）",
      ["dramaId", "title", "pendingCount", "submittedAt", "waitHours"].every(
        k => k in mine
      ) && typeof mine.waitHours === "number",
      JSON.stringify(mine)
    );
  }

  const q2 = await get(
    `/api/admin/audit/queue?level=episode&dramaId=${dramaId}&page=1&pageSize=50`,
    admin.token
  );
  check(
    "queue?level=episode → 拿到 3 条",
    q2.data?.list?.length === 3,
    JSON.stringify(q2.data?.list?.map(x => x.episodeId))
  );

  const bad = await get("/api/admin/audit/queue?level=bogus", admin.token);
  check("非法 level 被拒（DTO 校验）", bad.code !== 0, `code=${bad.code}`);

  // ══════════ 二、审核写路径 ══════════
  console.log("\n═══ 二、审核写路径 ═══");
  const detail = await get(`/api/admin/audit/dramas/${dramaId}`, admin.token);
  const d = detail.data;
  check(
    "详情可读且含**全部**集（不只待审的）",
    detail.code === 0 && d.episodes.length === 3,
    `n=${d?.episodes?.length}`
  );
  check(
    "AuditEpisodeVo 字段齐（含 encrypted / approvedAt）",
    [
      "episodeId",
      "epNo",
      "mediaStatus",
      "auditStatus",
      "auditRemark",
      "approvedAt",
      "encrypted"
    ].every(k => k in d.episodes[0]),
    Object.keys(d.episodes[0]).join(",")
  );

  let r = await post(
    "/api/admin/audit/review",
    { episodeIds: [d.episodes[0].episodeId], action: "approve" },
    admin.token
  );
  check(
    "通过 1 集 → processed=1/skipped=0",
    r.code === 0 && r.data?.processed === 1 && r.data?.skipped === 0,
    JSON.stringify(r.data)
  );

  const st1 = await db.query("SELECT audit_status FROM drama WHERE id=?", [
    dramaId
  ]);
  check(
    "⚠️ 只过 1 集 → 剧**仍 PENDING**（状态是派生的，不是一票通过）",
    st1[0].audit_status === "PENDING",
    st1[0].audit_status
  );

  r = await post(
    "/api/admin/audit/review",
    { episodeIds: [d.episodes[0].episodeId], action: "approve" },
    admin.token
  );
  check(
    "⚠️ 重复审**全部**已处理的集 → 20502（**不是** {processed:0,skipped:N}）",
    r.code === 20502,
    `code=${r.code} ${r.message}`
  );

  r = await post(
    "/api/admin/audit/review",
    {
      episodeIds: [
        d.episodes[0].episodeId,
        d.episodes[0].episodeId,
        d.episodes[1].episodeId
      ],
      action: "approve"
    },
    admin.token
  );
  check(
    "⚠️ 部分被抢先 + 去重 → {processed:1, skipped:1}（不去重会是 skipped=2）",
    r.code === 0 && r.data?.processed === 1 && r.data?.skipped === 1,
    JSON.stringify(r.data)
  );

  r = await post(
    "/api/admin/audit/review",
    { episodeIds: [d.episodes[2].episodeId], action: "reject" },
    admin.token
  );
  check(
    "驳回不填理由 → 20501",
    r.code === 20501,
    `code=${r.code} ${r.message}`
  );

  r = await post(
    "/api/admin/audit/review",
    {
      episodeIds: [d.episodes[2].episodeId],
      action: "reject",
      remark: "画面有水印"
    },
    admin.token
  );
  const st2 = await db.query(
    "SELECT audit_status, audit_remark FROM drama WHERE id=?",
    [dramaId]
  );
  check(
    "驳回后剧变 REJECTED 且理由同步到剧级",
    st2[0].audit_status === "REJECTED" && st2[0].audit_remark === "画面有水印",
    JSON.stringify(st2[0])
  );

  const lg = await get(
    `/api/admin/audit/logs?dramaId=${dramaId}&page=1&pageSize=20`,
    admin.token
  );
  check(
    "审核记录可查",
    lg.code === 0 && lg.data?.list?.length > 0,
    `n=${lg.data?.list?.length}`
  );

  // ══════════ 三、角色门控（服务端）══════════
  console.log("\n═══ 三、角色门控（服务端）═══");

  for (const [who, tok, expectOk] of [
    ["超管", admin.token, true],
    ["审核员", auditor.token, true],
    ["创作者", creator.token, false]
  ]) {
    const res = await get("/api/admin/audit/queue?level=drama", tok);
    check(
      `${who} 访问待审队列 ${expectOk ? "放行" : "被拒 20102"}`,
      expectOk ? res.code === 0 : res.code === 20102,
      `code=${res.code}`
    );
  }

  const rcAdmin = await post(
    "/api/admin/audit/recompute",
    { dramaIds: [dramaId] },
    auditor.token
  );
  check(
    "⚠️ 重算**仅超管** —— 审核员也被拒（20102）",
    rcAdmin.code === 20102,
    `code=${rcAdmin.code}`
  );
  const rcSa = await post(
    "/api/admin/audit/recompute",
    { dramaIds: [dramaId] },
    admin.token
  );
  check("超管可重算", rcSa.code === 0, `code=${rcSa.code} ${rcSa.message}`);

  const dv = await db.query("SELECT published_at FROM drama WHERE id=?", [
    dramaId
  ]);
  check(
    "⚠️ 重算**不推上线**（published_at 仍为 null → 钱组未锁）",
    dv[0].published_at === null,
    String(dv[0].published_at)
  );

  // ══════════ 四、前端：切 tab 真的换请求 + 角色看不见不该看的 ══════════
  console.log("\n═══ 四、前端 ═══");
  browser = await openBrowser();
  await browser.visit(
    {
      username: adminFixture.username,
      role: "SUPER_ADMIN",
      token: admin.token,
      permissions: admin.permissions
    },
    "/audit/queue"
  );

  // 先确认默认「按剧」方向对
  // ⚠️ 只取**这一次 visit 之后**的请求 —— `browser.requests` 是累计的，
  //    不切片会把上一段会话的请求也算进来（曾经因此误判）
  /**
   * ⚠️ 过滤条件必须**精确到 API 前缀**。
   *
   * 只写 `/audit/queue` 会把 `…/src/views/audit/queue/index.vue` 也算进来 ——
   * 那是 vite 的模块源码 URL，不是接口调用。曾经因此误判成「发了 level=drama
   * 之外的请求」。子串匹配要连前缀一起写死。
   */
  const isQueueApi = u => u.includes("/api/admin/audit/queue");
  const queueReqs = browser.requests.filter(isQueueApi);
  check(
    "⚠️ 默认「按剧」tab 发的是 level=drama（只测「按集」的话，硬编码成 episode 也全绿）",
    queueReqs.length > 0 && queueReqs.every(u => u.includes("level=drama")),
    JSON.stringify(queueReqs)
  );

  const before = browser.requests.length;
  await browser.evaluate(
    `(()=>{const t=[...document.querySelectorAll(".el-tabs__item")].find(e=>e.innerText.includes("按集"));t.click();return "ok"})()`
  );
  await browser.sleep(3000);
  const epReqs = browser.requests
    .slice(before)
    .filter(u => u.includes("/audit/queue"));
  console.log("   点「按集」后的请求:", JSON.stringify(epReqs));
  check(
    "⚠️ 切到「按集」→ 请求真的带上了 level=episode",
    epReqs.length > 0 && epReqs.every(u => u.includes("level=episode")),
    JSON.stringify(epReqs)
  );
  const url = await browser.evaluate("location.hash");
  check(
    "URL 也跟着变（刷新能回到同一 tab）",
    url.includes("level=episode"),
    url
  );

  // 角色走查：审核员看不到「重算」，创作者整个进不去
  await browser.visit(
    {
      username: auditorFixture.username,
      role: "ADMIN",
      token: auditor.token,
      permissions: auditor.permissions
    },
    "/audit/queue"
  );
  const auditorText = await browser.evaluate(
    `(document.querySelector(".app-main")?.textContent||"").replace(/\\s+/g," ")`
  );
  check(
    "⛔ 审核员页面上**没有**「重算」字样",
    !auditorText.includes("重算"),
    auditorText.slice(0, 150)
  );

  await browser.visit(
    {
      username: creatorFixture.username,
      role: "CREATOR",
      token: creator.token,
      permissions: creator.permissions
    },
    "/audit/queue"
  );
  const creatorText = await browser.evaluate(
    `(document.querySelector(".app-main")?.textContent||"").replace(/\\s+/g," ")`
  );
  check(
    "⛔ 创作者进不去待审队列（落到 403 而不是队列内容）",
    !creatorText.includes("已等待"),
    creatorText.slice(0, 120)
  );

  const errs = [...new Set(browser.consoleErrors)];
  check("页面无控制台错误", errs.length === 0, errs.slice(0, 3).join(" | "));
} catch (e) {
  check(
    "执行未抛异常",
    false,
    `${e.message}\n${(e.stack ?? "").split("\n")[1] ?? ""}`
  );
} finally {
  browser?.close();
  if (dramaId) await deleteDrama({ db, dramaId, adminToken: admin.token });
  for (const p of prefixes) await purgePrefix(cos, p);
  await disableAdminFixture(db, adminFixture.id);
  await disableAdminFixture(db, creatorFixture.id);
  await disableAdminFixture(db, auditorFixture.id);
  await db.end();
}

process.exit(summary() ? 1 : 0);
