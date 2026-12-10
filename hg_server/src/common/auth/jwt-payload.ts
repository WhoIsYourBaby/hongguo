import type { AdminRole } from '../../generated/prisma/enums.js';

/**
 * JWT payload 形状。
 *
 * `type` 是第二道防线：即使两个密钥被配成一样，`type` 不匹配也会被拒。
 */
export interface UserJwtPayload {
  /** userId */
  sub: number;
  type: 'user';
  /**
   * **会话起始时间**（Unix 秒）。
   *
   * 首次登录/注册时 = 当时时间；每次 refresh **原样带过去**。
   * 用来给「无限续签」设一个绝对上限 —— 否则一个泄露的 token
   * 可以每 ≤14 天刷一次、永久维持，受害者无法自救。
   */
  ses?: number;
  iat?: number;
  exp?: number;
}

export interface AdminJwtPayload {
  /** adminUserId */
  sub: number;
  type: 'admin';
  /** 仅用于前端展示与日志；**鉴权一律回查数据库的 role**，不信这里的值 */
  role: AdminRole;
  iat?: number;
  exp?: number;
}

/** 播放列表 token（`c05-play` 5.3）。播放器请求不带 Authorization 头，凭证只能放 query */
export interface PlaylistJwtPayload {
  /** episodeId */
  eid: number;
  /** userId；未登录为 0 */
  uid: number;
  type: 'playlist';
  iat?: number;
  exp?: number;
}

/** 审核预览 token（`b04-audit` 6.8）。与 playlist 分开，防止互相挪用 */
export interface PreviewJwtPayload {
  eid: number;
  /** adminUserId */
  aid: number;
  type: 'preview';
  iat?: number;
  exp?: number;
}

/** 上传会话 token（`s01-upload` 6.4.1）。承载 COS 前缀，避免客户端构造任意路径 */
export interface UploadJwtPayload {
  /** episodeId */
  eid: number;
  /** COS 对象前缀，由服务端在 init 时定死 */
  prefix: string;
  /** adminUserId，用于校验是否同一人发起的上传 */
  uid: number;
  type: 'upload';
  iat?: number;
  exp?: number;
}

export type AnyJwtPayload =
  | UserJwtPayload
  | AdminJwtPayload
  | PlaylistJwtPayload
  | PreviewJwtPayload
  | UploadJwtPayload;
