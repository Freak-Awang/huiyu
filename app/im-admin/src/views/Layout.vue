<template>
  <div class="admin-shell" :class="{ collapsed }">
    <a class="skip-link" href="#main-content" @click.prevent="focusContent">
      跳转到内容
    </a>
    <aside class="sidebar" aria-label="主导航">
      <router-link to="/overview" class="brand" aria-label="灵绘 IM 管理后台首页">
        <span class="brand-mark">
          <el-icon :size="23">
            <ChatLineSquare />
          </el-icon>
        </span>
        <span v-if="!collapsed" class="brand-name">
          灵绘
          <span>
            IM
          </span>
          <small>
            管理后台
          </small>
        </span>
      </router-link>
      <nav class="nav-list">
        <div v-if="!collapsed" class="nav-caption">
          工作空间
        </div>
        <router-link v-for="item in navigation" :key="item.path" :to="item.path" class="nav-item" :class="{ active: route.path === item.path }" :aria-current="route.path === item.path ? 'page' : undefined" :title="collapsed ? item.title : undefined">
          <el-icon :size="19">
            <component :is="item.icon" />
          </el-icon>
          <span v-if="!collapsed">
            {{ item.title }}
          </span>
        </router-link>
      </nav>
      <div class="sidebar-bottom">
        <span v-if="!collapsed" class="muted">
          灵绘 IM · 管理工作空间
        </span>
        <el-button text :aria-label="collapsed ? '展开导航' : '收起导航'" :aria-expanded="!collapsed" :icon="collapsed ? Expand : Fold" @click="collapsed = !collapsed" />
      </div>
    </aside>
    <div class="workspace">
      <header class="topbar">
        <div class="breadcrumb">
          <span>
            管理后台
          </span>
          <span class="breadcrumb-divider">
            /
          </span>
          <span>
            {{ route.meta.title || '概览' }}
          </span>
        </div>
        <el-select v-model="selectedPage" class="navigation-search" filterable clearable placeholder="搜索功能页面" aria-label="搜索功能页面" @change="navigate">
          <template #prefix>
            <el-icon>
              <Search />
            </el-icon>
          </template>
          <el-option v-for="item in navigation" :key="item.path" :label="item.title" :value="item.path" />
        </el-select>
        <div class="topbar-actions">
          <el-button text :icon="Help" aria-label="使用帮助" @click="helpVisible = true" />
          <span class="topbar-divider" />
          <el-dropdown trigger="click" @command="handleCommand">
            <button class="account-button">
              <el-avatar :size="32">
                {{ authStore.nickname.slice(0, 1) }}
              </el-avatar>
              <span>
                {{ authStore.nickname }}
              </span>
              <el-icon>
                <ArrowDown />
              </el-icon>
            </button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item command="logout">
                  退出登录
                </el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </div>
      </header>
      <main id="main-content" tabindex="-1" class="main-content">
        <div class="content-inner">
          <router-view />
        </div>
      </main>
    </div>
    <el-drawer v-model="helpVisible" title="使用帮助" size="480px">
      <div class="help-content">
        <h3>
          管理工作空间
        </h3>
        <p>
          通过左侧导航或顶部搜索进入功能页面。
        </p>
        <h3>
          账号与组织
        </h3>
        <p>
          在用户管理中搜索账号、编辑资料与调整状态。在组织架构中选择部门，查看所属成员。
        </p>
        <h3>
          客户端版本
        </h3>
        <p>
          上传安装包、选择发布渠道，并按需要设置灰度策略。下架操作需要二次确认。
        </p>
        <h3>
          操作提示
        </h3>
        <p>
          搜索支持回车。编辑在右侧抽屉中完成；填写后点击保存。删除等操作位于“更多”菜单中。
        </p>
      </div>
    </el-drawer>
  </div>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { User, OfficeBuilding, Monitor, DataLine, ChatLineSquare, Fold, Expand, Search, Help, ArrowDown } from '@element-plus/icons-vue'
