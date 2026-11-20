import { afterEach, expect, it, vi } from 'vitest'
import { assertDesktopReady } from './desktop'

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('rejects standalone pages without the Electron preload', () => {
  vi.stubGlobal('window', {})
  expect(assertDesktopReady).toThrow('请使用 ArtTalk 桌面客户端打开')
})

it('rejects a partial or broken preload instead of allowing incomplete chat', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('window', { imDesktop: { getVersion: vi.fn(), window: { close: vi.fn() } } })
  expect(assertDesktopReady).toThrow('桌面客户端未能启动')
})
