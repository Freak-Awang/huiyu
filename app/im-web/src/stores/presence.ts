import { defineStore } from 'pinia'
import { onScopeDispose, ref, shallowRef } from 'vue'
import { getPresenceLabel, type PresenceStatus, type PresenceSyncState } from '../utils/presence'

export const PRESENCE_SYNC_TIMEOUT_MS = 8000
export type PresenceSyncError = 'snapshot_timeout' | 'invalid_snapshot' | 'snapshot_apply_failed'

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
  // `phase` is the single syncState for all presence UI.
  const phase = ref<PresenceSyncState>('unknown')
  const syncError = ref<PresenceSyncError | null>(null)
  const snapshotVersion = ref(-1)
  // Membership diagnostics only; online/offline remains exclusively in presenceMap.
  const snapshotUserIds = shallowRef<ReadonlySet<string>>(new Set())
  let waitingForSnapshot = true
  const pending = new Map<string, PresenceChanged>()
  let syncTimer: ReturnType<typeof setTimeout> | undefined

  function clearSyncTimer() {
    if (syncTimer !== undefined) clearTimeout(syncTimer)
    syncTimer = undefined
  }
  onScopeDispose(clearSyncTimer)

  function beginSync() {
    clearSyncTimer()
    waitingForSnapshot = true
    pending.clear()
    syncError.value = null
    phase.value = 'syncing'
    console.info('presence sync started', { timeoutMs: PRESENCE_SYNC_TIMEOUT_MS })
    syncTimer = setTimeout(() => failSync('snapshot_timeout'), PRESENCE_SYNC_TIMEOUT_MS)
  }

  function failSync(reason: PresenceSyncError) {
    clearSyncTimer()
    syncError.value = reason
    phase.value = 'error'
    // Keep authoritative observations and buffered deltas: a late valid snapshot can recover.
    console.warn('presence sync failed', { reason })
  }

  function applyPresenceChanged(event: PresenceChanged) {
    if (waitingForSnapshot) {
      if (event.version > (pending.get(event.userId)?.version ?? -1)) pending.set(event.userId, event)
      return
    }
    if (event.version <= snapshotVersion.value || event.version <= (presenceMap.value[event.userId]?.version ?? -1)) return
    presenceMap.value[event.userId] = {
      status: event.status === 'ONLINE' ? 'online' : 'offline', updatedAt: event.updatedAt, version: event.version,
    }
  }

  function applySnapshot(snapshot: PresenceSnapshot) {
    // A new connection may follow a Redis restore/reset, so its full snapshot starts a new baseline.
    if (!waitingForSnapshot && snapshot.version < snapshotVersion.value) return false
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
    snapshotVersion.value = snapshot.version
    snapshotUserIds.value = new Set(Object.keys(snapshot.users))
    waitingForSnapshot = false
    for (const event of pending.values()) applyPresenceChanged(event)
    pending.clear()
    clearSyncTimer()
    syncError.value = null
    console.info('presence snapshot applied', { version: snapshot.version, userCount: snapshotUserIds.value.size })
    phase.value = 'ready'
    console.info('presence sync ready', { version: snapshot.version })
    return true
  }

  function markStale() {
    clearSyncTimer()
    phase.value = 'stale'
  }
  function getStatus(userId: string | number | null | undefined): PresenceStatus {
    return userId == null ? 'unknown' : presenceMap.value[String(userId)]?.status ?? 'unknown'
  }
  function isOnline(userId: string | number | null | undefined) { return getStatus(userId) === 'online' }
  function getLabel(userId: string | number | null | undefined) { return getPresenceLabel(getStatus(userId), phase.value) }
  function hasSnapshotUser(userId: string | number | null | undefined) {
    return userId != null && snapshotUserIds.value.has(String(userId))
  }
  function reset() {
    clearSyncTimer()
    presenceMap.value = {}
    pending.clear()
    snapshotVersion.value = -1
    snapshotUserIds.value = new Set()
    syncError.value = null
    waitingForSnapshot = true
    phase.value = 'unknown'
  }
  return { presenceMap, phase, syncError, snapshotVersion, beginSync, failSync, applySnapshot,
    applyPresenceChanged, markStale, isOnline, getStatus, getLabel, hasSnapshotUser, reset }
})
