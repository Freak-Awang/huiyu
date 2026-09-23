<template>
  <div class="admin-page">
    <PageHeader title="客户端版本" description="管理桌面客户端发布、更新包与灰度策略。">
      <el-button type="primary" :icon="Upload" @click="openPublishDialog">
        发布新版本
      </el-button>
    </PageHeader>
    <div class="kpi-grid">
      <section v-for="metric in metrics" :key="metric.label" class="panel kpi-card">
        <p class="kpi-label">
          {{ metric.label }}
        </p>
        <el-skeleton v-if="statisticsLoading" animated :rows="1" />
        <template v-else>
          <p class="kpi-value">
            {{ metric.value }}
            <span v-if="metric.suffix" class="metric-suffix">
              {{ metric.suffix }}
            </span>
          </p>
          <p class="muted">
            {{ statisticsError ? '统计加载失败' : metric.note }}
          </p>
        </template>
      </section>
    </div>
    <el-card shadow="never">
      <div class="filter-bar">
        <el-select v-model="query.channel" class="filter-select" placeholder="全部渠道" aria-label="版本渠道" clearable @change="searchVersions">
          <el-option label="稳定版 stable" value="stable" />
          <el-option label="测试版 beta" value="beta" />
          <el-option label="预览版 alpha" value="alpha" />
        </el-select>
        <el-button text @click="query.channel = ''; searchVersions()">
          重置筛选
        </el-button>
        <span class="filter-spacer" />
        <el-button :icon="Refresh" :loading="loading" @click="refreshAll">
          刷新
        </el-button>
      </div>
      <ListState :loading="loading" :error="loadError" @retry="loadVersions">
        <el-table :data="versions" row-key="id">
          <el-table-column prop="version" label="版本号" min-width="110" />
          <el-table-column prop="buildNumber" label="构建号" min-width="90" />
          <el-table-column prop="channel" label="渠道" min-width="100" />
          <el-table-column label="更新类型" min-width="100">
            <template #default="{ row }">
              {{ updateTypeLabel(row.updateType) }}
            </template>
          </el-table-column>
          <el-table-column label="状态" min-width="90">
            <template #default="{ row }">
              <el-tag size="small" :type="statusTag(row.status)">
                {{ statusLabel(row.status) }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="创建时间" min-width="170">
            <template #default="{ row }">
              {{ row.createTime?.replace('T', ' ') || '—' }}
            </template>
          </el-table-column>
          <el-table-column label="操作" width="220">
            <template #default="{ row }">
              <div class="row-actions">
                <el-button link @click="openPackagesDrawer(row)">
                  查看
                </el-button>
                <el-button link @click="openGrayDialog(row)">
                  灰度策略
                </el-button>
                <el-dropdown trigger="click" @command="(status: number) => changeStatus(row, status)">
                  <el-button link :loading="busyVersion === row.id">
                    更多
                    <el-icon class="el-icon--right">
                      <ArrowDown />
                    </el-icon>
                  </el-button>
                  <template #dropdown>
                    <el-dropdown-menu>
                      <el-dropdown-item v-if="row.status !== 1" :command="1" :disabled="busyVersion === row.id">
                        发布版本
                      </el-dropdown-item>
                      <el-dropdown-item v-else :command="2" class="danger-text" :disabled="busyVersion === row.id">
                        下架版本
                      </el-dropdown-item>
                    </el-dropdown-menu>
                  </template>
                </el-dropdown>
              </div>
            </template>
          </el-table-column>
          <template #empty>
            <el-empty :image-size="80" description="暂无符合条件的客户端版本">
              <el-button type="primary" @click="openPublishDialog">
                发布新版本
              </el-button>
            </el-empty>
          </template>
        </el-table>
        <div class="pagination-wrap">
          <el-pagination v-model:current-page="query.page" v-model:page-size="query.pageSize" :page-sizes="[20, 50, 100]" :total="total" layout="total, prev, pager, next, sizes" @current-change="loadVersions" @size-change="searchVersions" />
        </div>
      </ListState>
    </el-card>
    <!-- 发布新版本对话框 -->
    <el-drawer v-model="publishDialogVisible" title="发布新版本" size="560px" :close-on-click-modal="false" :close-on-press-escape="!publishing && !savingGray" :show-close="!publishing && !savingGray">
      <el-form ref="publishFormRef" :model="publishForm" :rules="publishRules" label-position="top">
        <el-form-item label="安装包" prop="file">
          <input ref="fileInputRef" type="file" aria-label="客户端安装包" accept=".exe,.msi,.zip,.7z" @change="handleFileChange" />
          <div class="form-tip">
            选择 Windows 客户端安装包，上传完成后可发布或保存为草稿。
          </div>
        </el-form-item>
        <el-form-item label="版本号" prop="version">
          <el-input v-model="publishForm.version" placeholder="如 3.2.5" style="width: 180px" />
        </el-form-item>
        <el-form-item label="构建号" prop="buildNumber">
          <el-input-number v-model="publishForm.buildNumber" :min="1" style="width: 180px" />
        </el-form-item>
        <el-form-item label="渠道">
          <el-select v-model="publishForm.channel" style="width: 180px">
            <el-option label="stable" value="stable" />
            <el-option label="beta" value="beta" />
            <el-option label="alpha" value="alpha" />
          </el-select>
        </el-form-item>
        <el-form-item label="更新类型">
          <el-radio-group v-model="publishForm.updateType">
            <el-radio value="full">
              全量
            </el-radio>
            <el-radio value="force">
              强制
            </el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="更新日志">
          <el-input
            v-model="publishForm.changelog"
            type="textarea"
            :rows="4"
            placeholder="每行一条更新说明"
            />
        </el-form-item>
        <el-form-item label="最低兼容版本" prop="minVersion">
          <el-input v-model="publishForm.minVersion" placeholder="低于此版本强制更新（可空）" style="width: 220px" />
        </el-form-item>
        <el-form-item label="强制截止时间">
          <el-date-picker
            v-model="publishForm.forceDeadline"
            type="datetime"
            placeholder="可空"
            value-format="YYYY-MM-DD HH:mm:ss"
            />
        </el-form-item>
        <el-form-item label="立即发布">
          <el-switch v-model="publishForm.publish" active-text="发布" inactive-text="存为草稿" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="publishing" @click="publishDialogVisible = false">
          取消
        </el-button>
        <el-button type="primary" :loading="publishing" @click="submitPublish">
          {{ publishForm.publish ? '确认发布' : '保存草稿' }}
        </el-button>
      </template>
    </el-drawer>
    <!-- 灰度策略对话框 -->
    <el-drawer v-model="grayDialogVisible" :title="`灰度策略 - ${grayTarget?.version || ''}`" size="560px" :close-on-click-modal="false" :close-on-press-escape="!publishing && !savingGray" :show-close="!publishing && !savingGray">
      <el-form :model="grayForm" label-position="top">
        <el-form-item label="策略类型">
          <el-radio-group v-model="grayForm.strategyType">
            <el-radio value="all">
              全量发布
            </el-radio>
            <el-radio value="gray">
              百分比灰度
            </el-radio>
            <el-radio value="whitelist">
              白名单
            </el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-if="grayForm.strategyType === 'gray'" label="灰度百分比">
          <el-slider v-model="grayForm.grayPercent" :min="0" :max="100" show-input />
          <div class="form-tip">
            仅向所选比例的设备开放更新，同一设备的分组保持一致。
          </div>
        </el-form-item>
        <el-form-item v-if="grayForm.strategyType === 'whitelist'" label="白名单设备">
          <el-input
            v-model="grayWhitelistText"
            type="textarea"
            :rows="4"
            placeholder="每行一个设备 ID"
            />
        </el-form-item>
        <el-form-item label="生效时间">
          <el-date-picker v-model="grayForm.startTime" type="datetime" value-format="YYYY-MM-DD HH:mm:ss" />
        </el-form-item>
        <el-form-item label="截止时间">
          <el-date-picker v-model="grayForm.endTime" type="datetime" placeholder="可空，长期有效" value-format="YYYY-MM-DD HH:mm:ss" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="savingGray" @click="grayDialogVisible = false">
          取消
        </el-button>
        <el-button type="primary" :loading="savingGray" @click="submitGray">
          保存策略
        </el-button>
      </template>
    </el-drawer>
    <!-- 更新包抽屉 -->
    <el-drawer v-model="packagesDrawerVisible" :title="`更新包 - ${packagesTarget?.version || ''}`" size="640px">
      <el-descriptions v-if="packagesTarget" :column="2" class="release-details">
        <el-descriptions-item label="构建号">
          {{ packagesTarget.buildNumber }}
        </el-descriptions-item>
        <el-descriptions-item label="最低兼容">
          {{ packagesTarget.minVersion || '未设置' }}
        </el-descriptions-item>
        <el-descriptions-item label="强制截止">
          {{ packagesTarget.forceDeadline || '未设置' }}
        </el-descriptions-item>
      </el-descriptions>
      <ListState :loading="loadingPackages" :error="packagesError" @retry="retryPackages">
        <el-table :data="packages">
          <el-table-column label="类型" width="80">
            <template #default="{ row }">
              <el-tag size="small" :type="row.packageType === 'patch' ? 'warning' : 'primary'">
                {{ row.packageType === 'patch' ? '补丁' : '全量' }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="fromVersion" label="起始版本" width="90">
            <template #default="{ row }">
              {{ row.fromVersion || '-' }}
            </template>
          </el-table-column>
          <el-table-column prop="fileName" label="文件名" min-width="130" show-overflow-tooltip />
          <el-table-column label="大小" width="100">
            <template #default="{ row }">
              {{ formatSize(row.fileSize) }}
            </template>
          </el-table-column>
          <el-table-column prop="downloadCount" label="下载次数" width="80" />
        </el-table>
      </ListState>
      <template #footer>
        <el-button @click="packagesDrawerVisible = false">
          关闭
        </el-button>
      </template>
    </el-drawer>
  </div>
</template>

<script setup lang="ts">
/**
 * 客户端版本发布管理页：统计概览、版本 CRUD、灰度配置、更新包查看。
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { Upload, Refresh, ArrowDown } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox, type FormInstance, type FormRules } from 'element-plus'
import PageHeader from '../components/PageHeader.vue'
import ListState from '../components/ListState.vue'
import {
    getVersionsPage,
    publishVersion,
    updateVersionStatus,
    getVersionPackages,
    saveGrayStrategy,
    getUpdateStatistics,
    type ReleaseVersion,
    type ReleasePackage,
    type UpdateStatistics,
} from '../api/release'

const loading = ref(false)
const versions = ref<ReleaseVersion[]>([])
const total = ref(0)
const query = reactive({ channel: '', page: 1, pageSize: 20 })
const statistics = ref<UpdateStatistics | null>(null)
const statisticsLoading = ref(false)
const statisticsError = ref(false)
const loadError = ref(false)
const packagesError = ref(false)
const busyVersion = ref<number | null>(null)
let versionsRequestId = 0
let packagesRequestId = 0
const metrics = computed(() => [
    { label: '已追踪设备', value: statistics.value?.trackedDevices?.toLocaleString() ?? '—', suffix: '', note: '已上报版本的客户端设备' },
    { label: '安装成功', value: statistics.value?.installSuccessCount?.toLocaleString() ?? '—', suffix: '', note: '累计成功安装次数' },
    { label: '安装失败', value: statistics.value?.installFailedCount?.toLocaleString() ?? '—', suffix: '', note: '累计失败安装次数' },
    { label: '安装成功率', value: statistics.value?.installSuccessRate ?? '—', suffix: statistics.value?.installSuccessRate != null ? '%' : '', note: '成功安装占全部安装事件的比例' },
])
function searchVersions() { query.page = 1; loadVersions() }
function refreshAll() { loadVersions(); loadStatistics() }
function retryPackages() { if (packagesTarget.value) openPackagesDrawer(packagesTarget.value) }

// ---- 发布新版本 ----
const publishFormRef = ref<FormInstance>()
const publishRules: FormRules = {
    file: [{ required: true, message: '请选择安装包文件', trigger: 'change' }],
    version: [{ required: true, pattern: /^\d+\.\d+\.\d+$/, message: '请输入 x.y.z 格式的版本号', trigger: 'blur' }],
    buildNumber: [{ required: true, type: 'integer', min: 1, message: '请输入大于 0 的整数', trigger: 'change' }],
    minVersion: [{ pattern: /^\d+\.\d+\.\d+$/, message: '请输入 x.y.z 格式的版本号', trigger: 'blur' }],
}
const publishDialogVisible = ref(false)
const publishing = ref(false)
const fileInputRef = ref<HTMLInputElement | null>(null)
const publishForm = reactive({
    file: null as File | null,
    version: '',
    buildNumber: 1,
    channel: 'stable',
    updateType: 'full',
    changelog: '',
    minVersion: '',
    forceDeadline: '',
    publish: true,
})

// ---- 灰度策略 ----
const grayDialogVisible = ref(false)
const savingGray = ref(false)
const grayTarget = ref<ReleaseVersion | null>(null)
const grayWhitelistText = ref('')
const grayForm = reactive({
    strategyType: 'all' as 'all' | 'gray' | 'whitelist',
    grayPercent: 10,
    startTime: '',
    endTime: '',
})

// ---- 更新包 ----
const packagesDrawerVisible = ref(false)
const loadingPackages = ref(false)
const packages = ref<ReleasePackage[]>([])
const packagesTarget = ref<ReleaseVersion | null>(null)

onMounted(() => {
    loadVersions()
    loadStatistics()
})

async function loadVersions() {
    const id = ++versionsRequestId
    loading.value = true
    loadError.value = false
    try {
        const res = await getVersionsPage({ channel: query.channel || undefined, page: query.page, pageSize: query.pageSize })
        if (id !== versionsRequestId) return
        versions.value = res.data.data ?? res.data.records ?? []
        total.value = res.data.total ?? 0
    } catch { if (id === versionsRequestId) loadError.value = true }
    finally { if (id === versionsRequestId) loading.value = false }
}
async function loadStatistics() {
    statisticsLoading.value = true
    statisticsError.value = false
    try { const res = await getUpdateStatistics(); statistics.value = res.data }
    catch { statistics.value = null; statisticsError.value = true }
    finally { statisticsLoading.value = false }
}

function openPublishDialog() {
    publishFormRef.value?.clearValidate()
    publishForm.file = null
    publishForm.version = ''
    publishForm.buildNumber = 1
    publishForm.updateType = 'full'
    publishForm.channel = 'stable'
    publishForm.changelog = ''
    publishForm.minVersion = ''
    publishForm.forceDeadline = ''
    publishForm.publish = true
    if (fileInputRef.value) fileInputRef.value.value = ''
    publishDialogVisible.value = true
}

function handleFileChange(event: Event) {
    const input = event.target as HTMLInputElement
    publishForm.file = input.files?.[0] || null
    publishFormRef.value?.validateField('file').catch(() => false)
}

async function submitPublish() {
    if (publishing.value) return
    const valid = await publishFormRef.value?.validate().catch(() => false)
    if (!valid || !publishForm.file || publishing.value) return
    publishing.value = true
    try {
        // 更新日志按行转换为 JSON 数组
        const changelogLines = publishForm.changelog
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean)
        await publishVersion({
            file: publishForm.file,
            version: publishForm.version,
            buildNumber: publishForm.buildNumber,
            channel: publishForm.channel,
            updateType: publishForm.updateType,
            changelog: changelogLines.length ? JSON.stringify(changelogLines) : undefined,
            minVersion: publishForm.minVersion || undefined,
            forceDeadline: publishForm.forceDeadline || undefined,
            publish: publishForm.publish,
        })
        ElMessage.success(publishForm.publish ? '版本发布成功' : '草稿保存成功')
        publishDialogVisible.value = false
        loadVersions()
    } catch { /* 错误由拦截器提示 */ } finally {
        publishing.value = false
    }
}

