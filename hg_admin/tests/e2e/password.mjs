/**
 * 批 6：修改密码 —— 登录后的**文字提示（不再跳转）**与改密表单本身。
 *
 * ## ⚠️ 这里验的是「提示」，不是「门禁」
 *
 * 服务端在 `passwordChangedAt IS NULL` 时下发 `mustChangePassword`，
 * 登录后**只弹一条 toast**（2026-10-12 起 —— 曾经会把人直接带到改密页，
 * 已按产品要求去掉）。全站也没有第二处拦截：路由守卫不查它、服务端没有
 * 任何接口拒绝请求、而且这个标志**不落盘**（`utils/auth.ts` 的
 * `setUserKey` 是白名单，把它丢了）—— 刷新之后前端连「该提示」都不知道。
 *
 * 所以这份测试**只验三件事**：
 *
 * 1. 登录后落在**首页**、并且**弹出一条文案正确的提示**（不跳转）；
 * 2. `/account-settings?tab=password` 这条**直达能力仍然可用**
 *    （只是不再由登录处理器使用）；
 * 3. 改密表单本身的校验与真实调用，以及「返回」的落点。
 *
 * 不验「绕不过去」—— 后者本来就不成立。哪天做成真门禁了，在这里补
 * 「绕过用例」。
 *
 * ⚠️ 用**真实登录表单**跑（含 canvas 客户端验证码）：注入登录态的话
 * 压根不经过登录处理器，这条提示根本不会出现 —— 那就测了个寂寞。
 */
import {
  api,
  createChecker,
  disableAdminFixture,
  ensureAdminFixture,
  envAdminCredentials,
  login,
  openBrowser,
  openDb
} from "./lib.mjs";

const { check, summary } = createChecker();
const { get } = api();

// 自建一个「首登强制改密」的超管夹具（password_changed_at = NULL），
// 不再依赖真实 superadmin 的初始密码。
const db = await openDb();
const envAdmin = envAdminCredentials();
const fixture = envAdmin
  ? null
  : await ensureAdminFixture(db, {
      username: "e2e_password_super",
      role: "SUPER_ADMIN",
      passwordChangedAtNull: true
    });
const credentials = envAdmin ?? fixture;
const ADMIN_USER = credentials.username;
const ADMIN_PASS = credentials.password;

const admin = await login(ADMIN_USER, ADMIN_PASS);
let browser = null;

