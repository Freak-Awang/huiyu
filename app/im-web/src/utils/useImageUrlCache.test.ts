import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useImageUrlCache } from './useImageUrlCache'

describe('conversation image cache', () => {
  beforeEach(() => {
    let id = 0
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:fixture-${++id}`)
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
  })
  afterEach(() => vi.restoreAllMocks())

  it('reuses a loaded image after switching away and back without refetching or revoking', async () => {
    const download = vi.fn(async () => new Blob(['image']))
    const cache = useImageUrlCache(download)
    cache.retain(['photo'])
    expect(cache.get('photo')).toBe('')
    await vi.waitFor(() => expect(cache.get('photo')).toBe('blob:fixture-1'))
    cache.retain([])
    cache.retain(['photo'])
    expect(cache.get('photo')).toBe('blob:fixture-1')
    expect(download).toHaveBeenCalledTimes(1)
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
    cache.clear()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:fixture-1')
  })

  it('evicts idle images by count/bytes while keeping visible messages intact', async () => {
    const cache = useImageUrlCache(async () => new Blob(['12345']), 2, 10)
    cache.retain(['visible'])
    for (const id of ['visible', 'old', 'new']) {
      cache.get(id)
      await vi.waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledTimes(['visible', 'old', 'new'].indexOf(id) + 1))
    }
    expect(cache.get('visible')).toBe('blob:fixture-1')
    expect(cache.get('new')).toBe('blob:fixture-3')
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:fixture-2')
    cache.clear()
  })

  it('discards a previous account response without removing the new account request', async () => {
    const resolvers: Array<(blob: Blob) => void> = []
    const download = vi.fn(() => new Promise<Blob>(resolve => resolvers.push(resolve)))
    const cache = useImageUrlCache(download)
    cache.get('photo')
    cache.clear()
    cache.get('photo')
    resolvers[0]!(new Blob(['old account']))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(cache.get('photo')).toBe('')
    expect(download).toHaveBeenCalledTimes(2)
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    resolvers[1]!(new Blob(['new account']))
    await vi.waitFor(() => expect(cache.get('photo')).toBe('blob:fixture-1'))
    cache.clear()
  })
})