async function changeStatus(row: ReleaseVersion, status: number) {
    if (busyVersion.value === row.id) return
    const action = status === 1 ? '发布' : '下架'
    try {
        await ElMessageBox.confirm(status === 1 ? '发布后，符合发布策略的客户端可获取该更新。' : '下架后，客户端将不再获取该版本的更新。', '确定' + action + '版本 ' + row.version + '？', {
            confirmButtonText: '确认' + action, cancelButtonText: '取消', type: 'warning', confirmButtonClass: status === 2 ? 'el-button--danger' : '',
        })
    } catch { return }
    busyVersion.value = row.id
    try { await updateVersionStatus(row.id, status); ElMessage.success('已' + action); await loadVersions() }
    catch { /* 错误由拦截器提示 */ }
    finally { busyVersion.value = null }
}

function openGrayDialog(row: ReleaseVersion) {
    grayTarget.value = row
    grayForm.strategyType = 'all'
    grayForm.grayPercent = 10
    grayForm.startTime = ''
    grayForm.endTime = ''
    grayWhitelistText.value = ''
    grayDialogVisible.value = true
}

async function submitGray() {
    if (!grayTarget.value || savingGray.value) return
    if (grayForm.strategyType === 'whitelist' && !grayWhitelistText.value.trim()) { ElMessage.warning('请输入白名单设备'); return }
    if (grayForm.startTime && grayForm.endTime && grayForm.endTime <= grayForm.startTime) { ElMessage.warning('截止时间应晚于生效时间'); return }
    savingGray.value = true
    try {
        const whitelist = grayWhitelistText.value
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean)
        await saveGrayStrategy(grayTarget.value.id, {
            strategyType: grayForm.strategyType,
            grayPercent: grayForm.grayPercent,
            whitelist: grayForm.strategyType === 'whitelist' ? whitelist : undefined,
            startTime: grayForm.startTime || undefined,
            endTime: grayForm.endTime || undefined,
        })
        ElMessage.success('灰度策略已保存')
        grayDialogVisible.value = false
    } catch { /* 错误由拦截器提示 */ } finally {
        savingGray.value = false
    }
}

async function openPackagesDrawer(row: ReleaseVersion) {
    const id = ++packagesRequestId
    packagesTarget.value = row
    packagesDrawerVisible.value = true
    loadingPackages.value = true
    packagesError.value = false
    packages.value = []
    try { const res = await getVersionPackages(row.id); if (id === packagesRequestId) packages.value = res.data ?? [] }
    catch { if (id === packagesRequestId) packagesError.value = true }
    finally { if (id === packagesRequestId) loadingPackages.value = false }
}

function updateTypeLabel(type: string) {
    return { none: '无', incremental: '增量', full: '全量', force: '强制' }[type] || type
}

function statusLabel(status: number) {
    return { 0: '草稿', 1: '已发布', 2: '已下架' }[status] || '未知'
}

function statusTag(status: number) {
    return status === 1 ? 'success' : 'info'
}

function formatSize(bytes?: number) {
    const value = bytes || 0
    if (value >= 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`
    if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`
    return `${value} B`
}
</script>

<style scoped>
.metric-suffix { font-size: 18px; margin-left: 4px; }
.release-details { margin-bottom: 24px; }
</style>
