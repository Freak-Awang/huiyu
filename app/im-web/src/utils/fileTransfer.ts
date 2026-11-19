/** Chat lifecycle projected from the existing transport phases, never from share availability. */
export type FileTransferStatus = 'pending' | 'transferring' | 'paused' | 'completed' | 'failed' | 'cancelled'

/** FILE 的服务端存储策略。空 fileId 仅用于本机上传前的乐观消息。 */
export interface ServerFileContent {
  transferMode: 'server'
  fileId: string
  name: string
  fileName: string
  fileSize: number
  contentType: string
  sha256?: string
  url?: string
  expiresAt?: string
}

const deadlineFormat = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'numeric',
  day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })

export function downloadDeadline(expiresAt?: string) {
  const date = expiresAt && new Date(expiresAt)
  return date && Number.isFinite(date.getTime()) ? deadlineFormat.format(date) : ''
}

export function isExpiredDownload(error: unknown) {
  return (error as { response?: { status?: number } } | null)?.response?.status === 410
}

export function parseServerFileContent(content: string): ServerFileContent | null {
  try {
    const value = JSON.parse(content)
    if (value?.transferMode !== 'server' || typeof value.fileId !== 'string'
      || (value.fileId && !/^\d+$/.test(value.fileId)) || typeof value.fileName !== 'string'
      || !value.fileName || !Number.isSafeInteger(value.fileSize) || value.fileSize < 0) return null
    return { ...value, name: value.fileName }
  } catch { return null }
}

export function isCompletedTransferStatus(status?: string): boolean {
  return ['completed', 'success', 'finished'].includes((status || '').toLowerCase())
}

export function fileTransferStatus(status?: string): FileTransferStatus {
  status = status?.toLowerCase()
  if (isCompletedTransferStatus(status)) return 'completed'
  if (['cancelled', 'stopped', 'recalled'].includes(status || '')) return 'cancelled'
  if (['failed', 'unavailable'].includes(status || '')) return 'failed'
  if (status === 'paused') return 'paused'
  if (['transferring', 'sending', 'receiving', 'verifying', 'committing'].includes(status || '')) return 'transferring'
  return 'pending'
}

export function isTerminalTransferStatus(status?: string): boolean {
  return ['completed', 'cancelled'].includes(fileTransferStatus(status))
}

export function transferPercent(transferredBytes = 0, totalBytes = 0): number {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0 || !Number.isFinite(transferredBytes)) return 0
  return Math.max(0, Math.min(100, transferredBytes / totalBytes * 100))
}

export function formatTransferBytes(bytes = 0): string {
  const size = Number.isFinite(bytes) ? Math.max(0, bytes) : 0
  if (size < 1024) return `${size} B`
  if (size < 1024 ** 2) return `${(size / 1024).toFixed(1)} KB`
  if (size < 1024 ** 3) return `${(size / 1024 ** 2).toFixed(1)} MB`
  return `${(size / 1024 ** 3).toFixed(1)} GB`
}

export function fileTypeLabel(name = '', kind?: string): string {
  if (kind === 'folder') return 'FOLDER'
  const extension = name.split('.').length > 1 ? name.split('.').pop()!.toUpperCase() : ''
  if (['ZIP', 'PDF', 'DOC', 'DOCX', 'XLS', 'XLSX', 'PPT', 'PPTX', 'TXT', 'EXE'].includes(extension)) return extension
  if (['RAR', '7Z', 'GZ', 'TAR'].includes(extension)) return 'ZIP'
  if (['PNG', 'JPG', 'JPEG', 'GIF', 'WEBP', 'SVG', 'BMP', 'HEIC'].includes(extension)) return 'IMAGE'
  if (['MP4', 'MOV', 'AVI', 'MKV', 'WEBM'].includes(extension)) return 'VIDEO'
  if (['MP3', 'WAV', 'FLAC', 'AAC', 'OGG', 'M4A'].includes(extension)) return 'AUDIO'
  return 'OTHER'
}
