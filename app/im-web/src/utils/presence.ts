/** UI labels for authoritative server observations. */
export type PresenceStatus = 'unknown' | 'online' | 'offline'

export function getPresenceLabel(status: PresenceStatus): string {
  return { unknown: '状态同步中', online: '在线', offline: '离线' }[status]
}

export function isPresenceOnline(status: PresenceStatus): boolean {
  return status === 'online'
}
