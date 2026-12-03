/**
 * 认证状态管理（Pinia）
 * 集中维护登录 token、当前用户信息及登录/退出等副作用，供路由守卫与布局组件使用。
 */
import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { login as loginApi, logout as logoutApi, type LoginResult } from '../api/auth'
import { isAuthorizedAdmin } from '../utils/authorization'
import router from '../router'

type AdminUser = NonNullable<LoginResult['user']>

function parseStoredUser(): AdminUser | null {
    const raw = localStorage.getItem('user')
    if (!raw) return null
    try {
        return JSON.parse(raw) as AdminUser
    } catch {
        localStorage.removeItem('user')
        localStorage.removeItem('token')
        return null
    }
}

export const useAuthStore = defineStore('auth', () => {
    const token = ref<string>(localStorage.getItem('token') || '')
    const user = ref<AdminUser | null>(parseStoredUser())

    const isLoggedIn = computed(() => !!token.value)
    const nickname = computed(() => user.value?.nickname || '管理员')
    const role = computed(() => user.value?.role || '')

    /** 清空内存与本地存储中的登录态 */
    function clearSession() {
        token.value = ''
        user.value = null
        localStorage.removeItem('token')
        localStorage.removeItem('user')
    }

    /** 登录成功后校验管理员角色，写入 token 与用户信息并持久化到 localStorage */
    async function login(username: string, password: string) {
        const res = await loginApi({ username, password })
        const data = res.data
        const resolvedUser: AdminUser = data.user || {
            id: data.userId || 0,
            username: username,
            nickname: data.nickname || username,
            email: '',
            phone: '',
            avatar: data.avatar || '',
            role: data.role || '',
            deptId: data.deptId || 0,
            status: 1,
        }
        if (!isAuthorizedAdmin(data.token, resolvedUser.role)) {
            clearSession()
            throw new Error('仅管理员账号可登录管理后台')
        }
        token.value = data.token
        user.value = resolvedUser
        localStorage.setItem('token', data.token)
        localStorage.setItem('user', JSON.stringify(resolvedUser))
    }

    /** 退出登录：调用后端注销接口，清理本地状态并跳转登录页 */
    async function logout() {
        try {
            await logoutApi()
        } catch {
            // ignore
        }
        clearSession()
        router.push('/login')
    }

    /** 从 localStorage 恢复登录态，用于路由守卫初始化；本地无有效凭据时同步清空内存状态 */
    function init() {
        const savedToken = localStorage.getItem('token')
        const savedUser = parseStoredUser()
        if (savedToken && savedUser) {
            token.value = savedToken
            user.value = savedUser
        } else {
            token.value = ''
            user.value = null
        }
    }

    return { token, user, isLoggedIn, nickname, role, login, logout, clearSession, init }
})
