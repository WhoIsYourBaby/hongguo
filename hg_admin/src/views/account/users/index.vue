<script setup lang="ts">
import { ref } from "vue";
import { ElMessageBox } from "element-plus";

import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import { fmtTime } from "@/utils/format";
import { usePagedList } from "@/hooks/usePagedList";
import { CAP } from "@/utils/capability";
import {
  listUsers,
  updateUserStatus,
  type AdminUserVo,
  type ListUsersQuery
} from "@/api/admin-user";
import type { AccountStatus } from "@/api/enums";
import UserDetailDrawer from "./components/UserDetailDrawer.vue";
import ResetUserPasswordDialog from "./components/ResetUserPasswordDialog.vue";
import { USER_STATUS, dictOf, toOptions } from "./_shared/dict";

/**
 * 用户管理（`/#/account/users`，对接 `b05-user`）。
 *
 * ## ⚠️⚠️ 这是**另一张表**，不是同菜单下那两个的兄弟
 *
 * | 路由 | 表 | 接口前缀 | 权限串 |
 * |---|---|---|---|
 * | `/account/creators`、`/account/admins` | `admin_user`（能进后台的账号） | `/api/admin/account` | `account:manage` |
 * | **本页 `/account/users`** | **`user`（App 注册用户）** | **`/api/admin/user`** | **`user:manage`** |
 *
 * 全模块**仅超管**（服务端类级 `@RequireRole(SUPER_ADMIN)`，路由 `meta.roles`
 * 同源）。ADMIN / CREATOR 既看不到菜单，直接输 URL 也会落到 403。
 *
 * ## 本页开放的能力：查 + 封 + 重置密码
 *
 * 列表 / 详情 / 封禁解封 / **重置密码** / 三个只读历史。
 * **补偿（改金币、改会员）是阶段 2**，服务端那两条路由还不存在 ——
 * 所以本页**不出现**任何补偿入口，也不出现新建 / 删除 / 批量封禁
 * （`b05` §一 / §八）。
 *
 * ⚠️ **「重置密码」不是给 ADMIN 开的口子**：`user:manage` 仍在
 * `PERMISSIONS_NEVER_FOR_ADMIN` 名单里，按钮与页面都只对超管可见。
 *
 * ## ⚠️ 两个静默错的点
 *
 * 1. **分页读 `data.page`** —— 由 `usePagedList` 统一处理，不要在页面里自己读
 *    `currentPage`（会永远停在第一页且不报错）。
 * 2. **`isVip` 只信服务端** —— 它是 `vipExpireAt > now` 算出来的，
 *    用 `!!row.vipExpireAt` 自己推会把「开通过但已过期」显示成会员。
 */

const { loading, list, total, query, fetchList, onSearch, onReset } =
  usePagedList<AdminUserVo, ListUsersQuery>({
    fetcher: listUsers,
    /**
     * ⚠️ `isVip` 的初始值是 `undefined`（= 不筛），**不是 `false`**。
     * 写成 `false` 会让页面一打开就只显示非会员 —— 而 `pruneEmpty`
     * 不会丢掉 `false`，所以那是真会生效的筛选，不是「没填」。
     */
    initialQuery: {
      page: 1,
      pageSize: 20,
      keyword: undefined,
      status: undefined,
      isVip: undefined
    },
    fallbackMessage: "加载用户列表失败",
    // 刷新（F5）后回到原来的页码与筛选
    syncQueryToUrl: true,
    /**
     * ⚠️ `isVip` 是**布尔**筛选，必须显式列进 `booleanKeys`。
     *
     * URL 里只有字符串：`?isVip=false` 读回来是 `"false"`（**truthy**）。
     * 不转的话刷新后下拉框**选不中**（选项的 `:value` 是布尔 `false`），
     * 显示为空但列表却是筛过的 —— 与 `numberKeys` 那个坑同一类。
     * `numberKeys` 顶替不了它（默认值是 `undefined`，推不出类型）。
     */
    booleanKeys: ["isVip"]
  });

// ────────────────────────── 详情抽屉 ──────────────────────────

const drawerVisible = ref(false);
const drawerUserId = ref<number | null>(null);

function openDetail(row: AdminUserVo) {
  drawerUserId.value = row.id;
  drawerVisible.value = true;
}

// ────────────────────────── 重置密码 ──────────────────────────

const resetVisible = ref(false);
const resetRow = ref<AdminUserVo | null>(null);

function openResetPassword(row: AdminUserVo) {
  resetRow.value = row;
  resetVisible.value = true;
}

