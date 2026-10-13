import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import type { RouteRecordRaw } from "vue-router";

import { localAsyncRoutes } from "@/router/async-routes";

/**
 * 路由表的 `roles` 声明。
 *
 * ## ⚠️ 这份测试守的是一个**真实发生过的越权**
 *
 * `router/utils.ts` 的 `formatFlatteningRoutes` 会**把嵌套路由拍平后逐个
 * `addRoute`** —— 结果是**父级的 `meta` 永远不会合并进子路由**。
 *
 * 而守卫只看 `to.meta`（`router/index.ts`）。所以：
 *
 * > 父级写了 `roles`、子级没写 ⇒ **子级没有任何角色限制** ⇒ 直接输 URL 就能进。
 *
 * 这不是推演，是 `592dad5` 修的那个 bug：`/content` 父级声明了
 * `["SUPER_ADMIN","CREATOR"]`，而 `/operation/*` 的子级没写自己的 `roles`，
 * 于是 **CREATOR 能直接输 URL 进运营配置**。
 *
 * 症状很隐蔽：**侧边栏是对的**（菜单走的是未拍平的树，父级 `roles` 照常生效），
 * 只有直接输 URL 才暴露 —— 而「菜单里看不见」会让人以为它已经守住了。
 *
 * ## 为什么单元测试能守住它
 *
 * 这是个**纯数据**问题：整张路由表就在一个导出变量里，拍平/继承的规则也是
 * 确定的。不需要起服务端、不需要浏览器、不需要数据库 —— 几毫秒跑完。
 *
 * e2e 也能抓（`tests/e2e/audit.mjs` 里就有「创作者进不去队列」），
 * 但那要起一整套环境；而且**只能覆盖到它跑到的那几条路由**。
 * 这条是**全表扫描**，新加的路由漏写 `roles` 会当场红。
 */

/** 叶子节点（真正会被访问的页面；父级只是菜单分组） */
interface Leaf {
  /** 完整路径，用于报错时指出是哪一条 */
  path: string;
  /** 自己 meta 里写的 roles —— `null` 表示没写 */
  own: readonly string[] | null;
  /** 从父级继承来的 roles（拍平后会**丢失**） */
  inherited: readonly string[] | null;
  /** `component` 字符串（相对 `src/views` 的路径；函数式组件则是 `null`） */
  component: string | null;
}

function collectLeaves(
  routes: readonly RouteRecordRaw[],
  inherited: readonly string[] | null = null
): Leaf[] {
  const out: Leaf[] = [];
  for (const r of routes) {
    const own = (r.meta?.roles as readonly string[] | undefined) ?? null;
    const effective = own ?? inherited;
    const component = typeof r.component === "string" ? r.component : null;
    const children = r.children as RouteRecordRaw[] | undefined;
    if (children?.length) out.push(...collectLeaves(children, effective));
    else out.push({ path: r.path, own, inherited, component });
  }
  return out;
}

const leaves = collectLeaves(localAsyncRoutes as RouteRecordRaw[]);

/** `src/` 与 `src/views` 的绝对路径（下面几条断言都要扫盘） */
const SRC_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../src"
);
const VIEWS_DIR = path.join(SRC_DIR, "views");

/** 扫盘收集 `src/views` 下的页面（键是去掉 `.vue` / `.tsx` 扩展名的相对路径） */
function listViewPages(): Set<string> {
  const pages = new Set<string>();
  const walk = (dir: string, prefix = "") => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(dir, entry.name), rel);
      else if (/\.(vue|tsx)$/.test(entry.name))
        pages.add(rel.replace(/\.(vue|tsx)$/, ""));
    }
  };
  walk(VIEWS_DIR);
  return pages;
}

const viewPages = listViewPages();

