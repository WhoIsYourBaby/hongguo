/**
 * 批 7：C 端用户管理（`/#/account/users`）的**重置密码**入口。
 *
 * 契约：`hg_server/docs/b05-user.md` §5.11、`hg_admin/docs/specs/account_users.yaml` v1.2。
 *
 * ## 为什么需要浏览器
 *
 * 服务端的链路已由 `hg_server/test/admin-user.e2e-spec.ts` 覆盖（真 MySQL，
 * 验到「旧密码失效 / 新密码可登录 / 审计脱敏」）。**这里验的是另一半**：
 * 按钮真的在、点了真的打开弹窗、弹窗里的提交真的打到那个接口 ——
 * 这些 typecheck 与单测一条都抓不到（`v-perms` 加在 Fragment 根上会是
 * 空操作、事件没接上会「点了没反应」，都属于本仓历史上的真实事故）。
 *
 * ## 断言的是**结果**，不是过程
 *
 * 「发出了一条 PUT」不算通过；要断到
 * 「用新密码能登录、用旧密码登不进来」—— 过程全绿而结果没变的坑见 `README.md` 铁律 2。
 *
 * ## 夹具
 *
 * **自己造，不依赖仓库外的口令**：直接 `INSERT` 一个超管与一个 C 端用户
 * （不走注册接口 —— 不依赖 `register_enabled`、邀请码与限流），`finally` 里按 id 删净。
 *
 * ⚠️ `lib.mjs` 里 `ADMIN_USER/ADMIN_PASS` 的默认值是**过期的**（密码早改过），
 * 所以本文件默认自建超管；要用现成账号就设 `HG_ADMIN_USER` / `HG_ADMIN_PASS`。
 *
 * ⚠️ **自建超管不能删**：它会留下 `admin_operation_log` 行，而
 * `adminUserId` 是 Restrict 外键；审计表 append-only，**绝不 DELETE**
 * （`README.md` 与工作区约定）。按本目录既定做法把它
 * **「恢复成 DISABLED」** 并打乱密码 —— 用户名固定，反复跑不堆积。
 */
import path from "node:path";
import {
  ADMIN_PASS,
  ADMIN_USER,
  SERVER_ROOT,
  api,
  createChecker,
  login,
  openBrowser,
  openDb,
  pickRequests
} from "./lib.mjs";

const { check, summary } = createChecker();
const { post } = api();

const suffix = Date.now().toString(36);
const USERNAME = `ui_reset_${suffix}`;
const OLD_PASS = "UiOld12345";

/** 自建超管（用环境变量给了现成账号时就不建） */
const useEnvAdmin = Boolean(process.env.HG_ADMIN_USER);
/** ⚠️ 固定用户名：与「置为 DISABLED 而非删除」配套，避免每次跑都堆一个账号 */
const ADMIN_NAME = "e2e_users_reset_admin";
const ADMIN_FIXTURE_PASS = "UiAdmin12345";

let userId = 0;
let adminId = 0;
let browser = null;
let db = null;

const loginCode = async password => {
  const res = await post("/api/user/auth/login", {
    username: USERNAME,
    password
  });
  return res.code;
};

