import { describe, expect, it, vi } from "vitest";

/**
 * ⚠️ **必须切断这条 import 边**（`vitest.config.ts` 里记录过的坑）：
 * `@/api/interaction` → `@/utils/http` → store → `@/router/index` → `@/plugins/i18n`，
 * i18n 在 `main.ts` 之外被加载时，vite 会把 `locales/en.yaml` 当 JS 解析并报
 * `Parse failure: Expected ';', '}' or <eof>`。
 *
 * 本文件要测的是模块里的两个**纯函数**，不是 http 层 —— 所以 mock 掉 http 即可
 * （与 `tests/unit/review.test.ts` 同一种修法：剪边，不搬插件表）。
 */
vi.mock("@/utils/http", () => ({ http: { request: vi.fn() } }));

// ⚠️ 静态 import 即可：`vi.mock` 会被提升到文件顶部
import { parseSensitiveWords, reportActionsOf, REPORT_ACTION_MATRIX } from "@/api/interaction";
import type { ReportAction, ReportTargetType } from "@/api/enums";

/**
 * b07 后台的两个纯函数 —— 它们各自守着一处**会静默出错**的地方，
 * 所以值得单独锁住（`src/api/interaction.ts` 里也有同样的说明）。
 *
 * ## `reportActionsOf`：动作矩阵必须与 `hg_server` 逐字一致
 *
 * 给错组合不会在编译期报错，而是**点了才被服务端回 `21403`**。
 * 更要紧的是 `DRAMA` 那一档：客户端若把 `OFFLINE_EPISODE` 也列给剧，
 * 超管点了会拿到 `21403`，看起来像「功能坏了」。
 * 服务端矩阵在 `admin-interaction.service.ts`：
 * `COMMENT: HIDE_COMMENT/DELETE_COMMENT/REJECT`、
 * `DRAMA: OFFLINE_DRAMA/REJECT`、`EPISODE: OFFLINE_EPISODE/REJECT`。
 *
 * ⚠️ 「已处理」的举报**不在**这里过滤：`REJECT` 等动作对已处理的举报
 * 是**幂等成功**（不是错误），所以矩阵只表达「动作与目标类型配不配」。
 *
 * ## `parseSensitiveWords`：分隔符漏一个 ⇒ 导入「成功」但一个词也没拦住
 *
 * 运营的清单从 Excel / 微信 / 记事本粘出来时分隔符五花八门。
 * 只认英文逗号的话，整份清单会变成**一个超长的词**：接口返回
 * `{inserted: 1}`、页面提示成功，而实际没有任何词生效 —— 没有报错可查。
 */
describe("reportActionsOf", () => {
  it.each([
    ["COMMENT", ["HIDE_COMMENT", "DELETE_COMMENT", "REJECT"]],
    ["DRAMA", ["OFFLINE_DRAMA", "REJECT"]],
    ["EPISODE", ["OFFLINE_EPISODE", "REJECT"]]
  ] as Array<[ReportTargetType, ReportAction[]]>)(
    "%s 的可选动作与服务端矩阵逐字一致",
    (targetType, expected) => {
      expect(reportActionsOf(targetType)).toEqual(expected);
    }
  );

  it("⚠️ `DRAMA` 不得出现 `OFFLINE_EPISODE`（跨类型给动作 → 服务端 21403）", () => {
    expect(reportActionsOf("DRAMA")).not.toContain("OFFLINE_EPISODE");
    expect(reportActionsOf("COMMENT")).not.toContain("OFFLINE_DRAMA");
  });

  it("每个目标类型都至少有一个可选动作（空了页面无法处置）", () => {
    for (const target of Object.keys(REPORT_ACTION_MATRIX) as ReportTargetType[]) {
      expect(reportActionsOf(target).length, `${target} 无可用动作`).toBeGreaterThan(0);
    }
  });

  it("返回的是**副本** —— 调用方排序/裁剪不会污染矩阵", () => {
    const got = reportActionsOf("COMMENT");
    got.reverse();
    expect(reportActionsOf("COMMENT")).toEqual([
      "HIDE_COMMENT",
      "DELETE_COMMENT",
      "REJECT"
    ]);
  });
});

describe("parseSensitiveWords", () => {
  it("ℹ️ 中文逗号 / 换行 / 分号 / 顿号都认（只认英文逗号会整份变成一个词）", () => {
    expect(parseSensitiveWords("加微信, 代购\n刷单; 押注、赌博，套现")).toEqual([
      "加微信",
      "代购",
      "刷单",
      "押注",
      "赌博",
      "套现"
    ]);
  });

  it("trim + 去空 + 去重（预览数与提交数必须是同一套口径）", () => {
    expect(parseSensitiveWords("  加微信 ,, 加微信 \n\n 代购 ,")).toEqual([
      "加微信",
      "代购"
    ]);
  });

  it("空输入 / 全是分隔符 → 空数组（页面据此拦 `21405`，不发空请求）", () => {
    expect(parseSensitiveWords("")).toEqual([]);
    expect(parseSensitiveWords("  \n , ; 、  ")).toEqual([]);
  });

  it("CRLF 与连续分隔符不会产生空词", () => {
    expect(parseSensitiveWords("a\r\n\r\nb,\r\n,c")).toEqual(["a", "b", "c"]);
  });
});
