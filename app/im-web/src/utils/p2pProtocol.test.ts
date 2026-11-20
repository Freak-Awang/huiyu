import { describe, expect, it } from 'vitest'
import { fileSource, manifestSource } from '../test-fixtures/p2pSource'
import { P2P_CHUNK_SIZE, P2P_MANIFEST_TEXT_CHUNK, decodeP2pDataFrame, encodeP2pDataFrame,
  normalizeP2pRelativePath, parseP2pAttachmentContent, validateP2pManifestStructure, p2pOfferSummary,
  splitP2pManifest, verifyP2pManifest } from './p2pProtocol'

const source = (name = 'file.bin', size = 1) => fileSource({ name, size, type: 'application/octet-stream' })

describe('P2P attachment protocol', () => {
  it('normalizes safe relative paths and rejects traversal and Windows device names', () => {
    expect(normalizeP2pRelativePath('docs/nested/a.txt', 'docs')).toBe('nested/a.txt')
    for (const path of ['../secret.txt', 'C:/secret.txt', 'inner/CON.txt', 'inner/name.']) {
      expect(() => normalizeP2pRelativePath(path)).toThrow()
    }
  })

  it('validates native manifests including empty files, empty directories and large sizes', async () => {
    const folder = manifestSource('folder', 'docs', source('empty.txt', 0).manifest.files, ['nested', 'nested/empty'])
    for (const item of [folder, manifestSource('folder', 'empty', []), source('empty.txt', 0),
      source('large.bin', 24 * 1024 ** 3), source('safe.bin', Number.MAX_SAFE_INTEGER)]) {
      expect(() => validateP2pManifestStructure(item.manifest)).not.toThrow()
      expect(await verifyP2pManifest(item.manifest)).toBe(true)
      for (const version of item.manifest.totalSize > 0 ? [1, 2] : [2]) expect(parseP2pAttachmentContent(JSON.stringify({ ...p2pOfferSummary(item),
        version, transferMode: 'p2p_lan', transferId: 'p2p_valid' }))?.totalSize).toBe(item.manifest.totalSize)
    }
    folder.manifest.directories!.pop()
    expect(await verifyP2pManifest(folder.manifest)).toBe(false)
  })

  it('rejects conflicting entries and oversized folder manifests from a native source', () => {
    const entry = source('same').manifest.files[0]
    for (const manifest of [
      manifestSource('folder', 'docs', [entry], ['same']).manifest,
      manifestSource('folder', 'docs', [entry, { ...entry, index: 1 }]).manifest,
      manifestSource('folder', 'docs', Array.from({ length: 10001 }, (_, index) => ({ ...entry, index, path: index + '.bin' }))).manifest,
      manifestSource('folder', 'docs', [], Array.from({ length: 10001 }, (_, index) => String(index))).manifest,
    ]) expect(() => validateP2pManifestStructure(manifest)).toThrow()
  })

  it.each([-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('rejects invalid received sizes (%s)', size => {
    const valid = source()
    expect(() => validateP2pManifestStructure({ ...valid.manifest, totalSize: size })).toThrow()
    expect(() => validateP2pManifestStructure({ ...valid.manifest, files: [{ ...valid.manifest.files[0], size }] })).toThrow()
    expect(parseP2pAttachmentContent(JSON.stringify({ ...p2pOfferSummary(valid), transferMode: 'p2p_lan',
      transferId: 'p2p_bad', totalSize: size }))).toBeNull()
  })

  it('rejects overflowing aggregate sizes', () => {
    const files = [source('a', Number.MAX_SAFE_INTEGER).manifest.files[0], { ...source('b').manifest.files[0], index: 1 }]
    expect(() => validateP2pManifestStructure(manifestSource('folder', 'overflow', files).manifest)).toThrow()
  })

  it('splits a large native manifest into bounded ordered control payloads', () => {
    const entry = source().manifest.files[0]
    const item = manifestSource('folder', 'docs', Array.from({ length: 300 }, (_, index) => ({ ...entry,
      index, path: 'nested/' + String(index).padStart(4, '0') + '-'.repeat(80) + '.txt' })))
    const parts = splitP2pManifest(item.manifest)
    expect(parts.length).toBeGreaterThan(1)
    expect(parts.every(part => part.length <= P2P_MANIFEST_TEXT_CHUNK)).toBe(true)
    expect(JSON.parse(parts.join(''))).toEqual(item.manifest)
  })

  it('rejects invalid attachment summaries', () => {
    expect(parseP2pAttachmentContent('{bad json')).toBeNull()
    expect(parseP2pAttachmentContent(JSON.stringify({ ...p2pOfferSummary(source()),
      transferMode: 'object_storage', transferId: 'p2p_bad' }))).toBeNull()
  })

  it('round-trips fixed-header binary frames and rejects a forged length', () => {
    const payload = new Uint8Array(P2P_CHUNK_SIZE).map((_, index) => index % 251).buffer
    const frame = encodeP2pDataFrame(7, 4_294_967_300, payload)
    const decoded = decodeP2pDataFrame(frame)
    expect(decoded.fileIndex).toBe(7)
    expect(decoded.offset).toBe(4_294_967_300)
    expect(new Uint8Array(decoded.payload)).toEqual(new Uint8Array(payload))
    new DataView(frame).setUint32(12, payload.byteLength - 1, true)
    expect(() => decodeP2pDataFrame(frame)).toThrow(/长度不匹配/)
  })

  it('rejects unsafe and overflowing binary offsets without rounding them', () => {
    const payload = new Uint8Array([1]).buffer
    for (const offset of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => encodeP2pDataFrame(0, offset, payload)).toThrow()
    }
    const frame = encodeP2pDataFrame(0, Number.MAX_SAFE_INTEGER - 1, payload)
    expect(decodeP2pDataFrame(frame).offset).toBe(Number.MAX_SAFE_INTEGER - 1)
    for (const offset of [BigInt(Number.MAX_SAFE_INTEGER), 2n ** 64n - 1n]) {
      new DataView(frame).setBigUint64(4, offset, true)
      expect(() => decodeP2pDataFrame(frame)).toThrow()
    }
    expect(() => encodeP2pDataFrame(0, 0, new ArrayBuffer(P2P_CHUNK_SIZE + 1))).toThrow()
    expect(() => encodeP2pDataFrame(0, 0, new ArrayBuffer(0))).toThrow()
  })
})
