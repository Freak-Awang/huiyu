import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { imageSource, readChatImage } from './chatImages'
import { downloadFileBlob } from '../api/file'
import { readLocalAttachment, writeLocalAttachment } from './localAttachments'

vi.mock('../api/file', () => ({ downloadFileBlob: vi.fn() }))
vi.mock('./localAttachments', async importOriginal => ({
  ...await importOriginal<typeof import('./localAttachments')>(),
  readLocalAttachment: vi.fn(), writeLocalAttachment: vi.fn(),
}))

let account = '11'
const saved = new Map<string, Blob>()
beforeEach(() => {
  account = '11'
  saved.clear()
  vi.clearAllMocks()
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'imCurrentUserId' ? account : '' })
  vi.mocked(readLocalAttachment).mockImplementation(async key => saved.get(JSON.stringify(key)))
  vi.mocked(writeLocalAttachment).mockImplementation(async (key, blob) => { saved.set(JSON.stringify(key), blob) })
})
afterEach(() => vi.unstubAllGlobals())

it('opens an image locally after expiry and isolates another account with the same message', async () => {
  const image = new Blob(['pixels'], { type: 'image/png' })
  vi.mocked(downloadFileBlob).mockResolvedValueOnce({ data: image } as never)
  await Promise.all([readChatImage('7'), readChatImage('7')])
  vi.mocked(downloadFileBlob).mockRejectedValue({ response: { status: 410 } })
  expect(await readChatImage('7')).toBe(image)
  expect(downloadFileBlob).toHaveBeenCalledTimes(1)
  account = '12'
  await expect(readChatImage('7')).rejects.toMatchObject({ response: { status: 410 } })
})

it('never passes untrusted file:// or external http(s):// image URLs through as fallback', () => {
  expect(imageSource(JSON.stringify({ url: 'file://attacker/share/x.png' }))).toEqual({
    fileId: '',
    fallback: '',
    expiresAt: undefined,
  })
  expect(imageSource(JSON.stringify({ url: 'https://evil.example/track.png' }))).toEqual({
    fileId: '',
    fallback: '',
    expiresAt: undefined,
  })
  expect(imageSource(JSON.stringify({ fileId: '42', url: 'https://evil.example/track.png' }))).toEqual({
    fileId: '42',
    fallback: '',
    expiresAt: undefined,
  })
})
