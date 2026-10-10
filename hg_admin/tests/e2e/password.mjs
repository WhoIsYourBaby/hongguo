/**
 * 批 6：修改密码 —— 登录后的**引导跳转**与改密表单本身。
 *
 * ## ⚠️ 这里验的是「引导」，不是「门禁」
 *
 * 服务端在 `passwordChangedAt IS NULL` 时下发 `mustChangePassword`，
 * 登录后会被带到改密页。但**全站没有第二处拦截**：路由守卫不查它、
 * 服务端没有任何接口拒绝请求、而且这个标志**不落盘**
 * （`utils/auth.ts` 的 `setUserKey` 是白名单，把它丢了）——
 * 刷新之后前端连「该强制」都不知道。
 *
 * 所以这份测试**只验「登录后落在改密页」**，不验「绕不过去」——
 * 后者本来就不成立。哪天做成真门禁了，在这里补「绕过用例」。
 *
 * ⚠️ 用**真实登录表单**跑（含 canvas 客户端验证码）：注入登录态的话
 * 压根不经过登录处理器，这个跳转根本不会发生 —— 那就测了个寂寞。
 */
import {
  api,
  createChecker,
  login,
  openBrowser,
  ADMIN_USER,
  ADMIN_PASS
} from "./lib.mjs";

const { check, summary } = createChecker();
const { get } = api();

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

  browser = await openBrowser();

  // ══════════ 一、登录后的引导跳转 ══════════
  console.log("\n═══ 一、登录后的引导跳转 ═══");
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
  await browser.sleep(7000);

  const afterLogin = await browser.evaluate("location.hash");
  console.log("   登录后 hash:", afterLogin);
  check(
    "⚠️ 登录后落在**改密页**（不是首页）",
    afterLogin.includes("account-settings") &&
      afterLogin.includes("tab=password"),
    afterLogin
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
   * 走到这里时页面**正是被登录处理器带过来的**（`push` 到
   * `/account-settings?tab=password`）—— 也就是说历史里的上一条是
   * `/login`，而守卫会把「已登录却要进登录页」原样弹回来：
   * 旧代码 `router.go(-1)` 的结果是**地址栏一动不动**。
   *
   * 这条**只能在这里测**：它依赖真实的浏览器历史与真实的登录跳转，
   * 单元测试（`tests/unit/back.test.ts`）只测得到判断本身。
   * 也正因为要真登录，注入登录态的 `browser.visit()` 不行 ——
   * 那条路压根不经过登录处理器，`history.state.back` 不会是 `/login`。
   */
  console.log("\n═══ 四、左上角「返回」的落点 ═══");
  const histBefore = await browser.evaluate(
    `JSON.stringify({ back: history.state?.back ?? null, hash: location.hash })`
  );
  console.log("   点击前:", histBefore);
  /** ⚠️ `evaluate` 出错时回的是 `{__error}`，别让 `JSON.parse` 把失败变成「抛异常」 */
  const hist = typeof histBefore === "string" ? JSON.parse(histBefore) : {};
  check(
    "⚠️ 前置成立：历史里上一条**就是登录页**（这正是 bug 的触发条件）",
    hist.back === "/login",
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
}

process.exit(summary() ? 1 : 0);
