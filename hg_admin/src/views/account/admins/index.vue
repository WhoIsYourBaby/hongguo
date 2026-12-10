<script setup lang="ts">
import AccountTable from "../components/AccountTable.vue";

defineOptions({ name: "AccountAdmins" });
</script>

<template>
  <!-- 管理员管理。与创作者页共用组件，差别只有「没有统计入口」 -->
  <AccountTable kind="admin" />
</template>
