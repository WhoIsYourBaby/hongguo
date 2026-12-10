/**
 * 批 8：交易管理「套餐与档位」（`/#/trade/plans`）的**新增 + 启停**。
 *
 * 契约：`hg_server/docs/b06-trade.md` §二（读 ADMIN+ / 写仅超管）、§5.1
 * （只能停用不能删除）；`hg_admin` 本仓 `src/views/trade/plans/index.vue`。
 *
 * ## 断言的是**结果**，不是过程
 *
 * 「发出了一条 POST」不算通过（`README.md` 铁律 2）：每步都拿
 * **数据库里的行**收口 —— 价格真的是 990 分、状态真的变成 DISABLED。
 * 因为踩过的最贵的坑正是「请求全绿，而东西一个字节没变」
 * （VIP 启停若打到 `PUT /vip-plans/:id`，`whitelist` 会剥掉 status，
 * 接口回 `{code:0}` 而那一行没动 —— 本套件就是为了让这条路径当场变红）。
 *
 * ## 本期不做编辑，所以还断「没有编辑入口」
 *
 * 服务端有两条编辑接口，接上只需要十几行 —— 正因为太容易，
 * 这里同时断「页面上找不到编辑按钮」与「整轮操作里没有出现过不带
 * `/status` 的 `PUT /vip-plans/:id`」。
 *
 * ## 夹具
 *
 * 自建超管与 ADMIN（`lib.mjs` 的默认口令是过期的，且我们需要**两个角色**），
 * 自建的两张套餐行在 `finally` 里按 id 删净（它们没有订单，没有外键指进来）。
 * ⚠️ 两个夹具管理员会留下 `admin_operation_log` 行（`adminUserId` 是 Restrict
 * 外键，审计表 append-only）—— 所以**不删账号**，按本目录既定做法
 * 「置为 DISABLED + 打乱密码」，用户名固定，反复跑不堆积。
 */
import path from "node:path";
import {
  SERVER_ROOT,
  createChecker,
  login,
  openBrowser,
  openDb
} from "./lib.mjs";

const { check, summary } = createChecker();

const suffix = Date.now().toString(36);
const VIP_NAME = `E2E会员_${suffix}`;
const COIN_NAME = `E2E金币_${suffix}`;
const SUPER_NAME = "e2e_trade_plans_super";
const ADMIN_NAME = "e2e_trade_plans_admin";
const FIXTURE_PASS = "TradePlan12345";

let db = null;
let browser = null;
const superId = { v: 0 };
const adminId = { v: 0 };
const vipPlanIds = [];
const coinPlanIds = [];

/** 绕过 Vue 的输入框赋值：直接用原型上的 setter + 原生事件 */
const fill = (label, value) => `(() => {
  const items = [...document.querySelectorAll(".el-dialog .el-form-item")];
  const item = items.find(i =>
    (i.querySelector(".el-form-item__label")?.textContent ?? "").trim().startsWith(${JSON.stringify(label)})
  );
  if (!item) return "no-item";
  const input = item.querySelector("input");
  if (!input) return "no-input";
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(input, ${JSON.stringify(String(value))});
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
  input.dispatchEvent(new Event("blur", { bubbles: true }));
  return "ok";
})()`;

const clickDialogButton = text => `(() => {
  const btn = [...document.querySelectorAll(".el-dialog__footer button")]
    .find(b => b.textContent.trim() === ${JSON.stringify(text)});
  if (!btn) return "no-btn";
  btn.click();
  return "ok";
})()`;

const clickRowButton = (rowText, btnText) => `(() => {
  const rows = [...document.querySelectorAll(".el-table__body tbody tr")];
  const row = rows.find(r => r.textContent.includes(${JSON.stringify(rowText)}));
  if (!row) return "no-row";
  const btn = [...row.querySelectorAll("button")]
    .find(b => b.textContent.trim() === ${JSON.stringify(btnText)});
  if (!btn) return "no-btn";
  btn.click();
  return "ok";
})()`;

const hasRow = rowText => `(() => {
  const rows = [...document.querySelectorAll(".el-table__body tbody tr")];
  return rows.some(r => r.textContent.includes(${JSON.stringify(rowText)}));
})()`;

/** 点确认框上的动作按钮（`ElMessageBox` 的文案由页面给） */
const confirmBox = text => `(() => {
  const box = document.querySelector(".el-message-box");
  if (!box) return "no-box";
  const btn = [...box.querySelectorAll("button")]
    .find(b => b.textContent.trim() === ${JSON.stringify(text)});
  if (!btn) return "no-confirm";
  btn.click();
  return "ok";
})()`;

