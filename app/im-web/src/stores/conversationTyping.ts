import { computed, onScopeDispose, ref, watch, type Ref } from 'vue'
import type { Conversation } from '../api/conversation'

export type TypingCommand = 'typing.start' | 'typing.stop'
export interface TypingRequest { conversationId: string }
export const TYPING_REFRESH_MS = 2000
export const TYPING_IDLE_MS = 2500
export const TYPING_TTL_MS = 5000

/** Ephemeral UI state only. This API deliberately never accepts composer text. */
export function useConversationTyping(
  userId: Ref<string>,
  conversation: Ref<Conversation | null>,
  send: (command: TypingCommand, data: TypingRequest) => boolean,
) {
  const typingUsers = ref(new Map<string, Map<string, number>>())
  let activeConversation = ''
  let lastSentAt = 0
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  let expiryTimer: ReturnType<typeof setTimeout> | undefined
  let disposed = false

  function emit(command: TypingCommand, conversationId: string) {
    // No buffering/retry: an offline typing event must never be replayed.
    try { return send(command, { conversationId }) } catch { return false }
  }

  function clearLocal() {
    clearTimeout(idleTimer)
    idleTimer = undefined
    activeConversation = ''
    lastSentAt = 0
  }

  function stop() {
    const previous = activeConversation
    clearLocal()
    if (previous) emit('typing.stop', previous)
  }

  function input(hasInput: boolean) {
    const id = conversation.value?.conversationId
    if (disposed || !userId.value || !id || !hasInput) { stop(); return }
    if (activeConversation && activeConversation !== id) stop()
    const now = Date.now()
    if (!activeConversation || now - lastSentAt >= TYPING_REFRESH_MS) {
      if (!emit('typing.start', id)) { clearLocal(); return }
      activeConversation = id
      lastSentAt = now
    }
    clearTimeout(idleTimer)
    idleTimer = setTimeout(stop, TYPING_IDLE_MS)
  }

  function scheduleExpiry() {
    clearTimeout(expiryTimer)
    expiryTimer = undefined
    let nextExpiry = Infinity
    for (const [id, users] of typingUsers.value) {
      for (const [sender, expiresAt] of users) {
        if (expiresAt <= Date.now()) users.delete(sender)
        else nextExpiry = Math.min(nextExpiry, expiresAt)
      }
      if (!users.size) typingUsers.value.delete(id)
    }
    if (Number.isFinite(nextExpiry)) expiryTimer = setTimeout(scheduleExpiry, Math.max(0, nextExpiry - Date.now()))
  }

  function clearRemote() {
    clearTimeout(expiryTimer)
    expiryTimer = undefined
    typingUsers.value.clear()
  }

  function removeSender(conversationId: string, senderId: string) {
    typingUsers.value.get(conversationId)?.delete(senderId)
    scheduleExpiry()
  }

  function receive(command: TypingCommand, value: unknown) {
    if (disposed || !value || typeof value !== 'object' || !userId.value) return
    const data = value as Record<string, unknown>
    if (typeof data.conversationId !== 'string' || typeof data.senderId !== 'string') return
    const current = conversation.value
    if (!current || current.conversationId !== data.conversationId || data.senderId === userId.value) return
    // Only members of the visible conversation may affect its header.
    if (!current.members?.some(member => member.userId === data.senderId)) return
    if (command === 'typing.stop') { removeSender(data.conversationId, data.senderId); return }
    if (command !== 'typing.start') return
    const users = typingUsers.value.get(data.conversationId) || new Map<string, number>()
    // Use local receipt time, independent of server/client clock differences.
    users.set(data.senderId, Date.now() + TYPING_TTL_MS)
    typingUsers.value.set(data.conversationId, users)
    scheduleExpiry()
  }

  const label = computed(() => {
    const current = conversation.value
    if (!current) return ''
    const users = [...(typingUsers.value.get(current.conversationId)?.keys() || [])]
      .filter(id => id !== userId.value && current.members?.some(member => member.userId === id))
    if (!users.length) return ''
    if (current.type === 'SINGLE') return '正在输入…'
    if (users.length > 1) return '多人正在输入…'
    return `${current.members?.find(member => member.userId === users[0])?.nickname || '群成员'}正在输入…`
  })

  function disconnected() { clearLocal(); clearRemote() }
  function dispose() { stop(); clearRemote(); disposed = true }
  watch(() => conversation.value?.conversationId, () => { stop(); clearRemote() }, { flush: 'sync' })
  // Do not send old-account state using a new account's authenticated socket.
  watch(userId, disconnected, { flush: 'sync' })
  onScopeDispose(dispose)

  return { typingUsers, label, input, stop, receive, removeSender, disconnected, dispose }
}
