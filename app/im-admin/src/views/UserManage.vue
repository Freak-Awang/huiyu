<template>
  <div class="admin-page">
    <PageHeader title="用户管理" description="管理企业账号、部门归属及账号状态。">
      <el-button type="primary" :icon="Plus" @click="handleAdd">
        新增用户
      </el-button>
    </PageHeader>
    <el-card shadow="never">
      <div class="filter-bar">
        <el-input v-model="searchKeyword" class="search-input" :prefix-icon="Search" placeholder="搜索姓名 / 账号" aria-label="搜索姓名或账号" clearable @keyup.enter="handleSearch" @clear="handleSearch" />
        <el-select v-model="searchStatus" class="filter-select" placeholder="全部状态" aria-label="账号状态" clearable @change="handleSearch">
          <el-option label="正常" :value="1" />
          <el-option label="禁用" :value="0" />
        </el-select>
        <el-button @click="handleSearch">
          搜索
        </el-button>
        <el-button text @click="resetSearch">
          重置筛选
        </el-button>
        <span class="filter-spacer" />
        <span class="muted">
          共 {{ total }} 个账号
        </span>
      </div>
      <ListState :loading="tableLoading" :error="loadError" @retry="fetchData">
        <el-table :data="tableData" row-key="id">
          <el-table-column label="姓名" min-width="150">
            <template #default="{ row }">
              <div class="identity">
                <el-avatar :size="30">
                  {{ (row.nickname || row.username).slice(0, 1) }}
                </el-avatar>
                <span class="identity-name">
                  {{ row.nickname || '—' }}
                </span>
              </div>
            </template>
          </el-table-column>
          <el-table-column prop="username" label="账号" min-width="130" show-overflow-tooltip />
          <el-table-column label="部门" min-width="120" show-overflow-tooltip>
            <template #default="{ row }">
              {{ departmentName(row) }}
            </template>
          </el-table-column>
          <el-table-column label="角色" width="100">
            <template #default="{ row }">
              {{ row.role === 'admin' ? '管理员' : '普通用户' }}
            </template>
          </el-table-column>
          <el-table-column label="状态" width="90">
            <template #default="{ row }">
              <el-tag :type="row.status === 1 ? 'success' : 'info'" size="small">
                {{ row.status === 1 ? '正常' : '禁用' }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="创建时间" min-width="165" >
            <template #default="{ row }">
              {{ row.createTime?.replace('T', ' ') || '—' }}
            </template>
          </el-table-column>
          <el-table-column label="操作" width="188">
            <template #default="{ row }">
              <div class="row-actions">
                <el-button link @click="showDetails(row)">
                  查看
                </el-button>
                <el-button link @click="handleEdit(row)">
                  编辑
                </el-button>
                <el-dropdown trigger="click" @command="(command: string) => handleMore(command, row)">
                  <el-button link :loading="busyUserId === row.id">
                    更多
                    <el-icon class="el-icon--right">
                      <ArrowDown />
                    </el-icon>
                  </el-button>
                  <template #dropdown>
                    <el-dropdown-menu>
                      <el-dropdown-item command="password" :disabled="busyUserId === row.id">
                        重置密码
                      </el-dropdown-item>
                      <el-dropdown-item command="status" :disabled="busyUserId === row.id">
                        {{ row.status === 1 ? '禁用账号' : '启用账号' }}
                      </el-dropdown-item>
                      <el-dropdown-item divided command="delete" class="danger-text" :disabled="busyUserId === row.id">
                        删除账号
                      </el-dropdown-item>
                    </el-dropdown-menu>
                  </template>
                </el-dropdown>
              </div>
            </template>
          </el-table-column>
          <template #empty>
            <el-empty :image-size="80" description="当前没有符合条件的用户">
              <el-button @click="resetSearch">
                重置筛选
              </el-button>
              <el-button type="primary" @click="handleAdd">
                新增用户
              </el-button>
            </el-empty>
          </template>
        </el-table>
        <div class="pagination-wrap">
          <el-pagination v-model:current-page="currentPage" v-model:page-size="pageSize" :page-sizes="[20, 50, 100]" :total="total" layout="total, prev, pager, next, sizes" @size-change="handleSearch" @current-change="fetchData" />
        </div>
      </ListState>
    </el-card>
    <!-- 新增/编辑用户抽屉 -->
    <el-drawer
      v-model="dialogVisible"
      :title="isEdit ? '编辑用户' : '新增用户'"
      size="480px"
      :close-on-click-modal="false" :close-on-press-escape="!submitLoading && !resetPasswordLoading" :show-close="!submitLoading && !resetPasswordLoading"
      @closed="resetForm"
    >
      <el-form
        ref="formRef"
        :model="form"
        :rules="formRules"
        label-position="top"
      >
        <el-form-item label="用户名" prop="username">
          <el-input v-model="form.username" :disabled="isEdit" placeholder="请输入用户名" />
        </el-form-item>
        <el-form-item v-if="!isEdit" label="密码" prop="password">
          <el-input
            v-model="form.password"
            type="password"
            show-password
            placeholder="请输入密码（6至18位）"
            />
        </el-form-item>
        <el-form-item label="昵称" prop="nickname">
          <el-input v-model="form.nickname" placeholder="请输入昵称" />
        </el-form-item>
        <el-form-item label="邮箱" prop="email">
          <el-input v-model="form.email" placeholder="请输入邮箱" />
        </el-form-item>
        <el-form-item label="手机号" prop="phone">
          <el-input v-model="form.phone" placeholder="请输入手机号" />
        </el-form-item>
        <el-form-item label="角色" prop="role">
          <el-select v-model="form.role" placeholder="请选择角色" style="width: 100%">
            <el-option label="管理员" value="admin" />
            <el-option label="普通用户" value="user" />
          </el-select>
        </el-form-item>
        <el-form-item label="部门" prop="deptId">
          <el-tree-select
            v-model="form.deptId"
            :data="deptTree"
            :props="{ label: 'name', value: 'id', children: 'children' }"
            placeholder="请选择部门"
            filterable
            check-strictly
            clearable
            style="width: 100%"
            />
        </el-form-item>
        <el-form-item label="状态" prop="status">
          <el-radio-group v-model="form.status">
            <el-radio :value="1">
              启用
            </el-radio>
            <el-radio :value="0">
              禁用
            </el-radio>
          </el-radio-group>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="submitLoading" @click="dialogVisible = false">
          取消
        </el-button>
        <el-button type="primary" :loading="submitLoading" @click="handleSubmit">
          保存
        </el-button>
      </template>
    </el-drawer>
    <!-- 重置密码抽屉 -->
    <el-drawer
      v-model="resetPasswordVisible"
      title="重置密码"
      size="480px"
      :close-on-click-modal="false" :close-on-press-escape="!submitLoading && !resetPasswordLoading" :show-close="!submitLoading && !resetPasswordLoading"
      @closed="resetPasswordForm"
    >
      <el-form
        ref="resetPasswordFormRef"
        :model="resetPasswordData"
        :rules="resetPasswordRules"
        label-position="top"
      >
        <el-form-item label="用户">
          <span>
            {{ resetPasswordTarget?.nickname || resetPasswordTarget?.username || '-' }}
          </span>
        </el-form-item>
        <el-form-item label="新密码" prop="newPassword">
          <el-input
            v-model="resetPasswordData.newPassword"
            type="password"
            show-password
            placeholder="请输入新密码（6至18位）"
            />
        </el-form-item>
        <el-form-item label="确认密码" prop="confirmPassword">
          <el-input
            v-model="resetPasswordData.confirmPassword"
            type="password"
            show-password
            placeholder="请再次输入新密码"
            />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="resetPasswordLoading" @click="resetPasswordVisible = false">
          取消
        </el-button>
        <el-button type="primary" :loading="resetPasswordLoading" @click="submitResetPassword">
          保存
        </el-button>
      </template>
    </el-drawer>
    <UserDetails v-model="detailVisible" :user="detailUser" />
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, computed } from 'vue'
import { Search, Plus, ArrowDown } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { FormInstance, FormRules, FormItemRule } from 'element-plus'
import {
  getUsersPage,
  createUser,
  updateUser,
  deleteUser,
  updateUserStatus,
  resetUserPassword,
} from '../api/user'
import { getDeptTree, flattenDepartments, type DeptNode } from '../api/dept'
import type { UserRecord } from '../api/user'
import PageHeader from '../components/PageHeader.vue'
import ListState from '../components/ListState.vue'
import UserDetails from '../components/UserDetails.vue'
import { validateNewPassword } from '../utils/passwordPolicy'

