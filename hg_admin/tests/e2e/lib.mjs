/**
 * hg_admin 端到端测试的共享脚手架。
 *
 * ⚠️ **这不是单元测试。**
 *
 * ⚠️⚠️ **`hg_admin` 目前没有单元测试**（没有 vitest 依赖、没有 `test` 脚本、
 * 没有任何 `.spec` / `.test` 文件）—— 这个仓库里跑得动的自动检查只有
 * `typecheck` / `lint` 和本目录这套 e2e。
 *
 * （**`hg_server` 有**：`vitest` + 33 个 spec 文件。别把两边的测试体系搞混，
 * 我第一版就在这里写了句「单元测试见 `pnpm test`」，而 `pnpm test` 在
 * 这个仓库里根本不存在。）
 *
 * 所以这里补的是**这一侧完全没有的那一层**：「起真实服务端 + 真实数据库 +
 * 真实浏览器」的端到端检查，覆盖那些**类型检查和 lint 抓不到**的东西：
 * 权限门控、跨源、播放器生命周期、服务端契约 ——
 * 这些正是本项目历史上反复出问题的地方。
 *
 * ## 跑之前需要什么
 *
 * 1. `hg_server` 在 `API_BASE`（默认 3200）上跑着
 * 2. `hg_admin` 的 vite 在 `WEB_BASE`（默认 8862）上跑着
 * 3. 无头 Chrome 带 `--remote-debugging-port`（默认 9227）
 * 4. 数据库可达（连接串从 `hg_server/.env` 读）
 *
 * 这些都由 `pnpm test:e2e` 负责编排，见 `tests/e2e/run.sh`。
 */

import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** 仓库根（`hg_admin/`） */
export const REPO_ROOT = path.resolve(HERE, "../..");
/** `hg_server/` —— 需要读它的 `.env` 与 `node_modules` */
export const SERVER_ROOT =
  process.env.HG_SERVER_ROOT ?? path.resolve(REPO_ROOT, "../hg_server");

export const API_BASE = process.env.HG_API_BASE ?? "http://127.0.0.1:3200";
export const WEB_BASE = process.env.HG_WEB_BASE ?? "http://localhost:8862";
export const CDP_BASE = process.env.HG_CDP_BASE ?? "http://127.0.0.1:9227";

/**
 * 可选：用现成的超管账号跑。
 *
 * `HG_ADMIN_USER` 与 `HG_ADMIN_PASS` 必须同时提供；默认不读取任何静态凭据。
 * 各套件默认通过 `ensureAdminFixture` 自建临时账号。
 */
export const ADMIN_USER = process.env.HG_ADMIN_USER ?? "";
export const ADMIN_PASS = process.env.HG_ADMIN_PASS ?? "";

export function envAdminCredentials() {
  if (!ADMIN_USER) return null;
  if (!ADMIN_PASS) {
    throw new Error("设置了 HG_ADMIN_USER 但缺少 HG_ADMIN_PASS");
  }
  return { username: ADMIN_USER, password: ADMIN_PASS };
}

// ────────────────────────── 断言与结果 ──────────────────────────

export function createChecker() {
  let pass = 0,
    fail = 0;
  const rows = [];
  const check = (label, ok, detail = "") => {
    ok ? pass++ : fail++;
    rows.push({ label, ok, detail });
    console.log(
      `  ${ok ? "✅" : "❌"} ${label}${!ok && detail ? `\n       ${detail}` : ""}`
    );
  };
  const summary = () => {
    console.log(`\n${pass} 通过 / ${fail} 失败`);
    return fail;
  };
  return { check, summary, counts: () => ({ pass, fail }) };
}

// ────────────────────────── 环境 ──────────────────────────

