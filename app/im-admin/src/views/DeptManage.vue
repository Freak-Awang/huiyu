<template>
  <div class="admin-page">
    <PageHeader title="组织架构" description="维护部门层级，快速查看部门成员。">
      <el-button type="primary" :icon="Plus" @click="handleAdd(null)">
        新增部门
      </el-button>
    </PageHeader>
    <div class="organization-grid">
      <section class="panel department-panel" aria-label="部门树">
        <div class="panel-heading">
          <h3>
            部门目录
          </h3>
          <span class="muted">
            {{ flatDepartments.length }} 个部门
          </span>
        </div>
        <div class="tree-search">
          <el-input v-model="treeKeyword" :prefix-icon="Search" clearable placeholder="搜索部门" aria-label="搜索部门" />
        </div>
        <ListState :loading="treeLoading" :error="treeError" @retry="fetchTree">
          <el-tree ref="treeRef" :data="treeData" :props="{ label: 'name', children: 'children' }" node-key="id" highlight-current default-expand-all :expand-on-click-node="false" :current-node-key="selectedDept?.id" :filter-node-method="filterDepartment" @node-click="selectDepartment">
            <template #default="{ data }">
              <span class="tree-node">
                <el-icon>
                  <Folder />
                </el-icon>
                <span class="tree-label" :title="data.name">
                  {{ data.name }}
                </span>
                <span v-if="data.status !== 1" class="muted">
                  禁用
                </span>
              </span>
            </template>
          </el-tree>
          <el-empty v-if="!treeData.length" :image-size="64" description="暂无部门">
            <el-button @click="handleAdd(null)">
              新增部门
            </el-button>
          </el-empty>
        </ListState>
      </section>
      <section class="panel member-panel">
        <template v-if="selectedDept">
          <div class="panel-heading">
            <div>
              <div class="department-heading">
                <h2>
                  {{ selectedDept.name }}
                </h2>
                <el-tag size="small" :type="selectedDept.status === 1 ? 'success' : 'info'">
                  {{ selectedDept.status === 1 ? '正常' : '禁用' }}
                </el-tag>
              </div>
              <p class="muted">
                部门直属成员 · {{ members.length }} 人
              </p>
            </div>
            <div class="row-actions">
              <el-button @click="handleAdd(selectedDept)">
                新增子部门
              </el-button>
              <el-button @click="handleEdit(selectedDept)">
                编辑部门
              </el-button>
              <el-dropdown trigger="click" @command="deleteSelected">
                <el-button :loading="deleting">
                  更多
                  <el-icon class="el-icon--right">
                    <ArrowDown />
                  </el-icon>
                </el-button>
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item command="delete" class="danger-text" :disabled="deleting">
                      删除部门
                    </el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
            </div>
          </div>
          <div class="panel-body">
            <div class="filter-bar">
              <el-input v-model="memberKeyword" class="search-input" :prefix-icon="Search" clearable placeholder="搜索成员姓名 / 账号" aria-label="搜索部门成员" @input="memberPage = 1" />
              <span class="filter-spacer" />
              <span class="muted">
                {{ filteredMembers.length }} 位成员
              </span>
            </div>
            <ListState :loading="membersLoading" :error="membersError" @retry="loadMembers">
              <el-table :data="pagedMembers" row-key="id">
                <el-table-column label="姓名" min-width="140">
                  <template #default="{ row }">
                    <div class="identity">
                      <el-avatar :size="30">
                        {{ (row.nickname || row.username).slice(0, 1) }}
                      </el-avatar>
                      <span>
                        {{ row.nickname || '—' }}
                      </span>
                    </div>
                  </template>
                </el-table-column>
                <el-table-column prop="username" label="账号" min-width="120" show-overflow-tooltip />
                <el-table-column label="角色" width="100">
                  <template #default="{ row }">
                    {{ row.role === 'admin' ? '管理员' : '普通用户' }}
                  </template>
                </el-table-column>
                <el-table-column label="状态" width="80">
                  <template #default="{ row }">
                    <el-tag size="small" :type="row.status === 1 ? 'success' : 'info'">
                      {{ row.status === 1 ? '正常' : '禁用' }}
                    </el-tag>
                  </template>
                </el-table-column>
                <el-table-column label="操作" width="80">
                  <template #default="{ row }">
                    <div class="row-actions">
                      <el-button link @click="detailUser = row; detailVisible = true">
                        查看
                      </el-button>
                    </div>
                  </template>
                </el-table-column>
                <template #empty>
                  <el-empty :image-size="80" description="当前部门暂无符合条件的成员" />
                </template>
              </el-table>
              <div class="pagination-wrap">
                <el-pagination v-model:current-page="memberPage" v-model:page-size="memberPageSize" :page-sizes="[20, 50, 100]" :total="filteredMembers.length" layout="total, prev, pager, next, sizes" @size-change="memberPage = 1" />
              </div>
            </ListState>
          </div>
        </template>
        <el-empty v-else description="选择左侧部门，查看成员与部门信息" :image-size="100" />
      </section>
    </div>
    <!-- 新增/编辑部门抽屉 -->
    <el-drawer
      v-model="dialogVisible"
      :title="isEdit ? '编辑部门' : '新增部门'"
      size="480px"
      :close-on-click-modal="false" :close-on-press-escape="!submitLoading" :show-close="!submitLoading"
      @closed="resetForm"
    >
      <el-form
        ref="formRef"
        :model="form"
        :rules="formRules"
        label-position="top"
      >
        <el-form-item label="上级部门" prop="parentId">
          <el-tree-select
            v-model="form.parentId"
            :data="parentOptions"
            :props="{ label: 'name', value: 'id', children: 'children' }"
            placeholder="不选则为顶级部门"
            filterable
            check-strictly
            clearable
            style="width: 100%"
            />
        </el-form-item>
        <el-form-item label="部门名称" prop="name">
          <el-input v-model="form.name" placeholder="请输入部门名称" />
        </el-form-item>
        <el-form-item label="排序" prop="sortOrder">
          <el-input-number
            v-model="form.sortOrder"
            :min="0"
            :max="9999"
            placeholder="数字越小越靠前"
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
          确定
        </el-button>
      </template>
    </el-drawer>
    <UserDetails v-model="detailVisible" :user="detailUser" />
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, computed, watch, nextTick } from 'vue'
import { Plus, Search, Folder, ArrowDown } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { FormInstance, FormRules, TreeInstance } from 'element-plus'
import { getDeptTree, createDept, updateDept, deleteDept, flattenDepartments, type DeptNode } from '../api/dept'
import { getDeptMembers, type UserRecord } from '../api/user'
import PageHeader from '../components/PageHeader.vue'
import ListState from '../components/ListState.vue'
import UserDetails from '../components/UserDetails.vue'