import { ElMessageBox } from 'element-plus'
import { useAuthStore } from '../stores/auth'
const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()
const media = window.matchMedia('(max-width: 1279px)')
const collapsed = ref(media.matches)
const helpVisible = ref(false)
const selectedPage = ref('')
const navigation = [
  { path: '/overview', title: '概览', icon: DataLine },
  { path: '/users', title: '用户管理', icon: User },
  { path: '/depts', title: '组织架构', icon: OfficeBuilding },
  { path: '/releases', title: '客户端版本', icon: Monitor },
]
function resizeNavigation(event: MediaQueryListEvent) { collapsed.value = event.matches }
onMounted(() => media.addEventListener('change', resizeNavigation))
onUnmounted(() => media.removeEventListener('change', resizeNavigation))
function navigate(path: string) { if (path) router.push(path); selectedPage.value = '' }
function focusContent() { document.getElementById('main-content')?.focus() }
async function handleCommand(command: string) {
  if (command !== 'logout') return
  try {
    await ElMessageBox.confirm('退出后需要重新登录才能继续管理。', '确定退出登录？', { confirmButtonText: '退出登录', cancelButtonText: '取消' })
    await authStore.logout()
  } catch { /* 用户取消 */ }
}
</script>
<style scoped>
.admin-shell { display: flex; height: 100vh; height: 100dvh; overflow: hidden; }
.sidebar { width: var(--sidebar-width); flex-shrink: 0; background: white; border-right: 1px solid var(--color-border-light); display: flex; flex-direction: column; transition: width 180ms; }
.collapsed .sidebar { width: var(--sidebar-collapse-width); }
.brand { height: 64px; display: flex; align-items: center; gap: 12px; padding: 0 24px; flex-shrink: 0; }
.brand-mark { width: 32px; height: 32px; display: grid; place-items: center; color: var(--color-primary); }
.brand-name { font-size: 20px; font-weight: 600; white-space: nowrap; }
.brand-name > span { font-size: 15px; font-weight: 500; }
.brand-name small { display: block; font-size: 10px; font-weight: 400; line-height: 14px; color: var(--color-text-tertiary); letter-spacing: 2px; }
.collapsed .brand { padding: 0 16px; }
.nav-list { padding: 24px 12px; flex: 1; }
.nav-caption { font-size: 12px; color: var(--color-text-tertiary); padding: 0 12px 12px; }
.nav-item { height: 40px; padding: 0 12px; display: flex; align-items: center; gap: 12px; border-radius: 6px; color: var(--color-text-secondary); margin-bottom: 8px; white-space: nowrap; position: relative; transition: background 120ms, color 120ms; }
.nav-item:hover { color: var(--color-text-primary); background: #f5f6f7; }
.nav-item.active { background: var(--color-primary-light); color: var(--color-primary); font-weight: 500; }
.nav-item.active::before { content: ''; width: 3px; height: 20px; position: absolute; left: -12px; background: var(--color-primary); border-radius: 0 2px 2px 0; }
.collapsed .nav-item { justify-content: center; padding: 0; }
.sidebar-bottom { border-top: 1px solid var(--color-border-light); height: 64px; display: flex; align-items: center; justify-content: space-between; padding: 0 16px; }
.workspace { display: flex; flex-direction: column; min-width: 0; flex: 1; }
.topbar { height: var(--header-height); padding: 0 24px; border-bottom: 1px solid var(--color-border-light); background: white; display: flex; align-items: center; gap: 24px; flex-shrink: 0; }
.breadcrumb { display: flex; gap: 12px; align-items: center; flex: 1; white-space: nowrap; }
.breadcrumb > :first-child, .breadcrumb-divider { color: var(--color-text-tertiary); }
.navigation-search { width: 240px; }
.topbar-actions { display: flex; align-items: center; gap: 12px; }
.topbar-divider { height: 24px; width: 1px; background: var(--color-border-light); }
.account-button { border: 0; background: transparent; display: flex; align-items: center; gap: 8px; cursor: pointer; padding: 4px; color: var(--color-text-primary); border-radius: 6px; }
.account-button:hover { background: #f5f6f7; }
.account-button .el-avatar { background: var(--color-primary-light); color: var(--color-primary-active); }
.main-content { flex: 1; overflow: auto; padding: 24px; }
.content-inner { max-width: 1600px; margin: 0 auto; }
.help-content { display: grid; gap: 12px; color: var(--color-text-secondary); }
.help-content h3 { margin-top: 12px; color: var(--color-text-primary); }
.skip-link { position: fixed; left: 50%; top: -60px; z-index: 3000; background: white; padding: 8px 16px; }
.skip-link:focus { top: 8px; }
@media (max-width: 900px) { .navigation-search { display: none; } .breadcrumb > :first-child, .breadcrumb-divider { display: none; } }
</style>