try {
  // ────────────────────────── 前置 ──────────────────────────

  db = await openDb();
  /**
   * ⚠️ 跨仓取 bcrypt（与 `openDb` 取 mariadb 同一手法）：
   *    本仓不依赖 bcryptjs，而夹具必须写一个**真能登录**的哈希。
   */
  const bcrypt = (
    await import(path.join(SERVER_ROOT, "node_modules/bcryptjs/index.js"))
  ).default;

  if (!useEnvAdmin) {
    const hash = await bcrypt.hash(ADMIN_FIXTURE_PASS, 10);
    await db.query(
      "INSERT INTO admin_user (username, password_hash, nickname, role, status) VALUES (?, ?, ?, 'SUPER_ADMIN', 'ACTIVE') ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash), role = 'SUPER_ADMIN', status = 'ACTIVE'",
      [ADMIN_NAME, hash, `UI admin fixture`]
    );
    const [row] = await db.query(
      "SELECT id FROM admin_user WHERE username = ?",
      [ADMIN_NAME]
    );
    adminId = Number(row.id);
    check("夹具：临时超管已就绪（upsert）", adminId > 0, String(adminId));
  }

  const admin = await login(
    useEnvAdmin ? ADMIN_USER : ADMIN_NAME,
    useEnvAdmin ? ADMIN_PASS : ADMIN_FIXTURE_PASS
  );
  check(
    "超管登录成功（前置）",
    Boolean(admin.token) && admin.role === "SUPER_ADMIN",
    admin.role
  );

  const userHash = await bcrypt.hash(OLD_PASS, 10);
  const insertedUser = await db.query(
    "INSERT INTO user (username, password_hash, nickname, status, created_at) VALUES (?, ?, ?, 'ACTIVE', NOW())",
    [USERNAME, userHash, `UI ${suffix}`]
  );
  userId = Number(insertedUser.insertId);
  check("夹具：C 端用户已建好", userId > 0, String(userId));
  check("前置：旧密码可以用", (await loginCode(OLD_PASS)) === 0);

  // ────────────────────────── 浏览器 ──────────────────────────

  browser = await openBrowser();
  // 带上 keyword，直接落到目标那一行（页面开了 syncQueryToUrl）
  await browser.visit(admin, `/account/users?keyword=${USERNAME}`);

  const rowFound = await browser.evaluate(`(() => {
    const rows = [...document.querySelectorAll(".el-table__body tbody tr")];
    return rows.some(r => r.textContent.includes(${JSON.stringify(USERNAME)}));
  })()`);
  check(
    "目标用户在列表里（列表渲染正常）",
    rowFound === true,
    String(rowFound)
  );

  const btnState = await browser.evaluate(`(() => {
    const rows = [...document.querySelectorAll(".el-table__body tbody tr")];
    const row = rows.find(r => r.textContent.includes(${JSON.stringify(USERNAME)}));
    if (!row) return { found: false };
    const btn = [...row.querySelectorAll("button")].find(b =>
      b.textContent.includes("重置密码")
    );
    if (!btn) return { found: true, btn: false };
    return { found: true, btn: true, disabled: btn.disabled };
  })()`);
  check(
    "行内有「重置密码」按钮",
    btnState?.btn === true,
    JSON.stringify(btnState)
  );
  check(
    "ACTIVE 用户的按钮可点（未被误置灰）",
    btnState?.disabled === false,
    JSON.stringify(btnState)
  );

  // 点开弹窗
  const opened = await browser.evaluate(`(() => {
    const rows = [...document.querySelectorAll(".el-table__body tbody tr")];
    const row = rows.find(r => r.textContent.includes(${JSON.stringify(USERNAME)}));
    const btn = row && [...row.querySelectorAll("button")].find(b =>
      b.textContent.includes("重置密码")
    );
    if (!btn) return "no-btn";
    btn.click();
    return "ok";
  })()`);
  check("点到「重置密码」", opened === "ok", String(opened));
  await browser.sleep(1200);

  const dialog = await browser.evaluate(`(() => {
    const dlg = document.querySelector(".el-dialog");
    if (!dlg) return { open: false };
    const text = dlg.textContent;
    const input = dlg.querySelector("input[type=password]");
    return {
      open: true,
      // ⚠️ 必须写明「不会让已登录的会话失效」—— 写成止损手段会误导超管
      warnsNoKill: text.includes("不会") && text.includes("会话失效"),
      pointsToBan: text.includes("封禁"),
      hasInput: Boolean(input),
      // ⚠️ 默认值必须是**已填好的合规密码**（空输入框时代：运营现场现编，
      //    编出 12345678 才被 21206 拒）
      prefilled: input ? input.value : ""
    };
  })()`);
  check("弹窗已打开", dialog?.open === true, JSON.stringify(dialog));
  check(
    "弹窗写明「重置不会让会话失效」",
    dialog?.warnsNoKill === true,
    JSON.stringify(dialog)
  );
  check(
    "弹窗把止损指向「封禁」",
    dialog?.pointsToBan === true,
    JSON.stringify(dialog)
  );
  check("弹窗有密码输入框", dialog?.hasInput === true, JSON.stringify(dialog));

  // 默认值合规性（服务端的规则：≥8 位、不能全是数字、普通 ASCII）
  const prefilled = String(dialog?.prefilled ?? "");
  check(
    "⭐ 新密码输入框**默认已填好**（不再是空的）",
    prefilled.length > 0,
    `"${prefilled}"`
  );
  check("⭐ 默认值 ≥8 位", prefilled.length >= 8, `长度 ${prefilled.length}`);
  check(
    "⭐ 默认值不是全数字（全数字会被服务端 21206 拒）",
    prefilled.length > 0 && !/^\d+$/.test(prefilled),
    `"${prefilled}"`
  );
  check(
    "⭐ 默认值只用普通 ASCII 字母数字",
    /^[a-zA-Z0-9]+$/.test(prefilled),
    prefilled
  );

  // ────────────────────────── 先撞一次弱密码（字段级错误） ──────────────────────────

  /**
   * ⚠️ 这一段守的是「**点了没反应**」那类静默失败：服务端回 `21206` 之后，
   * 界面必须**在密码字段上**把原因显示出来，而不是什么都不显示、也不是一条
   * 转瞬即逝的 toast。`b02` 的重置弹窗早期就是「设一个 ref + 走 required 校验」，
   * 非空密码能通过校验 → 错误什么都不显示。
   */
  const setPasswordField = value => `(() => {
    const dlg = document.querySelector(".el-dialog");
    const input = dlg && dlg.querySelector("input[type=password]");
    if (!input) return "no-input";
    // Vue 的 v-model 监听 input 事件；必须用原生 setter 才能触发
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype, "value"
    ).set;
    setter.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return input.value === ${JSON.stringify(value)} ? "ok" : "mismatch";
  })()`;

  const clickConfirm = `(() => {
    const dlg = document.querySelector(".el-dialog");
    const btn = dlg && [...dlg.querySelectorAll(".el-dialog__footer button")]
      .find(b => b.textContent.includes("确认重置"));
    if (!btn) return "no-btn";
    btn.click();
    return "ok";
  })()`;

  const readDialogError = `(() => {
    const dlg = document.querySelector(".el-dialog");
    if (!dlg) return { open: false };
    const overlay = dlg.closest(".el-overlay");
    return {
      open: getComputedStyle(overlay).display !== "none",
      error: (dlg.querySelector(".el-form-item__error") || {}).textContent || ""
    };
  })()`;

  check(
    "弱密码写进了输入框",
    (await browser.evaluate(setPasswordField("12345678"))) === "ok"
  );
  check(
    "点到「确认重置」（弱密码）",
    (await browser.evaluate(clickConfirm)) === "ok"
  );
  await browser.sleep(2000);

  const weak = await browser.evaluate(readDialogError);
  check(
    "弱密码提交后弹窗**不关**（让操作者当场改）",
    weak?.open === true,
    JSON.stringify(weak)
  );
  check(
    "⚠️ 错误落在**密码字段**上，且是服务端的具体原因（不是「点了没反应」）",
    String(weak?.error).includes("不能全是数字"),
    JSON.stringify(weak)
  );
  check("弱密码没有改掉密码（仍是旧密码）", (await loginCode(OLD_PASS)) === 0);

  // 一改输入，错误要立刻消失（否则提交前一直红着）
  await browser.evaluate(setPasswordField("TypedByHand1"));
  await browser.sleep(300);
  const cleared = await browser.evaluate(readDialogError);
  check(
    "重新输入后字段错误被清掉",
    String(cleared?.error) === "",
    JSON.stringify(cleared)
  );

  // ────────────────────────── 用**默认预填的那个密码**直接提交 ──────────────────────────

  /**
   * ⚠️ 这里故意**不再手动输入**，而是把弹窗预填的值原样提交 ——
   * 这一条才是「默认值合规」的**端到端**证明：
   * 运营什么都不改、直接点确认，服务端必须接受（如果预填值是全数字或太短，
   * 这里会拿到 `21206` 而红）。
   */
  check(
    "把默认预填值写回输入框",
    (await browser.evaluate(setPasswordField(prefilled))) === "ok"
  );

  check("点到「确认重置」", (await browser.evaluate(clickConfirm)) === "ok");

  // 等请求 + toast
  await browser.sleep(2500);

  const hit = pickRequests(browser, `/users/${userId}/password`);
  check(
    "请求打到 `PUT /api/admin/user/users/:id/password`",
    hit.length > 0,
    hit.join(" | ") || "（没发出）"
  );

  const toast = await browser.evaluate(`(() => {
    const msgs = [...document.querySelectorAll(".el-message")];
    return msgs.map(m => m.textContent).join(" || ");
  })()`);
  check(
    "成功提示说的是「密码已重置 + 请转告」",
    String(toast).includes("密码已重置") && String(toast).includes("转告"),
    String(toast)
  );

  // ⚠️ Element Plus 关掉弹窗时给**外层 `.el-overlay`** 设 `display:none`
  //    （`.el-dialog` 本身留在 DOM 里），所以判据要取 overlay 的计算样式
  const dialogClosed = await browser.evaluate(`(() => {
    const dlg = document.querySelector(".el-dialog");
    if (!dlg) return "removed";
    const overlay = dlg.closest(".el-overlay");
    if (!overlay) return "no-overlay";
    return getComputedStyle(overlay).display === "none" ? "hidden" : "visible";
  })()`);
  check(
    "提交成功后弹窗关闭",
    dialogClosed === "hidden" || dialogClosed === "removed",
    String(dialogClosed)
  );

  // ⚠️ 断**结果**：密码真的换了 —— 而且换成的就是弹窗**默认预填**的那个值，
  //    也就是说「什么都不改、直接点确认」这条最常用的路径是通的
  check(
    "⭐ 默认预填的密码可以登录（默认值被服务端接受）",
    (await loginCode(prefilled)) === 0
  );
  check("旧密码登不进来（结果）", (await loginCode(OLD_PASS)) === 20002);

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
    // ⚠️ 审计表 append-only，**一行都不删**。自建超管留下了
    //    `admin_operation_log` 行（Restrict 外键），所以不能删账号 ——
    //    按本目录既定做法「恢复成 DISABLED」并把密码哈希打乱。
    if (adminId) {
      await db.query(
        "UPDATE admin_user SET status = 'DISABLED', password_hash = ? WHERE id = ?",
        [`disabled-by-e2e-${Date.now()}`, adminId]
      );
    }
    // 自建 C 端用户没有审计外键，照常删净
    if (userId) {
      await db.query("DELETE FROM user_device WHERE user_id = ?", [userId]);
      await db.query("DELETE FROM coin_account WHERE user_id = ?", [userId]);
      await db.query("DELETE FROM user WHERE id = ?", [userId]);
    }
    await db.end();
  }
}

process.exit(summary() ? 1 : 0);