const searchKeyword = ref('')
const searchStatus = ref<number | null>(null)
const currentPage = ref(1)
const pageSize = ref(20)
const total = ref(0)
const tableData = ref<UserRecord[]>([])
const tableLoading = ref(false)

const dialogVisible = ref(false)
const isEdit = ref(false)
const submitLoading = ref(false)
const formRef = ref<FormInstance>()
const deptTree = ref<DeptNode[]>([])
const departmentNames = computed(() => new Map(flattenDepartments(deptTree.value).map(dept => [dept.id, dept.name])))
const loadError = ref(false)
const detailVisible = ref(false)
const detailUser = ref<UserRecord | null>(null)
const busyUserId = ref<number | null>(null)
let requestId = 0
function departmentName(row: UserRecord) { return row.deptName || (row.deptId ? departmentNames.value.get(row.deptId) || '未知部门' : '未分配部门') }
function showDetails(row: UserRecord) { detailUser.value = { ...row, deptName: departmentName(row) }; detailVisible.value = true }
function resetSearch() { searchKeyword.value = ''; searchStatus.value = null; handleSearch() }
function handleMore(command: string, row: UserRecord) {
  if (busyUserId.value === row.id) return
  if (command === 'password') handleResetPassword(row)
  if (command === 'status') handleStatusChange(row, row.status !== 1)
  if (command === 'delete') handleDelete(row)
}

