import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocketManager } from './websocket'
import { createPinia, setActivePinia } from 'pinia'
import { PRESENCE_SYNC_TIMEOUT_MS, usePresenceStore } from '../stores/presence'
import { bindPresenceSocket } from './presenceSocket'

class FakeWebSocket {
  static OPEN = 1
  static CONNECTING = 0
  static instances: FakeWebSocket[] = []
  readyState = FakeWebSocket.CONNECTING
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: ((event: Event) => void) | null = null
  sent: string[] = []
  url: string

  constructor(url: string) { this.url = url; FakeWebSocket.instances.push(this) }
  send(payload: string) { this.sent.push(payload) }
  open() { this.readyState = FakeWebSocket.OPEN; this.onopen?.() }
  receive(payload: unknown) { this.onmessage?.({ data: JSON.stringify(payload) }) }
  close() { this.readyState = 3; this.onclose?.() }
}

describe('WebSocketManager request protocol', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    FakeWebSocket.instances = []
    vi.stubGlobal('WebSocket', FakeWebSocket)
    vi.stubGlobal('localStorage', { getItem: () => null })
    vi.stubGlobal('window', {
      location: { protocol: 'http:', host: 'localhost:5173' },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
  })

  afterEach(() => { usePresenceStore().$dispose(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

  it('receives initial and reconnect snapshots through the existing socket without polling', async () => {
    const store = usePresenceStore()
    const manager = new WebSocketManager(async () => 'ticket', vi.fn())
    const unbind = bindPresenceSocket(manager, store)
    manager.connect()
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1))
    const first = FakeWebSocket.instances[0]
    first.open()
    expect(store.phase).toBe('syncing')
    expect(store.getLabel('1')).toBe('状态同步中')
    first.receive({ cmd: 'PRESENCE_SNAPSHOT', data: { users: { '1': 'ONLINE' }, timestamp: 1, version: 1 } })
    expect(store.isOnline('1')).toBe(true)
    expect(store.phase).toBe('ready')
    expect(store.getLabel('1')).toBe('在线')
    expect(console.info).toHaveBeenCalledWith('presence snapshot received', { valid: true, version: 1, userCount: 1 })
    first.receive({ cmd: 'typing.start', data: { senderId: '2' } })
    first.receive({ cmd: 'MESSAGE_RECEIVE', data: { senderId: '2' } })
    expect(store.getStatus('2')).toBe('unknown')
    vi.useFakeTimers()
    first.close()
    expect(store.phase).toBe('stale')
    expect(store.isOnline('1')).toBe(true)
    await vi.advanceTimersByTimeAsync(2000)
    expect(FakeWebSocket.instances).toHaveLength(2)
    const second = FakeWebSocket.instances[1]
    second.open()
    expect(store.phase).toBe('syncing')
    expect(store.getLabel('1')).toBe('状态同步中')
    second.receive({ cmd: 'PRESENCE_SNAPSHOT', data: { users: { '1': 'OFFLINE' }, timestamp: 2, version: 2 } })
    expect(store.getStatus('1')).toBe('offline')
    expect(store.phase).toBe('ready')
    expect(store.getLabel('1')).toBe('离线')
    expect(second.url).toContain('presenceProtocol=2')
    expect(new URL(first.url).searchParams.get('deviceType')).toBe('desktop')
    expect(new URL(second.url).searchParams.get('deviceType')).toBe('desktop')
    expect(first.sent.concat(second.sent).some(payload => payload.includes('ONLINE_STATUS'))).toBe(false)
    manager.disconnect(); unbind()
  })

  it.each(['missing', 'invalid', 'apply-failed'] as const)('exits syncing when the snapshot is %s and accepts recovery', async failure => {
    const store = usePresenceStore()
    const manager = new WebSocketManager(async () => 'ticket', vi.fn())
    const unbind = bindPresenceSocket(manager, store)
    manager.connect()
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1))
    vi.useFakeTimers()
    const socket = FakeWebSocket.instances[0]
    socket.open()
    const snapshot = { cmd: 'PRESENCE_SNAPSHOT', data: { users: { '2': 'ONLINE' }, timestamp: 1, version: 1 } }
    if (failure === 'missing') vi.advanceTimersByTime(PRESENCE_SYNC_TIMEOUT_MS)
    if (failure === 'invalid') socket.receive({ cmd: 'PRESENCE_SNAPSHOT', data: { users: { '2': true } } })
    if (failure === 'apply-failed') {
      vi.spyOn(store, 'applySnapshot').mockImplementationOnce(() => { throw new Error('test apply failure') })
      socket.receive(snapshot)
    }
    expect(store.phase).toBe('error')
    expect(store.getLabel('2')).toBe('状态暂不可用')
    expect(console.warn).toHaveBeenCalledWith('presence sync failed', {
      reason: failure === 'missing' ? 'snapshot_timeout' : failure === 'invalid' ? 'invalid_snapshot' : 'snapshot_apply_failed',
    })
    socket.receive(snapshot)
    expect(store.phase).toBe('ready')
    expect(store.getLabel('2')).toBe('在线')
    vi.advanceTimersByTime(PRESENCE_SYNC_TIMEOUT_MS)
    expect(store.phase).toBe('ready')
    manager.disconnect(); unbind()
  })

  it('cancels an outstanding sync when its socket binding is disposed', async () => {
    const store = usePresenceStore()
    const manager = new WebSocketManager(async () => 'ticket', vi.fn())
    manager.connect()
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1))
    vi.useFakeTimers()
    const socket = FakeWebSocket.instances[0]
    socket.open()
    const unbind = bindPresenceSocket(manager, store)
    expect(store.phase).toBe('syncing')
    unbind()
    vi.advanceTimersByTime(PRESENCE_SYNC_TIMEOUT_MS)
    expect(store.phase).toBe('stale')
    expect(store.getLabel('2')).toBe('状态暂不可用')
    manager.disconnect()
  })

  it('ignores an old socket callback after credentials change', async () => {
    const store = usePresenceStore()
    const manager = new WebSocketManager(async () => 'ticket', vi.fn())
    const unbind = bindPresenceSocket(manager, store)
    manager.connect()
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1))
    const socket = FakeWebSocket.instances[0]
    socket.open()
    const staleMessage = socket.onmessage!
    manager.disconnect(); unbind(); store.reset()
    staleMessage({ data: JSON.stringify({ cmd: 'PRESENCE_SNAPSHOT', data: { users: { '1': 'ONLINE' }, timestamp: 1, version: 1 } }) })
    expect(store.presenceMap).toEqual({})
    expect(store.phase).toBe('unknown')
  })

  it('discards an older ticket request when network recovery starts another attempt', async () => {
    let firstTicket!: (ticket: string) => void
    const provider = vi.fn().mockImplementationOnce(() => new Promise<string>(resolve => { firstTicket = resolve }))
      .mockResolvedValue('new-ticket')
    const manager = new WebSocketManager(provider, vi.fn())
    manager.connect()
    const networkOnline = vi.mocked(window.addEventListener).mock.calls.find(([event]) => event === 'online')?.[1]
    expect(typeof networkOnline).toBe('function')
    ;(networkOnline as EventListener)(new Event('online'))
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1))
    firstTicket('old-ticket')
    await Promise.resolve()
    expect(FakeWebSocket.instances).toHaveLength(1)
    expect(FakeWebSocket.instances[0].url).toContain('ticket=new-ticket')
    manager.disconnect()
  })

  it('matches a response by seq while still publishing command subscriptions', async () => {
    const fallbackHandler = vi.fn()
    const subscriber = vi.fn()
    const manager = new WebSocketManager(async () => 'ticket', fallbackHandler)
    manager.subscribe('P2P_PEER_STATUS', subscriber)
    manager.connect()
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1))
    const socket = FakeWebSocket.instances[0]
    socket.open()

    const pending = manager.request<{ available: boolean }>('P2P_PEER_STATUS', { conversationId: '7' })
    const request = JSON.parse(socket.sent.at(-1)!)
    socket.receive({ cmd: 'P2P_PEER_STATUS', seq: String(request.seq), data: { ok: true, available: true } })

    await expect(pending).resolves.toEqual({ ok: true, available: true })
    expect(subscriber).toHaveBeenCalledOnce()
    expect(fallbackHandler).toHaveBeenCalledOnce()
    manager.disconnect()
  })

  it('rejects a failed server response with its result code', async () => {
    const manager = new WebSocketManager(async () => 'ticket', vi.fn())
    manager.connect()
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1))
    const socket = FakeWebSocket.instances[0]
    socket.open()

    const pending = manager.request('P2P_TRANSFER_REQUEST', { transferId: 'p2p_missing' })
    const request = JSON.parse(socket.sent.at(-1)!)
    socket.receive({
      cmd: 'P2P_TRANSFER_REQUEST',
      seq: request.seq,
      data: { ok: false, code: 410, message: 'source unavailable' },
    })

    await expect(pending).rejects.toMatchObject({ message: 'source unavailable', code: 410 })
    manager.disconnect()
  })
})
