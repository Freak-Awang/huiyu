import { defineStore } from 'pinia'
import { ref } from 'vue'
import { downloadFileBlob, getFilePolicy, uploadConversationFile } from '../api/file'
import { normalizeMessage, type Message } from '../api/message'
import { parseServerFileContent, formatTransferBytes, isExpiredDownload } from '../utils/fileTransfer'
import { attachmentKey, hasLocalAttachment, readLocalAttachment, writeLocalAttachment } from '../utils/localAttachments'
import { hashFile } from '../utils/fileHash'
import type { TransferCenterItem } from '../components/TransferCenter.vue'
import { useChatStore } from './chat'

interface LocalTransfer { status: string; transferredBytes: number; error?: string; localReady?: boolean; url?: string }

/** Server storage strategy for the shared FILE model. Download state never enters a message or WebSocket. */
export const useServerFileStore = defineStore('serverFiles', () => {
  const chat = useChatStore()
  const uploads = ref<Record<string, LocalTransfer>>({})
  const downloads = ref<Record<string, LocalTransfer>>({})
  const sources = new Map<string, File>()
  const controllers = new Map<string, AbortController>()
  const restored = new Set<string>()
  let generation = 0

  function latest(message: Message) {
    return chat.messages.get(message.conversationId)?.find(value =>
      message.clientMsgId ? value.clientMsgId === message.clientMsgId : value.messageId === message.messageId) || message
  }

  async function send(message: Message, file: File | undefined, sendMessage: (message: Message) => boolean) {
    const id = message.clientMsgId
    if (!id || controllers.has(`send:${id}`)) return
    const current = latest(message)
    if (current.messageId && current.status !== 'FAILED') return
    if (file) sources.set(id, file)
    const info = parseServerFileContent(current.content)
    if (!info) return
    if (info.fileId) { sendMessage(current); return }
    const source = sources.get(id)
    if (!source) throw new Error('请重新选择原文件以继续发送')
    if (source.name !== info.fileName || source.size !== info.fileSize) throw new Error('请选择相同名称和大小的原文件')
    const epoch = generation
    const controller = new AbortController()
    controllers.set(`send:${id}`, controller)
    chat.setMessageStatus(id, 'SENDING')
    uploads.value[id] = { status: 'sending', transferredBytes: 0 }
    try {
      const policy = await getFilePolicy()
      if (source.size > policy.data.maxUploadSize) throw new Error(`文件不能超过 ${formatTransferBytes(policy.data.maxUploadSize)}`)
      if (epoch !== generation || controller.signal.aborted) return
      const response = await uploadConversationFile(source, current.conversationId, progress => {
        if (epoch === generation && !controller.signal.aborted) uploads.value[id] = { status: 'sending', transferredBytes: Math.floor(source.size * progress) }
      }, controller.signal)
      if (epoch !== generation || controller.signal.aborted) return
      const stored = response.data
      const content = JSON.stringify({ transferMode: 'server', fileId: stored.id,
        name: stored.originalName || source.name, fileName: stored.originalName || source.name,
        fileSize: stored.size ?? source.size, contentType: stored.contentType, sha256: stored.sha256, url: stored.url,
        expiresAt: stored.expiresAt })
      // Persist upload metadata before sending. Retrying a lost ACK reuses both fileId and clientMsgId.
      const ready = normalizeMessage({ ...current, content, status: 'SENDING' })
      chat.addMessage(ready)
      uploads.value[id] = { status: 'sending', transferredBytes: stored.size ?? source.size }
      sources.delete(id)
      sendMessage(ready)
    } catch (error) {
      if (epoch !== generation) return
      uploads.value[id] = { status: controller.signal.aborted ? 'cancelled' : 'failed', transferredBytes: 0,
        error: controller.signal.aborted ? undefined : error instanceof Error ? error.message : '文件发送失败' }
      chat.setMessageStatus(id, 'FAILED')
    } finally {
      if (epoch === generation) controllers.delete(`send:${id}`)
    }
  }

  function hasSource(message: Message) { return !!message.clientMsgId && sources.has(message.clientMsgId) }

  function item(message: Message, userId: string): TransferCenterItem {
    const info = parseServerFileContent(message.content)!
    const outgoing = message.senderId === userId
    const local = downloads.value[info.fileId]
    const upload = uploads.value[message.clientMsgId || '']
    const status = outgoing ? (message.status === 'FAILED' ? upload?.status || 'failed'
      : message.status === 'SENDING' ? 'sending' : 'completed') : local?.status || 'waiting'
    return { transferId: info.fileId || message.clientMsgId || '', conversationId: message.conversationId,
      storageMode: 'server', browserDownload: !window.imDesktop?.downloadedFileAction, messageStatus: message.status, name: info.fileName, kind: 'file',
      direction: outgoing ? 'send' : 'receive', status,
      totalBytes: info.fileSize, transferredBytes: outgoing ? upload?.transferredBytes || 0 : local?.transferredBytes || 0,
      expiresAt: info.expiresAt, expired: local?.status === 'expired' || (!!info.expiresAt && Date.parse(info.expiresAt) <= Date.now()),
      localReady: !!local?.localReady, downloadStatus: local?.status, error: upload?.error || local?.error }
  }

  async function restore(messages: Message[], userId: string) {
    if (!userId) return
    const epoch = generation
    await Promise.all(messages.map(async message => {
      const info = message.messageType === 'FILE' && parseServerFileContent(message.content)
      if (!info || !info.fileId || restored.has(info.fileId)) return
      restored.add(info.fileId)
      try {
        let saved: boolean
        if (window.imDesktop?.localFileState) {
          const local = await window.imDesktop.localFileState(userId, info.fileId)
          saved = local?.sha256 === info.sha256 && local?.size === info.fileSize
        } else {
          saved = await hasLocalAttachment(attachmentKey(userId, 'file', info.fileId, info.sha256))
        }
        if (epoch !== generation || controllers.has(`get:${info.fileId}`)) return
        if (saved) {
          downloads.value[info.fileId] = { status: 'completed', transferredBytes: info.fileSize, localReady: true }
        }
      } catch { if (epoch === generation) restored.delete(info.fileId) }
    }))
  }

  async function download(message: Message, userId: string) {
    const info = parseServerFileContent(message.content)
    if (!info?.fileId || message.status === 'RECALLED' || controllers.has(`get:${info.fileId}`)) return
    const id = info.fileId
    if (downloads.value[id]?.localReady) return
    if (downloads.value[id]?.status === 'expired' || (info.expiresAt && Date.parse(info.expiresAt) <= Date.now())) {
      downloads.value[id] = { status: 'expired', transferredBytes: 0 }
      return
    }
    const controller = new AbortController()
    const epoch = generation
    const active = () => epoch === generation && !controller.signal.aborted
    controllers.set(`get:${id}`, controller)
    if (downloads.value[id]?.url) URL.revokeObjectURL(downloads.value[id]!.url!)
    downloads.value[id] = { status: 'receiving', transferredBytes: 0 }
    try {
      const response = await downloadFileBlob(id, loaded => {
        if (active()) downloads.value[id] = { status: 'receiving', transferredBytes: Math.min(info.fileSize, loaded) }
      }, controller.signal)
      if (!active()) return
      if (response.data.size !== info.fileSize) throw new Error('文件大小不符，请重新下载')
      downloads.value[id] = { status: 'verifying', transferredBytes: info.fileSize }
      const sha256 = await hashFile(new File([response.data], info.fileName), undefined, controller.signal)
      if (!info.sha256 || sha256.toLowerCase() !== info.sha256.toLowerCase()) throw new Error('文件校验失败，请重新下载')
      if (!active()) return
      downloads.value[id] = { status: 'committing', transferredBytes: info.fileSize }
      let url: string | undefined
      if (window.imDesktop?.saveDownloadedFile) {
        const bytes = await response.data.arrayBuffer()
        if (!active()) return
        await window.imDesktop.saveDownloadedFile(userId, { fileId: id, name: info.fileName, size: info.fileSize, sha256 }, bytes)
      } else {
        await writeLocalAttachment(attachmentKey(userId, 'file', id, sha256.toLowerCase()), response.data).catch(() => undefined)
        if (!active()) return
        url = URL.createObjectURL(response.data)
        const anchor = document.createElement('a')
        anchor.href = url; anchor.download = info.fileName; anchor.click()
      }
      if (!active()) { if (url) URL.revokeObjectURL(url); return }
      downloads.value[id] = { status: 'completed', transferredBytes: info.fileSize, localReady: true, url }
    } catch (error) {
      if (epoch !== generation) return
      downloads.value[id] = { status: controller.signal.aborted ? 'cancelled' : isExpiredDownload(error) ? 'expired' : 'failed', transferredBytes: 0,
        error: controller.signal.aborted ? undefined : error instanceof Error ? error.message : '下载失败，请重试' }
    } finally { if (epoch === generation) controllers.delete(`get:${id}`) }
  }

  async function localAction(message: Message, userId: string, action: 'open' | 'reveal' | 'saveAs'): Promise<void> {
    const info = parseServerFileContent(message.content)
    if (!info?.fileId) return
    const epoch = generation
    try {
      if (window.imDesktop?.downloadedFileAction) await window.imDesktop.downloadedFileAction(userId, info.fileId, action)
      else {
        const local = downloads.value[info.fileId]
        let url = local?.url
        if (!url) {
          const blob = await readLocalAttachment(attachmentKey(userId, 'file', info.fileId, info.sha256))
          if (epoch !== generation) return
          if (!blob) throw new Error('浏览器内没有副本，请检查下载目录')
          url = URL.createObjectURL(blob)
          downloads.value[info.fileId] = { status: 'completed', localReady: true, transferredBytes: blob.size, url }
        }
        const anchor = document.createElement('a')
        anchor.href = url; anchor.download = info.fileName; anchor.click()
      }
    } catch (error) {
      if (epoch !== generation) return
      downloads.value[info.fileId] = { status: 'failed', transferredBytes: 0, error: error instanceof Error ? error.message : '打开失败，请重新下载' }
    }
  }

  function cancel(message: Message) {
    const info = parseServerFileContent(message.content)
    const sendController = controllers.get(`send:${message.clientMsgId}`)
    sendController?.abort()
    if (sendController && message.clientMsgId) {
      uploads.value[message.clientMsgId] = { status: 'cancelled', transferredBytes: 0 }
      chat.setMessageStatus(message.clientMsgId, 'FAILED')
    }
    if (info?.fileId && controllers.has(`get:${info.fileId}`)) {
      controllers.get(`get:${info.fileId}`)?.abort()
      downloads.value[info.fileId] = { status: 'cancelled', transferredBytes: 0 }
    }
  }

  function reset() {
    generation++
    controllers.forEach(controller => controller.abort()); controllers.clear()
    Object.values(downloads.value).forEach(value => { if (value.url) URL.revokeObjectURL(value.url) })
    uploads.value = {}; downloads.value = {}; sources.clear(); restored.clear()
  }
  return { send, hasSource, item, restore, download, localAction, cancel, reset }
})