let _env = null;
/** 读 `hg_server` 的环境文件（默认 `.env`；可用 `HG_SERVER_ENV_FILE` 指向 `.env.test`） */
export function serverEnv() {
  if (_env) return _env;
  const envFile =
    process.env.HG_SERVER_ENV_FILE ?? path.join(SERVER_ROOT, ".env");
  _env = Object.fromEntries(
    fs
      .readFileSync(envFile, "utf8")
      .split("\n")
      .filter(l => l.includes("=") && !l.trim().startsWith("#"))
      .map(l => {
        const i = l.indexOf("=");
        return [
          l.slice(0, i).trim(),
          l
            .slice(i + 1)
            .trim()
            .replace(/^["']|["']$/g, "")
        ];
      })
  );
  return _env;
}

/** 直连数据库。**用完必须 `close()`** */
export async function openDb() {
  const env = serverEnv();
  if (env.NODE_ENV === "production") {
    throw new Error("[e2e] 拒绝连接 NODE_ENV=production 的数据库");
  }
  if (process.env.HG_ALLOW_TEST_DATA !== "1") {
    throw new Error(
      "[e2e] 需要显式设置 HG_ALLOW_TEST_DATA=1（run.sh 已自动导出；单独运行脚本时请手动设置）"
    );
  }

  const mariadb = await import(
    path.join(SERVER_ROOT, "node_modules/mariadb/promise.js")
  );
  const u = new URL(env.DATABASE_URL);
  const conn = await mariadb.createConnection({
    host: u.hostname,
    port: +u.port || 3306,
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: u.pathname.slice(1),
    // ⚠️ 远程库偶有网络抖动，默认 1 秒太短
    connectTimeout: 15000
  });
  return conn;
}

/**
 * COS 客户端（**服务端密钥**，用来清理测试产生的对象）。
 *
 * ⚠️ 只用于**清理**与**校验**，不要用它替代临时凭证上传 ——
 * 上传路径本身也要被测（见 `uploadEpisode`）。
 */
export async function openCos() {
  const COS = (
    await import(
      path.join(SERVER_ROOT, "node_modules/cos-nodejs-sdk-v5/index.js")
    )
  ).default;
  const env = serverEnv();
  return new COS({
    SecretId: env.COS_SECRET_ID,
    SecretKey: env.COS_SECRET_KEY
  });
}

// ────────────────────────── API ──────────────────────────

export function api() {
  const request = async (method, p, body, token) => {
    const r = await fetch(API_BASE + p, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    });
    return r.json();
  };
  return {
    request,
    get: (p, t) => request("GET", p, null, t),
    post: (p, b, t) => request("POST", p, b, t),
    put: (p, b, t) => request("PUT", p, b, t),
    del: (p, t) => request("DELETE", p, null, t)
  };
}

/**
 * 登录并返回 `{ token, permissions, role }`。
 *
 * ⚠️ **不要把 token 打出来** —— 它是可用的活凭证。
 */
export async function login(username, password) {
  const { post, get } = api();
  const res = await post("/api/admin/auth/login", { username, password });
  if (res.code !== 0)
    throw new Error(`登录失败 ${username}: ${res.code} ${res.message}`);
  const me = await get("/api/admin/auth/me", res.data.token);
  return {
    token: res.data.token,
    permissions: me.data.permissions,
    role: me.data.role
  };
}

// ────────────────────────── 账号夹具 ──────────────────────────

/** 每轮随机的后台账号口令（满足服务端密码策略：非全数字、8–64 位） */
export function randomPassword() {
  return `E2e${randomBytes(12).toString("hex")}9`;
}

/** 跨仓复用 hg_server 的 bcryptjs，避免 hg_admin 直接依赖 */
let bcryptModule = null;

export async function hashPassword(password) {
  if (!bcryptModule) {
    bcryptModule = (
      await import(path.join(SERVER_ROOT, "node_modules/bcryptjs/index.js"))
    ).default;
  }
  return bcryptModule.hash(password, 10);
}

/**
 * 创建/重置一个后台夹具账号（固定用户名 + upsert，反复跑不堆积）。
 *
 * `passwordChangedAtNull` 只给「首登强制改密」场景（`password.mjs`）使用；
 * 其余套件写入当前时间，避免改密提示干扰页面断言。
 */
export async function ensureAdminFixture(
  db,
  { username, role, password = randomPassword(), passwordChangedAtNull = false }
) {
  const hash = await hashPassword(password);
  // 这里插值的是本文件写死的 SQL 片段（NULL/NOW()），不是外部输入
  const changedAt = passwordChangedAtNull ? "NULL" : "NOW()";
  await db.query(
    `INSERT INTO admin_user
       (username, password_hash, nickname, role, status, password_changed_at)
     VALUES (?, ?, ?, ?, 'ACTIVE', ${changedAt})
     ON DUPLICATE KEY UPDATE
       password_hash = VALUES(password_hash),
       role = VALUES(role),
       status = 'ACTIVE',
       password_changed_at = ${changedAt}`,
    [username, hash, `E2E ${role} fixture`, role]
  );
  const [row] = await db.query("SELECT id FROM admin_user WHERE username = ?", [
    username
  ]);
  return { id: Number(row.id), username, password, role };
}

/** 禁用夹具账号并打乱密码哈希（审计表 append-only，不能硬删） */
export async function disableAdminFixture(db, id) {
  if (!id) return;
  await db.query(
    "UPDATE admin_user SET status = 'DISABLED', password_hash = ? WHERE id = ?",
    [`disabled-by-e2e-${Date.now()}`, id]
  );
}

// ────────────────────────── 夹具 ──────────────────────────

/**
 * 造一集**真能播**的待审集。
 *
 * ⚠️⚠️ **必须用真实的 MPEG-TS 分片，不能用垃圾字节。**
 * 用 `Buffer.alloc(N, 7)` 那种夹具只能验「网络链路」（请求发出、CORS 放行），
 * hls.js 拿到会 `fragParsingError`、`appendBuffer` 永远是 0 ——
 * **验不到「画面出来了没有」**，而那才是这个功能的意义。
 *
 * 素材由 `tests/e2e/fixtures/make-hls.sh` 用 ffmpeg 生成。
 */
export async function uploadEpisode({
  dramaId,
  creatorToken,
  playlist,
  assets
}) {
  const { post } = api();
  const ep = (
    await post(
      `/api/admin/content/dramas/${dramaId}/episodes`,
      {},
      creatorToken
    )
  ).data.id;
  const init = (
    await post(
      "/api/admin/upload/episode/init",
      { episodeId: ep },
      creatorToken
    )
  ).data;

  // ⚠️ 用**临时凭证**传 —— 这条路径本身也要被测（STS 回退、策略收窄）
  const COS = (
    await import(
      path.join(SERVER_ROOT, "node_modules/cos-nodejs-sdk-v5/index.js")
    )
  ).default;
  const tmp = new COS({
    SecretId: init.credentials.tmpSecretId,
    SecretKey: init.credentials.tmpSecretKey,
    SecurityToken: init.credentials.sessionToken
  });
  const put = (name, body) =>
    new Promise((resolve, reject) =>
      tmp.putObject(
        {
          Bucket: init.bucket,
          Region: init.region,
          Key: `${init.prefix}${name}`,
          Body: body
        },
        e =>
          e
            ? reject(new Error(`上传 ${name} 失败: ${e.statusCode}`))
            : resolve()
      )
    );

  await put("index.m3u8", Buffer.from(playlist));
  for (const [name, body] of Object.entries(assets)) await put(name, body);

  const done = await post(
    "/api/admin/upload/episode/complete",
    { uploadToken: init.uploadToken },
    creatorToken
  );
  if (done.code !== 0)
    throw new Error(`complete 失败: ${JSON.stringify(done)}`);

  return { episodeId: ep, prefix: init.prefix };
}

/**
 * 清理测试造的剧。
 *
 * ⚠️ **2026-10 起剧不允许通过接口删除**（产品口径，`DELETE /dramas/:id` 恒定 `20424`），
 *   所以这里先调一次接口把契约钉住（断言被拒），再走 SQL 清理夹具 ——
 *   否则「清理」会静默失效，往库里堆测试剧。
 *
 * ⚠️ 顺序按外键方向：`drama_episode` / `drama_tag` / `drama_audit_log` 对 `drama` 是
 *   `RESTRICT`，必须先删从属行。这里的审计行**属于测试自己造的剧**，
 *   `README.md` 那条「绝不 DELETE 审计表」指的是**历史/生产审计记录** ——
 *   旧实现（走接口删剧）本来也会连带清掉本剧的 `drama_audit_log`，此处只是保持同效。
 *
 * ⚠️ 若夹具里出现了 C 端用户数据（收藏 / 解锁 / 观看历史 / 评论 / 点赞），
 *   这里不代删 —— 那些表会让 DELETE 报外键错（**响亮失败**优于静默泄漏）。
 */
export async function deleteDrama({ db, dramaId, adminToken }) {
  const { del } = api();
  const res = await del(`/api/admin/content/dramas/${dramaId}`, adminToken);
  if (res?.code !== 20424) {
    console.warn(
      `[e2e] 删剧未返回 20424（实际 ${res?.code}）—— 契约可能已变，请检查 R1 是否被改回`
    );
  }
  await db.query("DELETE FROM drama_episode WHERE drama_id=?", [dramaId]);
  await db.query("DELETE FROM drama_tag WHERE drama_id=?", [dramaId]);
  await db.query("DELETE FROM drama_audit_log WHERE drama_id=?", [dramaId]);
  await db.query("DELETE FROM drama WHERE id=?", [dramaId]);
  return res;
}

/** 清 COS 前缀下的所有对象 */
export async function purgePrefix(cos, prefix) {
  const env = serverEnv();
  const keys = await new Promise(r =>
    cos.getBucket(
      { Bucket: env.COS_BUCKET, Region: env.COS_REGION, Prefix: prefix },
      (e, d) => r(e ? [] : (d.Contents || []).map(o => o.Key))
    )
  );
  for (const k of keys)
    await new Promise(r =>
      cos.deleteObject(
        { Bucket: env.COS_BUCKET, Region: env.COS_REGION, Key: k },
        () => r()
      )
    );
  return keys.length;
}

/**
 * 按**用户名**启用/禁用后台账号。
 *
 * ⚠️ 按用户名查而不是硬编码 id —— id 在不同环境不一样，
 * 写死会让这份测试只能在造它的那台机器上跑。
 */
export async function setAccountStatus(adminToken, username, status) {
  const { get, put } = api();
  for (const kind of ["creators", "admins"]) {
    const list = await get(
      `/api/admin/account/${kind}?page=1&pageSize=100`,
      adminToken
    );
    const found = (list.data?.list ?? []).find(x => x.username === username);
    if (found)
      return put(
        `/api/admin/account/${kind}/${found.id}/status`,
        { status },
        adminToken
      );
  }
  throw new Error(`找不到账号 ${username}（先确认它存在）`);
}

// ────────────────────────── 无头浏览器（CDP）──────────────────────────

/**
 * 连到无头 Chrome 的一个标签页。
 *
 * ⚠️ 用 `Page.addScriptToEvaluateOnNewDocument` 可以在**页面加载前**挂钩 ——
 * 验证「播放器有没有真的把数据喂进去」就是靠它挂 `SourceBuffer.appendBuffer`。
 */
export async function openBrowser() {
  const targets = await (await fetch(`${CDP_BASE}/json/list`)).json();
  const page = targets.find(t => t.type === "page");
  if (!page) throw new Error(`CDP ${CDP_BASE} 上没有可用标签页`);

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = () => rej(new Error(`连不上 CDP ${CDP_BASE}`));
  });

  let seq = 0;
  const pending = new Map();
  /** 网络响应（`状态码 URL`） */
  const responses = [];
  /** 网络请求（`REQ URL`）—— ⚠️ 请求与响应要分开记：被 CORS 拦下的请求
   *  **只有请求没有响应**，只记响应会误判成「压根没发」 */
  const requests = [];
  /**
   * 请求 + **HTTP 方法**。
   *
   * ⚠️ 只在需要区分方法时用它 —— `requests` 里只有 URL，
   * `GET /vip-plans/1` 与 `PUT /vip-plans/1` 分不开（本仓禁止用
   * 「数请求」代替「断结果」，但**方法 + 路径**本身是契约的一部分）。
   * 这是**纯附加**字段，既有套件读 `requests` 的行为一字不变。
   */
  const requestLog = [];
  /** 加载失败（CORS 的真实信号在 `corsErrorStatus` 里） */
  const failures = [];
  const consoleErrors = [];

  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      const { resolve } = pending.get(m.id);
      pending.delete(m.id);
      resolve(m.result);
    }
    if (m.method === "Network.requestWillBeSent") {
      requests.push(m.params.request.url);
      requestLog.push({
        method: m.params.request.method,
        url: m.params.request.url
      });
    }
    if (m.method === "Network.responseReceived")
      responses.push({
        status: m.params.response.status,
        url: m.params.response.url
      });
    if (m.method === "Network.loadingFailed")
      failures.push({
        error: m.params.errorText,
        cors: m.params.corsErrorStatus?.corsError ?? null
      });
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error")
      consoleErrors.push(
        m.params.args
          .map(a => a.value ?? a.description)
          .join(" ")
          .slice(0, 200)
      );
    if (m.method === "Runtime.exceptionThrown")
      consoleErrors.push(
        "EXC " +
          (m.params.exceptionDetails?.exception?.description ?? "").split(
            "\n"
          )[0]
      );
  };

  const send = (method, params = {}) =>
    new Promise(resolve => {
      const id = ++seq;
      pending.set(id, { resolve });
      ws.send(JSON.stringify({ id, method, params }));
    });

  const evaluate = async expression => {
    const r = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true
    });
    if (r.exceptionDetails)
      return {
        __error: String(r.exceptionDetails.exception?.description).slice(0, 300)
      };
    return r.result.value;
  };

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1680,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false
  });

  return {
    send,
    evaluate,
    requests,
    requestLog,
    responses,
    failures,
    consoleErrors,
    sleep: ms => new Promise(r => setTimeout(r, ms)),
    /**
     * 注入登录态并打开一条路由。
     *
     * ⚠️⚠️ **每次导航后都断言 `location.origin`** —— 本机常常同时跑着多个
     * vite，`Page.navigate` 到的若不是你以为的那个，**测的就是旧代码而全绿**。
     * 这个坑踩过，所以固化在这里，不要绕过。
     */
    async visit(user, hashPath, { settle = 6500 } = {}) {
      await send("Page.navigate", { url: "about:blank" });
      await new Promise(r => setTimeout(r, 300));
      await send("Page.navigate", { url: WEB_BASE + "/" });
      await new Promise(r => setTimeout(r, 2500));
      await evaluate(`localStorage.setItem("user-info", JSON.stringify({
        avatar:"", username:${JSON.stringify(user.username)}, nickname:"test",
        roles:[${JSON.stringify(user.role)}], permissions:${JSON.stringify(user.permissions)},
        accessToken:${JSON.stringify(user.token)}, refreshToken:${JSON.stringify(user.token)},
        expires:Date.now()+7*24*3600*1000}));
        document.cookie="multiple-tabs=true; path=/";
        document.cookie="authorized-token="+encodeURIComponent(JSON.stringify({
          accessToken:${JSON.stringify(user.token)}, refreshToken:${JSON.stringify(user.token)},
          expires:Date.now()+7*24*3600*1000}))+"; path=/"; "ok"`);
      await send("Page.navigate", { url: "about:blank" });
      await new Promise(r => setTimeout(r, 250));
      await send("Page.navigate", { url: `${WEB_BASE}/#${hashPath}` });
      await new Promise(r => setTimeout(r, settle));
      const origin = await evaluate("location.origin");
      if (origin !== WEB_BASE)
        throw new Error(
          `页面来自 ${origin}，预期 ${WEB_BASE} —— 环境不干净（是不是有别的 vite 抢了端口？）`
        );
    },
    /** 清掉登录态（验登录流程时必须先调） */
    async logout() {
      await send("Page.navigate", { url: WEB_BASE + "/" });
      await new Promise(r => setTimeout(r, 2000));
      await evaluate(
        `localStorage.clear();document.cookie.split(";").forEach(c=>{document.cookie=c.replace(/^ +/,"").replace(/=.*/,"")+"=;expires="+new Date(0).toUTCString()+";path=/";});"ok"`
      );
    },
    close: () => ws.close()
  };
}

/** 从 CDP 请求里挑出匹配的（`requests` 是纯 URL 数组） */
export const pickRequests = (browser, substr) =>
  browser.requests.filter(u => u.includes(substr));
/** 从 CDP 响应里挑出匹配的 */
export const pickResponses = (browser, substr) =>
  browser.responses.filter(r => r.url.includes(substr));