describe("路由表：roles 必须写在每个叶子路由上", () => {
  it("顶层恰好是七个业务模块（演示模块已归档，不得回到这张表）", () => {
    // ⚠️ 这条不是凑数：如果哪天 `localAsyncRoutes` 改名或改成默认导出，
    //    `collectLeaves` 会**当场抛错**（整个文件 FAIL，不会静默空过）；
    //    如果它被清空或掺进演示模块，这条精确断言会立刻红。
    //    2026-10-02 起改为精确断言：演示模块（system/monitor/permission/
    //    frame/tabs）已归档到 `src/router/demo/async-routes.ts`（见那里的 README），
    //    这张表只允许有业务模块。
    //    2026-10-09 新增 `/trade`（b06）与 `/interaction`（b07）。
    //    2026-10-12 新增 `/income`（b09）—— 它是**单页叶子**（没有子路由），
    //    受众是三个角色全体（`CREATOR` 也要看自己的收入）。
    //    2026-10-13 新增 `/system`（b08 系统与看板）—— 三个叶子**受众不同**：
    //    看板三角色、配置与日志仅超管（父级 roles 是三者的并集）。
    expect((localAsyncRoutes as RouteRecordRaw[]).map(r => r.path)).toEqual([
      "/account",
      "/content",
      "/audit",
      "/operation",
      "/trade",
      "/interaction",
      "/income",
      "/system"
    ]);
  });

  it("⚠️ 没有任何叶子**依赖继承来的角色限制**（拍平之后父级 meta 会丢）", () => {
    /**
     * ⚠️ **注意这里排除「父级就是全部角色」的情形。**
     *
     * 第一版我写的是「任何 `own === null && inherited !== null` 都算违规」，
     * 结果它立刻报了 `/permission/button/router` 与 `/permission/button/login`
     * ——它们的父级 roles 是**全部三个角色**。
     * （这两条来自模板的权限演示模块，该模块已于 2026-10-02 归档到
     *  `src/router/demo/async-routes.ts`；当前表里已无这种形态。）
     *
     * 那两条**不是 bug**：父级放行所有人 ⇒ 子级继承到「无限制」⇒
     * 丢掉了也照样没人被挡住，与「不写 roles」完全等价。
     *
     * 真正危险的是父级**限定了一个子集**：那种情况下子级不写自己的 roles，
     * 拍平后就变成**对所有角色开放** —— 这正是 `592dad5`（CREATOR 能进
     * 运营配置）的形态。
     *
     * 断言写太粗会天天报假警，然后所有人学会忽略它 —— 比没有还糟。
     */
    const ALL_ROLES = ["SUPER_ADMIN", "ADMIN", "CREATOR"];
    const restrictsSomebody = (roles: readonly string[] | null) =>
      roles !== null && ALL_ROLES.some(r => !roles.includes(r));

    const relyingOnParent = leaves.filter(
      l => l.own === null && restrictsSomebody(l.inherited)
    );

    // 失败时直接列出是哪几条路径 —— 而不是一句「断言失败」让下一个人去猜
    expect(
      relyingOnParent.map(
        l =>
          `${l.path}（父级限定了 ${l.inherited?.join("/")}，自己没写 ⇒ 拍平后对所有角色开放）`
      )
    ).toEqual([]);
  });

  it("父级「放行全部角色」时，子级不写 roles 是允许的（否则会天天报假警）", () => {
    // 把上面那条的边界钉住：这种形态是**已知且无害**的，不该被算作违规。
    // ⚠️ 演示模块（/permission/button/*）归档后，当前表里已无这种形态 ——
    //    集合为空是预期的；留着这条是为了在归档模块被重新启用时继续定义边界。
    const permissiveParentLeaves = leaves.filter(
      l =>
        l.own === null &&
        l.inherited !== null &&
        ["SUPER_ADMIN", "ADMIN", "CREATOR"].every(r => l.inherited!.includes(r))
    );
    // 不要求它们必须是空的（将来可能被清理掉），只要求它们**确实不属于**
    // 上面那条断言的管辖范围 —— 两条断言合起来才不会互相矛盾
    for (const l of permissiveParentLeaves) {
      expect(l.inherited).not.toBeNull();
    }
  });

  it("角色门控的模块确实声明了 roles（防止「顺手清理」掉）", () => {
    const byPath = (p: string) => leaves.find(l => l.path === p);

    // 这几条覆盖各门控形态：权限串推导的双角色、单角色、仅超管，
    // 以及**三个角色全体**（b09 创作者收入 —— 创作者必须能看自己的账）
    expect(byPath("/operation/categories")?.own).toEqual([
      "SUPER_ADMIN",
      "ADMIN"
    ]);
    expect(byPath("/content/dramas")?.own).toEqual(["SUPER_ADMIN", "CREATOR"]);
    expect(byPath("/audit/recompute")?.own).toEqual(["SUPER_ADMIN"]);
    // ⚠️ 2026-10-13「ADMIN 不看资金聚合」：收入页与收入概览都只剩
    //    SUPER_ADMIN（+ CREATOR 的「只看自己」），ADMIN 会拿到 20102
    expect(byPath("/income")?.own).toEqual(["SUPER_ADMIN", "CREATOR"]);
    expect(byPath("/trade/stats")?.own).toEqual(["SUPER_ADMIN"]);
    // b08：配置与日志是审计 / 平台级参数（仅超管）
    expect(byPath("/system/config")?.own).toEqual(["SUPER_ADMIN"]);
    expect(byPath("/system/logs")?.own).toEqual(["SUPER_ADMIN"]);
    // 2026-10-13 新增：对象存储配置页与配置 / 日志同属平台级（仅超管）
    expect(byPath("/system/cos")?.own).toEqual(["SUPER_ADMIN"]);

    // ⚠️ 2026-10-13：**看板不再是 `/system` 的子路由** —— `/system/dashboard`
    //    被删除，内容改为首页（`/welcome` → `views/system/dashboard/index.vue`，
    //    见 `src/router/modules/home.ts`）。这条断言防止它以任何路径回来：
    //    回来就等于有两个看板入口，且 `/system` 的父级 roles 又会变回三者并集。
    expect(leaves.filter(l => l.path.includes("dashboard"))).toEqual([]);
  });

  it("⚠️ 有 `redirect` 的父级：重定向目标必须存在", () => {
    /**
     * `addAsyncRoutes` 会把没写 `redirect` 的父级默认成 `children[0].path`，
     * 而那一步发生在**角色过滤之前** —— 是角色盲的。所以父级必须显式写
     * `redirect`（写错目标就会把用户送进一个不存在的路由 / 403）。
     */
    const allPaths = new Set(leaves.map(l => l.path));
    const parents = (localAsyncRoutes as RouteRecordRaw[]).filter(
      r => r.redirect && typeof r.redirect === "string"
    );

    expect(parents.length).toBeGreaterThan(0); // 同样防空转
    const broken = parents.filter(p => !allPaths.has(p.redirect as string));
    expect(broken.map(p => `${p.path} → ${p.redirect}`)).toEqual([]);
  });

  it("⚠️ 每个叶子的 `component` 都指向真实存在的页面文件", () => {
    /**
     * `router/utils.ts` 用
     * `modulesRoutesKeys.findIndex(ev => ev.includes(v.component))`
     * 在 `import.meta.glob("/src/views/**\/*.{vue,tsx}")` 的键里**模糊匹配**。
     *
     * 写错一个字母（`system/configs/index`、漏掉 `/index`）不会编译报错、
     * 也不会在构建期报错 —— `index` 是 `-1`，`component` 变成 `undefined`，
     * 结果是**点进去白屏**（或整页报错），而菜单、权限、typecheck 全绿。
     *
     * ⚠️ 这里**不用 `import.meta.glob`**（本仓既有测试都没用过它，
     * 类型与解析行为依赖 vite 版本）；直接扫盘即可，反正断言的是路径字符串。
     */
    expect(viewPages.size).toBeGreaterThan(20); // 防空转：扫不到文件说明目录算错了

    const withComponent = leaves.filter(l => l.component !== null);
    expect(withComponent.length).toBeGreaterThan(0);

    const broken = withComponent
      .filter(l => !viewPages.has(l.component as string))
      .map(l => `${l.path} → ${l.component}`);

    expect(broken).toEqual([]);
  });
});

