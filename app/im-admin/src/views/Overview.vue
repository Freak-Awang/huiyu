<template>
  <div class="admin-page">
    <PageHeader :title="`${greeting}，${auth.nickname}`" description="查看企业账号、组织与客户端的最新情况。">
      <span class="muted">
        {{ updatedAt ? `更新于 ${updatedAt}` : '数据尚未更新' }}
      </span>
      <el-button :icon="Refresh" :loading="loading" @click="loadOverview">
        刷新
      </el-button>
    </PageHeader>
    <div class="kpi-grid">
      <section v-for="metric in metrics" :key="metric.label" class="panel kpi-card">
        <p class="kpi-label">
          {{ metric.label }}
        </p>
        <el-skeleton v-if="loading" animated :rows="1" />
        <template v-else>
          <p class="kpi-value">
            {{ metric.value?.toLocaleString() ?? '—' }}
          </p>
          <p class="muted">
            {{ metric.note }}
          </p>
        </template>
      </section>
    </div>
    <div class="overview-grid">
      <section class="panel">
        <div class="panel-heading">
          <div>
            <h3>
              客户端版本分布
            </h3>
            <p class="muted">
              已追踪设备的当前版本
            </p>
          </div>
          <router-link class="section-link" to="/releases">
            管理版本
            <el-icon>
              <ArrowRight />
            </el-icon>
          </router-link>
        </div>
        <div class="panel-body">
          <ListState :loading="loading" :error="states.statistics === 'error'" @retry="loadOverview">
            <div v-if="distribution.length" class="distribution">
              <div v-for="item in distribution" :key="item.version" class="distribution-row">
                <span>
                  {{ item.version || '未知版本' }}
                </span>
                <div class="bar-track">
                  <div class="bar-fill" :style="{ width: `${item.percent}%` }" />
                </div>
                <span class="distribution-value">
                  {{ item.deviceCount }} 台
                </span>
              </div>
            </div>
            <el-empty v-else :image-size="80" description="暂无设备版本数据" />
          </ListState>
        </div>
      </section>
      <section class="panel">
        <div class="panel-heading">
          <h3>
            快捷入口
          </h3>
        </div>
        <div class="quick-links">
          <router-link to="/users">
            <el-icon>
              <User />
            </el-icon>
            <div>
              <h3>
                用户管理
              </h3>
              <p class="muted">
                创建账号与管理账号状态
              </p>
            </div>
            <el-icon>
              <ArrowRight />
            </el-icon>
          </router-link>
          <router-link to="/depts">
            <el-icon>
              <OfficeBuilding />
            </el-icon>
            <div>
              <h3>
                组织架构
              </h3>
              <p class="muted">
                维护部门与查看成员
              </p>
            </div>
            <el-icon>
              <ArrowRight />
            </el-icon>
          </router-link>
          <router-link to="/releases">
            <el-icon>
              <Monitor />
            </el-icon>
            <div>
              <h3>
                客户端版本
              </h3>
              <p class="muted">
                发布更新与配置灰度策略
              </p>
            </div>
            <el-icon>
              <ArrowRight />
            </el-icon>
          </router-link>
        </div>
      </section>
    </div>
    <div class="overview-grid">
      <section class="panel">
        <div class="panel-heading">
          <h3>
            数据连接状态
          </h3>
          <span class="muted">
            本次查询结果
          </span>
        </div>
        <div class="connection-list">
          <div v-for="source in sources" :key="source.key">
            <span>
              {{ source.label }}
            </span>
            <el-tag size="small" :type="states[source.key] === 'ready' ? 'success' : states[source.key] === 'error' ? 'danger' : 'info'">
              {{ states[source.key] === 'ready' ? '连接正常' : states[source.key] === 'error' ? '加载失败' : '查询中' }}
            </el-tag>
          </div>
        </div>
      </section>
      <section class="panel">
        <div class="panel-heading">
          <h3>
            需要关注
          </h3>
        </div>
        <div class="attention-content">
          <el-skeleton v-if="loading" animated :rows="2" />
          <template v-else-if="statistics">
            <div class="attention-number" :class="{ 'has-failures': statistics.installFailedCount > 0 }">
              {{ statistics.installFailedCount.toLocaleString() }}
              <span>
                次安装失败
              </span>
            </div>
            <p>
              累计安装事件中的失败次数，可在客户端版本页查看更新统计。
            </p>
            <router-link class="section-link" to="/releases">
              查看客户端版本
              <el-icon>
                <ArrowRight />
              </el-icon>
            </router-link>
          </template>
          <p v-else>
            更新统计暂不可用，请刷新重试。
          </p>
        </div>
      </section>
    </div>
    <section class="panel">
      <div class="panel-heading">
        <h3>
          最近创建的版本
        </h3>
        <router-link class="section-link" to="/releases">
          查看全部
          <el-icon>
            <ArrowRight />
          </el-icon>
        </router-link>
      </div>
      <div class="panel-body">
        <ListState :loading="loading" :error="states.releases === 'error'" @retry="loadOverview">
          <el-table :data="recentVersions">
            <el-table-column prop="version" label="版本号" min-width="140" />
            <el-table-column prop="channel" label="渠道" min-width="120" />
            <el-table-column label="更新类型" min-width="120">
              <template #default="{ row }">
                {{ row.updateType === 'force' ? '强制更新' : row.updateType === 'incremental' ? '增量更新' : '全量更新' }}
              </template>
            </el-table-column>
            <el-table-column label="状态" min-width="100">
              <template #default="{ row }">
                <el-tag size="small" :type="row.status === 1 ? 'success' : 'info'">
                  {{ row.status === 1 ? '已发布' : row.status === 2 ? '已下架' : '草稿' }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column label="创建时间" min-width="180">
              <template #default="{ row }">
                {{ row.createTime?.replace('T', ' ') || '—' }}
              </template>
            </el-table-column>
            <template #empty>
              <el-empty :image-size="64" description="暂无客户端版本" />
            </template>
          </el-table>
        </ListState>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { Refresh, ArrowRight, User, OfficeBuilding, Monitor } from '@element-plus/icons-vue'
import PageHeader from '../components/PageHeader.vue'
import ListState from '../components/ListState.vue'
import { useAuthStore } from '../stores/auth'
import { getUsersPage } from '../api/user'
import { getDeptTree, flattenDepartments } from '../api/dept'
import { getUpdateStatistics, getVersionsPage, type UpdateStatistics, type ReleaseVersion } from '../api/release'
const auth = useAuthStore()
const hour = new Date().getHours()
const greeting = hour < 12 ? '上午好' : hour < 18 ? '下午好' : '晚上好'
const loading = ref(false)
const updatedAt = ref('')
const userCount = ref<number>()
const enabledCount = ref<number>()
const deptCount = ref<number>()
const statistics = ref<UpdateStatistics | null>(null)
const recentVersions = ref<ReleaseVersion[]>([])
const states = ref<Record<string, 'loading' | 'ready' | 'error'>>({})
const sources = [{ key: 'users', label: '企业账号' }, { key: 'depts', label: '组织架构' }, { key: 'statistics', label: '更新统计' }, { key: 'releases', label: '客户端版本' }]
const metrics = computed(() => [
  { label: '用户总数', value: userCount.value, note: '企业内全部账号' },
  { label: '正常账号', value: enabledCount.value, note: '当前处于启用状态' },
  { label: '组织部门', value: deptCount.value, note: '包含所有层级部门' },
  { label: '已追踪设备', value: statistics.value?.trackedDevices, note: '已上报版本的客户端设备' },
])
const distribution = computed(() => {
  const rows = statistics.value?.versionDistribution ?? []
  const max = Math.max(1, ...rows.map(row => row.deviceCount))
  return rows.map(row => ({ ...row, percent: row.deviceCount / max * 100 }))
})
async function loadOverview() {
  if (loading.value) return
  loading.value = true
  updatedAt.value = ''
  for (const source of sources) states.value[source.key] = 'loading'
  const results = await Promise.allSettled([
    getUsersPage({ pageSize: 1 }), getUsersPage({ status: 1, pageSize: 1 }), getDeptTree(), getUpdateStatistics(), getVersionsPage({ page: 1, pageSize: 5 }),
  ])
  const [users, enabled, depts, stats, releases] = results
  userCount.value = users.status === 'fulfilled' ? users.value.data.total : undefined
  enabledCount.value = enabled.status === 'fulfilled' ? enabled.value.data.total : undefined
  deptCount.value = depts.status === 'fulfilled' ? flattenDepartments(depts.value.data ?? []).length : undefined
  statistics.value = stats.status === 'fulfilled' ? stats.value.data : null
  recentVersions.value = releases.status === 'fulfilled' ? releases.value.data.data ?? releases.value.data.records ?? [] : []
  states.value = { users: users.status === 'fulfilled' && enabled.status === 'fulfilled' ? 'ready' : 'error', depts: depts.status === 'fulfilled' ? 'ready' : 'error', statistics: stats.status === 'fulfilled' ? 'ready' : 'error', releases: releases.status === 'fulfilled' ? 'ready' : 'error' }
  updatedAt.value = new Date().toLocaleTimeString('zh-CN', { hour12: false })
  loading.value = false
}
loadOverview()
</script>
<style scoped>
.overview-grid { display: grid; grid-template-columns: minmax(0, 1.6fr) minmax(300px, 1fr); gap: 16px; }
.section-link { color: var(--color-text-secondary); display: inline-flex; align-items: center; gap: 4px; font-size: 12px; }
.section-link:hover { color: var(--color-primary); }
.distribution { min-height: 200px; max-height: 300px; overflow: auto; display: flex; flex-direction: column; gap: 24px; padding: 16px 0; }
.distribution-row { display: grid; grid-template-columns: 70px 1fr 64px; gap: 16px; align-items: center; }
.bar-track { height: 8px; background: var(--color-bg-page); border-radius: 4px; overflow: hidden; }
.bar-fill { height: 100%; background: var(--color-primary); border-radius: 4px; }
.distribution-value { text-align: right; color: var(--color-text-secondary); font-variant-numeric: tabular-nums; }
.quick-links { padding: 0 16px 16px; }
.quick-links a { display: flex; align-items: center; gap: 16px; padding: 14px 8px; border-radius: 6px; }
.quick-links a:hover { background: var(--color-primary-light); }
.quick-links a > .el-icon { font-size: 20px; color: var(--color-text-secondary); }
.quick-links a > .el-icon:last-child { font-size: 14px; margin-left: auto; }
.quick-links h3 { font-size: 14px; }
.connection-list { padding: 0 24px 20px; display: grid; grid-template-columns: 1fr 1fr; gap: 16px 32px; }
.connection-list > div { display: flex; align-items: center; justify-content: space-between; padding: 8px 0; }
.attention-content { padding: 0 24px 24px; color: var(--color-text-secondary); }
.attention-number { color: var(--color-text-primary); font-size: 28px; line-height: 36px; font-weight: 600; margin-bottom: 8px; }
.attention-number span { font-size: 14px; font-weight: 400; margin-left: 8px; color: var(--color-text-secondary); }
.has-failures { color: var(--color-warning); }
.attention-content > p { font-size: 12px; margin-bottom: 12px; }
@media (max-width: 1050px) { .overview-grid { grid-template-columns: 1fr; } }
</style>