/**
 * 重置密码之后：重拉列表。
 *
 * ⚠️ 密码本身**不在列表里**，重拉不是为了显示它 —— 而是因为
 * `21202` / `21207` 两种情况（用户被删 / 被封）都说明**这一行已经过期**，
 * 不刷新的话「重置密码」按钮还是可点的。所以事件名是 `refresh`
 * 而不是 `success`：成功与「目标已变」都要刷新。
 */
function refreshAfterReset() {
  fetchList();
}

// ────────────────────────── 封禁 / 解封 ──────────────────────────

/**
 * 封禁 / 解封。
 *
 * ⚠️ 服务端**幂等**（重复封禁返回成功、不翻转），所以这里不额外做防重复提交；
 * 但**不做乐观更新** —— 成功一律重拉列表，`status` 以服务端为准。
 *
 * ⚠️ 文案必须说清三件事（`b05` §5.1 / §七）：封禁立即生效、数据全部保留、
 * 不需要也无法「踢下线」。写成「删除」会让运营以为数据没了。
 */
async function toggleStatus(row: AdminUserVo) {
  const next: AccountStatus = row.status === "ACTIVE" ? "DISABLED" : "ACTIVE";
  const verb = next === "DISABLED" ? "封禁" : "解封";

  try {
    await ElMessageBox.confirm(
      /**
       * ⚠️ **不要在这里用 markdown 的 `**` 或 `\n`。**
       *
       * `ElMessageBox` 渲染的是**纯文本**节点（`dangerouslyUseHTMLString`
       * 默认 false），`**` 会原样显示成星号、`\n` 会被 HTML 折叠成空格 ——
       * 实测确认框里就是「该用户**下一个请求**即被拒绝」这种带星号的句子。
       * 强调改用「」，分段拆成短句。
       */
      next === "DISABLED"
        ? "封禁后该用户的下一个请求即被拒绝，重新登录也无法继续使用。" +
            "其订单、解锁记录、金币余额全部保留，解封后数据完好。"
        : `确认解封「${row.nickname}」？解封后该用户可正常登录，数据完好。`,
      `确认${verb}`,
      {
        type: next === "DISABLED" ? "warning" : "info",
        confirmButtonText: `确认${verb}`
      }
    );
  } catch {
    return; // 用户取消
  }

  try {
    const res = await updateUserStatus(row.id, next);
    if (res?.success) {
      message(`已${verb}`, { type: "success" });
      fetchList();
    } else if (res?.code === 21202) {
      // ⚠️ 用户不存在（数据可能已被他人改动）→ 提示 + **刷新列表**
      message(res.message || "用户不存在", { type: "error" });
      fetchList();
    } else {
      message(res?.message || `${verb}失败`, { type: "error" });
    }
  } catch (error: unknown) {
    // ⚠️ 框架级失败走 HTTP 错误，**不进上面的分支**，必须单独接住，
    //    否则表现为「点了没反应」
    message(httpErrorMessage(error), { type: "error" });
  }
}
</script>

