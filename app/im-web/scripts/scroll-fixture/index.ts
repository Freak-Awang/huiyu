import { createApp, nextTick, type App } from 'vue'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import Chat from '../../src/views/Chat.vue'
import { useAuthStore } from '../../src/stores/auth'
import { useChatStore } from '../../src/stores/chat'
import { useP2pTransferStore } from '../../src/stores/p2pTransfers'
import { normalizeMessage, type Message } from '../../src/api/message'
import { normalizeConversation } from '../../src/api/conversation'
import http from '../../src/api'
import '../../src/style.css'

const mode = new URLSearchParams(location.search).get('mode')
const user = { userId: '1', username: 'fixture', nickname: '测试用户', avatar: '', signature: '', role: 'USER' }
const members = [user, { userId: '2', nickname: '小李', signature: '  个性签名  ' }]
const conversations = ['one', 'group', 'slow'].map(id => normalizeConversation({
  conversationId: id, type: id === 'group' ? 'GROUP' : 'SINGLE', name: id, members,
}))
let sequence = 10000
function message(conversationId: string, id: number, text = `消息 ${id}`): Message {
  return normalizeMessage({ messageId: String(id), conversationId, senderId: '2', senderName: '小李',
    messageType: 'TEXT', content: text, status: 'SENT', createdAt: new Date(id * 1000).toISOString() })
}
const histories = Object.fromEntries(conversations.map(conv => [conv.conversationId,
  Array.from({ length: 90 }, (_, index) => message(conv.conversationId, index + 100))]))
