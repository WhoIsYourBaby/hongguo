import 'package:json_annotation/json_annotation.dart';

// 分页/ok 这类**协议元素**已收敛到 `common_models.dart`（c02/c03/c05/c06/c07/c08 共用）。
// 这里 re-export 是为了不动已提交的调用方与测试（它们 import 本文件就能拿到 `PagedData`）。
// ⚠️ Dart 的指令顺序是 **import → export → part**：export 必须排在 `part` **之前**，
//    否则 build_runner 会报 `Export directives must precede part directives`。
export 'common_models.dart' show CursorData, OkResult, PagedData;

part 'content_models.g.dart';

/// c03-content 的模型。
///
/// **字段形状的事实来源有两份，且必须同时满足**：
/// 1. 契约 `hg_server/docs/c03-content.md` §2.1 / §2.2（冻结版）
/// 2. **实抓的线上响应**（2026-10-05，`:3200`）—— 本文件就是照实抓写的
///
/// ⚠️ 三个容易踩的点：
/// - `cover` 是**带签名的绝对 URL**（服务端签名后下发），不是桶内 key；
///   但**仍可能为 `null`**（库里为空串时），所以是 `String?` 不是 `String`
/// - `tags` 的元素**只有 `id` / `name`**（`Tag` 表没有 `icon` 列）
/// - `CategoryItem.icon` 与 `cover` **性质不同**：icon 是运营在后台**手填的完整 URL**，
///   服务端原样返回、不签名（`UPLOAD_SCENES` 里没有 category_icon 场景）
/// 连载状态。**线格式是服务端的大写枚举**（`schema.prisma` 的 `FinishStatus`），
/// 用 `@JsonValue` 显式映射 —— 这样 Dart 侧能守 `lowerCamelCase` 的 lint，
/// 又不会因为「名字看起来一样」而和线格式悄悄脱钩。
enum FinishStatus {
  @JsonValue('ONGOING')
  ongoing,
  @JsonValue('FINISHED')
  finished,
}

/// `GET /api/user/content/categories` 的元素。
/// 只返回 `status = ENABLED`，排序 `sort ASC, id ASC`；**不返回 `status`**。
@JsonSerializable()
class CategoryItem {
  const CategoryItem({
    required this.id,
    required this.name,
    this.icon,
    this.sort = 0,
  });

  final int id;
  final String name;

  /// 运营手填的**完整 URL**（不是桶内 key，服务端不签名）。库里当前全为 `null`。
  final String? icon;
  final int sort;

  factory CategoryItem.fromJson(Map<String, dynamic> json) =>
      _$CategoryItemFromJson(json);
  Map<String, dynamic> toJson() => _$CategoryItemToJson(this);
}

/// `GET /api/user/content/tags` 的元素。
///
/// ⚠️ **没有 `icon`** —— `Tag` 表没有该列（只有 `category` 有）。
@JsonSerializable()
class TagItem {
  const TagItem({required this.id, required this.name, this.sort = 0});

  final int id;
  final String name;
  final int sort;

  factory TagItem.fromJson(Map<String, dynamic> json) =>
      _$TagItemFromJson(json);
  Map<String, dynamic> toJson() => _$TagItemToJson(this);
}

/// 剧卡片：`/dramas` 的 `list[]` 与 `/rankings` 的数组元素**逐字段相同**，
/// 所以 App 复用同一个模型。
///
/// ⚠️ **没有 `rank`** —— 榜单名次由客户端按数组下标派生，服务端不承诺该字段。
/// ⚠️ **绝不包含 `videoUrl` / 剧集数据**。
@JsonSerializable()
class DramaCard {
  const DramaCard({
    required this.id,
    required this.title,
    this.cover,
    this.description,
    this.categoryName,
    this.totalEpisodes = 0,
    this.freeEpisodeCount = 0,
    this.playCount = 0,
    this.favoriteCount = 0,
    this.likeCount = 0,
    this.finishStatus,
  });

  final int id;
  final String title;

  /// 带签名的绝对 URL；库内为空串时服务端给 `null`。
  final String? cover;
  final String? description;
  final String? categoryName;

  /// ⚠️ **可能大于** `episodes.length`（增量集未过审）——
  /// 渲染选集时用**数组长度**，不要用这个字段去补空位。
  final int totalEpisodes;
  final int freeEpisodeCount;
  final int playCount;
  final int favoriteCount;
  final int likeCount;
  final FinishStatus? finishStatus;

  factory DramaCard.fromJson(Map<String, dynamic> json) =>
      _$DramaCardFromJson(json);
  Map<String, dynamic> toJson() => _$DramaCardToJson(this);
}

/// 详情页 `tags[]` 的元素（**只有 `id` / `name`**）。
@JsonSerializable()
class DramaTagRef {
  const DramaTagRef({required this.id, required this.name});

  final int id;
  final String name;

  factory DramaTagRef.fromJson(Map<String, dynamic> json) =>
      _$DramaTagRefFromJson(json);
  Map<String, dynamic> toJson() => _$DramaTagRefToJson(this);
}

