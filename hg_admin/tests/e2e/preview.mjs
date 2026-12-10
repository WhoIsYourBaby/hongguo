/**
 * 批 6：审核预览播放器 —— 服务端链路 + **浏览器里真的能播**。
 *
 * ## ⚠️⚠️ 这份测试的判据是「结果」，不是「过程」
 *
 * 这个功能曾经**全绿但完全不能播**：17 条断言全在数网络请求
 * （签票 200 / 播放列表 200 / 分片请求发出去了），而 hls.js
 * 一个字节都没喂进播放器。原因有两个，都真实发生过：
 *
 * 1. 打开预览时**两个 watcher 各触发一次 `load()`** → 两个 hls 实例，
 *    后一个覆盖前一个、前一个泄漏；且第二次 `attachMedia` 会触发
 *    `mediaSourceRequiresReset`；
 * 2. 分支顺序写反了 —— 先问 `video.canPlayType("application/vnd.apple.mpegurl")`，
 *    而 **Chrome 对它返回 `"maybe"`（真值）却并不支持原生 HLS**，
 *    于是走了原生分支、hls.js 从未启动。
 *
 * 两条都**不影响网络面板的观感**。所以这里的硬判据是：
 *
 * | 判据 | 说明 |
 * |---|---|
 * | `SourceBuffer.appendBuffer` 被调用 | hls.js 真的把数据喂进了 MediaSource |
 * | `readyState >= 2` 且 `videoWidth > 0` | 解码器认了这个流 |
 * | 按下播放后 `currentTime` 增长 | 画面真的在动 |
 *
 * 另外夹具用的是 **ffmpeg 生成的真实 MPEG-TS**（见 `fixtures/make-hls.sh`）——
 * 假分片同样会让上面第三条永远为假。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
  pickResponses,
  purgePrefix,
  uploadEpisode
} from "./lib.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** 取（必要时生成）真实 HLS 夹具的目录 */
function fixtureDir() {
  const dir = process.env.HG_HLS_FIXTURE ?? "/tmp/hg_hls_fixture";
  if (!fs.existsSync(path.join(dir, "index.m3u8"))) {
    console.error(
      `缺少 HLS 夹具（${dir}）。先生成：\n  bash ${path.join(HERE, "fixtures/make-hls.sh")} ${dir}`
    );
    process.exit(2);
  }
  return dir;
}

const { check, summary } = createChecker();
const { post, get } = api();

const db = await openDb();
const cos = await openCos();

// 自建本轮夹具（固定用户名 + 随机口令），不依赖 seed / 预置账号
const adminFixture = await ensureAdminFixture(db, {
  username: "e2e_preview_super",
  role: "SUPER_ADMIN"
});
const creatorFixture = await ensureAdminFixture(db, {
  username: "e2e_preview_creator",
  role: "CREATOR"
});
const admin = await login(adminFixture.username, adminFixture.password);
const creator = await login(creatorFixture.username, creatorFixture.password);

const prefixes = [];
let dramaId = null;
let browser = null;

