<!-- 登录页：管理员账号密码登录，支持记住账号与回车快捷提交 -->
<template>
  <div class="login-container">
    <el-card class="login-card">
      <template #header>
        <div class="login-brand">
          <el-icon :size="28">
            <ChatLineSquare />
          </el-icon>
          <span>
            灵绘 IM
          </span>
        </div>
        <h1 class="login-title">
          登录管理后台
        </h1>
        <p class="login-subtitle">
          使用管理员账号，进入企业管理工作空间。
        </p>
      </template>
      <el-form
        ref="formRef"
        :model="form"
        :rules="rules"
        label-position="top"
        size="large"
        @keyup.enter="handleLogin"
      >
        <el-form-item label="账号" prop="username">
          <el-input
            v-model="form.username"
            autocomplete="username"
            placeholder="请输入用户名"
            :prefix-icon="User"
            />
        </el-form-item>
        <el-form-item label="密码" prop="password">
          <el-input
            v-model="form.password"
            autocomplete="current-password"
            type="password"
            placeholder="请输入密码"
            show-password
            :prefix-icon="Lock"
            />
        </el-form-item>
        <el-form-item>
          <el-checkbox v-model="rememberAccount" label="记住账号" />
        </el-form-item>
        <el-form-item>
          <el-button
            type="primary"
            :loading="loading"
            style="width: 100%"
            @click="handleLogin"
          >
            登录
          </el-button>
        </el-form-item>
      </el-form>
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { reactive, ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { User, Lock, ChatLineSquare } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import type { FormInstance, FormRules } from 'element-plus'
import { useAuthStore } from '../stores/auth'

const router = useRouter()
const authStore = useAuthStore()

const formRef = ref<FormInstance>()
const loading = ref(false) // 登录按钮加载态
const rememberAccount = ref(false) // 是否记住账号

const form = reactive({
  username: '',
  password: '',
})

const rules: FormRules = {
  username: [{ required: true, message: '请输入用户名', trigger: 'blur' }],
  password: [{ required: true, message: '请输入密码', trigger: 'blur' }],
}

// 初始化时恢复已记住的账号，并清理历史遗留的密码缓存
onMounted(() => {
  const savedUsername = localStorage.getItem('rememberedUsername')
  localStorage.removeItem('rememberedPassword')
  if (savedUsername) {
    form.username = savedUsername
    rememberAccount.value = true
  }
})

/** 提交登录：校验表单后调用 authStore.login，成功则跳转首页 */
async function handleLogin() {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid || loading.value) return

  loading.value = true
  try {
    await authStore.login(form.username, form.password)
    if (rememberAccount.value) {
      localStorage.setItem('rememberedUsername', form.username)
    } else {
      localStorage.removeItem('rememberedUsername')
    }
    ElMessage.success('登录成功')
    router.push('/')
  } catch (error) {
    // 非接口拦截器抛出的客户端校验错误（如非管理员角色拒绝登录）需显式提示
    if (error instanceof Error && !(error as { response?: unknown }).response && error.message) {
      ElMessage.error(error.message)
    }
  } finally {
    loading.value = false
  }
}
</script>

<style scoped>
.login-container { display: flex; align-items: center; justify-content: center; min-height: 100vh; background: var(--color-bg-page); padding: 24px; }
.login-card { width: 440px; max-width: 100%; }
.login-card :deep(.el-card__header) { border-bottom: 0; padding: 32px 32px 0; }
.login-card :deep(.el-card__body) { padding: 24px 32px 16px; }
.login-brand { display: flex; align-items: center; gap: 12px; color: var(--color-primary); font-size: 20px; font-weight: 600; margin-bottom: 32px; }
.login-title { font-size: 24px; line-height: 32px; }
.login-subtitle { color: var(--color-text-secondary); margin-top: 8px; font-size: 12px; }
</style>
