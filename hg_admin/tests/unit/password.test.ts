import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { GENERATED_PASSWORD_LENGTH, generatePassword } from "@/utils/password";

/**
 * `generatePassword` —— 重置密码弹窗的默认值。
 *
 * ⚠️ 这个函数的价值全在**「默认值一定合规」**上：一旦它生成了一个
 * 服务端会拒的值（太短 / 全是数字），用户在弹窗里直接点提交就会被
 * `20306` / `21206` 打回来 —— 那正是「空输入框」时代的问题，等于没修。
 *
 * 所以这里除了直接断言各条性质，还有一条**读服务端源码常量**的用例
 * （见文件末尾）：服务端把 `PASSWORD_MIN_LENGTH` 调大时它会红，
 * 而不是等到线上有人点提交才发现。
 */

/** 与 `hg_server/src/common/constants/password-policy.ts` 同源的字符表判据 */
const ALLOWED = /^[a-zA-Z0-9]+$/;

describe("generatePassword · 一定满足服务端强度要求", () => {
  it("默认长度 12（高于下限 8）", () => {
    expect(GENERATED_PASSWORD_LENGTH).toBeGreaterThanOrEqual(8);
    expect(generatePassword()).toHaveLength(GENERATED_PASSWORD_LENGTH);
  });

  it("⭐ 连续 2000 次都**不含全数字**（结构性保证，不是撞概率）", () => {
    for (let i = 0; i < 2000; i++) {
      const pwd = generatePassword();
      expect(/^\d+$/.test(pwd), `生成了全数字密码：${pwd}`).toBe(false);
      // 至少各有一个：小写 / 大写 / 数字
      expect(/[a-z]/.test(pwd), `缺小写：${pwd}`).toBe(true);
      expect(/[A-Z]/.test(pwd), `缺大写：${pwd}`).toBe(true);
      expect(/\d/.test(pwd), `缺数字：${pwd}`).toBe(true);
    }
  });

  it("只用普通 ASCII 字母数字（72 字节上限对单字节字符恒成立）", () => {
    for (let i = 0; i < 200; i++) {
      expect(generatePassword()).toMatch(ALLOWED);
    }
  });

  it("⚠️ 剔除了口头转告必错的易混字符（0 O 1 l I）", () => {
    // 密码要靠线下转告给用户，这五个字符在对话里必错一次
    for (let i = 0; i < 500; i++) {
      expect(generatePassword()).not.toMatch(/[0O1lI]/);
    }
  });

  it("长度参数小于服务端下限时被夹到 8（不静默返回更短的值）", () => {
    expect(generatePassword(4)).toHaveLength(8);
    expect(generatePassword(8)).toHaveLength(8);
    expect(generatePassword(20)).toHaveLength(20);
  });

  it("每次都不一样（不是常量 / 不是固定种子）", () => {
    const set = new Set(Array.from({ length: 500 }, () => generatePassword()));
    expect(set.size).toBe(500);
  });

  it("分布没有退化：每一位都取到过多种字符", () => {
    // 洗牌若写错（比如漏了最后一位），末位会永远来自某个固定字符表
    const last = new Set<string>();
    const first = new Set<string>();
    for (let i = 0; i < 400; i++) {
      const pwd = generatePassword();
      first.add(pwd[0]);
      last.add(pwd[pwd.length - 1]);
    }
    expect(first.size).toBeGreaterThan(10);
    expect(last.size).toBeGreaterThan(10);
  });
});

/**
 * ⚠️ **直接读服务端真源码**，而不是在这里抄一份常量。
 *
 * 抄一份的话，服务端把 `PASSWORD_MIN_LENGTH` 从 8 调到 12 时，
 * 这里的断言照样绿，而默认密码已经不合规了 —— 正是「镜像漂移」。
 * 仓库里 `src/api/enums.ts`、`capability.ts` 那些镜像只能靠人去核对，
 * 这一条可以机器守住。
 *
 * 只读文件、不 import（跨仓库的 TS 源码不会进这边的构建）。
 * 两个仓库不在同一目录时（单独 clone `hg_admin`）用例会被跳过，
 * 不假装通过。
 */
const POLICY_FILE = resolve(
  __dirname,
  "../../../hg_server/src/common/constants/password-policy.ts"
);

describe("generatePassword · 与服务端 password-policy.ts 对齐", () => {
  it.skipIf(!existsSync(POLICY_FILE))(
    "默认密码同时满足服务端的长度/字节/非全数字三条规则",
    () => {
      const src = readFileSync(POLICY_FILE, "utf8");
      const num = (name: string): number => {
        const m = new RegExp(`${name}\\s*=\\s*(\\d+)`).exec(src);
        expect(
          m,
          `没在服务端 password-policy.ts 里找到 ${name}`
        ).not.toBeNull();
        return Number(m![1]);
      };

      const min = num("PASSWORD_MIN_LENGTH");
      const max = num("PASSWORD_MAX_LENGTH");
      const maxBytes = num("BCRYPT_MAX_BYTES");

      // 默认值本身（弹窗里预填的就是它）
      const pwd = generatePassword();
      expect(pwd.length).toBeGreaterThanOrEqual(min);
      expect(pwd.length).toBeLessThanOrEqual(max);
      expect(Buffer.byteLength(pwd, "utf8")).toBeLessThanOrEqual(maxBytes);
      expect(/^\d+$/.test(pwd)).toBe(false);

      // 默认长度本身也要留有余量 —— 服务端下限一旦超过它，
      // 弹窗预填的值就废了（上面那条会红，这里给出更直白的定位）
      expect(
        GENERATED_PASSWORD_LENGTH,
        `默认长度 ${GENERATED_PASSWORD_LENGTH} 已不满足服务端下限 ${min}`
      ).toBeGreaterThanOrEqual(min);
    }
  );
});
