import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const settings = vi.hoisted(() => ({ userData: '' }))
vi.mock('electron', () => ({ app: { getPath: () => settings.userData } }))
import { writeAvatar, readAvatar } from './avatarFiles'

beforeEach(async () => { settings.userData = await mkdtemp(join(tmpdir(), 'arttalk-avatar-')) })
afterEach(async () => { await rm(settings.userData, { recursive: true, force: true }) })

it('restores the same account’s avatar bytes after restart and keeps other accounts separate', async () => {
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1ioAAAAASUVORK5CYII=', 'base64')
  const key = '["https://im.example","12"]:5'
  await writeAvatar(key, image)
  vi.resetModules()
  const restarted = await import('./avatarFiles')
  expect(await restarted.readAvatar(key)).toEqual({ type: 'image/png', bytes: image })
  expect(await restarted.readAvatar('["https://im.example","13"]:5')).toBeNull()
  await expect(writeAvatar(key, Buffer.from('invalid'))).rejects.toThrow('头像图片格式无效')
  expect((await readAvatar(key))?.bytes).toEqual(image)
})
