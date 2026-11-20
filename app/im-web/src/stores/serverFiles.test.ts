import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
vi.mock('../api/index', () => ({ default: {} }))
vi.mock('../api/file', () => ({ getFilePolicy: vi.fn(), uploadConversationFile: vi.fn(), downloadFileBlob: vi.fn() }))
vi.mock('../utils/fileHash', () => ({ hashFile: vi.fn() }))
vi.mock('../utils/localMessageStore', () => ({ upsertLocalMessage: vi.fn(), listLocalMessages: vi.fn() }))
import { downloadFileBlob, getFilePolicy, uploadConversationFile } from '../api/file'
import { normalizeMessage } from '../api/message'
import { parseServerFileContent } from '../utils/fileTransfer'
import { hashFile } from '../utils/fileHash'
import { useServerFileStore } from './serverFiles'
import { useChatStore } from './chat'

const hash = 'a'.repeat(64)
const message = (uploaded = true) => normalizeMessage({ conversationId: '20', senderId: '10', messageType: 'FILE',
  messageId: uploaded ? '100' : '', clientMsgId: 'client-1', status: uploaded ? 'SENT' : 'SENDING',
  content: JSON.stringify({ transferMode: 'server', fileId: uploaded ? '7' : '', fileName: 'report.pdf', fileSize: 3, sha256: hash }) })
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done }); return { promise, resolve } }

beforeEach(() => {
  setActivePinia(createPinia()); vi.clearAllMocks()
  vi.stubGlobal('window', { imDesktop: { saveDownloadedFile: vi.fn(async () => true), localFileState: vi.fn(async () => null), downloadedFileAction: vi.fn(async () => true) } })
  vi.mocked(getFilePolicy).mockResolvedValue({ data: { maxUploadSize: 100 } } as never)
  vi.mocked(uploadConversationFile).mockResolvedValue({ data: { id: '7', originalName: 'report.pdf', size: 3, sha256: hash, contentType: 'application/octet-stream' } } as never)
  vi.mocked(downloadFileBlob).mockResolvedValue({ data: new Blob(['abc']) } as never)
  vi.mocked(hashFile).mockResolvedValue(hash)
})
afterEach(() => vi.unstubAllGlobals())