const savedGroupFile = localStorage.getItem('fixture-group-file')
if (savedGroupFile) histories.group!.push(normalizeMessage(JSON.parse(savedGroupFile)))
const fixtureFileHash = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
function page(id: string, before?: string) {
  return (histories[id] || []).filter(item => !before || Number(item.messageId) < Number(before)).slice(-50)
}
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}
const messageGates = new Map<string, ReturnType<typeof deferred>>()
const imageGates = new Map<string, ReturnType<typeof deferred>>()
const apiCalls: string[] = []
let pendingSave: ReturnType<typeof deferred> | undefined
let uploadGate: ReturnType<typeof deferred> | undefined
const savedDownloads = new Map<string, { fileId: string; name: string; size: number; sha256: string }>()
window.imDesktop = {
  getVersion: async () => 'fixture', getPlatform: async () => 'win32', openExternal: async () => true,
  listMessages: async (_user, id, before) => page(id, before),
  searchMessages: async (_user, id) => [message(id, 100, '搜索定位目标')],
  upsertMessage: async () => { await pendingSave?.promise; return true },
  loadBuiltinEmojiManifest: async () => ({ version: 1, packId: 'fixture', items: [] }),
  messageLibrary: async () => ({ deleted: {}, favorites: [] }),
  localFileState: async (userId, fileId) => savedDownloads.get(`${userId}:${fileId}`) || null,
  saveDownloadedFile: async (userId, file) => { savedDownloads.set(`${userId}:${file.fileId}`, file); return true },
  downloadedFileAction: async () => true,
}
http.defaults.adapter = async config => {
  const url = config.url || ''
  apiCalls.push(url)
  let data: unknown = null
  if (url === '/api/auth/login') data = { token: 'fixture-token', ...user }
  else if (url === '/api/users/me') data = user
  else if (url === '/api/conversations') data = conversations
  else if (url.startsWith('/api/conversations/')) data = conversations.find(item => url.endsWith(item.conversationId))
  else if (url === '/api/settings') data = { notification: { desktop: false, sound: false } }
  else if (['/api/depts/tree', '/api/users/list', '/api/messages/pending'].includes(url)) data = []
  else if (url === '/api/auth/ws-ticket') data = { ticket: 'fixture' }
  else if (url === '/api/messages/policy') data = { recallWindowMs: 120000, serverTime: Date.now() }
  else if (url === '/api/files/policy') data = { maxUploadSize: 104857600 }
  else if (url === '/api/files/upload') {
    await uploadGate?.promise
    data = { id: '7', originalName: '群文件.pdf', size: 3, contentType: 'application/octet-stream', sha256: fixtureFileHash }
  }
  else if (/^\/api\/messages\/(one|group|slow)$/.test(url)) {
    const id = url.split('/').at(-1)!
    await messageGates.get(id)?.promise
    data = { records: [...page(id, config.params?.beforeMessageId)].reverse() }
  } else if (url.startsWith('/api/files/download/')) {
    await imageGates.get(url.split('/').at(-1)!)?.promise
    data = /\/\d+$/.test(url) ? new Blob(['abc']) : new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="280" height="420"><rect width="280" height="420" fill="steelblue"/></svg>'], { type: 'image/svg+xml' })
  } else if (url.includes('/p2p/')) data = []
  else if (!url.startsWith('/api/messages/ack/') && !url.startsWith('/api/messages/read/') && url !== '/api/auth/logout') {
    throw new Error(`Unexpected fixture request: ${url}`)
  }
  return { data, status: 200, statusText: 'OK', headers: {}, config }
}
class FixtureSocket {
  static current: FixtureSocket
  static OPEN = 1
  readyState = 1
  onopen: (() => void) | null = null
  onmessage: ((event: MessageEvent<string>) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor() { FixtureSocket.current = this; setTimeout(() => this.onopen?.(), 0) }
  receive(cmd: string, data: unknown) {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify({ cmd, data }) }))
  }
  send(text: string) {
    const packet: { cmd: string; seq: number; data: Record<string, unknown> } = JSON.parse(text)
    const messageId = packet.cmd === 'MESSAGE_SEND' ? String(++sequence) : ''
    if (packet.cmd === 'MESSAGE_SEND' && packet.data.messageType === 'FILE') {
      const stored = normalizeMessage({ ...packet.data, messageId, senderId: '1', messageType: 'FILE', status: 'SENT', createdAt: new Date().toISOString() })
      histories.group!.push(stored)
      localStorage.setItem('fixture-group-file', JSON.stringify(stored))
    }
    queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data: JSON.stringify({
      cmd: `${packet.cmd}_ACK`, seq: packet.seq,
      data: packet.cmd === 'MESSAGE_SEND' ? { messageId, status: 'SENT' } : { ok: true, online: false, statuses: [] },
    }) })))
  }
  close() { this.readyState = 3; this.onclose?.() }
}
Object.defineProperty(window, 'WebSocket', { value: FixtureSocket })
localStorage.setItem('imServerOrigin', 'https://fixture.invalid')
const pinia = createPinia()
const auth = useAuthStore(pinia)
const chat = useChatStore(pinia)
const p2p = useP2pTransferStore(pinia)
let app: App
function mount() {
  app = createApp(Chat).use(pinia).use(createRouter({ history: createMemoryHistory(), routes: [
    { path: '/', component: { template: '<div />' } }, { path: '/login', component: { template: '<div />' } },
  ] }))
  app.mount('#app')
}
function area() { return document.querySelector<HTMLElement>('.message-area')! }
function bottom() { const el = area(); return !!el && el.scrollHeight - el.scrollTop - el.clientHeight <= 2 }
async function frames() { await nextTick(); for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame) }
async function until(predicate: () => boolean, label: string) {
  const start = performance.now()
  while (!predicate()) {
    if (performance.now() - start > 7000) throw new Error(`Timed out: ${label}`)
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  await frames()
}
const results: string[] = []
function check(condition: unknown, label: string) {
  if (!condition) {
    const el = area()
    throw new Error(`${label}; viewport=${JSON.stringify({ top: el?.scrollTop, height: el?.scrollHeight, client: el?.clientHeight })}`)
  }
  results.push(label)
}
function clickConversation(id: string) {
  // Dispatch the actual Chat.vue click handler, including its asynchronous history request.
  const index = chat.conversations.findIndex(item => item.conversationId === id)
  document.querySelectorAll<HTMLElement>('.conv-item')[index]!.click()
}
async function select(id: string) {
  clickConversation(id)
  await until(() => chat.currentConversation?.conversationId === id && chat.currentMessages.length >= 50 && bottom(), `select ${id}`)
}
async function readHistory(top = 300) {
  area().dispatchEvent(new WheelEvent('wheel', { deltaY: -500 }))
  area().scrollTop = top
  area().dispatchEvent(new Event('scroll'))
  await frames()
}
function receive(id = chat.currentConversation!.conversationId, text?: string) {
  const msg = message(id, ++sequence, text)
  histories[id]!.push(msg)
  FixtureSocket.current.receive('MESSAGE_RECEIVE', msg)
  return msg
}
function visibleAnchor() {
  const top = area().getBoundingClientRect().top
  const row = Array.from(document.querySelectorAll<HTMLElement>('.message-item')).find(item => item.getBoundingClientRect().bottom > top)!
  return { row, offset: () => row.getBoundingClientRect().top - area().getBoundingClientRect().top }
}
async function imageMessage(id: string) {
  const gate = deferred()
  imageGates.set(id, gate)
  const msg = { ...message('one', ++sequence), messageType: 'IMAGE' as const, content: JSON.stringify({ fileId: id }) }
  chat.addMessage(msg)
  await frames()
  return { gate, element: () => document.querySelector<HTMLImageElement>(`#chat-message-${msg.messageId} img.image-bubble`)! }
}
async function run() {
  if (mode === 'restart') {
    await auth.restoreSession()
    check(auth.isLoggedIn, 'Cold process restart uses the real auto-login restore path')
    mount()
    await until(() => chat.currentConversation?.conversationId === 'group' && bottom() && chat.currentMessages.length >= 50, 'cold restore')
    check(bottom(), 'Cold restart restores the saved group at its latest message, without an old scrollTop')
    check(document.querySelector('.file-message-card')?.textContent?.includes('已发送'), 'Cold restart restores group FILE metadata as sent without a temporary File or P2P task')
    return results
  }
  await auth.login('fixture', 'fixture', true)
  mount()
  await until(() => chat.conversations.length === 3 && !!FixtureSocket.current, 'initial data')
  await select('one')
  check(bottom() && area().scrollHeight > area().clientHeight * 3, 'Single chat with a large history opens at the latest message')
  check(document.querySelector('.chat-header-meta')?.textContent?.trim() === '个性签名', 'The nickname/signature header is preserved')

  await readHistory()
  const top = area().scrollTop
  receive()
  await frames()
  check(Math.abs(area().scrollTop - top) <= 2 && !bottom(), 'Incoming messages preserve the historical reading position')
  await select('one')
  receive()
  await frames()
  check(bottom(), 'Incoming messages follow when already at the bottom')

  pendingSave = deferred()
  receive()
  await frames()
  await readHistory()
  const beforeSave = area().scrollTop
  pendingSave.resolve(); pendingSave = undefined
  await frames()
  check(Math.abs(area().scrollTop - beforeSave) <= 2, 'A late message persistence/ACK cannot undo upward scrolling')

  await select('one')
  const firstImage = await imageMessage('first-image')
  firstImage.gate.resolve()
  await until(() => !!firstImage.element()?.naturalHeight, 'image decode')
  check(bottom(), 'Delayed image decoding retains the true bottom')
  const secondImage = await imageMessage('second-image')
  await readHistory()
  const beforeImage = area().scrollTop
  secondImage.gate.resolve()
  await until(() => !!secondImage.element()?.naturalHeight, 'second image decode')
  check(Math.abs(area().scrollTop - beforeImage) <= 2 && !bottom(), 'Delayed image decoding never pulls a reader away from history')

  const cachedImageUrl = secondImage.element().src
  const imageRequests = apiCalls.filter(url => url === '/api/files/download/second-image').length
  const cachedCount = chat.currentMessages.length
  await select('group')
  await readHistory(150)
  const diskRead = window.imDesktop!.listMessages
  window.imDesktop!.listMessages = async (...args) => args[1] === 'one' ? [] : diskRead(...args)
  const revalidation = deferred(); messageGates.set('one', revalidation)
  // Register before the switch so this observes the very first paint opportunity,
  // not just the settled viewport after several frames.
  const firstPaint = new Promise<{ bottom: boolean; count: number; image: string }>(resolve => requestAnimationFrame(() => {
    resolve({ bottom: bottom(), count: document.querySelectorAll('.message-item').length, image: secondImage.element()?.src || '' })
  }))
  clickConversation('one')
  const painted = await firstPaint
  check(painted.bottom && painted.count >= cachedCount, 'Cached conversation is positioned at the bottom before its first paint without a blank disk-cache replacement')
  check(painted.image === cachedImageUrl, 'Switching conversations preserves the loaded image URL in the first painted frame')
  await frames()
  check(apiCalls.filter(url => url === '/api/files/download/second-image').length === imageRequests, 'Switching back does not download authenticated images again')
  revalidation.resolve(); messageGates.delete('one'); window.imDesktop!.listMessages = diskRead
  await frames()

  await select('one')
  const fileId = String(++sequence)
  chat.addMessage({ ...message('one', Number(fileId)), messageType: 'FILE', content: JSON.stringify({
    version: 2, transferMode: 'p2p_lan', transferId: 'p2p_fixturefile', kind: 'file', name: '测试文件.zip', totalSize: 1024, fileCount: 1, directoryCount: 0,
  }) })
  await frames()
  const fileRow = document.getElementById(`chat-message-${fileId}`)!
  const beforeHeight = fileRow.getBoundingClientRect().height
  p2p.states['p2p_fixturefile'] = { transferId: 'p2p_fixturefile', direction: 'receive', status: 'failed', progress: 0,
    transferredBytes: 0, totalBytes: 1024, error: '传输错误详情。'.repeat(30) }
  await frames()
  check(fileRow.getBoundingClientRect().height > beforeHeight && bottom(), 'P2P file-card height changes retain the bottom')
  await readHistory()
  const beforeFile = area().scrollTop
  p2p.states['p2p_fixturefile']!.error = '更长的传输错误详情。'.repeat(60)
  await frames()
  check(Math.abs(area().scrollTop - beforeFile) <= 2, 'P2P card updates preserve a historical reading position')

  await select('one')
  // Hold the server page so the local prepend and server merge are separate render passes.
  const historyGate = deferred(); messageGates.set('one', historyGate)
  const beforeHistoryCount = chat.currentMessages.length
  await readHistory(1)
  const anchor = visibleAnchor(); const offset = anchor.offset()
  area().scrollTop = 0; area().dispatchEvent(new Event('scroll'))
  await until(() => chat.currentMessages.length > beforeHistoryCount, 'local history prepend')
  historyGate.resolve(); messageGates.delete('one')
  await frames()
  check(anchor.row.isConnected && Math.abs(anchor.offset() - (offset + 1)) <= 2 && !bottom(), 'Older local/server pages preserve the same visible message anchor')

  await select('one')
  document.querySelector<HTMLButtonElement>('.chat-header-actions button')!.click()
  await frames()
  Array.from(document.querySelectorAll<HTMLButtonElement>('.more-action-card button'))
    .find(button => button.textContent?.includes('查找聊天记录'))!.click()
  await frames()
  const search = document.querySelector<HTMLInputElement>('.search-drawer-input')!
  search.value = '搜索定位目标'; search.dispatchEvent(new Event('input'))
  search.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter' }))
  await until(() => !!document.querySelector('.search-result-row'), 'search result')
  document.querySelector<HTMLButtonElement>('.search-result-row')!.click()
  await until(() => {
    const row = document.getElementById('chat-message-100')
    return !!row && row.getBoundingClientRect().bottom > area().getBoundingClientRect().top
      && row.getBoundingClientRect().top < area().getBoundingClientRect().bottom
  }, 'search navigation')
  check(!bottom(), 'Search-result navigation is not overridden by bottom following')

  const editor = document.querySelector<HTMLElement>('.message-input')!
  editor.textContent = '主动发送消息'
  editor.dispatchEvent(new InputEvent('input', { bubbles: true }))
  await nextTick()
  editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await until(() => bottom() && chat.currentMessages.some(item => item.displayContent === '主动发送消息'), 'send message')
  check(bottom(), 'Explicit message sending returns to the latest message')
  const recalled = receive('one', '会被撤回的长消息。'.repeat(200))
  await frames()
  FixtureSocket.current.receive('MESSAGE_UPDATED', { ...recalled, status: 'RECALLED' })
  await frames()
  check(bottom(), 'Recall-induced height shrink does not disable bottom following')

  await select('group')
  check(bottom(), 'Group selection opens at the latest message')
  uploadGate = deferred()
  const fileInput = document.querySelector<HTMLInputElement>('label[title="发送文件"] input')!
  const payload = new DataTransfer(); payload.items.add(new File(['abc'], '群文件.pdf'))
  fileInput.files = payload.files; fileInput.dispatchEvent(new Event('change'))
  await frames()
  document.querySelector<HTMLButtonElement>('.send-btn')!.click()
  await until(() => !!document.querySelector('.file-message-card'), 'optimistic group FILE card')
  check(document.querySelector('.file-message-card')!.textContent!.includes('正在发送'), 'Group selection creates the shared file card before upload completes')
  uploadGate.resolve(); uploadGate = undefined
  await until(() => !!document.querySelector('.file-message-card')?.textContent?.includes('已发送'), 'group FILE ACK')
  const sentFile = chat.currentMessages.find(item => item.messageType === 'FILE')!
  check(document.querySelectorAll('.file-message-card').length === 1 && !document.querySelector('.file-message-card')!.textContent!.includes('等待对方'), 'Group ACK completes one sender card without P2P or recipient receipt')
  FixtureSocket.current.receive('MESSAGE_RECEIVE', sentFile)
  await frames()
  check(document.querySelectorAll('.file-message-card').length === 1, 'A group FILE self echo does not duplicate the card')
  const received = normalizeMessage({ ...sentFile, messageId: String(++sequence), clientMsgId: 'received-file', senderId: '2' })
  histories.group!.push(received); FixtureSocket.current.receive('MESSAGE_RECEIVE', received)
  await until(() => document.querySelectorAll('.file-message-card').length === 2, 'received group FILE')
  const receivedCard = document.querySelectorAll<HTMLElement>('.file-message-card')[1]!
  Array.from(receivedCard.querySelectorAll('button')).find(button => button.textContent === '下载')!.click()
  await until(() => receivedCard.textContent!.includes('已下载'), 'group download hash and save')
  check(receivedCard.textContent!.includes('打开') && savedDownloads.has('1:7'), 'Group receiver downloads, verifies SHA-256 and saves before offering Open')
  await select('one'); await select('group')
  check(document.querySelectorAll('.file-message-card').length === 2, 'Group FILE history survives leaving and re-entering the conversation')
  const slow = deferred(); messageGates.set('slow', slow)
  const slowIndex = chat.conversations.findIndex(item => item.conversationId === 'slow')
  document.querySelectorAll<HTMLElement>('.conv-item')[slowIndex]!.click()
  await frames()
  await select('group'); await readHistory()
  const beforeSlow = area().scrollTop
  slow.resolve(); messageGates.delete('slow')
  await frames()
  check(chat.currentConversation?.conversationId === 'group' && Math.abs(area().scrollTop - beforeSlow) <= 2, 'A late request from a previous conversation cannot scroll the active conversation')

  app.unmount()
  mount()
  await until(() => bottom() && !!FixtureSocket.current && chat.currentMessages.length >= 50, 'cached remount')
  check(bottom(), 'An already-selected cached conversation is positioned on mount without a click')
  await readHistory()

  // Exercise the production logout callback via SettingsDialog.
  document.querySelector<HTMLButtonElement>('.settings-btn[title="更多"]')!.click()
  await frames()
  const logout = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent?.includes('退出登录'))
  if (!logout) throw new Error('Missing production logout button')
  logout.click()
  await until(() => !auth.isLoggedIn && !chat.currentConversation, 'logout')
  app.unmount()
  await auth.login('fixture', 'fixture', true)
  mount()
  await until(() => chat.currentConversation?.conversationId === 'group' && chat.currentMessages.length >= 50 && bottom(), 'relogin restore')
  check(bottom(), 'Manual logout/login restores the saved conversation at the latest message')
  check(Array.from(document.querySelectorAll('.file-message-card')).some(card => card.textContent?.includes('已发送')), 'Relogin restores sender group FILE as sent')
  await readHistory()
  check(!bottom(), 'The cold-restart fixture exits while reading old messages')
  return results
}
Object.assign(window, { chatScrollRegression: { run, dispose: () => app?.unmount() } })
