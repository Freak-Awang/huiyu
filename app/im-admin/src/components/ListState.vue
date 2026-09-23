<template>
  <div v-if="loading" class="list-skeleton" role="status" aria-label="正在加载数据">
    <el-skeleton animated :rows="6" />
  </div>
  <el-empty v-else-if="error" description="数据加载失败，请稍后重试" :image-size="80">
    <el-button @click="$emit('retry')">
      重新加载
    </el-button>
  </el-empty>
  <slot v-else />
</template>

<script setup lang="ts">
defineProps<{ loading: boolean; error?: boolean }>()
defineEmits<{ retry: [] }>()
</script>
<style scoped>
.list-skeleton { min-height: 340px; padding: 20px 12px; }
.list-skeleton :deep(.el-skeleton__p) { height: 28px; margin-top: 20px; }
</style>
