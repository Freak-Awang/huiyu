/**
 * 聊天核心 Store：管理会话列表、当前会话、消息缓存、未读数与 @ 未读数，
 * 处理消息收发、已读回执、历史消息合并及本地消息持久化等复杂状态逻辑。
 */
import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { preserveReceivedImage } from '../utils/chatImages'
import {
  getConversation,
  listConversations,
  setConversationListState,
  type ConversationListState,
  type Conversation,
  type MessagePreview,
} from '../api/conversation'
import {
  acknowledgeMessage,
  getMessages,
  getPendingMessages,
  getMessagePreviewContent,
  markRead,
  isAllMention,
  type Message,
  type MessageReadReceipt,
} from '../api/message'
import {
  listLocalMessages,
  upsertLocalMessage,
} from '../utils/localMessageStore'
import { useUserProfileStore } from './userProfiles'
import { useMessageLibraryStore } from './messageLibrary'

/**
 * 聊天核心 Store：集中管理会话与消息状态。
 * state: conversations - 会话列表；currentConversation - 当前选中会话；
 *        messages - 按会话 ID 分组的消息缓存；unreadCounts - 未读消息数；
 *        mentionUnreadCounts - @ 我的未读消息数
 */
export const useChatStore = defineStore('chat', () => {
  const userProfiles = useUserProfileStore()
  const messageLibrary = useMessageLibraryStore()
  /** 会话列表 */
  const conversations = ref<Conversation[]>([])
  /** 当前选中会话 */
  const currentConversation = ref<Conversation | null>(null)
  /** 按会话 ID 分组的消息缓存 */
  const messages = ref<Map<string, Message[]>>(new Map())
  /** 各会话未读消息数 */
  const unreadCounts = ref<Map<string, number>>(new Map())
  /** 各会话 @ 我的未读消息数 */
  const mentionUnreadCounts = ref<Map<string, number>>(new Map())
  let generation = 0
  let pendingSync: Promise<void> | null = null
  const unreadRevisions = new Map<string, number>()
  const listStateRevisions = new Map<string, number>()
  const touchUnread = (id: string) => unreadRevisions.set(id, (unreadRevisions.get(id) || 0) + 1)

  const currentMessages = computed(() => {
    if (!currentConversation.value) return []
    return (messages.value.get(currentConversation.value.conversationId) || []).filter(message => !messageLibrary.isDeleted(message))
  })

  const pinnedConversations = computed(() =>
    conversations.value.filter((c) => c.pinned && c.listState !== 'HIDDEN')
  )

  const unpinnedConversations = computed(() =>
    conversations.value.filter((c) => !c.pinned && c.listState !== 'HIDDEN')
  )

  /** 拉取会话列表并同步未读数、用户资料快照 */
  async function fetchConversations() {
    const epoch = generation
    const revisions = new Map(unreadRevisions)
    const stateRevisions = new Map(listStateRevisions)
    const res = await listConversations()
    if (epoch !== generation) return
    const previous = new Map(conversations.value.map(c => [c.conversationId, c]))
    for (const c of res.data) {
      if (stateRevisions.get(c.conversationId) !== listStateRevisions.get(c.conversationId)) {
        c.listState = previous.get(c.conversationId)?.listState
      }
    }
    conversations.value = res.data
    res.data.forEach(seedConversationProfiles)
    for (const conv of res.data) {
      if (unreadRevisions.get(conv.conversationId) === revisions.get(conv.conversationId)) {
        unreadCounts.value.set(conv.conversationId, conv.unreadCount || 0)
        mentionUnreadCounts.value.set(conv.conversationId, conv.mentionUnreadCount || 0)
      }
    }
    if (currentConversation.value) {
      const updated = conversations.value.find(
        (c) => c.conversationId === currentConversation.value?.conversationId
      )
      if (updated) {
        currentConversation.value = updated
      }
    }
  }

  /**
   * 选中并切换到指定会话，同时加载该会话消息。
   * @param convId 会话 ID
   */
  async function selectConversation(convId: string) {
    const conv = conversations.value.find((c) => c.conversationId === convId)
    if (!conv) return
    currentConversation.value = conv
    await Promise.all([restoreListEntry(conv), fetchMessages(convId)])
  }

  function applyListState(conv: Conversation, state: ConversationListState) {
    conv.listState = state
    listStateRevisions.set(conv.conversationId, (listStateRevisions.get(conv.conversationId) || 0) + 1)
  }

  async function setListState(convId: string, state: ConversationListState) {
    const epoch = generation
    await setConversationListState(convId, state)
    if (generation !== epoch) return
    const conv = conversations.value.find(c => c.conversationId === convId)
    if (conv) applyListState(conv, state)
    if (state === 'HIDDEN' && currentConversation.value?.conversationId === convId) currentConversation.value = null
  }

  function restoreListEntry(conv: Conversation) {
    if (conv.listState && conv.listState !== 'NORMAL') return setListState(conv.conversationId, 'NORMAL')
  }

  function displayUnreadCount(conv: Conversation) {
    if (conv.listState === 'HIDDEN') return 0
    return Math.max(getUnreadCount(conv.conversationId), conv.listState === 'UNREAD' ? 1 : 0)
  }

  /**
   * 插入或更新会话信息，同步未读数与当前会话引用。
   * @param conv 会话对象
   */
  function upsertConversation(conv: Conversation) {
    seedConversationProfiles(conv)
    const index = conversations.value.findIndex(
      (item) => item.conversationId === conv.conversationId
    )
    if (index >= 0) {
      conversations.value[index] = conv
    } else {
      conversations.value.unshift(conv)
    }
    unreadCounts.value.set(conv.conversationId, conv.unreadCount || 0)
    mentionUnreadCounts.value.set(conv.conversationId, conv.mentionUnreadCount || 0)
    if (currentConversation.value?.conversationId === conv.conversationId) {
      currentConversation.value = conv
    }
  }

  /**
   * 从服务器刷新指定会话详情。
   * @param convId 会话 ID
   * @returns 刷新后的会话对象，失败返回 null
   */
  async function refreshConversation(convId: string): Promise<Conversation | null> {
    const epoch = generation
    const revision = listStateRevisions.get(convId)
    try {
      const res = await getConversation(convId)
      if (epoch !== generation) return null
      if (revision !== listStateRevisions.get(convId)) {
        res.data.listState = conversations.value.find(c => c.conversationId === convId)?.listState
      }
      upsertConversation(res.data)
      return res.data
    } catch {
      return null
    }
  }

  /**
   * 确保指定会话存在于本地列表中，不存在则从服务器拉取。
   * @param convId 会话 ID
   * @returns 会话对象，获取失败返回 null
   */
  async function ensureConversation(convId: string): Promise<Conversation | null> {
    const existing = conversations.value.find((c) => c.conversationId === convId)
    if (existing) return existing

    try {
      return await refreshConversation(convId)
    } catch {
      return null
    }
  }

  /**
   * 加载会话历史消息。
   * 桌面端优先读取本地缓存实现秒开，再与服务器数据合并；
   * @param convId 会话 ID
   * @param beforeId 分页锚点消息 ID（加载更早消息时传入）
   */
  async function fetchMessages(convId: string, beforeId?: string) {
    const epoch = generation
    // Desktop mode reads local history first so the chat opens instantly and still works during transient server outages.
    const localMessages = await listLocalMessages(convId, beforeId, 50)
    if (epoch !== generation) return
    // A previous process cannot still be waiting for an acknowledgement.
    for (const message of localMessages) {
      if (message.status === 'SENDING' && !messages.value.get(convId)?.some(
        (active) => active.clientMsgId === message.clientMsgId && active.status === 'SENDING',
      )) message.status = 'FAILED'
    }
    const existingRaw = messages.value.get(convId)
    const existing = Array.isArray(existingRaw) ? existingRaw : []
    // Disk may lag live messages/ACKs, or contain only the most recent page.
    // Keep rendered rows and their identities while filling gaps from disk.
    const ids = new Set(existing.flatMap(message => [message.messageId, message.clientMsgId].filter(Boolean)))
    const missing = localMessages.filter(message => {
      if ((message.messageId && ids.has(message.messageId)) || (message.clientMsgId && ids.has(message.clientMsgId))) return false
      if (message.messageId) ids.add(message.messageId)
      if (message.clientMsgId) ids.add(message.clientMsgId)
      return true
    })
    if (missing.length || !messages.value.has(convId)) {
      messages.value.set(convId, [...existing, ...missing].sort((a, b) => messageSortValue(a) - messageSortValue(b)
        || (a.messageId || a.clientMsgId || '').localeCompare(b.messageId || b.clientMsgId || '')))
    }
    try {
      const res = await getMessages(convId, beforeId)
      if (epoch !== generation) return
      // Server data remains authoritative for delivery/read status and replaces optimistic local records by id/clientMsgId.
      mergeServerMessages(convId, [...res.data.records].reverse())
    } catch {
      // Local history remains usable if the server is unavailable.
    }
  }

  function messageSortValue(message: Message): number {
    const time = new Date(message.createdAt || 0).getTime()
    return Number.isFinite(time) ? time : 0
  }

  /**
   * 合并服务器消息到本地消息列表。
   * 按 messageId / clientMsgId 匹配去重，更新消息状态与已读信息，
   * 最后按时间排序并写回缓存。
   * @param convId 会话 ID
   * @param serverMessages 服务器返回的消息列表
   */
  function mergeServerMessages(convId: string, serverMessages: Message[]) {
    if (!serverMessages.length) return
    serverMessages.forEach(seedMessageProfile)
    const currentRaw = messages.value.get(convId)
    const current = Array.isArray(currentRaw) ? currentRaw : []
    const nextMessages = [...current]
    let changed = false

    for (const serverMessage of serverMessages) {
      // Match by server messageId first, then clientMsgId so optimistic sends collapse into the persisted message.
      const index = nextMessages.findIndex((msg) =>
        (serverMessage.messageId && msg.messageId === serverMessage.messageId) ||
        (serverMessage.clientMsgId && msg.clientMsgId === serverMessage.clientMsgId)
      )
      if (index >= 0) {
        const updated = {
          ...nextMessages[index],
          ...serverMessage,
        }
        nextMessages[index] = updated
        void upsertLocalMessage(updated)
      } else {
        nextMessages.push(serverMessage)
        void upsertLocalMessage(serverMessage)
      }
      changed = true
    }

    if (changed) {
      nextMessages.sort((a, b) => {
        const timeDiff = messageSortValue(a) - messageSortValue(b)
        if (timeDiff !== 0) return timeDiff
        return (a.messageId || a.clientMsgId || '').localeCompare(b.messageId || b.clientMsgId || '')
      })
      messages.value.set(convId, nextMessages)
    }
  }

  /** Drain every pending page. Only ACK after durable storage; retries never skip a failed page. */
  function fetchPendingMessages(): Promise<void> {
    if (pendingSync) return pendingSync
    const epoch = generation
    const run = async () => {
      const acknowledged = new Set<string>()
      while (epoch === generation) {
        const res = await getPendingMessages(100)
        if (epoch !== generation || !res.data.length) return
        for (const msg of res.data) {
          if (epoch !== generation) return
          if (!msg.messageId || acknowledged.has(msg.messageId)) {
            throw new Error('待收消息确认未生效，请重试同步')
          }
          // Pending delivery does not mean unread: the server owns unread counts.
          mergeHistoricalMessage(msg, false)
          preserveReceivedImage(msg)
          await upsertLocalMessage(msg, undefined, true)
          if (epoch !== generation) return
          await acknowledgeMessage(msg.messageId)
          acknowledged.add(msg.messageId)
        }
      }
    }
    const task = run().finally(() => {
      if (pendingSync === task) pendingSync = null
    })
    pendingSync = task
    return task
  }

  /**
   * 更新会话的最后一条消息预览，可选将会话置顶到列表顶部。
   * @param msg 最新消息对象
   * @param moveToTop 是否将会话移动到列表顶部
   */
  function updateConversationLastMessage(msg: Message, moveToTop: boolean) {
    // Pending/failed sends belong in the message area, never in the sidebar preview.
    if (!msg.messageId || msg.status === 'SENDING' || msg.status === 'FAILED') return
    const conv = conversations.value.find((c) => c.conversationId === msg.conversationId)
    if (!conv) return
    if (conv.lastMessage && conv.lastMessage.messageId !== msg.messageId
      && new Date(conv.lastMessage.createdAt).getTime() > messageSortValue(msg)) return

    const preview: MessagePreview = {
      messageId: msg.messageId,
      senderId: msg.senderId,
      senderName: msg.senderName,
      content: getMessagePreviewContent(msg),
      messageType: msg.messageType,
      createdAt: msg.createdAt,
    }
    conv.lastMessage = preview

    if (moveToTop) {
      conversations.value = [
        conv,
        ...conversations.value.filter((c) => c.conversationId !== msg.conversationId),
      ]
    }
  }

  /**
   * 插入或更新消息到本地缓存。
   * 实时消息、ACK 确认、重试与本地缓存回放统一走此路径，
   * 保证消息顺序稳定并同步更新会话预览。
   * @param msg 消息对象
   */
  function upsertMessage(msg: Message) {
    seedMessageProfile(msg)
    // Realtime messages, ACKs, retries, and local cache replay all converge through this path to keep ordering stable.
    const convMessagesRaw = messages.value.get(msg.conversationId)
    const convMessages = Array.isArray(convMessagesRaw) ? convMessagesRaw : []
    const existingIndex = convMessages.findIndex((m) =>
      (msg.messageId && m.messageId === msg.messageId) ||
      (msg.clientMsgId && m.clientMsgId === msg.clientMsgId)
    )
    if (existingIndex >= 0) {
      const updated = { ...convMessages[existingIndex], ...msg }
      const nextMessages = [...convMessages]
      nextMessages[existingIndex] = updated
      messages.value.set(msg.conversationId, nextMessages)

      updateConversationLastMessage(updated, false)
      void upsertLocalMessage(updated)
      return
    }

    messages.value.set(msg.conversationId, [...convMessages, msg])
    updateConversationLastMessage(msg, true)
    void upsertLocalMessage(msg)
  }

  function addMessage(msg: Message) {
    upsertMessage(msg)
  }

  /** 清空指定会话当前设备上的内存消息列表。 */
  function clearConversationMessages(conversationId: string) {
    messages.value.set(conversationId, [])
  }

  /**
   * 将搜索命中的历史消息合入缓存，但不更新会话的最后消息预览。
   * 搜索结果可能不在当前分页中，因此需要按时间插入后才能在消息列表中定位。
   */
  function mergeHistoricalMessage(msg: Message, persist = true) {
    seedMessageProfile(msg)
    const convMessagesRaw = messages.value.get(msg.conversationId)
    const convMessages = Array.isArray(convMessagesRaw) ? convMessagesRaw : []
    const existingIndex = convMessages.findIndex((item) =>
      (msg.messageId && item.messageId === msg.messageId) ||
      (msg.clientMsgId && item.clientMsgId === msg.clientMsgId)
    )
    const nextMessages = [...convMessages]
    if (existingIndex >= 0) {
      nextMessages[existingIndex] = { ...nextMessages[existingIndex], ...msg }
    } else {
      nextMessages.push(msg)
    }
    nextMessages.sort((left, right) => messageSortValue(left) - messageSortValue(right))
    messages.value.set(msg.conversationId, nextMessages)
    if (persist) void upsertLocalMessage(msg)
  }

  /**
   * 处理接收到的实时消息。
   * 确保会话存在、插入消息、更新未读数与 @ 未读数。
   * @param msg 接收到的消息
   * @param currentUserId 当前用户 ID（用于判断是否自己发送）
   * @param countAsUnread 是否计入未读数
   * @returns 消息所属会话对象
   */
  async function receiveMessage(
    msg: Message,
    currentUserId?: string,
    countAsUnread = true,
  ): Promise<Conversation | null> {
    // Receiving a message may create/refresh the conversation first so sidebar badges and previews have a target.
    const epoch = generation
    const conv = await ensureConversation(msg.conversationId)
    if (epoch !== generation) return null
    const duplicate = messages.value.get(msg.conversationId)?.some((item) =>
      (msg.messageId && item.messageId === msg.messageId) ||
      (msg.clientMsgId && item.clientMsgId === msg.clientMsgId),
    )
    addMessage(msg)
    if (conv?.listState === 'HIDDEN' && !duplicate && msg.messageId) applyListState(conv, 'NORMAL')
    preserveReceivedImage(msg)
    const isOwnMessage = !!currentUserId && msg.senderId === currentUserId
    if (countAsUnread && !isOwnMessage && !duplicate) {
      touchUnread(msg.conversationId)
      const count = unreadCounts.value.get(msg.conversationId) || 0
      unreadCounts.value.set(msg.conversationId, count + 1)
      const mentioned = !!currentUserId && msg.mentions.some((m) => m.userId === currentUserId || isAllMention(m))
      if (conv?.type !== 'SINGLE' && mentioned) {
        const mentionCount = mentionUnreadCounts.value.get(msg.conversationId) || 0
        mentionUnreadCounts.value.set(msg.conversationId, mentionCount + 1)
      }
    }
    return conv
  }

  /**
   * 标记会话为已读，失败时回滚未读数。
   * @param convId 会话 ID
   * @param lastReadMessageId 已读到的最后一条消息 ID
   */
  async function markAsRead(convId: string, lastReadMessageId?: string) {
    const epoch = generation
    const previousUnread = unreadCounts.value.get(convId) || 0
    const previousMentions = mentionUnreadCounts.value.get(convId) || 0
    try {
      await markRead(convId, lastReadMessageId)
      if (epoch !== generation) return false
      touchUnread(convId)
      unreadCounts.value.set(convId, Math.max(0, (unreadCounts.value.get(convId) || 0) - previousUnread))
      mentionUnreadCounts.value.set(convId, Math.max(0, (mentionUnreadCounts.value.get(convId) || 0) - previousMentions))
      return true
    } catch {
      return false
    }
  }

  /**
   * 清空指定会话的未读数与 @ 未读数。
   * @param convId 会话 ID
   */
  function clearUnread(convId: string) {
    touchUnread(convId)
    unreadCounts.value.set(convId, 0)
    mentionUnreadCounts.value.set(convId, 0)
  }

  /**
   * 批量应用消息已读回执，更新消息已读状态。
   * @param convId 会话 ID
   * @param receipts 已读回执列表
   */
  function applyReadReceipts(convId: string, receipts: MessageReadReceipt[]) {
    const convMessages = messages.value.get(convId)
    if (!Array.isArray(convMessages) || !receipts.length) return

    const receiptByMessageId = new Map(receipts.map((receipt) => [receipt.messageId, receipt]))
    let changed = false
    const nextMessages = convMessages.map((msg) => {
      const receipt = receiptByMessageId.get(msg.messageId)
      if (!receipt) return msg
      const updated = {
        ...msg,
        readCount: receipt.readCount,
        recipientCount: receipt.recipientCount,
        readStatus: receipt.readStatus,
        readTime: receipt.readTime || msg.readTime,
      }
      changed = true
      void upsertLocalMessage(updated)
      return updated
    })

    if (changed) {
      messages.value.set(convId, nextMessages)
    }
  }

  const seenReadReceipts = new Map<string, Set<string>>()

  function parseMessageBigInt(value?: string): bigint | null {
    if (!value || !/^\d+$/.test(value)) return null
    try { return BigInt(value) } catch { return null }
  }

  function applyReadReceipt(
    convId: string,
    readerId: string,
    lastReadMessageId?: string,
    readTime?: string,
    readMessageIds?: string[],
  ) {
    const convMessages = messages.value.get(convId)
    if (!Array.isArray(convMessages) || !readerId) return

    let changed = false
    const boundary = parseMessageBigInt(lastReadMessageId)
    const readMessageIdSet = readMessageIds?.length ? new Set(readMessageIds) : null
    const nextMessages = convMessages.map((msg) => {
      if (!msg.messageId || msg.senderId === readerId) return msg
      if (readMessageIdSet && !readMessageIdSet.has(msg.messageId)) return msg
      const messageId = parseMessageBigInt(msg.messageId)
      if (boundary !== null && messageId !== null && messageId > boundary) return msg

      let readers = seenReadReceipts.get(msg.messageId)
      if (!readers) {
        readers = new Set<string>()
        seenReadReceipts.set(msg.messageId, readers)
      }
      if (readers.has(readerId)) return msg
      readers.add(readerId)

      const recipientCount = msg.recipientCount || 0
      const nextReadCount = recipientCount > 0
        ? Math.min(recipientCount, (msg.readCount || 0) + 1)
        : msg.readCount || 0
      const nextReadStatus = recipientCount > 0 && nextReadCount >= recipientCount ? 1 : msg.readStatus
      if (nextReadCount === msg.readCount && nextReadStatus === msg.readStatus && msg.readTime === readTime) {
        return msg
      }
      changed = true
      const updated = {
        ...msg,
        readCount: nextReadCount,
        readStatus: nextReadStatus,
        readTime: readTime || msg.readTime,
      }
      void upsertLocalMessage(updated)
      return updated
    })

    if (changed) {
      messages.value.set(convId, nextMessages)
    }
  }

  /**
   * 获取指定会话的未读消息数。
   * @param convId 会话 ID
   * @returns 未读消息数
   */
  function getUnreadCount(convId: string): number {
    return unreadCounts.value.get(convId) || 0
  }

  /**
   * 获取指定会话的 @ 我的未读消息数。
   * @param convId 会话 ID
   * @returns @ 未读消息数
   */
  function getMentionUnreadCount(convId: string): number {
    return mentionUnreadCounts.value.get(convId) || 0
  }

  /**
   * 根据客户端消息 ID 更新消息的服务端 ID 与状态（用于发送确认）。
   * @param clientMsgId 客户端消息 ID
   * @param serverMsgId 服务端消息 ID
   * @param status 新状态，默认 SENT
   */
  function updateMessageStatus(clientMsgId: string, serverMsgId: string, status = 'SENT') {
    for (const [, convMessages] of messages.value) {
      const msg = convMessages.find((m) => m.clientMsgId === clientMsgId)
      if (msg) {
        const firstAck = !msg.messageId && !!serverMsgId
        msg.messageId = String(serverMsgId || msg.messageId || '')
        if (msg.status === 'RECALLED' && status !== 'RECALLED') return
        msg.status = status
        updateConversationLastMessage(msg, true)
        if (firstAck) {
          const conv = conversations.value.find(c => c.conversationId === msg.conversationId)
          if (conv?.listState === 'HIDDEN') applyListState(conv, 'NORMAL')
        }
        void upsertLocalMessage(msg)
        break
      }
    }
  }

  /**
   * 根据客户端消息 ID 设置消息状态（如发送失败）。
   * @param clientMsgId 客户端消息 ID
   * @param status 新状态
   */
  function setMessageStatus(clientMsgId: string, status: string) {
    for (const [, convMessages] of messages.value) {
      const msg = convMessages.find((m) => m.clientMsgId === clientMsgId)
      if (msg) {
        if (msg.status === 'RECALLED' && status !== 'RECALLED') return
        // A delayed timeout/failure must not overwrite a late success or recall.
        if (status === 'FAILED' && msg.status !== 'SENDING') return
        msg.status = status
        void upsertLocalMessage(msg)
        break
      }
    }
  }

  function seedConversationProfiles(conv: Conversation) {
    userProfiles.seedSnapshots(conv.members || [])
  }

  /** 清空全部聊天状态（登出/切换账号时调用，防止跨账号数据泄露） */
  function reset() {
    cancelPendingSync()
    conversations.value = []
    currentConversation.value = null
    messages.value = new Map()
    unreadCounts.value = new Map()
    mentionUnreadCounts.value = new Map()
    unreadRevisions.clear()
    listStateRevisions.clear()
    seenReadReceipts.clear()
  }

  function cancelPendingSync() {
    generation++
    pendingSync = null
  }

  function seedMessageProfile(message: Message) {
    messageLibrary.recalled(message)
    userProfiles.seedSnapshot({
      userId: message.senderId,
      nickname: message.senderName,
      avatar: message.senderAvatar,
      signature: message.senderSignature,
    })
  }

  return {
    conversations,
    currentConversation,
    messages,
    unreadCounts,
    mentionUnreadCounts,
    currentMessages,
    pinnedConversations,
    unpinnedConversations,
    fetchConversations,
    selectConversation,
    upsertConversation,
    refreshConversation,
    ensureConversation,
    fetchMessages,
    fetchPendingMessages,
    cancelPendingSync,
    addMessage,
    clearConversationMessages,
    upsertMessage,
    mergeHistoricalMessage,
    receiveMessage,
    markAsRead,
    clearUnread,
    applyReadReceipts,
    applyReadReceipt,
    getUnreadCount,
    displayUnreadCount,
    setListState,
    restoreListEntry,
    getMentionUnreadCount,
    updateMessageStatus,
    setMessageStatus,
    reset,
  }
})