/// 详情页 `episodes[]` 的元素。
///
/// ⚠️ 列表**只含 `shelfStatus = ONLINE` 的集**；`canPlay` 由服务端的共享纯函数
/// `canPlay()` 算出（`isFree → VIP → 金币解锁`），**客户端不要自己算**。
@JsonSerializable()
class EpisodeItem {
  const EpisodeItem({
    required this.id,
    required this.epNo,
    this.title,
    this.durationMs = 0,
    this.isFree = false,
    this.likeCount = 0,
    this.commentCount = 0,
    this.isLiked,
    this.canPlay = false,
  });

  final int id;
  final int epNo;
  final String? title;
  final int durationMs;
  final bool isFree;
  final int likeCount;
  final int commentCount;

  /// 当前用户是否点过赞这一集。**未登录为 `null`**（不是 `false`）。
  ///
  /// ⚠️ 与 [likeCount] **不要合并**：那个是所有人可见的社会证明（恒为整数），
  /// 这个是当前用户的私有状态（有 `null` 语义，**不得当 `false` 渲染**）。
  ///
  /// ⚠️ **这是点赞态唯一的初值来源**：点赞是集维度，而 c06 的写接口**只在动作之后**
  /// 才回 `liked` —— 不消费本字段，播放页刷新后就会把「赞过」显示成「未赞」。
  final bool? isLiked;

  /// 服务端判定，客户端只信它（锁标记也只看它）。
  final bool canPlay;

  factory EpisodeItem.fromJson(Map<String, dynamic> json) =>
      _$EpisodeItemFromJson(json);
  Map<String, dynamic> toJson() => _$EpisodeItemToJson(this);
}

/// `GET /api/user/content/dramas/:id` 的响应。
///
/// ⚠️ **绝不返回 `videoUrl`**；要播放地址必须走 c05 的 `/play/episodes/:id`。
@JsonSerializable()
class DramaDetail {
  const DramaDetail({
    required this.id,
    required this.title,
    this.cover,
    this.description,
    this.categoryId,
    this.categoryName,
    this.tags = const [],
    this.totalEpisodes = 0,
    this.freeEpisodeCount = 0,
    this.episodePriceCoin = 0,
    this.vipPriceCoin,
    this.finishStatus,
    this.playCount = 0,
    this.favoriteCount = 0,
    this.isFavorite,
    this.creatorName,
    this.resumeEpisodeId,
    this.resumeProgressMs,
    this.episodes = const [],
  });

  final int id;
  final String title;
  final String? cover;
  final String? description;
  final int? categoryId;
  final String? categoryName;
  final List<DramaTagRef> tags;
  final int totalEpisodes;
  final int freeEpisodeCount;

  /// 整剧统一的单集售价（**金币**，不是分）。不要与 `amountCents` 混。
  ///
  /// ⚠️ 这是**原价**：会员实付看 [vipPriceCoin]（服务端按 `vipDiscount` 算好下发）。
  final int episodePriceCoin;

  /// 会员折后单价（**金币，服务端已取整**）；老服务端不返回 → `null`。
  ///
  /// ⚠️ 客户端**不自己乘折扣** —— 价格一律以服务端下发为准。
  final int? vipPriceCoin;
  final FinishStatus? finishStatus;
  final int playCount;

  /// **整剧的收藏总数**（`drama.favorite_count`）—— 与剧卡片 `DramaCard.favoriteCount`
  /// **同源同值**。
  ///
  /// ⚠️ 与 [isFavorite] **不要合并**：这个所有人看得见（社会证明），那个是「当前用户收没收藏」。
  ///
  /// ⚠️ **这是详情页收藏数的唯一初值来源**：c06 的收藏接口只在**动作之后**才回计数，
  /// 而详情页在动作**之前**就要显示数字 —— 不消费本字段，数字就永远出不来。
  ///
  /// ⚠️ **恒为整数、无 `null`**（`null` 语义只属于 [isFavorite]）。
  final int favoriteCount;

  /// ⚠️ **未登录时是 `null`，不是 `false`** —— 三态：null 未知 / true 已收藏 / false 未收藏。
  final bool? isFavorite;
  final String? creatorName;
  final int? resumeEpisodeId;
  final int? resumeProgressMs;
  final List<EpisodeItem> episodes;

  factory DramaDetail.fromJson(Map<String, dynamic> json) =>
      _$DramaDetailFromJson(json);
  Map<String, dynamic> toJson() => _$DramaDetailToJson(this);
}

/// `/dramas` 的 `sort` 取值（**可选，不传即 `default`**；非法值服务端给 `10001`）。
///
/// 只有三档：`rising` / `finished` 是**榜单专有维度**，不在剧列表里。
abstract final class DramaSort {
  static const String defaultSort = 'default';
  static const String hot = 'hot';
  static const String newest = 'newest';

  static const List<String> all = [defaultSort, hot, newest];
}

/// `/rankings` 的 `type` 取值（**必填**；缺失或非法 → `10001`）。
abstract final class RankingType {
  static const String hot = 'hot';
  static const String rising = 'rising';
  static const String newest = 'newest';
  static const String finished = 'finished';

  static const List<String> all = [hot, rising, newest, finished];
}
