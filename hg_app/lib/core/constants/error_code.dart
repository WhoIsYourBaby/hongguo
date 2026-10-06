/// C 端错误码镜像 —— 与 `hg_server/src/common/constants/error-code.ts` 对齐。
///
/// ⚠️ 纪律（来自后端契约）：
/// 1. **错误文案优先用服务端返回的 `message`**，这里的常量只做「服务端没给文案时的兜底」；
/// 2. 码值按模块分段，不要跨段复用；新增后回写本文件与 `docs/02-app-api-contract-notes.md`；
/// 3. `c05` 的 `20804–20807` 后端**尚未落地**（`error-code.ts` 里还没有），先按文档预留在常量里。
class ErrorCode {
  const ErrorCode._();

  // ── 通用 / 框架级 ──
  static const int success = 0;
  static const int validationFailed = 10001; // HTTP 400，data 里是字段级明细
  static const int routeNotFound = 10002; // 404 / 405
  static const int imageInvalid = 10401; // 图片类型非法
  static const int imageTooLarge = 10402; // 图片大小超限
  static const int sceneInvalid = 10403; // 上传场景非法
  static const int serverError = 90001; // HTTP 500

  // ── c01 auth（20000–20099）──
  static const int usernameTaken = 20001;
  static const int badCredentials = 20002;
  static const int unauthorized = 20003; // token 缺失/失效/格式错 → 统一登出
  static const int accountDisabled = 20004;
  static const int weakPassword = 20005;
  static const int throttled = 20006; // 注册/登录限流（HTTP 429）
  static const int inviteCodeInvalid = 20007;
  static const int registerClosed = 20008;

  // ── c02 account（20200–20299）──
  static const int nicknameViolation = 20201;
  static const int nicknameLength = 20202;
  static const int avatarNotSupported = 20203; // 头像本期不做
  static const int feedbackContent = 20204;
  /// 同一用户 **60 秒冷静期**（服务端 `FEEDBACK_TOO_FREQUENT`）。
  static const int feedbackTooFrequent = 20205;
  /// 反馈图片不可用：不在本人 `feedback/{userId}/` 下、或超 3 张
  /// （服务端 `FEEDBACK_IMAGE_INVALID`）。
  ///
  /// ⚠️ **勘误（2026-10-06，B4 实现时发现）**：这里原本是
  /// `feedbackImageLimit = 20205` —— **名字和码都错**：20205 在服务端是
  /// 「提交过于频繁」，图片不可用是 **20206**。照旧名使用会把**冷静期误判成图片问题**，
  /// 提示文案完全不对。已按服务端 `error-code.ts` 逐字改正。
  static const int feedbackImageInvalid = 20206;

  // ── c03 content（20600–20699）──
  static const int dramaUnavailable = 20601; // 不存在或未上线（故意不区分）

  // ── c04 feed（20700–20799）──
  static const int cursorInvalid = 20701;

  // ── c05 play（20800–20899）──
  static const int episodeUnavailable = 20801;
  static const int videoNotReady = 20802; // 「视频处理中」而非故障
  static const int playTokenInvalid = 20804;
  static const int keyTokenInvalid = 20805;
  static const int keyNotEncrypted = 20806;
  static const int playlistRewriteFailed = 20807;

  // ── c06 interaction（20900–20999）──
  static const int commentBlocked = 20901;
  static const int commentNotOwned = 20902;
  static const int reportDuplicate = 20903;
  static const int reportSelf = 20904;
  static const int reportTargetMissing = 20905;
  static const int commentTooLong = 20906;
  static const int contentInvisible = 20907;
  static const int commentClosed = 20908;

  // ── c07 trade（21000–21099）──
  static const int coinInsufficient = 21001;
  static const int unlockDuplicate = 21002;
  static const int alreadyFree = 21003;
  static const int alreadyVip = 21004;
  static const int unlockNotPlayable = 21005;
  static const int orderNotOwned = 21006;

  // ── c08 search（21100–21199）──
  static const int searchThrottled = 21101;

  /// 服务端没给 `message` 时的兜底文案。
  /// 只覆盖「一定会被用户看到」的少数几个码；其余统一走通用文案。
  static const Map<int, String> _fallback = {
    unauthorized: '登录状态已失效，请重新登录',
    accountDisabled: '账号已被禁用',
    throttled: '操作过于频繁，请稍后再试',
    searchThrottled: '搜索过于频繁，请稍后再试',
    badCredentials: '账号或密码错误',
    registerClosed: '注册通道暂时关闭',
    inviteCodeInvalid: '邀请码无效',
    videoNotReady: '视频处理中，请稍后再试',
    coinInsufficient: '金币余额不足',
    commentClosed: '评论功能暂时关闭',
    feedbackTooFrequent: '提交过于频繁，请稍后再试',
    feedbackImageInvalid: '反馈图片不可用（请先上传到自己的目录）',
  };

  /// 文案取值顺序：**服务端 message → 兜底表 → 通用文案**。
  static String messageFor(int code, [String? serverMessage]) {
    final msg = serverMessage?.trim() ?? '';
    if (msg.isNotEmpty) return msg;
    return _fallback[code] ?? '操作失败，请稍后重试';
  }
}
