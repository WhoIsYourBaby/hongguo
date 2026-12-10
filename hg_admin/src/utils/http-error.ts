/**
 * 把**框架层**的 HTTP 错误转成可读文案。
 *
 * ⚠️ 它接的是 axios 的 error 对象，**不是业务码**。两者是不同的通路：
 *
 * | 通路 | 触发 | 形态 |
 * |---|---|---|
 * | 业务失败 | 服务端 `BizException` | **HTTP 200** + `{code, message}` —— 走 `res.success === false` |
 * | 框架失败 | 400 参数校验 / 429 限流 / 5xx | HTTP 非 2xx，`throw` 出来 —— **走本函数** |
 *
 * 只处理其中一条，另一条会表现为「点了没反应」——
 * 这是前端最难查的一类 bug，因为没有报错、也没有网络失败的红字。
 */
export function httpErrorMessage(error: unknown): string {
  const body = (
    error as { response?: { data?: { message?: string; code?: number } } }
  )?.response?.data;

  // 400 参数校验会带字段级明细，服务端的 message 已经写好了
  if (body?.message) return `${body.message}（${body.code}）`;

  const status = (error as { response?: { status?: number } })?.response
    ?.status;
  if (status) return `请求失败（HTTP ${status}）`;

  // 没有 response = 请求根本没发出去（后端没起、跨域被拦、断网）
  return "无法连接服务器，请确认后端已启动";
}
