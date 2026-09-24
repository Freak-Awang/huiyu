import { nextTick, onScopeDispose, watch, type Ref } from 'vue'

interface MessageAnchor {
  element: HTMLElement
  offset: number
}

/** One viewport policy for activation, live messages, media layout and history pagination. */
export function useMessageScroll(
  conversationKey: Readonly<Ref<string>>,
  viewport: Ref<HTMLElement | null>,
  content: Ref<HTMLElement | null>,
  onBottom: () => void,
) {
  let generation = 0
  let disposed = false
  let following = true
  let initializing = true
  let loadingHistory = false
  let lastScrollTop = 0
  let lastScrollHeight = 0
  let lastClientHeight = 0
  let anchor: MessageAnchor | null = null
  let frame: number | undefined
  let scheduled = false
  let layoutRevision = 0

  function capture() {
    const epoch = generation
    const key = conversationKey.value
    return () => !disposed && !!key && epoch === generation && key === conversationKey.value
  }

  function cancelLayout() {
    layoutRevision++
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined
    scheduled = false
  }

  function captureAnchor(): MessageAnchor | null {
    const el = viewport.value
    if (!el) return null
    const top = el.getBoundingClientRect().top
    const element = Array.from(content.value?.children || []).find(
      (item): item is HTMLElement => item instanceof HTMLElement && item.getBoundingClientRect().bottom > top,
    )
    return element ? { element, offset: element.getBoundingClientRect().top - top } : null
  }

  function applyLayout() {
    const el = viewport.value
    if (!el) return
    if (following) {
      el.scrollTop = el.scrollHeight
    } else if (anchor && content.value?.contains(anchor.element)) {
      // Preserve the visible row, even when both local and server pages prepend messages.
      el.scrollTop += anchor.element.getBoundingClientRect().top - el.getBoundingClientRect().top - anchor.offset
    }
    lastScrollTop = el.scrollTop
    lastScrollHeight = el.scrollHeight
    lastClientHeight = el.clientHeight
    initializing = false
    if (following) onBottom()
  }

  function contentChanged() {
    if (scheduled || disposed || !conversationKey.value) return
    scheduled = true
    const isCurrent = capture()
    const revision = layoutRevision
    void nextTick(() => {
      if (!isCurrent() || revision !== layoutRevision) return
      // A newly selected conversation must be positioned before its first paint.
      // Keep the frame pass for subsequent media/layout and compositor updates.
      if (initializing) applyLayout()
      frame = requestAnimationFrame(() => {
        frame = undefined
        scheduled = false
        if (isCurrent() && revision === layoutRevision) applyLayout()
      })
    })
  }

  function scrollToBottom() {
    following = true
    anchor = null
    contentChanged()
  }

  function stopFollowing(preserveAnchor = true) {
    following = false
    initializing = false
    cancelLayout()
    anchor = preserveAnchor ? captureAnchor() : null
    lastScrollHeight = viewport.value?.scrollHeight || 0
    lastClientHeight = viewport.value?.clientHeight || 0
  }

  function onScroll() {
    const el = viewport.value
    if (!el || initializing) return
    // Replacing cached history or shrinking a card can clamp scrollTop without user input.
    if (el.scrollHeight !== lastScrollHeight || el.clientHeight !== lastClientHeight) {
      contentChanged()
      return
    }
    const top = el.scrollTop
    if (Math.abs(top - lastScrollTop) <= 1) return
    const bottomGap = el.scrollHeight - top - el.clientHeight
    // A canceled smooth search scroll can report a final small upward delta.
    // Explicit upward input already stops following through the input listeners.
    following = (following || top >= lastScrollTop) && bottomGap <= 100
    lastScrollTop = top
    anchor = following ? null : captureAnchor()
    // A user's upward scroll also cancels a correction already queued for this frame.
    if (!following) cancelLayout()
    else if (bottomGap > 1) contentChanged()
  }

  async function preserveHistory(load: () => Promise<void>) {
    const isCurrent = capture()
    stopFollowing()
    loadingHistory = true
    try {
      await load()
    } finally {
      await nextTick()
      if (isCurrent()) {
        applyLayout()
        loadingHistory = false
      }
    }
  }

  watch(conversationKey, () => {
    generation++
    cancelLayout()
    following = true
    initializing = true
    loadingHistory = false
    anchor = null
    lastScrollTop = viewport.value?.scrollTop || 0
    contentChanged()
  }, { immediate: true, flush: 'sync' })

  watch([viewport, content], ([el, list], _previous, onCleanup) => {
    if (!el || !list) return
    const observer = new ResizeObserver(contentChanged)
    observer.observe(list)
    observer.observe(el)
    const wheel = (event: WheelEvent) => { if (event.deltaY < 0) stopFollowing() }
    const pointerdown = (event: PointerEvent) => { if (event.target === el) stopFollowing() }
    const keydown = (event: KeyboardEvent) => {
      if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.key === ' ' && event.shiftKey)) stopFollowing()
    }
    let touchY = 0
    const touchstart = (event: TouchEvent) => { touchY = event.touches[0]?.clientY || 0 }
    const touchmove = (event: TouchEvent) => {
      if ((event.touches[0]?.clientY || 0) > touchY) stopFollowing()
      touchY = event.touches[0]?.clientY || 0
    }
    el.addEventListener('wheel', wheel, { passive: true })
    el.addEventListener('pointerdown', pointerdown)
    el.addEventListener('keydown', keydown)
    el.addEventListener('touchstart', touchstart, { passive: true })
    el.addEventListener('touchmove', touchmove, { passive: true })
    contentChanged()
    onCleanup(() => {
      observer.disconnect()
      el.removeEventListener('wheel', wheel)
      el.removeEventListener('pointerdown', pointerdown)
      el.removeEventListener('keydown', keydown)
      el.removeEventListener('touchstart', touchstart)
      el.removeEventListener('touchmove', touchmove)
    })
  }, { flush: 'post' })

  onScopeDispose(() => {
    disposed = true
    generation++
    cancelLayout()
  })

  return {
    capture, scrollToBottom, stopFollowing, onScroll, contentChanged, preserveHistory,
    canLoadHistory: (explicit = false) => !initializing && !loadingHistory && (explicit || !following),
  }
}
