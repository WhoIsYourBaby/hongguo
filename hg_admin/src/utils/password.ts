/**
 * 重置密码弹窗的**默认密码**生成器。
 *
 * ## 为什么不再留一个空输入框
 *
 * 服务端要求密码 ≥8 位、不能全是数字、且不超过 bcrypt 的 72 字节
 * （`hg_server/src/common/constants/password-policy.ts`；B 端错误码 `20306`、
 * C 端 `21206`）。空输入框意味着操作者**每次都要现场现编一个** ——
 * 现编出来的往往是 `12345678`，点了提交才被服务端拒。
 * 这里给一个**一定合规**的默认值：可以直接用，也可以改成自己的。
 *
 * ## ⚠️「服务端不生成密码」这条契约没有被改变
 *
 * 密码仍然**由操作者指定**、仍然**不回显**：生成发生在浏览器里，值就摆在
 * 输入框里、可见可改；保存后系统里再也看不到它。服务端依旧只做
 * 「校验强度 + 存哈希」，不生成、不下发、不记录（审计日志里是 `***`）。
 *
 * ## ⚠️ 这也不是「前端做强度校验」
 *
 * 前端**仍然不校验强度** —— 唯一的裁判是服务端的 `password-policy.ts`，
 * 前端自己写一套规则会与它漂移（登录页踩过：前端 8–18 位、服务端 ≥8 位）。
 * 本函数只负责**造一个默认值**，不参与判断用户输入的内容。
 * 规则漂移由 `tests/unit/password.test.ts` 里那条「直接读服务端
 * `password-policy.ts` 的实际常量」的用例兜住。
 *
 * ## 为什么字符表里剔掉了易混字符
 *
 * 这个密码要靠**口头 / 微信转告**给用户（`b02`、`b05` 都是操作者线下转告），
 * `0/O`、`1/l/I` 在对话里必错一次。于是字符表里把它们全部剔除。
 */

/** 默认长度。**12**：高于服务端下限 8，且远低于 64 与 72 字节两条上限 */
export const GENERATED_PASSWORD_LENGTH = 12;

/** 服务端 `PASSWORD_MIN_LENGTH` 的镜像 —— 只用于「比它还短就直接夹住」，见下方注释 */
const MIN_SAFE_LENGTH = 8;

/** 无 `l`（与 `1`、`I` 混） */
const LOWER = "abcdefghijkmnopqrstuvwxyz";
/** 无 `I`、`O`（与 `1`、`0` 混） */
const UPPER = "ABCDEFGHJKLMNPQRSTUVWXYZ";
/** 无 `0`、`1`（与 `O`、`l`/`I` 混） */
const DIGITS = "23456789";
const ALL = LOWER + UPPER + DIGITS;

/**
 * `[0, max)` 的均匀随机整数。
 *
 * ⚠️ 直接用 `random % max` 有**取模偏置**（`256 % 62 !== 0`，靠前的字符概率略高）。
 * 这里先算出可整除的接受区间，落在区间外就重抽 —— 对 62 个字符来说
 * 平均只多抽 ~1.4%（256/62 ≈ 4.13，浪费 8/256 ≈ 3%），代价可以忽略。
 *
 * ⚠️ 用 `crypto.getRandomValues` 而不是 `Math.random`：这是个**活凭据**
 * （虽然只是初始密码），而 `Math.random` 的输出可预测。浏览器与 Node ≥19
 * 都有全局 `crypto`，不需要兜底 —— 真要退化到 `Math.random` 反而是静默降级。
 */
function randomInt(max: number): number {
  const limit = Math.floor(256 / max) * max;
  const buf = new Uint8Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) return buf[0] % max;
  }
}

function pick(alphabet: string): string {
  return alphabet[randomInt(alphabet.length)];
}

/**
 * 生成一个**一定满足服务端强度要求**的密码。
 *
 * 「不能全是数字」这条是**结构性**保证的（先固定放入字母与数字），
 * 不是靠概率 —— 否则罕见的「全数字」默认值会被服务端拒，
 * 而默认值不合规正是这个函数要消灭的问题。
 *
 * @param length 目标长度；小于 8（服务端下限）时会被夹到 8 ——
 *   静默返回一个更短的密码等于「默认值又不合规了」
 */
export function generatePassword(length = GENERATED_PASSWORD_LENGTH): string {
  const size = Math.max(length, MIN_SAFE_LENGTH);
  const chars = [pick(LOWER), pick(UPPER), pick(DIGITS)];
  while (chars.length < size) chars.push(pick(ALL));

  // Fisher–Yates 洗牌：否则前三位永远是「小写、大写、数字」的固定形状，
  // 看起来就不像随机密码（也削弱了「至少一个数字」之外的分布）
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }

  return chars.join("");
}
