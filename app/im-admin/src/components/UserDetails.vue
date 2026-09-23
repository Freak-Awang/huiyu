<template>
  <el-drawer :model-value="modelValue" title="用户详情" size="640px" @update:model-value="$emit('update:modelValue', $event)">
    <template v-if="user">
      <div class="identity profile">
        <el-avatar :size="56">
          {{ (user.nickname || user.username).slice(0, 1) }}
        </el-avatar>
        <div>
          <h2>
            {{ user.nickname || user.username }}
          </h2>
          <p class="muted">
            {{ user.username }}
          </p>
        </div>
        <el-tag :type="user.status === 1 ? 'success' : 'info'">
          {{ user.status === 1 ? '正常' : '禁用' }}
        </el-tag>
      </div>
      <el-tabs v-model="activeTab">
        <el-tab-pane label="基本信息" name="profile">
          <el-descriptions :column="1" :label-width="100">
            <el-descriptions-item label="用户 ID">
              {{ user.id }}
            </el-descriptions-item>
            <el-descriptions-item label="姓名 / 昵称">
              {{ user.nickname || '—' }}
            </el-descriptions-item>
            <el-descriptions-item label="账号">
              {{ user.username }}
            </el-descriptions-item>
            <el-descriptions-item label="部门">
              {{ user.deptName || '未分配部门' }}
            </el-descriptions-item>
            <el-descriptions-item label="邮箱">
              {{ user.email || '—' }}
            </el-descriptions-item>
            <el-descriptions-item label="手机号">
              {{ user.phone || '—' }}
            </el-descriptions-item>
            <el-descriptions-item label="创建时间">
              {{ user.createTime?.replace('T', ' ') || '—' }}
            </el-descriptions-item>
          </el-descriptions>
        </el-tab-pane>
        <el-tab-pane label="角色权限" name="role">
          <h3>
            {{ user.role === 'admin' ? '管理员' : '普通用户' }}
          </h3>
          <p class="role-description">
            {{ user.role === 'admin' ? '可进入管理后台，管理企业账号、组织架构与客户端版本。' : '使用企业即时通讯功能，无管理后台访问权限。' }}
          </p>
        </el-tab-pane>
      </el-tabs>
    </template>
    <template #footer>
      <el-button @click="$emit('update:modelValue', false)">
        关闭
      </el-button>
    </template>
  </el-drawer>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import type { UserRecord } from '../api/user'
const props = defineProps<{ modelValue: boolean; user: UserRecord | null }>()
defineEmits<{ 'update:modelValue': [value: boolean] }>()
const activeTab = ref('profile')
watch(() => props.modelValue, () => { activeTab.value = 'profile' })
</script>
<style scoped>
.profile { margin-bottom: 24px; }
.profile > .el-tag { margin-left: auto; }
.el-tabs :deep(.el-tab-pane) { padding-top: 16px; }
.role-description { margin-top: 12px; color: var(--color-text-secondary); }
</style>
