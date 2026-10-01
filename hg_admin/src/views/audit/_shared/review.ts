import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import { reviewEpisodes, type ReviewAction } from "@/api/audit";

/**
 * 审核动作的共用逻辑。
 *
 * 目前只有「待审详情」一个调用方，但**理由模板与两类失败处理是要被复用的**
 * —— 队列页将来加「快速通过」时不该再抄一份。
 */

/**
 * 驳回理由模板（`b04-audit` 6.5）。
 *
 * ⚠️ **这不是「贴心小功能」，是队列健康度的必需品。**
 * 理由写「内容不合格」会让创作者**反复提交**，审核队列被无效提交淹没；
 * 理由清晰的驳回能直接指导创作者改对。
 *
 * 审核员仍然可以自己写 —— 模板是可点的起手式，不是唯一出路
 * （见 `RejectDialog.vue`）。
 */
export const REJECT_TEMPLATES = [
  "画面质量不达标（模糊/黑边/水印）",
  "音频异常（无声/杂音/音画不同步）",
  "内容存在违规信息",
  "标题/简介与实际内容不符",
  "封面不合规"
] as const;

/**
 * 审核结果的可读文案。
 *
 * ⚠️ **`skipped > 0` 不是失败** —— 它表示「别的审核员抢先处理了」。
 * 服务端刻意把 `processed` / `skipped` 两个计数分开返回，就是为了让前端
 * 能说出「18 集通过，2 集已被他人处理」这种准确的话，而不是含糊的「部分失败」。
 *
 * ## ⚠️⚠️ 这里**只有「部分被抢先」一种分支**，没有「全部被抢先」
 *
 * 反直觉但很重要：**全部**目标集都已被处理时，服务端**不返回 `{processed:0,
 * skipped:N}`，而是直接抛 `20502`**（`admin-audit.service.ts:141` 的预检
 * 和 `:178` 的行锁，两处都 `if (doneIds.length === 0) throw`）。
 *
 * 所以调用方**永远不会**拿 `processed === 0` 进来。曾经这里写过一条
 * 「N 集已被他人处理，本次没有可审的集」的分支 —— 它是**死代码**，
 * 而且会让人以为那条路径是被处理的（其实是被 `catch` 里的
 * 服务端文案「该内容已被其他管理员处理」接走了）。
 *
 * 有保证的只有 **`processed >= 1`**（`done` 是 `eps` 的子集）。
 * ⚠️ **`skipped <= processed` 并不成立** —— 反例：请求 20 集，快照之后
 * 另一个审核员抢先批了 19 集，本事务 `FOR UPDATE` 只锁到 1 行
 * → `processed=1, skipped=19`。别把这条当成不变量。
 */
export function reviewResultText(
  processed: number,
  skipped: number,
  action: ReviewAction
): string {
  const verb = action === "approve" ? "通过" : "驳回";
  if (skipped === 0) return `${processed} 集已${verb}`;
  return `${processed} 集已${verb}，${skipped} 集已被他人处理`;
}

/**
 * 提交审核结果。
 *
 * ⚠️ **两类失败都要接**（同 `useDramaOps`）：本项目业务失败是 HTTP 200
 * （判 `success`），而网络/框架失败是**真的抛异常**。
 *
 * @param refresh 成功后的回调（通常是重新拉详情 + 队列）
 */
export function useReview(refresh: () => void) {
  /**
   * @returns 成功时为 `true`；失败时 `false`（调用方据此决定要不要清空选中）
   */
  async function submit(
    episodeIds: number[],
    action: ReviewAction,
    remark?: string
  ): Promise<boolean> {
    // ⚠️ 「驳回必须填理由」服务端也会判（`20501`），但那是**业务判定**，
    //    会白跑一趟网络。这里提前拦，审核员立刻知道要补什么。
    if (action === "reject" && !remark?.trim()) {
      message("驳回必须填写理由", { type: "warning" });
      return false;
    }
    try {
      const res = await reviewEpisodes({
        episodeIds,
        action,
        // ⚠️ 通过时**不要把 remark 传上去** —— 服务端会忽略，但传了会让
        //    日志里出现一条无意义的理由
        ...(action === "reject" ? { remark: remark!.trim() } : {})
      });
      if (!res?.success) {
        // 直接展示服务端文案 —— 它比前端能编的准确（20501 / 20503 / 20505）
        message(`${res?.message ?? "审核失败"}（${res?.code}）`, {
          type: "error"
        });
        return false;
      }
      // ⚠️ 用 warning 而不是 success 当有 skipped —— 部分被别人抢先
      //    需要审核员注意到，纯绿色会让人以为全都处理了
      const skipped = res.data?.skipped ?? 0;
      message(reviewResultText(res.data?.processed ?? 0, skipped, action), {
        type: skipped > 0 ? "warning" : "success"
      });
      refresh();
      return true;
    } catch (e) {
      message(httpErrorMessage(e), { type: "error" });
      return false;
    }
  }

  return { submit };
}
