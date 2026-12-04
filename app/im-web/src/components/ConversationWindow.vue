<template>
  <Teleport :to="popup.document.body">
    <main class="detached-chat" :class="{ 'dark-theme': dark }">
      <header><ConversationAvatar :type="conversation.type" :src="avatar" :name="name" :size="36" /><h1>{{ name }}</h1></header>
      <div ref="viewport" data-message-viewport class="history" @scroll="onScroll">
        <button v-if="oldestId && !historyEnded" class="older" :disabled="loadingOlder" @click="loadOlder">加载更早消息</button>
        <article v-for="msg in messages" :key="msg.clientMsgId || msg.messageId" :class="{ own: msg.senderId === userId }">
          <small>{{ msg.senderName }} · {{ formatChatTime(msg.createdAt) }}</small>
          <div class="bubble">
            <template v-if="msg.status === 'RECALLED'">消息已撤回</template>
            <template v-else-if="msg.messageType === 'TEXT'">
              <blockquote v-if="msg.replyTo">{{ msg.replyTo.senderName }}：{{ emojiToPlainText(msg.replyTo.text) }}</blockquote>
              <EmojiRenderer :text="msg.displayContent || msg.content" />
            </template>
            <slot v-else name="media" :msg="msg">{{ getMessagePreviewContent(msg) }}</slot>
          </div>
          <small v-if="msg.status === 'SENDING'">发送中</small>
          <button v-if="msg.status === 'FAILED'" class="retry" @click="$emit('retry', msg)">发送失败，重试</button>
        </article>
        <p v-if="!messages.length" class="empty">暂无消息</p>
      </div>
      <form @submit.prevent="$emit('send')">
        <small v-if="draft.replyTo">回复 {{ draft.replyTo.senderName }}：{{ emojiToPlainText(draft.replyTo.text) }}</small>
        <textarea aria-label="输入消息" placeholder="输入消息" :value="draft.text"
          @input="$emit('edit', ($event.target as HTMLTextAreaElement).value)" @keydown="onKeydown" />
        <button type="submit" :disabled="!draft.text.trim() || !connected">发送</button>
      </form>
    </main>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import type { Conversation } from '../api/conversation'
import type { SendShortcut } from '../api/settings'
import { getMessagePreviewContent, type Message } from '../api/message'
import type { ConversationDraft } from '../stores/conversationDrafts'
import { useChatStore } from '../stores/chat'
import { useMessageLibraryStore } from '../stores/messageLibrary'
import { EmojiRenderer, emojiToPlainText } from '../features/emoji'
import { formatChatTime } from '../utils/chatTime'
import ConversationAvatar from './ConversationAvatar.vue'

const props = defineProps<{
  popup: Window
  conversation: Conversation
  name: string
  avatar: string
  userId: string
  dark: boolean
  draft: ConversationDraft
  connected: boolean
  sendShortcut: SendShortcut
}>()
const emit = defineEmits<{ edit: [text: string]; send: []; retry: [msg: Message] }>()
const chat = useChatStore()
const library = useMessageLibraryStore()
const viewport = ref<HTMLElement>()
const rows = computed(() => chat.messages.get(props.conversation.conversationId) || [])
const messages = computed(() => rows.value.filter(m => !library.isDeleted(m)))
const oldestId = computed(() => rows.value.find(m => m.messageId)?.messageId)
const loadingOlder = ref(false)
const historyEnded = ref(false)
let following = true
let reading = false
let disposed = false
let lastRead = ''

watch(() => props.name, name => { props.popup.document.title = name }, { immediate: true })
async function readVisible() {
  const el = viewport.value
  if (disposed || reading || !el || !props.popup.document.hasFocus() || props.popup.document.hidden
    || el.scrollHeight - el.scrollTop - el.clientHeight > 24) return
  const id = [...messages.value].reverse().find(m => m.messageId)?.messageId
  if (!id || id === lastRead) return
  reading = true
  const success = await chat.markAsRead(props.conversation.conversationId, id)
  reading = false
  if (success) {
    lastRead = id
    void readVisible()
  }
}
function onScroll() {
  const el = viewport.value
  if (!el || loadingOlder.value) return
  following = el.scrollHeight - el.scrollTop - el.clientHeight <= 24
  if (following) void readVisible()
}
function followLatest() {
  if (following && viewport.value && !loadingOlder.value) {
    viewport.value.scrollTop = viewport.value.scrollHeight
    void readVisible()
  }
}
async function loadOlder() {
  const el = viewport.value
  const before = oldestId.value
  if (!el || !before || loadingOlder.value) return
  loadingOlder.value = true
  const height = el.scrollHeight
  const top = el.scrollTop
  try {
    await chat.fetchMessages(props.conversation.conversationId, before)
    historyEnded.value = oldestId.value === before
    await nextTick()
    el.scrollTop = top + el.scrollHeight - height
  } finally {
    loadingOlder.value = false
    onScroll()
  }
}
function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return
  if (props.sendShortcut === 'ctrlEnter' ? !event.ctrlKey : event.shiftKey) return
  event.preventDefault()
  if (props.connected && props.draft.text.trim()) emit('send')
}
watch(messages, followLatest, { flush: 'post' })
onMounted(() => {
  props.popup.addEventListener('focus', readVisible)
  followLatest()
})
onBeforeUnmount(() => {
  disposed = true
  props.popup.removeEventListener('focus', readVisible)
})
</script>

<style scoped>
.detached-chat { height: 100%; display: flex; flex-direction: column; color: var(--text-primary); background: var(--bg-chat); }
header, form { padding: 12px 18px; }
header { display: flex; align-items: center; gap: 10px; border-bottom: 1px solid var(--border); }
h1 { font-size: 16px; }
.history { flex: 1; overflow-y: auto; padding: 12px 18px; }
article { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; margin-bottom: 14px; }
article.own { align-items: flex-end; }
small, .empty, .older { font-size: 12px; color: var(--text-secondary); }
.empty, .older { display: block; margin: 12px auto; text-align: center; }
.bubble { max-width: 85%; padding: 8px 12px; border-radius: 10px; background: var(--bg-bubble-inbound); overflow-wrap: anywhere; white-space: pre-wrap; }
.own .bubble { background: var(--bg-bubble-outbound); }
blockquote { font-size: 12px; color: var(--text-secondary); border-left: 2px solid var(--border-strong); padding-left: 6px; }
form { display: grid; gap: 8px; border-top: 1px solid var(--border); }
textarea { resize: vertical; min-height: 60px; max-height: 35vh; padding: 8px; border-radius: 6px; border: 1px solid var(--border); background: var(--bg-input-rest); color: inherit; font: inherit; }
button { cursor: pointer; border: 0; background: transparent; }
button[type="submit"] { justify-self: end; padding: 6px 20px; border-radius: 6px; background: var(--accent); color: white; }
button:disabled { opacity: .55; cursor: default; }
.retry { color: var(--danger); }
</style>