/**
 * 轮询直到 `fetch()` 返回真值，超时返回 `null`。
 *
 * 用来把**固定 sleep** 换成**结果驱动**的等待 —— 实测教训：
 * `run.sh` 只等 index.html 可达，**不等 vite 把整个 app 编译完**，
 * 所以单独跑本套件时首次导航可能远超 `visit()` 的 6.5s settle。
 * 固定 sleep 的表现是「页面上一个按钮都没有」的假红，而且慢机器上必 flaky。
 *
 * 优先拿**数据库里的行**当条件（本仓铁律 2：断结果，不断过程）。
 */
async function waitForValue(fetch, { timeout = 25000, step = 500 } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const v = await fetch();
    if (v) return v;
    if (Date.now() > deadline) return null;
    await browser.sleep(step);
  }
}

/** 等一个 DOM 条件成立（元素出现 / 文案出现这类，只能看 DOM） */
async function waitForDom(expr, { timeout = 25000, step = 400 } = {}) {
  const hit = await waitForValue(
    async () => ((await browser.evaluate(expr)) === true ? true : null),
    { timeout, step }
  );
  return hit === true;
}

/** 等某张表里出现指定名字的行 —— **断结果**的等待条件 */
const waitForRow = fetch => waitForValue(fetch);

/** “页面上有「新增」按钮” —— 它同时证明路由已挂载、权限门控已生效 */
const CREATE_BUTTON_READY = `[...document.querySelectorAll("button")].some(b =>
  b.textContent.trim().startsWith("新增")
)`;

/** 弹窗里的表单项已渲染（`destroy-on-close` 下关闭即消失，比判 display 稳） */
const DIALOG_FORM_READY = `Boolean(document.querySelector(".el-dialog .el-form-item input"))`;

/** `ElMessageBox` 确认框已弹出 */
const MSGBOX_OPEN = `Boolean(document.querySelector(".el-message-box"))`;

/**
 * 某一行内是否存在指定文案的按钮。
 *
 * ⚠️ **必须用它等 UI 跟上**：`fetchList()` 是异步的，**数据库已经翻转
 * ≠ 列表已经重渲染** —— 不等就会点到「文案还没换」的旧按钮
 * （症状是 `clickRowButton` 返回 `no-btn`，看起来像按钮没渲染）。
 */
const rowButton = (rowText, btnText) => `(() => {
  const rows = [...document.querySelectorAll(".el-table__body tbody tr")];
  const row = rows.find(r => r.textContent.includes(${JSON.stringify(rowText)}));
  if (!row) return false;
  return [...row.querySelectorAll("button")].some(b => b.textContent.trim() === ${JSON.stringify(btnText)});
})()`;

/**
 * 填一个表单项，并**断言它真的被填上了**。
 *
 * ⚠️ 原计划这里是 `await browser.evaluate(fill(...))` 而**丢弃返回值** ——
 * `fill` 认不出表单项时返回 `"no-item"`，脚本会继续跑，然后在
 * 「落库为空」那一条上失败，报错点离真正原因（label 文案改了 / 选择器不匹配）
 * 很远。填错字段还可能在提交时被表单校验拦住，表现为「点了确定没反应」。
 */
async function fillField(label, value) {
  const r = await browser.evaluate(fill(label, value));
  check(`表单项「${label}」已填上`, r === "ok", String(r));
}

/**
 * 读回库里的行 —— **断结果**的落点。
 *
 * ⚠️ 两张表的列不一样（`vip_plan` 没有 `coin_amount`），所以拆成两个函数；
 * 合成一个「按 table 查同样几列」的会在另一张表上直接 SQL 报错。
 */
async function vipPlanRow(name) {
  const [row] = await db.query(
    "SELECT id, price_cents, days, status FROM vip_plan WHERE name = ? ORDER BY id DESC LIMIT 1",
    [name]
  );
  return row ?? null;
}

async function coinPlanRow(name) {
  const [row] = await db.query(
    "SELECT id, price_cents, coin_amount, bonus_coin, status FROM coin_plan WHERE name = ? ORDER BY id DESC LIMIT 1",
    [name]
  );
  return row ?? null;
}