try {
  const FX = fixtureDir();
  const playlist = fs.readFileSync(path.join(FX, "index.m3u8"), "utf8");
  const assets = {};
  for (const f of fs.readdirSync(FX).filter(n => n.endsWith(".ts")))
    assets[f] = fs.readFileSync(path.join(FX, f));
  const segNames = Object.keys(assets);

  // ── 夹具：一部待审剧 + 两集真能播的集 ──
  dramaId = (
    await post(
      "/api/admin/content/dramas",
      { title: `E2E预览-${Date.now()}` },
      creator.token
    )
  ).data.id;
  const ep1 = await uploadEpisode({
    dramaId,
    creatorToken: creator.token,
    playlist,
    assets
  });
  const ep2 = await uploadEpisode({
    dramaId,
    creatorToken: creator.token,
    playlist,
    assets
  });
  prefixes.push(ep1.prefix, ep2.prefix);
  await db.query("UPDATE drama SET audit_status='PENDING' WHERE id=?", [
    dramaId
  ]);
  await db.query(
    "UPDATE drama_episode SET audit_status='PENDING' WHERE drama_id=?",
    [dramaId]
  );
  console.log(
    `  夹具：剧 ${dramaId}，两集（各 ${segNames.length} 个真实分片）\n`
  );

  // ══════════ 一、服务端链路（与浏览器无关）══════════
  console.log("═══ 一、服务端链路 ═══");

  const ticket = await get(
    `/api/admin/audit/episodes/${ep1.episodeId}/preview`,
    admin.token
  );
  check(
    "签票成功且形状对",
    ticket.code === 0 && typeof ticket.data?.playUrl === "string",
    JSON.stringify(ticket.data)
  );
  check(
    "有效期 300 秒（刻意短，不是 C 端播放 token 的 2 小时）",
    ticket.data?.expiresInSeconds === 300,
    String(ticket.data?.expiresInSeconds)
  );
  check(
    "playUrl 是绝对地址（服务端用 PUBLIC_BASE_URL 拼）",
    ticket.data?.playUrl?.startsWith("http"),
    ticket.data?.playUrl?.slice(0, 60)
  );

  const playUrl = ticket.data.playUrl;
  const BROWSER_ORIGIN = new URL(
    process.env.HG_WEB_BASE ?? "http://localhost:8862"
  ).origin;

  /** 带 Origin 取一个 URL，返回状态与文本 */
  const fetchWithOrigin = async url => {
    const r = await fetch(url, { headers: { Origin: BROWSER_ORIGIN } });
    const buf = Buffer.from(await r.arrayBuffer());
    return {
      status: r.status,
      acao: r.headers.get("access-control-allow-origin"),
      text: buf.toString("utf8"),
      bytes: buf
    };
  };

  const pl = await fetchWithOrigin(playUrl);
  check("跨源取播放列表 → 200", pl.status === 200, `status=${pl.status}`);
  check(
    "有 CORS 头",
    pl.acao === BROWSER_ORIGIN || pl.acao === "*",
    `ACAO=${pl.acao}`
  );
  check(
    "返回裸 m3u8（不是 {code,data} 信封）",
    pl.text.startsWith("#EXTM3U"),
    pl.text.slice(0, 60)
  );

  const segLines = pl.text
    .split("\n")
    .map(l => l.trim())
    .filter(l => /\.ts(\?|$)/.test(l));
  check(
    `分片行数与素材一致（${segNames.length}）`,
    segLines.length === segNames.length,
    `${segLines.length} vs ${segNames.length}`
  );
  check(
    "分片是绝对地址（相对路径会被 hls.js 按 SPA 的 origin 解析 → 404）",
    segLines.every(l => /^https?:\/\//.test(l)),
    segLines[0]
  );
  check(
    "分片带签名（裸路径在私有桶上是 403）",
    segLines.every(l => /[?&](sign|q-signature)/i.test(l)),
    segLines[0]
  );

  // 分片真的能取到，且字节与上传一致
  const one = await fetchWithOrigin(segLines[0]);
  // ⚠️ **必须连带断言 ACAO。** Node 的 fetch **不执行 CORS** —— 只看 status 的话，
  //    「桶没配 CORS」时这条依然全绿（2026-10-03 实测踩过：浏览器直传全 403、
  //    播放器也取不到分片，而这里一直绿）。响应头里有没有 ACAO 才是
  //    浏览器能不能读这份响应的判据。
  check(
    "⚠️ 分片跨源可取到**且带 CORS 头**（没配桶 CORS 时这条必须红）",
    (one.status === 200 || one.status === 206) &&
      (one.acao === BROWSER_ORIGIN || one.acao === "*"),
    `status=${one.status} acao=${one.acao}`
  );
  check(
    "分片字节与上传的一致",
    one.bytes.equals(assets[segNames[0]]),
    `${one.bytes.length} vs ${assets[segNames[0]].length}`
  );

  // 拒绝路径
  const base = playUrl.split("?")[0];
  const isRejected = r => !r.text.trim().startsWith("#EXTM3U");
  check("无 token → 拒绝", isRejected(await fetchWithOrigin(base)));
  check(
    "伪造 token → 拒绝",
    isRejected(await fetchWithOrigin(`${base}?token=bad.jwt`))
  );
  const crossUrl = `${new URL(playUrl).origin}${new URL(playUrl).pathname.replace(/\/\d+$/, `/${ep2.episodeId}`)}${new URL(playUrl).search}`;
  check(
    "⚠️ 拿 A 集的 token 取 B 集 → 拒绝（eid 绑定）",
    isRejected(await fetchWithOrigin(crossUrl))
  );

  // ══════════ 二、浏览器里真的能播 ══════════
  console.log("\n═══ 二、浏览器播放 ═══");
  browser = await openBrowser();

  // ⚠️ 页面加载前挂钩 —— 这是「数据真的进了播放器」的唯一直接证据
  await browser.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `window.__mse={append:0,addSB:0};
      if (window.SourceBuffer) {
        const a=SourceBuffer.prototype.appendBuffer;
        SourceBuffer.prototype.appendBuffer=function(b){window.__mse.append++;return a.call(this,b);};
        if (window.MediaSource) {
          const c=MediaSource.prototype.addSourceBuffer;
          MediaSource.prototype.addSourceBuffer=function(m){window.__mse.addSB++;return c.call(this,m);};
        }
      }`
  });

  await browser.visit(
    {
      username: adminFixture.username,
      role: "SUPER_ADMIN",
      token: admin.token,
      permissions: admin.permissions
    },
    `/audit/dramas/${dramaId}`
  );

  // ── 打开第一集预览 ──
  const clicked = await browser.evaluate(
    `(()=>{const trs=[...document.querySelectorAll(".el-table__body-wrapper tbody tr")];
      const b=[...trs[0].querySelectorAll(".el-button")].find(x=>x.innerText.trim()==="预览");
      if(!b) return "NOT_FOUND"; b.click(); return "ok"})()`
  );
  check("待审集行上有「预览」按钮且点到了", clicked === "ok", String(clicked));
  // ⚠️ 必须等够：hls.js 要走完「解析播放列表 → 建 MediaSource → 取分片 → 解码」
  await browser.sleep(9000);

  const tickets = pickResponses(browser, "/preview");
  check(
    "⚠️ 打开一次预览只签**1 张票**（两个 watcher 各触发一次 load 就会是 2 —— 那会泄漏 hls 实例）",
    tickets.length === 1,
    JSON.stringify(tickets.map(t => `${t.status} ${t.url.slice(-20)}`))
  );

  const media = JSON.parse(
    await browser.evaluate(`(()=>{const v=document.querySelector(".el-dialog video");
      const m=window.__mse||{append:-1,addSB:-1};
      return JSON.stringify({append:m.append, addSB:m.addSB,
        readyState:v?.readyState??-1, videoWidth:v?.videoWidth??-1,
        srcKind:(v?.src||"").startsWith("blob:")?"blob(MSE)":(v?.src?"direct":"none")})})()`)
  );
  console.log("   播放状态:", JSON.stringify(media));

  check(
    "⚠️⚠️ 用的是 **hls.js**（src 是 blob:），不是原生分支",
    media.srcKind === "blob(MSE)",
    `srcKind=${media.srcKind} —— "direct" 说明走了 canPlayType 分支，而 Chrome 上那条路必然失败`
  );
  check(
    "⚠️⚠️ hls.js **真的把数据喂进了播放器**（appendBuffer 被调用）",
    media.append > 0,
    `appendBuffer=${media.append} addSourceBuffer=${media.addSB}`
  );
  check(
    "⚠️⚠️ 解码器**真的解出了画面**（readyState≥2 且 videoWidth>0）",
    media.readyState >= 2 && media.videoWidth > 0,
    JSON.stringify(media)
  );

  // 按下播放，验证画面真的推进
  const played = JSON.parse(
    await browser.evaluate(`(async()=>{
      const v=document.querySelector(".el-dialog video");
      if(!v) return JSON.stringify({err:"NO_VIDEO"});
      if(v.paused) { try { await v.play(); } catch(e){ return JSON.stringify({err:String(e).slice(0,120)}); } }
      await new Promise(r=>setTimeout(r,2500));
      return JSON.stringify({currentTime:v.currentTime, duration:v.duration, muted:v.muted,
        readyState:v.readyState, videoWidth:v.videoWidth})})()`)
  );
  console.log("   按下播放后:", JSON.stringify(played));
  check(
    "⚠️⚠️ 按下播放后**画面真的在推进**（currentTime > 0）",
    !played.err && played.currentTime > 0,
    JSON.stringify(played)
  );

  // ── 关闭后换一集（这条是泄漏修复的回归守卫）──
  console.log("\n═══ 三、换集（hls 实例泄漏的回归守卫）═══");
  await browser.evaluate(
    `(()=>{const b=[...document.querySelectorAll(".el-dialog .el-button")].find(x=>x.innerText.trim()==="关闭");b?.click();return "ok"})()`
  );
  await browser.sleep(1200);

  await browser.evaluate(
    `(()=>{const trs=[...document.querySelectorAll(".el-table__body-wrapper tbody tr")];
      const b=[...trs[1].querySelectorAll(".el-button")].find(x=>x.innerText.trim()==="预览");
      if(!b) return "NOT_FOUND"; b.click(); return "ok"})()`
  );
  await browser.sleep(9000);
  const allTickets = pickResponses(browser, "/preview");
  check(
    "⚠️ 换一集也只签 1 张新票（换集泄漏一个实例的话这里会多出来）",
    allTickets.length === 2,
    `累计 ${allTickets.length} 张`
  );

  const media2 = JSON.parse(
    await browser.evaluate(`(()=>{const v=document.querySelector(".el-dialog video");
      const m=window.__mse||{append:-1};
      const t=document.querySelector(".el-dialog__title")?.innerText||"";
      return JSON.stringify({append:m.append, title:t, readyState:v?.readyState??-1})})()`)
  );
  check(
    "弹窗标题切到了第 2 集",
    media2.title.includes("第 2 集"),
    JSON.stringify(media2.title)
  );
  check(
    "第 2 集也真的喂进了播放器（appendBuffer 继续增长）",
    media2.append > media.append,
    `${media.append} → ${media2.append}`
  );

  // 关闭后不该再有新的分片请求（实例确实销毁，不是只 pause）
  const respAfterClose = browser.responses.length;
  await browser.evaluate(
    `(()=>{const b=[...document.querySelectorAll(".el-dialog .el-button")].find(x=>x.innerText.trim()==="关闭");b?.click();return "ok"})()`
  );
  await browser.sleep(3000);
  check(
    "关闭后不再拉分片（hls 实例真的销毁了，不是只 pause）",
    browser.responses.length === respAfterClose,
    `${respAfterClose} → ${browser.responses.length}`
  );

  const corsFails = browser.failures.filter(f => f.cors);
  check(
    "全程没有 CORS 拦截",
    corsFails.length === 0,
    JSON.stringify(corsFails.slice(0, 3))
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
  await db.end();
}

process.exit(summary() ? 1 : 0);