<template>
  <div class="p-4">
    <el-alert type="info" :closable="false" class="mb-3">
      <template #title>
        本页管理的是 <b>App 端注册用户</b>（C 端），与「创作者管理 /
        管理员管理」 管的后台账号<b>是两张表</b>。当前开放：查询、封禁 /
        解封、<b>重置密码</b>、只读的订单 / 解锁 /
        金币流水。<b>补偿（调整金币与会员）尚未开放</b>。
        封禁<b>不会清理任何数据</b>，订单与金币全部保留；
        重置密码<b>不会</b>让该用户已登录的会话失效（旧 token 到期前仍可用）。
      </template>
    </el-alert>

    <el-form :inline="true" @submit.prevent>
      <el-form-item label="关键词">
        <el-input
          v-model="query.keyword"
          placeholder="用户名 / 昵称"
          clearable
          class="w-[200px]"
          @keyup.enter="onSearch"
        />
      </el-form-item>
      <el-form-item label="状态">
        <el-select
          v-model="query.status"
          placeholder="全部"
          clearable
          class="w-[130px]"
        >
          <el-option
            v-for="o in toOptions(USER_STATUS)"
            :key="o.value"
            :label="o.label"
            :value="o.value"
          />
        </el-select>
      </el-form-item>
      <el-form-item>
        <template #label>
          <span>会员</span>
          <!--
            ⚠️ 「非会员」包含**从未开通**与**已过期**两种 —— 判据是
               `vipExpireAt > now`（b05 §5.6），不是「有没有开通过」。
               不写清楚的话，运营会以为选「否」能筛出「从没买过会员的人」。
          -->
          <el-tooltip
            content="「是」= 会员未过期；「否」= 从未开通 或 已过期。到期时间已过的不算会员。"
            placement="top"
          >
            <el-icon class="ml-1 cursor-help text-gray-400"
              ><i-ep-question-filled
            /></el-icon>
          </el-tooltip>
        </template>
        <el-select
          v-model="query.isVip"
          placeholder="全部"
          clearable
          class="w-[120px]"
        >
          <el-option label="是" :value="true" />
          <el-option label="否" :value="false" />
        </el-select>
      </el-form-item>
      <el-form-item>
        <el-button type="primary" :loading="loading" @click="onSearch">
          查询
        </el-button>
        <el-button @click="onReset">重置</el-button>
      </el-form-item>
    </el-form>

    <el-table
      v-loading="loading"
      :data="list"
      border
      stripe
      row-key="id"
      class="mt-2"
    >
      <el-table-column prop="id" label="ID" width="80" />
      <el-table-column prop="username" label="用户名" min-width="140" />
      <el-table-column prop="nickname" label="昵称" min-width="140" />

      <el-table-column label="会员" width="180">
        <template #default="{ row }">
          <!-- ⚠️ 只信服务端的 `isVip`，不要用 vipExpireAt 自己推 -->
          <el-tag v-if="row.isVip" type="warning" size="small">会员</el-tag>
          <span v-else class="text-gray-400">非会员</span>
          <div
            v-if="row.vipExpireAt"
            class="text-xs"
            :class="row.isVip ? 'text-gray-500' : 'text-orange-500'"
          >
            到期 {{ fmtTime(row.vipExpireAt) }}
          </div>
        </template>
      </el-table-column>

      <el-table-column label="金币余额" width="110">
        <template #default="{ row }">{{ row.coinBalance }}</template>
      </el-table-column>

      <el-table-column label="状态" width="100">
        <template #default="{ row }">
          <el-tag :type="dictOf(USER_STATUS, row.status).type" size="small">
            {{ dictOf(USER_STATUS, row.status).label }}
          </el-tag>
        </template>
      </el-table-column>

      <el-table-column label="注册时间" width="170">
        <template #default="{ row }">{{ fmtTime(row.createdAt) }}</template>
      </el-table-column>
      <el-table-column label="最后登录" width="170">
        <template #default="{ row }">
          <span v-if="row.lastLoginAt">{{ fmtTime(row.lastLoginAt) }}</span>
          <span v-else class="text-gray-400">从未登录</span>
        </template>
      </el-table-column>

      <el-table-column label="操作" width="230" fixed="right">
        <template #default="{ row }">
          <el-button link type="primary" @click="openDetail(row)">
            详情
          </el-button>
          <!--
            ⚠️ 已封禁的用户不允许重置密码（服务端返回 21207）——
               封禁状态下改了密码也登不进来（守卫先拦 status），
               操作者却会以为「已经帮用户处理好了」。
               前端提前置灰，省一次注定失败的往返，也让规则可见（同 b02 对 20305）。
          -->
          <el-tooltip
            :disabled="row.status === 'ACTIVE'"
            content="该用户已被封禁，请先解封再重置密码"
            placement="top"
          >
            <span>
              <el-button
                v-perms="CAP.userManage.perms"
                link
                type="primary"
                :disabled="row.status !== 'ACTIVE'"
                @click="openResetPassword(row)"
              >
                重置密码
              </el-button>
            </span>
          </el-tooltip>
          <!-- 整个页面已是超管专属，这里是双保险：权限串变了按钮会自己消失 -->
          <el-button
            v-perms="CAP.userManage.perms"
            link
            :type="row.status === 'ACTIVE' ? 'danger' : 'primary'"
            @click="toggleStatus(row)"
          >
            {{ row.status === "ACTIVE" ? "封禁" : "解封" }}
          </el-button>
        </template>
      </el-table-column>

      <template #empty>
        <span class="text-gray-400">没有符合条件的用户</span>
      </template>
    </el-table>

    <el-pagination
      v-model:current-page="query.page"
      v-model:page-size="query.pageSize"
      class="mt-4 justify-end"
      :total="total"
      :page-sizes="[10, 20, 50, 100]"
      layout="total, sizes, prev, pager, next, jumper"
      @current-change="fetchList"
      @size-change="onSearch"
    />

    <UserDetailDrawer v-model:visible="drawerVisible" :user-id="drawerUserId" />

    <ResetUserPasswordDialog
      v-model:visible="resetVisible"
      :row="resetRow"
      @refresh="refreshAfterReset"
    />
  </div>
</template>
