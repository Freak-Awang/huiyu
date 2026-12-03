import { shallowReactive } from 'vue'
import { downloadFileBlob } from '../api/file'
import { getServerOrigin } from '../config/runtime'
import { readAvatar, writeAvatar } from './avatarArchive'

const urls = shallowReactive(new Map<string, string>())
const archived = new Set<string>()
const loading = new Map<string, Promise<Blob>>()
const retryAfter = new Map<string, number>()
let generation = 0

export function avatarScope() {
  const user = localStorage.getItem('imCurrentUserId')
  const origin = getServerOrigin()
  return user && origin ? JSON.stringify([origin, user]) : ''
}

function versionId(source: string) {
  if (!source || !source.includes('/api/files/download/')) return ''
  const origin = getServerOrigin()
  if (!origin) return ''
  try {
    const url = new URL(source, origin)
    return url.origin === origin ? /^\/api\/files\/download\/(\d+)$/.exec(url.pathname)?.[1] || '' : ''
  } catch { return '' }
}

function getImage(scope: string, id: string): Promise<Blob> {
  const key = scope + ':' + id
  const pending = loading.get(key)
  if (pending) return pending
  const epoch = generation
  const task = (async () => {
    const saved = await readAvatar(key).catch(() => undefined)
    if (saved) {
      if (epoch === generation) archived.add(key)
      return saved
    }
    if (scope !== avatarScope() || epoch !== generation) throw new Error('头像账号已切换')
    const { data } = await downloadFileBlob(id)
    if (scope !== avatarScope() || epoch !== generation) throw new Error('头像账号已切换')
    if (!(data instanceof Blob) || !data.size || !/^image\/(png|jpeg|webp|gif)$/.test(data.type)) {
      throw new Error('头像图片无效')
    }
    // Local storage may be full or unavailable. Keep the current session usable.
    try {
      await writeAvatar(key, data)
      if (epoch === generation) archived.add(key)
    } catch (error) { console.warn('头像无法保存到本机', error) }
    return data
  })().catch(error => {
    if (epoch === generation) retryAfter.set(key, Date.now() + 60_000)
    throw error
  }).finally(() => {
    if (loading.get(key) === task) loading.delete(key)
  })
  loading.set(key, task)
  return task
}

function display(key: string, blob: Blob) {
  if (!urls.has(key)) urls.set(key, URL.createObjectURL(blob))
}

function isSafeStaticAvatarSource(source: string): boolean {
  const trimmed = source.trim()
  if (!trimmed) return false
  if (trimmed.startsWith('blob:')) return true
  if (/^data:image\/(png|jpeg|webp|gif|svg\+xml)(;charset=[^;,]+)?(;base64)?,/i.test(trimmed)) return true
  // Only permit app-local relative asset paths; reject external http(s):, file:, and protocol-relative URLs.
  return (trimmed.startsWith('./') || trimmed.startsWith('/assets/'))
    && !trimmed.startsWith('//')
    && !trimmed.includes('..')
    && !trimmed.includes('\\')
}

// Called during render. Loading and storage are shared by every surface that displays the version.
export function localAvatarUrl(source = ''): string {
  const id = versionId(source)
  if (!id) return isSafeStaticAvatarSource(source) ? source : ''
  const scope = avatarScope()
  if (!scope) return ''
  const key = scope + ':' + id
  const ready = urls.get(key)
  if (ready) return ready
  const epoch = generation
  if ((retryAfter.get(key) || 0) <= Date.now()) {
    void getImage(scope, id).then(blob => {
      if (epoch === generation && scope === avatarScope()) display(key, blob)
    }).catch(() => {})
  }
  return ''
}

// Archive observed profiles even when their contact row is collapsed. Limit directory-sync traffic.
export async function archiveAvatars(sources: string[]) {
  const scope = avatarScope()
  if (!scope) return
  const ids = new Set(sources.map(versionId).filter(Boolean)).values()
  const epoch = generation
  async function worker() {
    for (const id of ids) {
      if (epoch !== generation || scope !== avatarScope()) return
      const key = scope + ':' + id
      if (archived.has(key) || (retryAfter.get(key) || 0) > Date.now()) continue
      await getImage(scope, id).catch(() => {})
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()])
}

export async function saveUploadedAvatar(source: string, file: Blob, scope: string) {
  const id = versionId(source)
  if (!id || !scope || scope !== avatarScope()) throw new Error('头像账号或地址已变更')
  const key = scope + ':' + id
  const epoch = generation
  display(key, file)
  await writeAvatar(key, file)
  if (epoch === generation) archived.add(key)
}

// Logout releases only display resources. The account-scoped archive survives restarts.
export function clearAvatarUrls() {
  generation++
  for (const url of urls.values()) URL.revokeObjectURL(url)
  urls.clear()
  loading.clear()
  archived.clear()
  retryAfter.clear()
}