const defaultForm = () => ({
  id: undefined as number | undefined,
  username: '',
  password: '',
  nickname: '',
  email: '',
  phone: '',
  role: 'user',
  deptId: undefined as number | undefined,
  status: 1,
})

const form = reactive(defaultForm())

const resetPasswordVisible = ref(false)
const resetPasswordLoading = ref(false)
const resetPasswordFormRef = ref<FormInstance>()
const resetPasswordTarget = ref<UserRecord | null>(null)
const resetPasswordData = reactive({
  newPassword: '',
  confirmPassword: '',
})

const validateConfirmPassword: FormItemRule['validator'] = (_rule, value, callback) => {
  if (!value) {
    callback(new Error('请再次输入新密码'))
    return
  }
  if (value !== resetPasswordData.newPassword) {
    callback(new Error('两次输入的密码不一致'))
    return
  }
  callback()
}

const formRules: FormRules = {
  username: [{ required: true, message: '请输入用户名', trigger: 'blur' }],
  password: [{ required: true, validator: validateNewPassword, trigger: 'blur' }],
  nickname: [{ required: true, message: '请输入昵称', trigger: 'blur' }],
  role: [{ required: true, message: '请选择角色', trigger: 'change' }],
}

const resetPasswordRules: FormRules = {
  newPassword: [{ required: true, validator: validateNewPassword, trigger: 'blur' }],
  confirmPassword: [{ validator: validateConfirmPassword, trigger: 'blur' }],
}

function resetForm() {
  formRef.value?.clearValidate()
  Object.assign(form, defaultForm())
}

function resetPasswordForm() {
  resetPasswordData.newPassword = ''
  resetPasswordData.confirmPassword = ''
  resetPasswordTarget.value = null
  resetPasswordFormRef.value?.clearValidate()
}

