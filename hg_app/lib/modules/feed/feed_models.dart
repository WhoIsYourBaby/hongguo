// c04-feed（推荐流）的 App 侧模型。
//
// ## 为什么**手写** `fromJson`，不用 json_serializable
//
// 本页写域只有 `lib/modules/feed/**`，而契约明确**不许跑 `build_runner`**
// （生成物 `*.g.dart` 一旦落到 `lib/modules/feed/` 之外就没人维护；`lib/core` 也不是本页写域）。
// 所以这里手写解析，逐字段对照 `hg_server/docs/c04-feed.md:22-32` 的响应契约。
//
// ⚠️ **c04 返回的是「剧」不是「集」**（`c04-feed.md:71-80`）：剧内连播由客户端自己做。
// c04 仍会下发 `resumeEpisodeId` / `resumeProgressMs`（契约不变，照旧解析），但
// **推荐流不消费观看记录** —— 起播集只认 `firstEpisodeId`、位置恒为 0，续播只能由
// 剧详情「继续观看」/ 观看历史显式触发（见 [FeedItem.startEpisodeId] 的注释）。

/// `GET /api/user/feed` 的 `list[]` 元素。
///
/// 字段集**恰好**这 17 个（少一个多一个都是契约漂移）：
/// `id / title / cover / categoryName / totalEpisodes / freeEpisodeCount /
///  finishStatus / description / resumeEpisodeId / resumeProgressMs /
///  firstEpisodeId / reason` +
/// `favoriteCount / likeCount / commentCount / isFavorite / isLiked`
/// （后 5 个见 `hg_server/docs/c04-feed.md` **§九**，`2026-10-06` 定）。
class FeedItem {
  const FeedItem({
    required this.id,
    required this.title,
    this.cover,
    this.categoryName,
    this.totalEpisodes = 0,
    this.freeEpisodeCount = 0,
    this.finishStatus,
    this.description,
    this.resumeEpisodeId,
    this.resumeProgressMs,
    this.firstEpisodeId,
    this.reason,
    this.favoriteCount = 0,
    this.likeCount = 0,
    this.commentCount = 0,
    this.isFavorite,
    this.isLiked,
  });

  final int id;
  final String title;

  /// 带签名的**绝对 URL**（服务端签名，口径同 c03/c05）；库内空值 → `null`。
  final String? cover;
  final String? categoryName;
  final int totalEpisodes;
  final int freeEpisodeCount;

  /// Prisma 枚举字符串：`ONGOING` / `FINISHED`。
  final String? finishStatus;

  /// 剧简介 —— 首页信息区「简介摘要（可展开）」的数据源（服务端 §5.9.1）。
  ///
  /// ⚠️ **它就在条目里**（服务端与其它标量列同批读出，零额外查询），
  /// 所以渲染简介**不需要**再打一次 c03 详情。
  /// `null`/空串 → 界面**不显示**简介块与「展开简介」（没有内容就不摆按钮）。
  final String? description;

  /// 看过 → 续播集 id；没看过 → `null`。
  ///
  /// ⚠️ **推荐流不再消费它**（只解析、不使用）：续播必须由用户显式确认
  /// —— 剧详情「继续观看」/ 观看历史列表才用它。见 [startEpisodeId] 的注释。
  final int? resumeEpisodeId;

  /// 看过 → 该集进度毫秒；没看过 → `null`。**同上：本页不使用**。
  final int? resumeProgressMs;

  /// 首集 id —— **本页起播集的唯一来源**（服务端 §5.9）。
  ///
  /// ⚠️ **有它就不用再打 c03 详情**：`firstEpisodeId` 与
  /// `GET /content/dramas/:id` 的 `episodes[0].id` 是**同一个集**
  /// （服务端两处口径逐字一致），所以推荐流可以只调 `c05` 凭证。
  /// 这正是消除首页 N+1 的关键字段。
  ///
  /// ⚠️ 与观看记录无关：即使服务端给了 `resumeEpisodeId`，本页也只从这里起播
  /// （见 [startEpisodeId]）。
  ///
  /// `null` = 服务端说该剧**当前没有 `ONLINE` 的集**（增量集还没上架）或老版本服务端
  /// —— 此时才降级去问 c03 详情。
  final int? firstEpisodeId;

  /// 曝光埋点用。**首版只透传、不展示、不上报**（`feed_home.yaml` D15）。
  final String? reason;

  // ── 计数与互动态（`c04-feed.md` §九，rail 的初值来源）────────────────

  /// **整剧**收藏数（社会证明）。**恒为整数、无 `null`** —— `0` 是「已知的 0」，
  /// 要显示（与下面两个 `null` 语义的态**不是一回事**）。
  final int favoriteCount;