const treeData = ref<DeptNode[]>([]) // 部门树数据

const dialogVisible = ref(false) // 弹窗显隐
const isEdit = ref(false) // 是否为编辑模式
const submitLoading = ref(false) // 提交按钮加载态
const formRef = ref<FormInstance>()

const defaultForm = () => ({
  id: undefined as number | undefined,
  parentId: undefined as number | undefined,
  name: '',
  sortOrder: 0,
  status: 1,
})

const form = reactive(defaultForm())
const treeLoading = ref(false)
const treeError = ref(false)
const treeRef = ref<TreeInstance>()
const treeKeyword = ref('')
const selectedDept = ref<DeptNode | null>(null)
const flatDepartments = computed(() => flattenDepartments(treeData.value))
const parentOptions = computed(() => {
  const prune = (nodes: DeptNode[]): DeptNode[] => nodes.filter(node => node.id !== form.id).map(node => ({ ...node, children: prune(node.children ?? []) }))
  return prune(treeData.value)
})
const members = ref<UserRecord[]>([])
const membersLoading = ref(false)
const membersError = ref(false)
const memberKeyword = ref('')
const memberPage = ref(1)
const memberPageSize = ref(20)
const deleting = ref(false)
const detailVisible = ref(false)
const detailUser = ref<UserRecord | null>(null)
let memberRequestId = 0
const filteredMembers = computed(() => members.value.filter(user => (user.nickname + ' ' + user.username).toLowerCase().includes(memberKeyword.value.trim().toLowerCase())))
const pagedMembers = computed(() => filteredMembers.value.slice((memberPage.value - 1) * memberPageSize.value, memberPage.value * memberPageSize.value))
watch(treeKeyword, value => treeRef.value?.filter(value))
function filterDepartment(keyword: string, data: DeptNode) { return data.name.toLowerCase().includes(keyword.toLowerCase()) }
function selectDepartment(dept: DeptNode) { selectedDept.value = dept; memberPage.value = 1; memberKeyword.value = ''; loadMembers() }
async function loadMembers() {
  if (!selectedDept.value) return
  const id = ++memberRequestId
  membersLoading.value = true
  membersError.value = false
  members.value = []
  try { const data = await getDeptMembers(selectedDept.value.id); if (id === memberRequestId) members.value = data }
  catch { if (id === memberRequestId) membersError.value = true }
  finally { if (id === memberRequestId) membersLoading.value = false }
}
function deleteSelected() { if (selectedDept.value) handleDelete(selectedDept.value) }

