<script setup lang="ts">
import AccountTable from "../components/AccountTable.vue";

defineOptions({ name: "AccountCreators" });
</script>

<template>
  <!-- 创作者管理。列表/新增/编辑/禁用/重置密码 全在共用组件里，这里只是薄壳 -->
  <AccountTable kind="creator" />
</template>