  /// **首个集**（`firstEpisodeId`）的点赞数 —— **不是整剧的**。
  final int likeCount;

  /// **首个集**（`firstEpisodeId`）的评论数。
  final int commentCount;

  /// 当前用户有没有收藏**整剧**。
  ///
  /// ⚠️ **`null` = 未登录/未知，不是 `false`**（服务端 §九）——
  /// 界面**不得**把它渲染成「未收藏」（那正是 c03 踩过的坑：用户明明收藏了却显示未收藏，
  /// 想取消要点两下）。计数与它是**两个字段**，别合并。
  final bool? isFavorite;

  /// 当前用户有没有赞**首个集**。`null` 语义同上。
  final bool? isLiked;

  /// 是否已完结（`连载中` / `已完结` 文案判据）。
  bool get isFinished => finishStatus == 'FINISHED';

  /// 起播集 id：**只认 `firstEpisodeId`（第 1 集）**。
  ///
  /// ⚠️ **推荐流不消费 `resumeEpisodeId` / `resumeProgressMs`**（产品口径，2026-10）：
  /// 续播必须由用户显式确认 —— 只有剧详情的「继续观看」与观看历史列表才带起播位。
  /// 原先这里写的是 `resumeEpisodeId ?? firstEpisodeId`，会让"拉列表那一刻的旧续播位"
  /// 决定推荐流从哪一集、哪一秒开始（旧值停在片尾时表现为"一打开就到结尾"）。
  /// 结构体仍解析续播字段（c04 契约不变），只是本页不再使用。
  int? get startEpisodeId => firstEpisodeId;

  factory FeedItem.fromJson(Map<String, dynamic> json) {
    return FeedItem(
      id: _asInt(json['id']) ?? 0,
      title: json['title'] as String? ?? '',
      cover: _asString(json['cover']),
      categoryName: _asString(json['categoryName']),
      totalEpisodes: _asInt(json['totalEpisodes']) ?? 0,
      freeEpisodeCount: _asInt(json['freeEpisodeCount']) ?? 0,
      finishStatus: _asString(json['finishStatus']),
      description: _asString(json['description']),
      resumeEpisodeId: _asInt(json['resumeEpisodeId']),
      resumeProgressMs: _asInt(json['resumeProgressMs']),
      firstEpisodeId: _asInt(json['firstEpisodeId']),
      reason: _asString(json['reason']),
      // §九 的 5 个字段：计数缺字段按 0（契约保证恒为整数），
      // 两个「看人而变」的态缺字段/非布尔一律 **null（未知）**，绝不当 false。
      favoriteCount: _asInt(json['favoriteCount']) ?? 0,
      likeCount: _asInt(json['likeCount']) ?? 0,
      commentCount: _asInt(json['commentCount']) ?? 0,
      isFavorite: _asBool(json['isFavorite']),
      isLiked: _asBool(json['isLiked']),
    );
  }
}

/// `GET /api/user/feed` 的响应体：`{list, nextCursor, hasMore}`（游标型分页）。
///
/// ⚠️ 字段名是 **`list`**（不是 `items`），与 c05 的观看历史同形（`s00-common.md:618`）。
class FeedPageData {
  const FeedPageData({
    required this.list,
    this.nextCursor,
    required this.hasMore,
  });

  final List<FeedItem> list;

  /// **不透明 base64 串** —— 客户端只能原样回传，不得解析、不得构造。
  /// `null` 表示没有下一页。
  final String? nextCursor;

  /// 服务端如实返回；`hasMore` 恒等于 `nextCursor != null`（服务端由游标唯一决定）。
  final bool hasMore;

  factory FeedPageData.fromJson(Map<String, dynamic> json) {
    final rawList = json['list'];
    final list = rawList is List
        ? rawList
              .whereType<Map<dynamic, dynamic>>()
              .map((e) => FeedItem.fromJson(e.cast<String, dynamic>()))
              .toList()
        : <FeedItem>[];
    return FeedPageData(
      list: list,
      nextCursor: _asString(json['nextCursor']),
      hasMore: json['hasMore'] == true,
    );
  }
}

int? _asInt(Object? value) {
  if (value is int) return value;
  if (value is num) return value.toInt();
  if (value is String) return int.tryParse(value);
  return null;
}

/// 布尔解析：**只有真正的 `true`/`false` 才算已知**；
/// 缺字段、`null`、或给了别的类型一律返回 `null`（未知）——
/// `isFavorite` / `isLiked` 的 `null` 语义不允许被压成 `false`。
bool? _asBool(Object? value) {
  if (value is bool) return value;
  return null;
}

String? _asString(Object? value) {
  if (value is String) return value;
  if (value == null) return null;
  return value.toString();
}