const formRules: FormRules = {
  name: [{ required: true, message: '请输入部门名称', trigger: 'blur' }],
  sortOrder: [{ required: true, message: '请输入排序值', trigger: 'blur' }],
}

/** 重置表单为初始值 */
function resetForm() {
  formRef.value?.clearValidate()
  Object.assign(form, defaultForm())
}

/** 加载部门树 */
async function fetchTree() {
  treeLoading.value = true
  treeError.value = false
  try {
    const res = await getDeptTree()
    treeData.value = res.data ?? []
    const selected = flatDepartments.value.find(dept => dept.id === selectedDept.value?.id) || treeData.value[0]
    if (selected) selectDepartment(selected)
    else { selectedDept.value = null; members.value = [] }
  } catch { treeError.value = true }
  finally { treeLoading.value = false }
  await nextTick()
  treeRef.value?.setCurrentKey(selectedDept.value?.id)
  treeRef.value?.filter(treeKeyword.value)
}

/** 打开新增抽屉，可预选上级部门 */
function handleAdd(parentDept: DeptNode | null) {
  resetForm()
  isEdit.value = false
  form.parentId = parentDept?.id
  dialogVisible.value = true
  formRef.value?.clearValidate()
}

/** 打开编辑抽屉并回填数据 */
function handleEdit(data: DeptNode) {
  isEdit.value = true
  form.id = data.id
  form.parentId = data.parentId || undefined
  form.name = data.name
  form.sortOrder = data.sortOrder ?? 0
  form.status = data.status
  dialogVisible.value = true
  formRef.value?.clearValidate()
}

/** 提交表单：新增或更新部门 */
async function handleSubmit() {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid || submitLoading.value) return

  submitLoading.value = true
  try {
    if (isEdit.value) {
      await updateDept({
        id: form.id,
        name: form.name,
        parentId: form.parentId ?? 0,
        sortOrder: form.sortOrder,
        status: form.status,
      })
      ElMessage.success('更新成功')
    } else {
      await createDept({
        name: form.name,
        parentId: form.parentId ?? 0,
        sortOrder: form.sortOrder,
        status: form.status,
      })
      ElMessage.success('创建成功')
    }
    dialogVisible.value = false
    fetchTree()
  } catch {
    // handled by interceptor
  } finally {
    submitLoading.value = false
  }
}

async function handleDelete(data: DeptNode) {
  if (deleting.value) return
  if (data.children?.length || membersLoading.value || membersError.value || members.value.length) {
    ElMessage.warning('请先调整子部门和直属成员，确认部门为空后再删除。')
    return
  }
  try {
    await ElMessageBox.prompt('删除部门前，请输入部门名称“' + data.name + '”以确认操作。含子部门或成员的部门需先完成调整。', '确定删除该部门？', {
      confirmButtonText: '确认删除', cancelButtonText: '取消', type: 'warning', confirmButtonClass: 'el-button--danger',
      inputPlaceholder: '请输入部门名称', inputValidator: (value: string) => value === data.name || '部门名称不匹配',
    })
  } catch { return }
  deleting.value = true
  try { await deleteDept(data.id); ElMessage.success('删除成功'); await fetchTree() }
  catch { /* 错误由拦截器提示 */ }
  finally { deleting.value = false }
}
fetchTree()
</script>
<style scoped>
.organization-grid { display: grid; grid-template-columns: 280px minmax(0, 1fr); gap: 16px; align-items: start; }
.department-panel { min-height: 500px; padding-bottom: 16px; }
.tree-search { padding: 0 16px 16px; }
.department-panel :deep(.el-tree) { padding: 0 12px; }
.tree-node { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1; padding-right: 8px; }
.tree-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
.department-heading { display: flex; align-items: center; gap: 12px; margin-bottom: 4px; }
.member-panel { min-height: 500px; }
@media (max-width: 1350px) { .organization-grid { grid-template-columns: 260px minmax(0, 1fr); } .member-panel .panel-heading { flex-wrap: wrap; } }
@media (max-width: 1000px) { .organization-grid { grid-template-columns: 1fr; } .department-panel { min-height: auto; } }
</style>
