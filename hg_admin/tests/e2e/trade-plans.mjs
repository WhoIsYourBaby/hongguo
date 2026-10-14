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
  openDb,
  pickResponses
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
  const toolbar = await browser.evaluate(`(() => {
    const btn = [...document.querySelectorAll("button")]
      .find(b => b.textContent.trim().startsWith("新增"));
    return btn ? btn.textContent.trim() : null;
  })()`);
  check(
    "⭐ 超管能看到「新增」按钮",
    typeof toolbar === "string" && toolbar.includes("新增"),
    String(toolbar)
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
  await browser.sleep(800);

  check(
    "弹窗已打开",
    (await browser.evaluate(
      `Boolean(document.querySelector(".el-dialog"))`
    )) === true
  );
  await fillField("名称", VIP_NAME);
  await fillField("会员天数", 7);
  await fillField("价格", 9.9);
  await fillField("展示排序", 9999);
  await browser.sleep(300);
  check(
    "点到「确定」",
    (await browser.evaluate(clickDialogButton("确定"))) === "ok"
  );
  await browser.sleep(1800);

  const createdVip = await vipPlanRow(VIP_NAME);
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
    "写请求真的打到了 `POST /api/admin/trade/vip-plans`",
    pickResponses(browser, "/api/admin/trade/vip-plans").some(
      r => r.status === 200
    )
  );
  check(
    "列表里能看到新行（页面已刷新）",
    (await browser.evaluate(hasRow(VIP_NAME))) === true
  );

  // ────────────────────────── 超管：VIP 停用 / 再启用 ──────────────────────────

  check(
    "点到行内「停用」",
    (await browser.evaluate(clickRowButton(VIP_NAME, "停用"))) === "ok"
  );
  await browser.sleep(700);
  check(
    "启停有二次确认（确认框已弹出并点到确认）",
    (await browser.evaluate(confirmBox("停用"))) === "ok"
  );
  await browser.sleep(1800);

  const disabledVip = await vipPlanRow(VIP_NAME);
  check(
    "⭐⭐ VIP 停用**真的落库**",
    disabledVip?.status === "DISABLED",
    String(disabledVip?.status)
  );
  check(
    "启停打的是 `/status` 子路径",
    browser.requests.some(u =>
      /\/api\/admin\/trade\/vip-plans\/\d+\/status$/.test(u)
    ),
    browser.requests
      .filter(u => u.includes("vip-plans"))
      .slice(-3)
      .join(" | ")
  );
  check(
    "⚠️ 整轮没有出现过不带 `/status` 的 `PUT /vip-plans/:id`（那条是编辑，本期不做；写了也会被 whitelist 静默剥掉 status）",
    !browser.requests.some(u => /\/api\/admin\/trade\/vip-plans\/\d+$/.test(u)),
    browser.requests.filter(u => /vip-plans\/\d+$/.test(u)).join(" | ")
  );

  check(
    "点到行内「启用」",
    (await browser.evaluate(clickRowButton(VIP_NAME, "启用"))) === "ok"
  );
  await browser.sleep(700);
  await browser.evaluate(confirmBox("启用"));
  await browser.sleep(1800);
  const reEnabledVip = await vipPlanRow(VIP_NAME);
  check(
    "⭐ 再启用也能落库（停用过的套餐必须能重新启用 —— `b06` §七）",
    reEnabledVip?.status === "ENABLED",
    String(reEnabledVip?.status)
  );

  // ────────────────────────── 超管：金币新增 + 启停 ──────────────────────────

  await browser.visit(superAdmin, "/trade/plans?kind=coin");
  await browser.evaluate(`(() => {
    const btn = [...document.querySelectorAll("button")]
      .find(b => b.textContent.trim().startsWith("新增"));
    btn.click(); return "ok";
  })()`);
  await browser.sleep(800);
  await fillField("名称", COIN_NAME);
  await fillField("到账金币", 100);
  await fillField("赠送金币", 20);
  await fillField("价格", 6);
  await browser.sleep(300);
  await browser.evaluate(clickDialogButton("确定"));
  await browser.sleep(1800);

  const createdCoin = await coinPlanRow(COIN_NAME);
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

  check(
    "点到行内「停用」",
    (await browser.evaluate(clickRowButton(COIN_NAME, "停用"))) === "ok"
  );
  await browser.sleep(700);
  await browser.evaluate(confirmBox("停用"));
  await browser.sleep(1800);

  const disabledCoin = await coinPlanRow(COIN_NAME);
  check(
    "⭐⭐ 金币档位停用落库（**没有** `/coin-plans/:id/status` 路由，走 `PUT /coin-plans/:id`）",
    disabledCoin?.status === "DISABLED",
    String(disabledCoin?.status)
  );
  check(
    "⚠️ 没有打到不存在的 `/coin-plans/:id/status`",
    !browser.requests.some(u => /\/coin-plans\/\d+\/status$/.test(u))
  );
  check(
    "金币启停确实打到了 `PUT /coin-plans/:id`",
    browser.requests.some(u => /\/api\/admin\/trade\/coin-plans\/\d+$/.test(u)),
    browser.requests
      .filter(u => u.includes("coin-plans"))
      .slice(-3)
      .join(" | ")
  );

  // ────────────────────────── ADMIN：只读 ──────────────────────────

  await browser.visit(admin, "/trade/plans");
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
