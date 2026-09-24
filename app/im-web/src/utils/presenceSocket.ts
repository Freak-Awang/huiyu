import { isPresenceChanged, isPresenceSnapshot, type usePresenceStore } from '../stores/presence'
import type { WebSocketManager } from './websocket'

/** One binding per existing IM socket. Reconnect always waits for a fresh server snapshot. */
export function bindPresenceSocket(socket: WebSocketManager, store: ReturnType<typeof usePresenceStore>) {
  const unsubscribe = [
    socket.subscribe('PRESENCE_SNAPSHOT', ({ data }) => {
      const valid = isPresenceSnapshot(data)
      console.info('presence snapshot received', {
        valid,
        version: valid ? data.version : undefined,
        userCount: valid ? Object.keys(data.users).length : undefined,
      })
      if (!valid) {
        store.failSync('invalid_snapshot')
        return
      }
      try { store.applySnapshot(data) }
      catch {
        // Do not log the frame: it can contain private directory information.
        store.failSync('snapshot_apply_failed')
      }
    }),
    socket.subscribe('PRESENCE_CHANGED', ({ data }) => {
      if (isPresenceChanged(data)) store.applyPresenceChanged(data)
      else console.warn('Invalid presence change')
    }),
    socket.onConnectionChange(connected => connected ? store.beginSync() : store.markStale()),
  ]
  // Also covers binding after a socket is already open.
  if (socket.isConnected()) store.beginSync()
  return () => {
    unsubscribe.forEach(remove => remove())
    if (store.phase === 'syncing') store.markStale()
  }
}
