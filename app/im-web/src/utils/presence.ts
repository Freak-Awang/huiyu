/** UI labels for authoritative server observations. */
export type PresenceStatus = 'unknown' | 'online' | 'offline'
export type PresenceSyncState = 'unknown' | 'syncing' | 'ready' | 'stale' | 'error'

export function getPresenceLabel(status: PresenceStatus, syncState?: PresenceSyncState): string {
  if (syncState === 'syncing') return '状态同步中'
  if (syncState === 'error') return '状态暂不可用'
  return { unknown: '状态暂不可用', online: '在线', offline: '离线' }[status]
}

export function isPresenceOnline(status: PresenceStatus): boolean {
  return status === 'online'
}