describe("演示模块归档（src/router/demo/）", () => {
  it("src/router/modules/ 只含承重模块 —— 把演示模块放回去会当场红", () => {
    /**
     * `src/router/index.ts` 用 `import.meta.glob("./modules/**")` 自动注册 ——
     * 「哪些模块上线」由**目录内容**决定，不靠名单。演示模块 2026-10-02
     * 归档到 `src/router/demo/modules/`（说明见那里的 README.md），
     * 所以这里只允许剩下三个承重文件：
     *  - home.ts   全仓唯一的 `/` 路由
     *  - error.ts  /error/403 是守卫的跳转目标
     *  - remaining.ts  登录 / 重定向 / 账户设置
     *
     * ⚠️ 这是**白名单**：将来在 `modules/` 里新增**业务**模块（正常开发）时，
     * 这行断言会红 —— 请自行判断是「演示模块回流」（要拒绝）还是
     * 「新业务模块」（把文件名加进下面的数组即可）。
     */
    const modulesDir = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../../src/router/modules"
    );
    expect(
      readdirSync(modulesDir)
        .filter(f => f.endsWith(".ts"))
        .sort()
    ).toEqual(["error.ts", "home.ts", "remaining.ts"]);
  });
});

describe("静态路由（src/router/modules/*.ts）的页面路径", () => {
  /**
   * ⚠️ 上面那条「component 指向真实存在的页面文件」只管**动态路由**
   * （`localAsyncRoutes` 里是字符串 → 由 `addAsyncRoutes` 模糊匹配）。
   *
   * 静态路由（home / error / remaining）用的是 `() => import("@/views/...")`
   * —— 路径写错**同样白屏且不报错**（typecheck 也过），而这条链路
   * 从来没被断言过。
   *
   * 2026-10-13 首页换页（`views/welcome/index.vue` 删除 → 指向
   * `views/system/dashboard/index.vue`）正属于这一类改动，所以补上。
   */
  it("每个 `@/views/...` 懒加载路径都指向真实存在的页面文件", () => {
    const modulesDir = path.join(SRC_DIR, "router/modules");
    const files = readdirSync(modulesDir).filter(f => f.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(0); // 防空转

    const broken: string[] = [];
    for (const file of files) {
      const src = readFileSync(path.join(modulesDir, file), "utf8");
      for (const m of src.matchAll(/import\(\s*"@\/views\/([^"]+)"\s*\)/g)) {
        const page = m[1].replace(/\.(vue|tsx)$/, "");
        if (!viewPages.has(page))
          broken.push(`src/router/modules/${file} → @/views/${m[1]}`);
      }
    }

    expect(broken).toEqual([]);
  });

  it("首页 `/welcome` 渲染的是 B08 数据看板（不再是模板假首页）", () => {
    // 文件存在性由上面那条兜底；这条钉的是**意图** —— 防止哪天又把首页
    // 换回一个假数据页（`views/welcome/` 已于 2026-10-13 删除）。
    const homeSrc = readFileSync(
      path.join(SRC_DIR, "router/modules/home.ts"),
      "utf8"
    );
    expect(homeSrc).toContain('path: "/welcome"');
    expect(homeSrc).toMatch(
      /component:\s*\(\)\s*=>\s*import\("@\/views\/system\/dashboard\/index\.vue"\)/
    );
  });
});
