import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { PresenceStatus } from '../utils/presence'

export interface PresenceState {
  status: Exclude<PresenceStatus, 'unknown'>
  updatedAt: number
  version: number
}
export interface PresenceChanged {
  userId: string
  status: 'ONLINE' | 'OFFLINE'
  updatedAt: number
  version: number
}
export interface PresenceSnapshot {
  users: Record<string, 'ONLINE' | 'OFFLINE'>
  timestamp: number
  version: number
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function revision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}
function status(value: unknown): value is 'ONLINE' | 'OFFLINE' {
  return value === 'ONLINE' || value === 'OFFLINE'
}
export function isPresenceSnapshot(value: unknown): value is PresenceSnapshot {
  return record(value) && revision(value.version) && revision(value.timestamp)
    && record(value.users) && Object.values(value.users).every(status)
}
export function isPresenceChanged(value: unknown): value is PresenceChanged {
  return record(value) && typeof value.userId === 'string' && /^\d+$/.test(value.userId)
    && status(value.status) && revision(value.updatedAt) && revision(value.version)
}

/** Server observations only. Never persisted, inferred from messages, or changed by local activity. */
export const usePresenceStore = defineStore('presence', () => {
  const presenceMap = ref<Record<string, PresenceState>>({})
  const phase = ref<'unknown' | 'syncing' | 'ready' | 'stale'>('unknown')
  let snapshotVersion = -1
  let waitingForSnapshot = true
  const pending = new Map<string, PresenceChanged>()

  function beginSync() {
    waitingForSnapshot = true
    pending.clear()
    phase.value = 'syncing'
  }

  function applyPresenceChanged(event: PresenceChanged) {
    if (waitingForSnapshot) {
      if (event.version > (pending.get(event.userId)?.version ?? -1)) pending.set(event.userId, event)
      return
    }
    if (event.version <= snapshotVersion || event.version <= (presenceMap.value[event.userId]?.version ?? -1)) return
    presenceMap.value[event.userId] = {
      status: event.status === 'ONLINE' ? 'online' : 'offline', updatedAt: event.updatedAt, version: event.version,
    }
  }

  function applySnapshot(snapshot: PresenceSnapshot) {
    // A new connection may follow a Redis restore/reset, so its full snapshot starts a new baseline.
    if (!waitingForSnapshot && snapshot.version < snapshotVersion) return
    const next: Record<string, PresenceState> = {}
    for (const [userId, value] of Object.entries(snapshot.users)) {
      next[userId] = { status: value === 'ONLINE' ? 'online' : 'offline', updatedAt: snapshot.timestamp, version: snapshot.version }
    }
    if (!waitingForSnapshot) {
      // Redis events may race the snapshot's network delivery. Preserve only newer observations.
      for (const [id, current] of Object.entries(presenceMap.value)) {
        if (current.version > snapshot.version) next[id] = current
      }
    }
    presenceMap.value = next
    snapshotVersion = snapshot.version
    waitingForSnapshot = false
    phase.value = 'ready'
    for (const event of pending.values()) applyPresenceChanged(event)
    pending.clear()
  }

  function markStale() { phase.value = 'stale' }
  function getStatus(userId: string | number | null | undefined): PresenceStatus {
    return userId == null ? 'unknown' : presenceMap.value[String(userId)]?.status ?? 'unknown'
  }
  function isOnline(userId: string | number | null | undefined) { return getStatus(userId) === 'online' }
  function reset() {
    presenceMap.value = {}
    pending.clear()
    snapshotVersion = -1
    waitingForSnapshot = true
    phase.value = 'unknown'
  }
  return { presenceMap, phase, beginSync, applySnapshot, applyPresenceChanged, markStale, isOnline, getStatus, reset }
})