try {
  // ────────────────────────── 夹具 ──────────────────────────

  db = await openDb();
  const bcrypt = (
    await import(path.join(SERVER_ROOT, "node_modules/bcryptjs/index.js"))
  ).default;

  for (const [name, role, slot] of [
    [SUPER_NAME, "SUPER_ADMIN", superId],
    [ADMIN_NAME, "ADMIN", adminId]
  ]) {
    const hash = await bcrypt.hash(FIXTURE_PASS, 10);
    await db.query(
      "INSERT INTO admin_user (username, password_hash, nickname, role, status) VALUES (?, ?, ?, ?, 'ACTIVE') ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash), role = VALUES(role), status = 'ACTIVE'",
      [name, hash, `E2E trade fixture`, role]
    );
    const [row] = await db.query(
      "SELECT id FROM admin_user WHERE username = ?",
      [name]
    );
    slot.v = Number(row.id);
  }
  check("夹具：超管与 ADMIN 账号已就绪", superId.v > 0 && adminId.v > 0);

  const superAdmin = await login(SUPER_NAME, FIXTURE_PASS);
  const admin = await login(ADMIN_NAME, FIXTURE_PASS);
  check(
    "超管权限里含 `plan:write`（前端 `can('tradePlanWrite')` 的依据）",
    superAdmin.permissions.includes("plan:write"),
    superAdmin.permissions.join(",")
  );
  check(
    "⚠️ ADMIN 权限里**没有** `plan:write`（否则他会看见点了必 20102 的按钮）",
    !admin.permissions.includes("plan:write")
  );

  browser = await openBrowser();

  // ────────────────────────── 超管：VIP 新增 ──────────────────────────

  await browser.visit(superAdmin, "/trade/plans");
  // ⚠️ 先等页面**真的挂载**（冷启动时 vite 要现编译整个 app，可能远超
  //    visit() 的 6.5s settle），再断言按钮 —— 否则会得到「一个按钮都没有」的假红。
  check(
    "⭐ 超管能看到「新增」按钮（等页面挂载后才断言）",
    (await waitForDom(CREATE_BUTTON_READY)) === true
  );
  check(
    "⚠️ 页面上**没有**任何「编辑」入口（本期不做编辑）",
    (await browser.evaluate(`
      [...document.querySelectorAll('button, a, [role=menuitem], .el-dropdown-menu__item')]
        .every(n => !n.textContent.includes("编辑"))
    `)) === true,
    "⚠️ 只扫 button 会漏掉 el-dropdown-item / <a> / 图标按钮形态的编辑入口 —— 那正是本仓静默入口事故的形态"
  );

  await browser.evaluate(`(() => {
    const btn = [...document.querySelectorAll("button")]
      .find(b => b.textContent.trim().startsWith("新增"));
    btn.click(); return "ok";
  })()`);
  check(
    "新增弹窗已打开（表单已渲染）",
    (await waitForDom(DIALOG_FORM_READY)) === true
  );

  await fillField("名称", VIP_NAME);
  await fillField("会员天数", 7);
  await fillField("价格", 9.9);
  await fillField("展示排序", 9999);
  check(
    "点到「确定」",
    (await browser.evaluate(clickDialogButton("确定"))) === "ok"
  );

  // ⚠️ 等**数据库里的行**出现，而不是 sleep(1800)：它同时覆盖
  //    「请求快慢」与「服务端真的写成功了吗」，慢机器上也不会 flaky。
  const createdVip = await waitForRow(() => vipPlanRow(VIP_NAME));
  check(
    "⭐ 新增的 VIP 套餐真的落库了",
    Boolean(createdVip),
    JSON.stringify(createdVip)
  );
  check(
    "⭐ 9.9 元存成 **990 分**（元→分换算正确）",
    createdVip?.price_cents === 990,
    String(createdVip?.price_cents)
  );
  check(
    "天数按输入的 7 落库",
    createdVip?.days === 7,
    String(createdVip?.days)
  );
  check(
    "初始状态默认 ENABLED",
    createdVip?.status === "ENABLED",
    String(createdVip?.status)
  );
  if (createdVip) vipPlanIds.push(createdVip.id);

  check(
    "⭐ 创建走的是 `POST /api/admin/trade/vip-plans`（方法 + 路径都钉住）",
    browser.requestLog.some(
      r => r.method === "POST" && r.url.endsWith("/api/admin/trade/vip-plans")
    ),
    browser.requestLog
      .filter(r => r.url.includes("vip-plans"))
      .slice(-3)
      .map(r => `${r.method} ${r.url}`)
      .join(" | ")
  );
  check(
    "列表里能看到新行（页面已刷新）",
    (await waitForDom(hasRow(VIP_NAME))) === true
  );

  // ────────────────────────── 超管：VIP 停用 / 再启用 ──────────────────────────

  check(
    "点到行内「停用」",
    (await browser.evaluate(clickRowButton(VIP_NAME, "停用"))) === "ok"
  );
  check("启停前弹出了二次确认", (await waitForDom(MSGBOX_OPEN)) === true);
  check("已点到确认", (await browser.evaluate(confirmBox("停用"))) === "ok");

  const disabledVip = await waitForRow(async () => {
    const r = await vipPlanRow(VIP_NAME);
    return r?.status === "DISABLED" ? r : null;
  });
  check(
    "⭐⭐ VIP 停用**真的落库**",
    disabledVip?.status === "DISABLED",
    String(disabledVip?.status)
  );
  check(
    "启停打的是 `PUT /vip-plans/:id/status`（方法 + 路径都钉住）",
    browser.requestLog.some(
      r =>
        r.method === "PUT" &&
        /\/api\/admin\/trade\/vip-plans\/\d+\/status$/.test(r.url)
    ),
    browser.requestLog
      .filter(r => r.url.includes("vip-plans"))
      .slice(-3)
      .map(r => `${r.method} ${r.url}`)
      .join(" | ")
  );
  check(
    "⚠️ 整轮没有出现过 `PUT /vip-plans/:id`（编辑语义，本期不做；写了也会被 whitelist 静默剥掉 status）",
    !browser.requestLog.some(
      r =>
        r.method === "PUT" && /\/api\/admin\/trade\/vip-plans\/\d+$/.test(r.url)
    ),
    browser.requestLog
      .filter(r => /vip-plans\/\d+$/.test(r.url))
      .map(r => `${r.method} ${r.url}`)
      .join(" | ")
  );

  // A7：把筛选切到「禁用」—— **停用过的套餐必须仍然看得见**，
  // 否则运营没法确认「哪个套餐已经停用、不要再报了」（`b06` §5.1，
  // 也是这个页面存在的理由）。这一步同时替我们等到了列表重渲染。
  await browser.visit(superAdmin, "/trade/plans?kind=vip&status=DISABLED");
  check(
    "⭐ 筛选「禁用」后，停用过的套餐仍可见（管理端口径：不带 status 返回全部）",
    (await waitForDom(rowButton(VIP_NAME, "启用"))) === true
  );
  check(
    "点到行内「启用」",
    (await browser.evaluate(clickRowButton(VIP_NAME, "启用"))) === "ok"
  );
  check("启用确认框已弹出", (await waitForDom(MSGBOX_OPEN)) === true);
  check(
    "已点到确认（启用）",
    (await browser.evaluate(confirmBox("启用"))) === "ok"
  );
  const reEnabledVip = await waitForRow(async () => {
    const r = await vipPlanRow(VIP_NAME);
    return r?.status === "ENABLED" ? r : null;
  });
  check(
    "⭐ 再启用也能落库（停用过的套餐必须能重新启用 —— `b06` §七）",
    reEnabledVip?.status === "ENABLED",
    String(reEnabledVip?.status)
  );

  // ────────────────────────── 超管：金币新增 + 启停 ──────────────────────────

  await browser.visit(superAdmin, "/trade/plans?kind=coin");
  check(
    "金币 tab 已挂载（「新增」按钮出现）",
    (await waitForDom(CREATE_BUTTON_READY)) === true
  );
  await browser.evaluate(`(() => {
    const btn = [...document.querySelectorAll("button")]
      .find(b => b.textContent.trim().startsWith("新增"));
    btn.click(); return "ok";
  })()`);
  check(
    "金币弹窗已打开（表单已渲染）",
    (await waitForDom(DIALOG_FORM_READY)) === true
  );
  await fillField("名称", COIN_NAME);
  await fillField("到账金币", 100);
  await fillField("赠送金币", 20);
  await fillField("价格", 6);
  await browser.evaluate(clickDialogButton("确定"));

  const createdCoin = await waitForRow(() => coinPlanRow(COIN_NAME));
  check(
    "金币档位新增落库（金币数**不除 100**）",
    createdCoin?.coin_amount === 100 && createdCoin?.bonus_coin === 20,
    JSON.stringify(createdCoin)
  );
  check(
    "金币档位价格 6 元 = 600 分",
    createdCoin?.price_cents === 600,
    String(createdCoin?.price_cents)
  );
  if (createdCoin) coinPlanIds.push(createdCoin.id);

  // ⚠️ 同理：库里有了这一行 ≠ 列表渲染出来（`onCreated` 里的 `fetchList()` 是异步的）
  check(
    "金币新行已渲染出来（行内是「停用」按钮）",
    (await waitForDom(rowButton(COIN_NAME, "停用"))) === true
  );
  check(
    "点到行内「停用」",
    (await browser.evaluate(clickRowButton(COIN_NAME, "停用"))) === "ok"
  );
  check("确认框已弹出", (await waitForDom(MSGBOX_OPEN)) === true);
  check("已点到确认", (await browser.evaluate(confirmBox("停用"))) === "ok");

  const disabledCoin = await waitForRow(async () => {
    const r = await coinPlanRow(COIN_NAME);
    return r?.status === "DISABLED" ? r : null;
  });
  check(
    "⭐⭐ 金币档位停用落库（**没有** `/coin-plans/:id/status` 路由，走 `PUT /coin-plans/:id`）",
    disabledCoin?.status === "DISABLED",
    String(disabledCoin?.status)
  );
  check(
    "⚠️ 没有打到不存在的 `/coin-plans/:id/status`",
    !browser.requestLog.some(r => /\/coin-plans\/\d+\/status$/.test(r.url))
  );
  check(
    "金币启停确实打到了 `PUT /coin-plans/:id`（方法 + 路径都钉住）",
    browser.requestLog.some(
      r =>
        r.method === "PUT" &&
        /\/api\/admin\/trade\/coin-plans\/\d+$/.test(r.url)
    ),
    browser.requestLog
      .filter(r => r.url.includes("coin-plans"))
      .slice(-3)
      .map(r => `${r.method} ${r.url}`)
      .join(" | ")
  );

  // ────────────────────────── ADMIN：只读 ──────────────────────────

  await browser.visit(admin, "/trade/plans");
  check(
    "ADMIN 页面已挂载（列表渲染出来）",
    (await waitForDom(`Boolean(document.querySelector(".el-table"))`)) === true
  );
  const adminUi = await browser.evaluate(`(() => {
    const buttons = [...document.querySelectorAll("button")].map(b => b.textContent.trim());
    // ⚠️ 与超管那侧同口径：编辑入口不只看 button，还要扫下拉项 / 链接
    const clickables = [...document.querySelectorAll(
      "button, a, [role=menuitem], .el-dropdown-menu__item"
    )].map(n => n.textContent);
    return {
      hasTable: Boolean(document.querySelector(".el-table")),
      hasCreate: buttons.some(t => t.startsWith("新增")),
      hasEdit: clickables.some(t => t.includes("编辑")),
      hasToggle: buttons.some(t => t === "停用" || t === "启用")
    };
  })()`);
  check(
    "ADMIN 能看到列表（读口径 ADMIN+ 没被收掉）",
    adminUi?.hasTable === true,
    JSON.stringify(adminUi)
  );
  check(
    "⚠️ ADMIN **看不到**「新增」按钮",
    adminUi?.hasCreate === false,
    JSON.stringify(adminUi)
  );
  check(
    "⚠️ ADMIN 看不到操作列的「停用 / 启用」（也没有「编辑」）",
    adminUi?.hasEdit === false && adminUi?.hasToggle === false,
    JSON.stringify(adminUi)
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
  if (db) {
    // 自建套餐行没有订单、也没有外键指进来 → 可以删净
    // （⚠️ 这是测试清理，**不是**产品路径：平台没有删除套餐的接口）
    if (vipPlanIds.length) {
      await db.query("DELETE FROM vip_plan WHERE id IN (?)", [vipPlanIds]);
    }
    if (coinPlanIds.length) {
      await db.query("DELETE FROM coin_plan WHERE id IN (?)", [coinPlanIds]);
    }
    // ⚠️ 审计表 append-only：夹具管理员留下了 admin_operation_log 行
    //    （adminUserId 是 Restrict 外键），所以只能置 DISABLED + 打乱密码
    for (const id of [superId.v, adminId.v]) {
      if (id) {
        await db.query(
          "UPDATE admin_user SET status = 'DISABLED', password_hash = ? WHERE id = ?",
          [`disabled-by-e2e-${Date.now()}`, id]
        );
      }
    }
    await db.end();
  }
}

process.exit(summary() ? 1 : 0);
