import { downloadFileBlob } from '../api/file'
import { extractFileDownloadId } from './fileUrl'
import { getServerOrigin } from '../config/runtime'
import { attachmentKey, readLocalAttachment, writeLocalAttachment } from './localAttachments'

export function imageSource(content: string) {
  let url = content
  let rawFileId = ''
  let expiresAt: string | undefined
  try {
    const parsed = JSON.parse(content)
    if (parsed && typeof parsed === 'object') {
      url = typeof parsed.url === 'string' ? parsed.url : ''
      rawFileId = parsed.fileId != null ? String(parsed.fileId).trim() : ''
      expiresAt = typeof parsed.expiresAt === 'string' ? parsed.expiresAt : undefined
    }
  } catch { /* Older messages contain raw URLs. */ }
  const normalizedId = /^\d+$/.test(rawFileId) ? rawFileId : ''
  // Never pass untrusted arbitrary URLs (e.g. file:// or external http(s)://) to <img :src>.
  return { fileId: normalizedId || extractFileDownloadId(url), fallback: '', expiresAt }
}

const pending = new Map<string, Promise<Blob>>()
export function readChatImage(fileId: string): Promise<Blob> {
  if (!/^\d+$/.test(fileId)) return Promise.reject(new Error('图片标识无效'))
  const userId = localStorage.getItem('imCurrentUserId') || ''
  const key = attachmentKey(userId, 'image', fileId)
  const id = JSON.stringify(key)
  const existing = pending.get(id)
  if (existing) return existing
  const current = () => (localStorage.getItem('imCurrentUserId') || '') === userId && key[0] === getServerOrigin()
  const run = async () => {
    const local = userId && await readLocalAttachment(key).catch(() => undefined)
    if (!current()) throw new Error('账号或服务器已切换')
    if (local) return local
    const { data } = await downloadFileBlob(fileId)
    if (!current()) throw new Error('账号或服务器已切换')
    // Storage may be full; a user can still view and save the available server copy.
    if (userId) await writeLocalAttachment(key, data).catch(() => undefined)
    return data
  }
  const result = run().finally(() => pending.delete(id))
  pending.set(id, result)
  return result
}

// Bound downloads for unopened conversations while replaying offline messages.
let background = Promise.resolve()
export function preserveReceivedImage(message: { messageType: string; content: string; status?: string }) {
  if (message.messageType !== 'IMAGE' || message.status === 'RECALLED') return
  const { fileId, expiresAt } = imageSource(message.content)
  if (!fileId || !expiresAt || Date.parse(expiresAt) <= Date.now()) return
  const account = localStorage.getItem('imCurrentUserId')
  if (!account) return
  const origin = getServerOrigin()
  background = background.then(async () => {
    if (localStorage.getItem('imCurrentUserId') === account && origin === getServerOrigin()) {
      await readChatImage(fileId)
    }
  }).catch(() => undefined)
}
