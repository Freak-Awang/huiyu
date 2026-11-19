<template>
  <article class="file-message-card" :class="{ outgoing: item.direction === 'send', openable: canOpen }"
    :data-transfer-status="transferStatus" :tabindex="canOpen ? 0 : undefined"
    :aria-label="`${item.name || '文件'}，${statusLabel}`"
    @click="openCard" @keydown.enter.self.prevent="openCard" @keydown.space.self.prevent="openCard">
    <div class="file-heading">
      <span class="file-type" :data-type="typeLabel" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4">
          <path v-if="item.kind === 'folder'" d="M3 7a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9H3Z" />
          <path v-else d="M6 3h8l4 4v14H6Z M14 3v5h4 M9 12h6 M9 15h6" />
        </svg>
        <span>{{ typeLabel === 'FOLDER' ? '文件夹' : typeLabel }}</span>
      </span>
      <div class="file-title">
        <span class="file-name" :title="item.name">{{ item.name || '文件' }}</span>
        <span class="file-size">{{ formatTransferBytes(item.totalBytes) }}<template v-if="item.kind === 'folder'"> · {{ item.fileCount || 0 }} 个文件</template></span>
      </div>
    </div>
    <div v-if="showProgress" class="file-progress-row">
      <progress :value="progress" max="100" :aria-label="`${item.name || '文件'}传输进度`" />
      <span>{{ Math.floor(progress) }}%</span>
    </div>
    <div class="file-status-row" aria-live="polite">
      <span class="file-status" :class="transferStatus"><span v-if="transferStatus === 'completed'" aria-hidden="true">✓ </span>{{ statusLabel }}</span>
      <span v-if="showProgress && !processing" class="file-bytes">{{ formatTransferBytes(item.transferredBytes) }} / {{ formatTransferBytes(item.totalBytes) }}</span>
    </div>
    <p v-if="showSpeed" class="file-speed">{{ formatTransferBytes(item.speedBytesPerSecond) }}/s<template v-if="remaining"> · 剩余约 {{ remaining }}</template></p>
    <p v-if="item.storageMode === 'server' && (item.expired || downloadDeadline(item.expiresAt))" class="file-speed">
      {{ item.expired ? (item.localReady ? '服务器副本已过期，可打开本机文件' : '文件已过期，可请发送方重发') : '可下载至 ' + downloadDeadline(item.expiresAt) }}
    </p>
    <p v-if="item.error && (transferStatus === 'failed' || transferStatus === 'completed' || item.cleanupPending)" class="file-error" role="status">{{ item.error }}</p>
    <div class="file-actions" @click.stop>
      <button v-for="action in actions" :key="action.value" type="button" :disabled="disabled || busy"
        :class="{ secondary: action.value === 'cancel' || action.value === 'stopSharing' }"
        @click="$emit('action', action.value)">{{ action.label }}</button>
      <button v-if="item.storageMode !== 'server'" type="button" class="file-details" @click="$emit('details')">详情</button>
    </div>
  </article>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { TransferAction, TransferCenterItem } from './TransferCenter.vue'
import { downloadDeadline, fileTransferStatus, fileTypeLabel, formatTransferBytes, transferPercent } from '../utils/fileTransfer'

const props = defineProps<{ item: TransferCenterItem; disabled?: boolean; busy?: boolean }>()
const emit = defineEmits<{ action: [action: TransferAction]; details: [] }>()
const transferStatus = computed(() => fileTransferStatus(props.item.status))
const typeLabel = computed(() => fileTypeLabel(props.item.name, props.item.kind))
const progress = computed(() => transferStatus.value === 'completed' ? 100 : transferPercent(props.item.transferredBytes, props.item.totalBytes))
const processing = computed(() => transferStatus.value === 'transferring' && (['verifying', 'committing'].includes(props.item.status) || (props.item.storageMode !== 'server' && progress.value === 100)))
const showProgress = computed(() => ['transferring', 'paused'].includes(transferStatus.value) && (props.item.totalBytes || 0) > 0)
const showSpeed = computed(() => transferStatus.value === 'transferring' && !processing.value && (props.item.speedBytesPerSecond || 0) > 0)
const remaining = computed(() => {
  const seconds = props.item.etaSeconds
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return ''
  return seconds < 60 ? `${Math.max(1, Math.ceil(seconds))} 秒` : `${Math.ceil(seconds / 60)} 分钟`
})
const statusLabel = computed(() => {
  const outgoing = props.item.direction === 'send'
  if (props.item.storageMode === 'server') {
    if (outgoing) return props.item.messageStatus === 'SENT' ? '已发送' : transferStatus.value === 'cancelled' ? '已取消' : props.item.messageStatus === 'FAILED' ? '发送失败' : '正在发送'
    if (props.item.status === 'receiving') return '下载中'
    if (transferStatus.value === 'failed') return '下载失败'
    if (transferStatus.value === 'completed') return '已下载'
    if (transferStatus.value === 'pending') return '未下载'
  }
  if (transferStatus.value === 'completed') return outgoing ? '已发送' : '已接收'
  if (transferStatus.value === 'cancelled') return '已取消'
  if (transferStatus.value === 'failed') return outgoing ? '发送失败' : '接收失败'
  if (transferStatus.value === 'paused') return '已暂停'
  if (transferStatus.value === 'transferring') {
    if (processing.value) return props.item.status === 'committing' ? '正在保存' : '正在校验'
    return outgoing ? '正在发送' : '正在接收'
  }
  if (props.item.status === 'claimed') return '其他设备正在接收'
  if (props.item.status === 'connecting') return '正在连接'
  if (props.item.status === 'queued') return '等待传输'
  return outgoing ? '等待对方接收' : '等待接收'
})
const actions = computed<Array<{ value: TransferAction; label: string }>>(() => {
  const status = transferStatus.value
  if (props.item.storageMode === 'server') {
    if (props.item.direction === 'send' && props.item.messageStatus !== 'SENT') {
      if (props.item.messageStatus === 'FAILED') return [{ value: 'resume', label: '重新发送' }]
      return props.item.transferId && /^\d+$/.test(props.item.transferId) ? [] : [{ value: 'cancel', label: '取消' }]
    }
    if (props.item.localReady && props.item.browserDownload) return [{ value: 'saveAs', label: '保存到下载目录' }]
    if (props.item.localReady) return [{ value: 'open', label: '打开' }, { value: 'reveal', label: '定位' }, { value: 'saveAs', label: '另存为' }]
    if (['receiving', 'verifying', 'committing'].includes(props.item.downloadStatus || '')) return [{ value: 'cancel', label: '取消下载' }]
    if (props.item.expired) return []
    return [{ value: 'resume', label: props.item.downloadStatus === 'failed' ? '重新下载' : '下载' }]
  }
  if (status === 'completed') return [{ value: 'open', label: '打开' }, { value: 'reveal', label: '定位' }]
  if (status === 'cancelled' || props.item.status === 'claimed') return []
  const cancel: { value: TransferAction; label: string } = { value: props.item.direction === 'send' ? 'stopSharing' : 'cancel', label: '取消' }
  if (status === 'paused' || status === 'failed') return [{ value: 'resume', label: status === 'paused' ? '继续' : '重试' }, cancel]
  if (status === 'pending' && props.item.direction === 'receive' && ['waiting', 'pending'].includes(props.item.status)) return [{ value: 'resume', label: '接收' }]
  return [{ value: 'pause', label: '暂停' }, cancel]
})
const canOpen = computed(() => transferStatus.value === 'completed' && (props.item.storageMode !== 'server' || (props.item.localReady && !props.item.browserDownload)) && !props.disabled && !props.busy)
function openCard() { if (canOpen.value) emit('action', 'open') }
</script>

