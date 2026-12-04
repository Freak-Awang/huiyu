import { onBeforeUnmount, shallowReactive } from 'vue'

export function useConversationWindows() {
  const windows = shallowReactive(new Map<string, Window>())

  function open(id: string) {
    const existing = windows.get(id)
    if (existing && !existing.closed) {
      existing.focus()
      return
    }
    const child = window.open('about:blank', `arttalk-conversation-${id}`)
    if (!child) throw new Error('无法打开会话窗口，请重试')
    try {
      const doc = child.document
      doc.documentElement.lang = document.documentElement.lang
      const base = doc.createElement('base')
      base.href = document.baseURI
      doc.head.append(base)
      for (const style of document.querySelectorAll('style, link[rel="stylesheet"]')) {
        doc.head.append(doc.importNode(style, true))
      }
      child.addEventListener('pagehide', () => {
        if (windows.get(id) === child) windows.delete(id)
      }, { once: true })
      windows.set(id, child)
      child.focus()
    } catch (error) {
      child.close()
      throw error
    }
  }

  function close(id: string) {
    const child = windows.get(id)
    windows.delete(id)
    child?.close()
  }

  function closeAll() {
    for (const id of windows.keys()) close(id)
  }

  function isBeingRead(id: string) {
    const child = windows.get(id)
    if (!child || child.closed || child.document.hidden || !child.document.hasFocus()) return false
    const area = child.document.querySelector('[data-message-viewport]')
    return !!area && area.scrollHeight - area.scrollTop - area.clientHeight <= 24
  }

  window.addEventListener('pagehide', closeAll)
  onBeforeUnmount(() => {
    window.removeEventListener('pagehide', closeAll)
    closeAll()
  })
  return { windows, open, close, closeAll, isBeingRead }
}
