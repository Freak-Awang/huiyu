import { afterEach, expect, it, vi } from 'vitest'
import { upsertLocalMessage } from './localMessageStore'
import type { Message } from '../api/message'

const message = { conversationId: 'conversation', messageId: 'message' } as Message
afterEach(() => vi.unstubAllGlobals())

it('requires a desktop bridge and an account before confirming durable receipt', async () => {
  vi.stubGlobal('window', {})
  await expect(upsertLocalMessage(message, 'user', true)).rejects.toThrow('桌面客户端')
  await expect(upsertLocalMessage(message, '', true)).rejects.toThrow('账号')
})

it('propagates rejected or unsuccessful disk writes to prevent ACK', async () => {
  const upsertMessage = vi.fn().mockRejectedValueOnce(new Error('disk full')).mockResolvedValueOnce(false)
  vi.stubGlobal('window', { imDesktop: { upsertMessage } })
  await expect(upsertLocalMessage(message, 'user', true)).rejects.toThrow('disk full')
  await expect(upsertLocalMessage(message, 'user', true)).rejects.toThrow('保存失败')
})

it('waits for the native write to finish before reporting success', async () => {
  let finish!: (value: boolean) => void
  const upsertMessage = vi.fn(() => new Promise<boolean>(resolve => { finish = resolve }))
  vi.stubGlobal('window', { imDesktop: { upsertMessage } })
  let saved = false
  const saving = upsertLocalMessage(message, 'user', true).then(() => { saved = true })
  await Promise.resolve()
  expect(saved).toBe(false)
  finish(true)
  await saving
  expect(saved).toBe(true)
  expect(upsertMessage).toHaveBeenCalledWith('user', message)
})
