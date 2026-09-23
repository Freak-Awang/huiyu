import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { computed, createSSRApp, defineComponent, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { isPresenceChanged, isPresenceSnapshot, usePresenceStore } from './presence'

beforeEach(() => setActivePinia(createPinia()))

describe('authoritative presence', () => {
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