try {
  // ── 服务端确实会下发这个标志 ──
  const me = await get("/api/admin/auth/me", admin.token);
  check(
    "服务端 /auth/me 带 mustChangePassword 字段",
    typeof me.data?.mustChangePassword === "boolean",
    JSON.stringify(me.data?.mustChangePassword)
  );
  /**
   * ⚠️ **前置条件：这个超管必须还在用初始密码。**
   *
   * 提示只在 `mustChangePassword === true` 时出现 —— 密码要是已经被改过，
   * 第一段的断言就会「因为压根没东西可测」而红。那与被测代码无关，
   * 所以在这里显式失败并说明原因，别留一条看不懂的红。
   */
  check(
    "前置成立：超管还在用初始密码（这就是提示的触发条件）",
    me.data?.mustChangePassword === true,
    JSON.stringify(me.data?.mustChangePassword)
  );

  browser = await openBrowser();

  // ══════════ 一、登录后只有文字提示 ══════════
  console.log("\n═══ 一、登录后只有文字提示（不跳转）═══");
  // ⚠️ **必须先清登录态** —— 否则路由守卫直接放行到首页，登录流程根本不走
  await browser.logout();
  await browser.send("Page.navigate", {
    url: `${process.env.HG_WEB_BASE ?? "http://localhost:8862"}/#/login`
  });
  await browser.sleep(5000);

  const hash = await browser.evaluate("location.hash");
  check("落在登录页", hash.includes("login"), hash);

  /**
   * ⚠️ 登录页有**客户端验证码**（`ReImageVerify` 画在 canvas 上，与
   * `useUserStoreHook().verifyCode` 比对）。它不是发给服务端的，
   * 但**校验是真的** —— 填错 `validate()` 不过、请求根本不发。
   *
   * 值在登录组件的 `setupState.imgCode` 里，从 DOM 的
   * `__vueParentComponent` 往上找。走的是**真实的表单提交路径**，
   * 不是绕过产品逻辑。
   */
  const imgCode = await browser.evaluate(`(()=>{
    let el=document.querySelector('.el-input__append')||document.querySelector('canvas')?.parentElement;
    let c=el?.__vueParentComponent, n=0;
    while(c && n<25){ const ss=c.setupState||{}; if('imgCode' in ss) return String(ss.imgCode); c=c.parent; n++; }
    return ""})()`);
  check(
    "读到客户端验证码（登录页确实是真实表单）",
    !!imgCode,
    JSON.stringify(imgCode)
  );

  await browser.evaluate(`(()=>{
    const set=(el,v)=>{const d=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,"value").set;d.call(el,v);el.dispatchEvent(new Event("input",{bubbles:true}));};
    const byPh=(ph)=>[...document.querySelectorAll("input")].find(i=>i.placeholder===ph);
    set(byPh("账号"),${JSON.stringify(ADMIN_USER)});
    set(byPh("密码"),${JSON.stringify(ADMIN_PASS)});
    set(byPh("验证码"),${JSON.stringify(imgCode)});
    const cb=document.querySelector('.el-checkbox__original'); if(cb && !cb.checked) cb.click();
    return "ok"})()`);
  await browser.sleep(500);
  await browser.evaluate(
    `(()=>{const b=[...document.querySelectorAll("button")].find(x=>x.innerText.trim()==="登录");b.click();return "ok"})()`
  );

  /**
   * ⚠️ **轮询，而不是 `sleep(7000)` 之后一次性读。**
   *
   * toast 只活 8 秒，而「登录请求 → `initRouter()` → `push` → 弹提示」的
   * 耗时不固定：睡死一个值要么太早（提示还没出来）、要么太晚（已经消失），
   * 两种都会让断言**假失败**。这里每 250ms 快照一次（落点 + 所有
   * `.el-message` 文案），两个断言各自等各自的。
   */
  const HINT = "初始密码";
  let afterLogin = "";
  let loginToast = "";
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    const snap = await browser.evaluate(
      `JSON.stringify({hash:location.hash,msg:[...document.querySelectorAll(".el-message")].map(e=>e.innerText).join(" | ")})`
    );
    /** ⚠️ `evaluate` 出错时回的是 `{__error}`，这一轮跳过就行，别抛 */
    if (typeof snap === "string") {
      try {
        const s = JSON.parse(snap);
        if (s.hash && !String(s.hash).includes("login")) afterLogin = s.hash;
        if (s.msg) loginToast = s.msg;
      } catch {
        /* 页面正在切换时可能读不稳，忽略这一轮 */
      }
    }
    if (afterLogin && loginToast.includes(HINT)) break;
    await browser.sleep(250);
  }

  console.log("   登录后 hash:", afterLogin);
  console.log("   提示:", JSON.stringify(loginToast));
  check(
    "⚠️ 登录后落在**首页** —— 不再被自动带去改密页",
    afterLogin.includes("/welcome") && !afterLogin.includes("account-settings"),
    afterLogin
  );
  check(
    "⚠️ 只弹一条 toast 提示「用的是初始密码」",
    loginToast.includes(HINT),
    JSON.stringify(loginToast)
  );
  /**
   * ⚠️ 文案必须**说清去哪改** —— 不再自动跳了，只写「请先修改」用户会
   * 找不到入口。这条断言钉的就是这一点（改文案时别把入口删掉）。
   */
  check(
    "⚠️ 提示里写明了入口（「修改密码」）",
    loginToast.includes("修改密码"),
    JSON.stringify(loginToast)
  );

  // ══════════ 一·补、直达改密页（能力保留）══════════
  console.log("\n═══ 一·补、直达改密页 ═══");
  /**
   * ⚠️ **`?tab=password` 仍然要能用** —— 去掉的只是「登录后自动跳」，
   * 不是这个能力本身。用**整页直达**验证（刷新/贴链接场景）：初次挂载
   * 也要落对 tab。
   *
   * ⚠️ 这条**不是**在复现登录跳转 —— 登录跳转已按产品要求去掉，
   * 见 `src/views/login/index.vue` 的注释。
   */
  await browser.send("Page.navigate", {
    url: `${process.env.HG_WEB_BASE ?? "http://localhost:8862"}/#/account-settings?tab=password`
  });
  await browser.sleep(6000);

  const onSettings = await browser.evaluate("location.hash");
  check(
    "直达 `/account-settings?tab=password` 仍可用（token 在 → 守卫放行）",
    String(onSettings).includes("account-settings") &&
      String(onSettings).includes("tab=password"),
    String(onSettings)
  );
  const pwInputs = await browser.evaluate(
    `document.querySelectorAll("input[type=password]").length`
  );
  check(
    "落点确实是改密表单（原/新/确认 三个框）",
    pwInputs === 3,
    String(pwInputs)
  );

  // ══════════ 二、表单校验 ══════════
  console.log("\n═══ 二、表单校验 ═══");
  const setPw = (idx, val) =>
    browser.evaluate(`(()=>{
      const i=[...document.querySelectorAll("input[type=password]")][${idx}];
      const d=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,"value").set;
      d.call(i,${JSON.stringify(val)});i.dispatchEvent(new Event("input",{bubbles:true}));
      i.dispatchEvent(new Event("blur",{bubbles:true}));return "ok"})()`);

  await setPw(0, ADMIN_PASS);
  await setPw(1, "12345678"); // 全是数字 —— 服务端的 all_digits 规则
  await setPw(2, "12345678");
  await browser.sleep(700);
  const weakErr = await browser.evaluate(
    `[...document.querySelectorAll(".el-form-item__error")].map(e=>e.innerText).join(" | ")`
  );
  check(
    "⚠️ 弱密码被**前端预检**拦下（全数字 —— 与服务端 `checkPassword` 同口径）",
    weakErr.includes("不能全是数字"),
    JSON.stringify(weakErr)
  );

  await setPw(1, "Abcd1234ef");
  await setPw(2, "Abcd9999ef");
  await browser.sleep(700);
  const mismatch = await browser.evaluate(
    `[...document.querySelectorAll(".el-form-item__error")].map(e=>e.innerText).join(" | ")`
  );
  check(
    "两次输入不一致被拦下（服务端没有这个字段，只能前端拦）",
    mismatch.includes("不一致"),
    JSON.stringify(mismatch)
  );

  // ══════════ 三、真实调用（故意用错的原密码）══════════
  console.log("\n═══ 三、真实调用 ═══");
  await setPw(0, "WrongOldPass123");
  await setPw(1, "Abcd1234ef");
  await setPw(2, "Abcd1234ef");
  await browser.sleep(500);
  await browser.evaluate(
    `(()=>{const b=[...document.querySelectorAll(".el-button")].find(x=>x.innerText.trim()==="保存");b.click();return "ok"})()`
  );
  await browser.sleep(2500);

  const pwCalls = browser.responses.filter(r =>
    r.url.includes("/auth/password")
  );
  check(
    "发出了改密请求",
    pwCalls.length > 0,
    JSON.stringify(pwCalls.map(c => c.status))
  );

  const toast = await browser.evaluate(
    `[...document.querySelectorAll(".el-message")].map(e=>e.innerText).join(" | ")`
  );
  console.log("   提示:", JSON.stringify(toast));
  check(
    "⚠️ 展示的是**服务端文案**（「原密码不正确」），不是前端编的",
    toast.includes("原密码不正确"),
    JSON.stringify(toast)
  );

  // ══════════ 四、左上角「返回」的落点 ══════════
  /**
   * ⚠️ 这一段守的是一个**用户报的「返回点了没反应」**。
   *
   * ## ⚠️ 触发条件 2026-10-12 变了（登录跳转没了）
   *
   * 旧版走到这里时页面**正是被登录处理器带过来的**，历史里的上一条是
   * `/login` —— 守卫会把「已登录却要进登录页」原样弹回来，旧代码
   * `router.go(-1)` 的结果是**地址栏一动不动**。
   *
   * 现在登录不再改道（见第一段），本段改覆盖**另一个死场景：整页直达 /
   * 刷新后**（`history.state.back` 是 `null`）—— `go(-1)` 要么什么都不做、
   * 要么把用户带出这个 SPA；正确落点同样是首页。
   *
   * ⚠️ `/login` 那条判据现在**只在单元测试里**（`tests/unit/back.test.ts`）
   * 守着：它是纯函数分支，登录跳转去掉之后这里**造不出**那条真实历史了
   * （除非哪天又把自动跳转加回来 —— 那时本段应还原成旧写法）。
   */
  console.log("\n═══ 四、左上角「返回」的落点 ═══");
  const histBefore = await browser.evaluate(
    `JSON.stringify({ back: history.state?.back ?? null, hash: location.hash })`
  );
  console.log("   点击前:", histBefore);
  /** ⚠️ `evaluate` 出错时回的是 `{__error}`，别让 `JSON.parse` 把失败变成「抛异常」 */
  const hist = typeof histBefore === "string" ? JSON.parse(histBefore) : {};
  check(
    "⚠️ 前置成立：这一条历史里**没有上一条**（整页直达 / 刷新后）",
    hist.back === null,
    histBefore
  );

  const backHit = await browser.evaluate(`(()=>{
    const box=document.querySelector(".pure-account-settings-menu");
    if(!box) return "no-menu";
    const el=[...box.querySelectorAll("div")].find(
      d=>String(d.className).includes("cursor-pointer") && d.innerText.trim()==="返回"
    );
    if(!el) return "not-found";
    el.click(); return "ok";
  })()`);
  check("找到并点到了左上角「返回」", backHit === "ok", String(backHit));
  await browser.sleep(2500);

  const afterBack = await browser.evaluate("location.hash");
  console.log("   点击后 hash:", afterBack);
  check(
    "⚠️ 点「返回」落到**首页**（旧代码在这里一动不动）",
    String(afterBack).includes("/welcome") &&
      !String(afterBack).includes("account-settings"),
    afterBack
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
  if (fixture?.id) await disableAdminFixture(db, fixture.id);
  await db.end();
}

process.exit(summary() ? 1 : 0);