async function fetchData() {
  const currentRequest = ++requestId
  tableLoading.value = true
  loadError.value = false
  try {
    const res = await getUsersPage({
      keyword: searchKeyword.value.trim() || undefined,
      status: typeof searchStatus.value === 'number' ? searchStatus.value : undefined,
      page: currentPage.value,
      pageSize: pageSize.value,
    })
    if (currentRequest !== requestId) return
    const data = res.data
    tableData.value = data.records ?? data.data ?? []
    total.value = data.total ?? 0
    const lastPage = Math.max(1, Math.ceil(total.value / pageSize.value))
    if (currentPage.value > lastPage) {
      currentPage.value = lastPage
      fetchData()
      return
    }
  } catch {
    if (currentRequest === requestId) loadError.value = true
  } finally {
    if (currentRequest === requestId) tableLoading.value = false
  }
}

function handleSearch() {
  currentPage.value = 1
  fetchData()
}

async function loadDeptTree() {
  try {
    const res = await getDeptTree()
    deptTree.value = res.data ?? []
  } catch {
    deptTree.value = []
  }
}

function handleAdd() {
  resetForm()
  isEdit.value = false
  loadDeptTree()
  dialogVisible.value = true
  formRef.value?.clearValidate()
}

function handleEdit(row: UserRecord) {
  isEdit.value = true
  loadDeptTree()
  form.id = row.id
  form.username = row.username
  form.password = ''
  form.nickname = row.nickname
  form.email = row.email || ''
  form.phone = row.phone || ''
  form.role = row.role
  form.deptId = row.deptId
  form.status = row.status
  dialogVisible.value = true
  formRef.value?.clearValidate()
}

function handleResetPassword(row: UserRecord) {
  resetPasswordTarget.value = row
  resetPasswordVisible.value = true
}

async function submitResetPassword() {
  const valid = await resetPasswordFormRef.value?.validate().catch(() => false)
  if (!valid || !resetPasswordTarget.value || resetPasswordLoading.value) return

  resetPasswordLoading.value = true
  try {
    await resetUserPassword(resetPasswordTarget.value.id, resetPasswordData.newPassword)
    ElMessage.success('密码重置成功')
    resetPasswordVisible.value = false
  } catch {
    // handled by interceptor
  } finally {
    resetPasswordLoading.value = false
  }
}

async function handleSubmit() {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid || submitLoading.value) return

  submitLoading.value = true
  try {
    if (isEdit.value) {
      await updateUser({
        id: form.id,
        username: form.username,
        nickname: form.nickname,
        email: form.email,
        phone: form.phone,
        role: form.role,
        deptId: form.deptId,
        status: form.status,
      })
      ElMessage.success('更新成功')
    } else {
      await createUser({
        username: form.username,
        password: form.password,
        nickname: form.nickname,
        email: form.email,
        phone: form.phone,
        role: form.role,
        deptId: form.deptId,
        status: form.status,
      })
      ElMessage.success('创建成功')
    }
    dialogVisible.value = false
    fetchData()
  } catch {
    // handled by interceptor
  } finally {
    submitLoading.value = false
  }
}

async function handleStatusChange(row: UserRecord, val: boolean) {
  const status = val ? 1 : 0
  if (!val) {
    try { await ElMessageBox.confirm('禁用后该用户将无法登录，可随时重新启用。', '确定禁用该账号？', { confirmButtonText: '确认禁用', cancelButtonText: '取消', type: 'warning' }) }
    catch { return }
  }
  busyUserId.value = row.id
  try {
    await updateUserStatus(row.id, status)
    ElMessage.success(status === 1 ? '已启用' : '已禁用')
    await fetchData()
  } catch { /* 错误由拦截器提示 */ }
  finally { busyUserId.value = null }
}
async function handleDelete(row: UserRecord) {
  try {
    await ElMessageBox.confirm('删除账号后该用户将无法登录。请确认是否删除“' + (row.nickname || row.username) + '”。', '确定删除该用户？', {
      confirmButtonText: '确认删除', cancelButtonText: '取消', type: 'warning', confirmButtonClass: 'el-button--danger',
    })
  } catch { return }
  busyUserId.value = row.id
  try { await deleteUser(row.id); ElMessage.success('删除成功'); await fetchData() }
  catch { /* 错误由拦截器提示 */ }
  finally { busyUserId.value = null }
}
fetchData()
loadDeptTree()
</script>
