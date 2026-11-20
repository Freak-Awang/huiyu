import { createHash } from 'node:crypto'
import type { P2pManifest, PreparedP2pSource } from '../utils/p2pProtocol'

/** Simulates the native manifest response without a renderer-side file preparation path. */
export function fileSource(file: Pick<File, 'name' | 'size' | 'type'>): PreparedP2pSource {
  return manifestSource('file', file.name, [{ index: 0, path: file.name, name: file.name,
    size: file.size, contentType: file.type || 'application/octet-stream', sha256: 'a'.repeat(64) }])
}

export function manifestSource(kind: 'file' | 'folder', name: string, files: P2pManifest['files'], directories: string[] = []): PreparedP2pSource {
  const payload = { version: 2 as const, kind, name, totalSize: files.reduce((sum, file) => sum + file.size, 0),
    fileCount: files.length, directories, files }
  return { sourceId: name, manifest: { ...payload, manifestSha256: createHash('sha256').update(JSON.stringify(payload)).digest('hex') },
    files: files.map(entry => ({ entry })) }
}
