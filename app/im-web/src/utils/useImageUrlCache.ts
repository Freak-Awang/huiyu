import { shallowRef } from 'vue'
import { isExpiredDownload } from './fileTransfer'

/** Reuse decoded image URLs across conversations; retain active images and bound idle ones. */
export function useImageUrlCache(download: (id: string) => Promise<Blob>, maxEntries = 64, maxBytes = 64 * 1024 ** 2) {
  const urls = shallowRef<Record<string, string>>({})
  const errors = shallowRef<Record<string, string>>({})
  const entries = new Map<string, { url: string; size: number; used: number }>()
  const pending = new Map<string, Promise<void>>()
  let retained = new Set<string>()
  let generation = 0
  let sequence = 0

  function prune() {
    let bytes = [...entries.values()].reduce((total, entry) => total + entry.size, 0)
    const idle = [...entries].filter(([id]) => !retained.has(id)).sort((a, b) => a[1].used - b[1].used)
    const next = { ...urls.value }
    let changed = false
    for (const [id, entry] of idle) {
      if (entries.size <= maxEntries && bytes <= maxBytes) break
      URL.revokeObjectURL(entry.url)
      entries.delete(id)
      delete next[id]
      bytes -= entry.size
      changed = true
    }
    if (changed) urls.value = next
  }

  function get(id: string) {
    const cached = urls.value[id]
    const entry = entries.get(id)
    if (entry) entry.used = ++sequence
    if (!cached && !pending.has(id) && !errors.value[id]) {
      const epoch = generation
      const request = download(id).then(blob => {
        if (epoch !== generation) return
        const url = URL.createObjectURL(blob)
        entries.set(id, { url, size: blob.size, used: ++sequence })
        urls.value = { ...urls.value, [id]: url }
        prune()
      }).catch(error => {
        if (epoch === generation) errors.value = { ...errors.value,
          [id]: isExpiredDownload(error) ? '图片已过期，请发送方重发' : '图片加载失败' }
      }).finally(() => {
        if (pending.get(id) === request) pending.delete(id)
      })
      pending.set(id, request)
    }
    return cached || ''
  }

  function retain(ids: string[]) {
    retained = new Set(ids)
    prune()
  }

  function clear() {
    generation++
    for (const entry of entries.values()) URL.revokeObjectURL(entry.url)
    entries.clear()
    pending.clear()
    retained.clear()
    urls.value = {}
    errors.value = {}
  }

  function retry(id: string) {
    const next = { ...errors.value }
    delete next[id]
    errors.value = next
    get(id)
  }

  return { get, retain, clear, errors, retry }
}
