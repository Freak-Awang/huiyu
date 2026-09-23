import { isPresenceChanged, isPresenceSnapshot, type usePresenceStore } from '../stores/presence'
import type { WebSocketManager } from './websocket'

/** One binding per existing IM socket. Reconnect always waits for a fresh server snapshot. */
export function bindPresenceSocket(socket: WebSocketManager, store: ReturnType<typeof usePresenceStore>) {
  const unsubscribe = [
    socket.subscribe('PRESENCE_SNAPSHOT', ({ data }) => {
      if (isPresenceSnapshot(data)) store.applySnapshot(data)
      else console.warn('Invalid presence snapshot')
    }),
    socket.subscribe('PRESENCE_CHANGED', ({ data }) => {
      if (isPresenceChanged(data)) store.applyPresenceChanged(data)
      else console.warn('Invalid presence change')
    }),
    socket.onConnectionChange(connected => connected ? store.beginSync() : store.markStale()),
  ]
  return () => unsubscribe.forEach(remove => remove())
}
