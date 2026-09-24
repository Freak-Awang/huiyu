import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { computed, createSSRApp, defineComponent, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { isPresenceChanged, isPresenceSnapshot, PRESENCE_SYNC_TIMEOUT_MS, usePresenceStore } from './presence'

beforeEach(() => {
  setActivePinia(createPinia())
  vi.useFakeTimers()
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { usePresenceStore().$dispose(); vi.useRealTimers(); vi.restoreAllMocks() })

describe('authoritative presence', () => {
  it('only labels an active sync as syncing and times out after eight seconds', () => {
    const store = usePresenceStore()
    expect(store.phase).toBe('unknown')
    expect(store.getLabel('1')).toBe('状态暂不可用')
    store.beginSync()
    expect(store.getLabel('1')).toBe('状态同步中')
    vi.advanceTimersByTime(PRESENCE_SYNC_TIMEOUT_MS - 1)
    expect(store.phase).toBe('syncing')
    vi.advanceTimersByTime(1)
    expect(store.phase).toBe('error')
    expect(store.syncError).toBe('snapshot_timeout')
    expect(store.getStatus('1')).toBe('unknown')
    expect(store.getLabel('1')).toBe('状态暂不可用')
    expect(console.info).toHaveBeenCalledWith('presence sync started', { timeoutMs: 8000 })
    expect(console.warn).toHaveBeenCalledWith('presence sync failed', { reason: 'snapshot_timeout' })
  })

  it('immediately exits syncing on snapshot, cancels its timeout, and checks peer membership', () => {
    const store = usePresenceStore()
    const header = computed(() => store.getLabel('2'))
    store.beginSync()
    expect(header.value).toBe('状态同步中')
    store.applySnapshot({ users: { '1': 'ONLINE', '2': 'OFFLINE' }, timestamp: 1, version: 1 })
    expect(store.phase).toBe('ready')
    expect(header.value).toBe('离线')
    expect(store.getLabel('1')).toBe('在线')
    expect(store.hasSnapshotUser('2')).toBe(true)
    expect(store.hasSnapshotUser(2)).toBe(true)
    expect(store.hasSnapshotUser('3')).toBe(false)
    expect(store.getLabel('3')).toBe('状态暂不可用')
    expect(store.getLabel('')).toBe('状态暂不可用')
    vi.advanceTimersByTime(PRESENCE_SYNC_TIMEOUT_MS)
    expect(store.phase).toBe('ready')
    expect(store.syncError).toBeNull()
    expect(console.info).toHaveBeenCalledWith('presence snapshot applied', { version: 1, userCount: 2 })
    expect(console.info).toHaveBeenCalledWith('presence sync ready', { version: 1 })
  })

  it('keeps authority data on failure and recovers on a late snapshot', () => {
    const store = usePresenceStore()
    store.applySnapshot({ users: { '1': 'ONLINE' }, timestamp: 1, version: 1 })
    store.beginSync()
    expect(store.getLabel('1')).toBe('状态同步中')
    vi.advanceTimersByTime(PRESENCE_SYNC_TIMEOUT_MS)
    expect(store.getLabel('1')).toBe('状态暂不可用')
    expect(store.isOnline('1')).toBe(true)
    store.applyPresenceChanged({ userId: '1', status: 'OFFLINE', updatedAt: 3, version: 3 })
    store.applySnapshot({ users: { '1': 'ONLINE' }, timestamp: 2, version: 2 })
    expect(store.phase).toBe('ready')
    expect(store.getLabel('1')).toBe('离线')
    expect(store.syncError).toBeNull()
  })

  it.each(['reset', 'markStale', '$dispose'] as const)('cancels timeout on %s', action => {
    const store = usePresenceStore()
    store.beginSync()
    store[action]()
    vi.advanceTimersByTime(PRESENCE_SYNC_TIMEOUT_MS)
    expect(store.phase).not.toBe('error')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('starts a fresh deadline on reconnect without the old deadline failing the new attempt', () => {
    const store = usePresenceStore()
    store.beginSync()
    vi.advanceTimersByTime(7000)
    store.markStale()
    expect(store.getLabel('1')).toBe('状态暂不可用')
    store.beginSync()
    vi.advanceTimersByTime(1000)
    expect(store.phase).toBe('syncing')
    store.applySnapshot({ users: { '1': 'ONLINE' }, timestamp: 1, version: 1 })
    vi.advanceTimersByTime(PRESENCE_SYNC_TIMEOUT_MS)
    expect(store.phase).toBe('ready')
    expect(store.getLabel('1')).toBe('在线')
  })

  it('starts unknown and ignores deltas until the initial snapshot', () => {
    const store = usePresenceStore()
    expect(store.getStatus('1')).toBe('unknown')
    expect(store.isOnline('1')).toBe(false)
    store.beginSync()
    store.applyPresenceChanged({ userId: '1', status: 'OFFLINE', updatedAt: 200, version: 2 })
    expect(store.getStatus('1')).toBe('unknown')
    store.applySnapshot({ users: { '1': 'ONLINE' }, timestamp: 100, version: 1 })
    expect(store.getStatus('1')).toBe('offline')
    expect(store.phase).toBe('ready')
  })

  it('replaces the complete directory on reconnect without stale online leftovers', () => {
    const store = usePresenceStore()
    store.applySnapshot({ users: { '1': 'ONLINE', '2': 'ONLINE', '3': 'ONLINE' }, timestamp: 100, version: 1 })
    store.markStale()
    expect(store.isOnline('1')).toBe(true)
    expect(store.phase).toBe('stale')
    store.beginSync()
    expect(store.isOnline('1')).toBe(true)
    store.applySnapshot({ users: { '1': 'OFFLINE', '2': 'ONLINE' }, timestamp: 200, version: 2 })
    expect(store.getStatus('1')).toBe('offline')
    expect(store.getStatus('3')).toBe('unknown')
    expect(Object.keys(store.presenceMap)).toEqual(['1', '2'])
  })

  it('discards out of order and duplicate events, including events older than the snapshot', () => {
    const store = usePresenceStore()
    store.applySnapshot({ users: { '1': 'OFFLINE' }, timestamp: 100, version: 5 })
    store.applyPresenceChanged({ userId: '1', status: 'ONLINE', updatedAt: 200, version: 7 })
    store.applyPresenceChanged({ userId: '1', status: 'OFFLINE', updatedAt: 300, version: 6 })
    store.applyPresenceChanged({ userId: '1', status: 'OFFLINE', updatedAt: 300, version: 7 })
    store.applyPresenceChanged({ userId: '2', status: 'ONLINE', updatedAt: 20, version: 4 })
    expect(store.isOnline('1')).toBe(true)
    expect(store.getStatus('2')).toBe('unknown')
  })

  it('preserves a delta newer than a snapshot delivered late on the same connection', () => {
    const store = usePresenceStore()
    store.applySnapshot({ users: { '1': 'ONLINE' }, timestamp: 100, version: 1 })
    store.applyPresenceChanged({ userId: '1', status: 'OFFLINE', updatedAt: 300, version: 3 })
    store.applySnapshot({ users: { '1': 'ONLINE' }, timestamp: 200, version: 2 })
    expect(store.getStatus('1')).toBe('offline')
    store.applySnapshot({ users: { '1': 'ONLINE' }, timestamp: 100, version: 1 })
    expect(store.getStatus('1')).toBe('offline')
  })

  it('allows a new connection to recover after Redis lost its revision counter', () => {
    const store = usePresenceStore()
    store.applySnapshot({ users: { '1': 'ONLINE' }, timestamp: 100, version: 100 })
    store.beginSync()
    store.applySnapshot({ users: { '1': 'OFFLINE' }, timestamp: 200, version: 1 })
    expect(store.getStatus('1')).toBe('offline')
  })

  it('reset removes both observations and queued events when switching accounts', () => {
    const store = usePresenceStore()
    store.applySnapshot({ users: { '1': 'ONLINE' }, timestamp: 100, version: 1 })
    store.beginSync()
    store.applyPresenceChanged({ userId: '1', status: 'ONLINE', updatedAt: 300, version: 3 })
    store.reset()
    expect(store.phase).toBe('unknown')
    expect(store.presenceMap).toEqual({})
    store.applySnapshot({ users: { '2': 'OFFLINE' }, timestamp: 400, version: 4 })
    expect(store.getStatus('1')).toBe('unknown')
  })

  it('all component consumers observe the same reactive server state', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const store = usePresenceStore()
    const consumers = ['directory', 'conversation', 'header', 'profile'].map(name => defineComponent({
      setup() {
        const state = usePresenceStore()
        const online = computed(() => state.isOnline('1'))
        return () => h('span', { 'data-surface': name }, online.value ? 'online' : 'offline')
      },
    }))
    const app = () => createSSRApp({ render: () => h('div', consumers.map(c => h(c))) }).use(pinia)
    store.applySnapshot({ users: { '1': 'ONLINE' }, timestamp: 1, version: 1 })
    expect((await renderToString(app())).match(/>online</g)).toHaveLength(4)
    store.applyPresenceChanged({ userId: '1', status: 'OFFLINE', updatedAt: 2, version: 2 })
    expect((await renderToString(app())).match(/>offline</g)).toHaveLength(4)
  })

  it('rejects malformed data rather than interpreting booleans or profile status as presence', () => {
    expect(isPresenceSnapshot({ users: { '1': true }, timestamp: 1, version: 1 })).toBe(false)
    expect(isPresenceChanged({ userId: '1', status: 1, updatedAt: 1, version: 1 })).toBe(false)
    expect(isPresenceChanged({ userId: '1', status: 'ONLINE', updatedAt: 1, version: -1 })).toBe(false)
  })
})
