import { beforeEach, expect, it, vi } from 'vitest'
import { archiveAvatars, avatarScope, clearAvatarUrls, localAvatarUrl, saveUploadedAvatar } from './localAvatars'
import { downloadFileBlob } from '../api/file'

vi.mock('../api/file', () => ({ downloadFileBlob: vi.fn() }))
vi.mock('../config/runtime', () => ({ getServerOrigin: () => 'https://im.test' }))

const disk = new Map<string, { bytes: Uint8Array; type: string }>()
const source = '/api/files/download/840'
let account = ''
function image() { return new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }) }

beforeEach(() => {
  clearAvatarUrls()
  disk.clear()
  vi.mocked(downloadFileBlob).mockReset()
  account = '1'
  vi.stubGlobal('localStorage', { getItem: () => account })
  vi.stubGlobal('window', { imDesktop: {
    readAvatar: async (key: string) => disk.get(key) || null,
    writeAvatar: async (key: string, bytes: Uint8Array) => { disk.set(key, { bytes, type: 'image/png' }) },
  } })
})

it('keeps an uploaded avatar after a renderer restart without another server request', async () => {
  await saveUploadedAvatar(source, image(), avatarScope())
  expect(localAvatarUrl(source)).toMatch(/^blob:/)
  clearAvatarUrls()
  expect(localAvatarUrl(source)).toBe('')
  await vi.waitFor(() => expect(localAvatarUrl(source)).toMatch(/^blob:/))
  expect(downloadFileBlob).not.toHaveBeenCalled()
})

it('archives an observed remote avatar once and keeps accounts isolated after expiry', async () => {
  vi.mocked(downloadFileBlob).mockResolvedValueOnce({ data: image() } as Awaited<ReturnType<typeof downloadFileBlob>>)
    .mockRejectedValue(new Error('410'))
  await archiveAvatars([source, source])
  expect(downloadFileBlob).toHaveBeenCalledTimes(1)
  expect(disk.size).toBe(1)
  clearAvatarUrls()
  account = '2'
  await archiveAvatars([source])
  expect(localAvatarUrl(source)).toBe('')
  expect(downloadFileBlob).toHaveBeenCalledTimes(2)
  account = '1'
  await vi.waitFor(() => expect(localAvatarUrl(source)).toMatch(/^blob:/))
  expect(downloadFileBlob).toHaveBeenCalledTimes(2)
})

it('does not archive a response delivered after an account switch', async () => {
  let finish!: (response: Awaited<ReturnType<typeof downloadFileBlob>>) => void
  vi.mocked(downloadFileBlob).mockImplementation(() => new Promise(resolve => { finish = resolve }))
  const pending = archiveAvatars([source])
  await vi.waitFor(() => expect(downloadFileBlob).toHaveBeenCalledOnce())
  account = '2'
  finish({ data: image() } as Awaited<ReturnType<typeof downloadFileBlob>>)
  await pending
  expect(disk.size).toBe(0)
})

it('rejects untrusted external or file:// avatar URLs while preserving safe local static assets', () => {
  expect(localAvatarUrl('file://attacker/share/avatar.png')).toBe('')
  expect(localAvatarUrl('https://evil.example/avatar.png')).toBe('')
  expect(localAvatarUrl('http://127.0.0.1:8080/secret')).toBe('')
  expect(localAvatarUrl('javascript:alert(1)')).toBe('')
  expect(localAvatarUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')).toBe('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')
  expect(localAvatarUrl('./assets/default.svg')).toBe('./assets/default.svg')
})