describe('shared FILE server storage strategy', () => {
  it('keeps known expired downloads unavailable, including older cards without a deadline', async () => {
    const store = useServerFileStore()
    vi.mocked(downloadFileBlob).mockRejectedValueOnce({ response: { status: 410 } })
    await store.download(message(), '11')
    expect(store.item(message(), '11').expired).toBe(true)
    await store.download(message(), '11')
    expect(downloadFileBlob).toHaveBeenCalledTimes(1)
  })
  it('uploads once, sends with the original client ID, and completes only on ACK', async () => {
    const chat = useChatStore(), store = useServerFileStore(), initial = message(false)
    chat.addMessage(initial)
    const send = vi.fn(() => true)
    await store.send(initial, new File(['abc'], 'report.pdf'), send)
    const ready = chat.messages.get('20')![0]!
    expect(parseServerFileContent(ready.content)?.fileId).toBe('7')
    expect(ready.clientMsgId).toBe('client-1')
    expect(store.item(ready, '10').status).toBe('sending')
    expect(send).toHaveBeenCalledOnce()
    chat.updateMessageStatus('client-1', '100', 'SENT')
    expect(store.item(ready, '10').status).toBe('completed')
    chat.addMessage(message()) // self echo collapses by server/client ID
    expect(chat.messages.get('20')).toHaveLength(1)
  })

  it('keeps uploaded metadata and client ID on lost ACK / WebSocket reconnect', async () => {
    const chat = useChatStore(), store = useServerFileStore(), initial = message(false)
    chat.addMessage(initial)
    const send = vi.fn(() => true)
    await store.send(initial, new File(['abc'], 'report.pdf'), send)
    chat.setMessageStatus('client-1', 'FAILED')
    await store.send(initial, undefined, send)
    expect(uploadConversationFile).toHaveBeenCalledOnce()
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls.map(args => (args as unknown as [{ clientMsgId: string }])[0].clientMsgId)).toEqual(['client-1', 'client-1'])
    expect(chat.messages.get('20')).toHaveLength(1)
  })

  it('retries upload failure using the same card and source', async () => {
    const chat = useChatStore(), store = useServerFileStore(), initial = message(false)
    chat.addMessage(initial)
    vi.mocked(uploadConversationFile).mockRejectedValueOnce(new Error('upload timeout'))
    const send = vi.fn(() => true)
    await store.send(initial, new File(['abc'], 'report.pdf'), send)
    expect(store.item(chat.messages.get('20')![0]!, '10')).toMatchObject({ status: 'failed', error: 'upload timeout' })
    await store.send(initial, undefined, send)
    expect(uploadConversationFile).toHaveBeenCalledTimes(2)
    expect(chat.messages.get('20')).toHaveLength(1)
    expect(send).toHaveBeenCalledOnce()
  })

  it('uses server upload policy and leaves private P2P limits alone', async () => {
    const chat = useChatStore(), store = useServerFileStore(), initial = message(false)
    chat.addMessage(initial)
    vi.mocked(getFilePolicy).mockResolvedValue({ data: { maxUploadSize: 2 } } as never)
    await store.send(initial, new File(['abc'], 'report.pdf'), () => true)
    expect(uploadConversationFile).not.toHaveBeenCalled()
    expect(store.item(chat.messages.get('20')![0]!, '10').error).toContain('2 B')
  })

  it('isolates B download from C and A, and restores metadata without a File object', async () => {
    const a = useServerFileStore(createPinia()), b = useServerFileStore(createPinia()), c = useServerFileStore(createPinia())
    const history = normalizeMessage(JSON.parse(JSON.stringify(message())))
    await b.download(history, '11')
    expect(b.item(history, '11')).toMatchObject({ status: 'completed', localReady: true })
    expect(c.item(history, '12')).toMatchObject({ status: 'waiting', localReady: false })
    expect(a.item(history, '10')).toMatchObject({ status: 'completed', localReady: false })
    expect(history.status).toBe('SENT')
    expect(history.transferStatus).toBeUndefined()
    expect(window.imDesktop!.saveDownloadedFile).toHaveBeenCalledWith('11', expect.objectContaining({ fileId: '7', sha256: hash }), expect.any(ArrayBuffer))
  })

  it('restores only the current account local download after restart', async () => {
    const store = useServerFileStore()
    vi.mocked(window.imDesktop!.localFileState!).mockResolvedValue({ fileId: '7', name: 'report.pdf', size: 3, sha256: hash })
    await store.restore([message()], '11')
    expect(store.item(message(), '11').localReady).toBe(true)
    store.reset()
    vi.mocked(window.imDesktop!.localFileState!).mockResolvedValue(null)
    await store.restore([message()], '12')
    expect(store.item(message(), '12').localReady).toBe(false)
    expect(store.item(message(), '10').status).toBe('completed')
  })

  it.each(['network', 'size', 'hash', 'disk'])('keeps a retryable local failure for %s errors', async cause => {
    const store = useServerFileStore()
    if (cause === 'network') vi.mocked(downloadFileBlob).mockRejectedValueOnce(new Error('404 / timeout'))
    if (cause === 'size') vi.mocked(downloadFileBlob).mockResolvedValueOnce({ data: new Blob(['bad size']) } as never)
    if (cause === 'hash') vi.mocked(hashFile).mockResolvedValueOnce('b'.repeat(64))
    if (cause === 'disk') vi.mocked(window.imDesktop!.saveDownloadedFile!).mockRejectedValueOnce(new Error('disk full'))
    await store.download(message(), '11')
    expect(store.item(message(), '11')).toMatchObject({ status: 'failed', localReady: false })
    await store.download(message(), '11')
    expect(store.item(message(), '11').localReady).toBe(true)
  })

  it('ignores late progress and responses after cancel and account reset', async () => {
    const store = useServerFileStore(), pending = deferred<never>()
    vi.mocked(downloadFileBlob).mockReturnValueOnce(pending.promise)
    const downloading = store.download(message(), '11')
    store.cancel(message())
    expect(store.item(message(), '11').status).toBe('cancelled')
    store.reset()
    vi.mocked(downloadFileBlob).mock.calls[0]![1]!(3)
    pending.resolve({ data: new Blob(['abc']) } as never)
    await downloading
    expect(store.item(message(), '12').status).toBe('waiting')
    expect(window.imDesktop!.saveDownloadedFile).not.toHaveBeenCalled()
  })

  it('does not mark missing local files openable and allows downloading again', async () => {
    const store = useServerFileStore()
    await store.download(message(), '11')
    vi.mocked(window.imDesktop!.downloadedFileAction!).mockRejectedValueOnce(new Error('文件已删除'))
    await store.localAction(message(), '11', 'open')
    expect(store.item(message(), '11')).toMatchObject({ status: 'failed', localReady: false })
    await store.download(message(), '11')
    expect(store.item(message(), '11').localReady).toBe(true)
  })
})

it('reports a failed native save without marking the file locally ready', async () => {
  vi.mocked(window.imDesktop!.saveDownloadedFile!).mockResolvedValue(false)
  const store = useServerFileStore()
  await store.download(message(), '11')
  expect(store.item(message(), '11')).toMatchObject({ status: 'failed', localReady: false })
})

it('does not fall back to browser downloads when the native bridge is absent', async () => {
  vi.stubGlobal('window', {})
  const store = useServerFileStore()
  await store.download(message(), '11')
  expect(store.item(message(), '11')).toMatchObject({ status: 'failed', localReady: false })
})