<style scoped>
.file-message-card { box-sizing: border-box; width: 280px; min-width: 250px; max-width: 300px; padding: 13px; border: 1px solid var(--border, #e6e8ec); border-radius: 12px; background: var(--bg-surface, #fff); color: var(--text-primary, #252831); font-size: 12px; }
.file-message-card.outgoing { background: color-mix(in srgb, var(--accent, #f87b08) 4%, var(--bg-surface, #fff)); }
.file-message-card.openable { cursor: pointer; }
.file-message-card:focus-visible, button:focus-visible { outline: 2px solid var(--accent, #f87b08); outline-offset: 3px; }
.file-heading { display: flex; gap: 11px; align-items: center; }
.file-type { flex: 0 0 42px; height: 44px; border-radius: 8px; background: #edf1f7; color: #60718d; display: flex; align-items: center; justify-content: center; flex-direction: column; gap: 1px; }
.file-type svg { width: 24px; height: 24px; }
.file-type span { font-size: 8px; font-weight: 650; line-height: 10px; }
.file-type[data-type='ZIP'], .file-type[data-type='FOLDER'] { color: #a87324; background: #fbf1df; }
.file-type[data-type='PDF'], .file-type[data-type='PPT'], .file-type[data-type='PPTX'] { color: #be5850; background: #fbeceb; }
.file-type[data-type='DOC'], .file-type[data-type='DOCX'], .file-type[data-type='TXT'] { color: #487bb5; background: #eaf2fc; }
.file-type[data-type='XLS'], .file-type[data-type='XLSX'] { color: #39876e; background: #e8f5ed; }
.file-type[data-type='IMAGE'], .file-type[data-type='VIDEO'], .file-type[data-type='AUDIO'] { color: #8970b3; background: #f1ecf9; }
.file-title { min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.file-name { font-size: 14px; font-weight: 500; line-height: 20px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; text-overflow: ellipsis; }
.file-size, .file-speed, .file-bytes { color: var(--text-secondary, #777f8d); font-size: 12px; }
.file-progress-row { display: flex; gap: 8px; align-items: center; margin-top: 13px; color: var(--text-secondary, #777f8d); font-variant-numeric: tabular-nums; }
progress { appearance: none; border: 0; height: 4px; flex: 1; width: 0; border-radius: 999px; overflow: hidden; background: var(--border, #e6e8ec); }
progress::-webkit-progress-bar { background: var(--border, #e6e8ec); border-radius: 999px; }
progress::-webkit-progress-value { background: var(--accent, #f87b08); border-radius: 999px; }
.file-status-row { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 8px; margin-top: 11px; line-height: 18px; }
.file-status.completed { color: var(--success, #39876e); }
.file-status.failed, .file-error { color: var(--danger-strong, #c95252); }
.file-status.cancelled, .file-status.paused { color: var(--text-secondary, #777f8d); }
.file-speed, .file-error { margin: 4px 0 0; line-height: 18px; overflow-wrap: anywhere; }
.file-actions { display: flex; align-items: center; gap: 16px; margin-top: 8px; }
button { border: 0; background: none; padding: 2px 0; font: inherit; color: var(--accent, #ce6818); cursor: pointer; line-height: 18px; }
button:hover { text-decoration: underline; }
button:disabled { opacity: .5; cursor: default; text-decoration: none; }
button.secondary, button.file-details { color: var(--text-secondary, #777f8d); }
button.file-details { margin-left: auto; font-size: 11px; }
</style>
