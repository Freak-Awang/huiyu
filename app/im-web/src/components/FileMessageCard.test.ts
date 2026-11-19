import { describe, expect, it } from 'vitest'
import { createSSRApp } from 'vue'
import { renderToString } from '@vue/server-renderer'
import FileMessageCard from './FileMessageCard.vue'
import type { TransferCenterItem } from './TransferCenter.vue'
import { fileTransferStatus, fileTypeLabel, transferPercent } from '../utils/fileTransfer'

const task = (patch: Partial<TransferCenterItem> = {}): TransferCenterItem => ({
  transferId: 'p2p_one', name: 'Clash.for.Windows.zip', direction: 'send', status: 'sending',
  totalBytes: 108.8 * 1024 ** 2, transferredBytes: 78.3 * 1024 ** 2,
  speedBytesPerSecond: 3.2 * 1024 ** 2, etaSeconds: 9, shareState: 'ACTIVE', ...patch,
})
const render = (patch: Partial<TransferCenterItem>) => renderToString(createSSRApp(FileMessageCard, { item: task(patch) }))

describe('chat file card lifecycle', () => {
  it('offers local actions after expiry only for a saved copy', async () => {
    const item = { storageMode: 'server' as const, direction: 'receive' as const, expired: true }
    expect(await render({ ...item, status: 'waiting' })).toContain('请发送方重发')
    expect(await render({ ...item, status: 'waiting' })).not.toMatch(/>下载<|>打开</)
    expect(await render({ ...item, status: 'completed', localReady: true })).toContain('>打开<')
  })
  it('shows a sent group file without waiting for any recipient and offers download on a new device', async () => {
    const html = await render({ storageMode: 'server', messageStatus: 'SENT', status: 'completed', localReady: false })
    expect(html).toContain('已发送'); expect(html).toContain('下载')
    expect(html).not.toMatch(/等待对方|仍在分享|暂停|取消|>打开</)
  })
  it('keeps group upload at 100% sending until the message ACK', async () => {
    const html = await render({ storageMode: 'server', messageStatus: 'SENDING', transferredBytes: task().totalBytes })
    expect(html).toContain('正在发送'); expect(html).not.toMatch(/已发送|正在校验/)
  })
  it('uses member-local download labels, progress and retry in the same card', async () => {
    const base = { storageMode: 'server' as const, direction: 'receive' as const, messageStatus: 'SENT' }
    expect(await render({ ...base, status: 'waiting' })).toContain('未下载')
    const active = await render({ ...base, status: 'receiving', downloadStatus: 'receiving' })
    expect(active).toContain('下载中'); expect(active).toContain('<progress')
    expect(await render({ ...base, status: 'failed', downloadStatus: 'failed' })).toContain('重新下载')
    const completed = await render({ ...base, status: 'completed', localReady: true })
    expect(completed).toContain('已下载'); expect(completed).toContain('另存为')
  })
  it.each(['send', 'receive'] as const)('collapses completed %s, even with stale sharing/speed/progress metadata', async direction => {
    const html = await render({ direction, status: 'completed', transferredBytes: task().totalBytes, phase: 'sending' })
    expect(html).toContain(direction === 'send' ? '已发送' : '已接收')
    expect(html).toContain('打开')
    expect(html).toContain('定位')
    expect(html).not.toMatch(/仍在分享|正在发送|暂停|取消|<progress|MB\/s|剩余|108.8 MB \/ 108.8 MB/)
  })
  it.each(['send', 'receive'] as const)('shows live %s progress and compact controls', async direction => {
    const html = await render({ direction })
    expect(html).toContain(direction === 'send' ? '正在发送' : '正在接收')
    expect(html).toContain('max="100"')
    expect(html).toContain('3.2 MB/s')
    expect(html).toContain('9 秒')
    expect(html).toContain('暂停')
    expect(html).toContain('取消')
    expect(html).not.toContain('打开')
  })
  it('removes live speed when paused and exposes continue', async () => {
    const html = await render({ status: 'paused' })
    expect(html).toContain('已暂停')
    expect(html).toContain('继续')
    expect(html).not.toMatch(/MB\/s|剩余/)
  })
  it.each(['send', 'receive'] as const)('exposes %s failure and retry', async direction => {
    const html = await render({ status: 'failed', direction, error: '网络连接中断' })
    expect(html).toContain(direction === 'send' ? '发送失败' : '接收失败')
    expect(html).toContain('网络连接中断')
    expect(html).toContain('重试')
    expect(html).toContain('取消')
    expect(html).not.toMatch(/<progress|正在发送|正在接收|MB\/s|剩余/)
  })
  it('removes progress and live operations on cancellation', async () => {
    const html = await render({ status: 'cancelled' })
    expect(html).toContain('已取消')
    expect(html).not.toMatch(/<button[^>]*>取消|<progress|暂停|MB\/s|剩余/)
  })
  it('does not claim completion before verified disk commit, including zero-byte files', async () => {
    const html = await render({ transferredBytes: task().totalBytes, status: 'committing' })
    expect(html).toContain('正在保存')
    expect(html).not.toMatch(/已发送|正在发送|MB\/s|剩余|108.8 MB \/ 108.8 MB/)
    const empty = await render({ status: 'completed', totalBytes: 0, transferredBytes: 0 })
    expect(empty).toContain('已发送')
    expect(empty).not.toMatch(/NaN|Infinity|<progress/)
  })
  it('clamps percentages and maps historical aliases without reading share state', () => {
    expect(transferPercent(2 ** 42, 2 ** 41)).toBe(100)
    expect(transferPercent(-1, 10)).toBe(0)
    expect(transferPercent(10, 0)).toBe(0)
    expect(transferPercent(NaN, Infinity)).toBe(0)
    for (const status of ['completed', 'success', 'finished', 'SUCCESS']) expect(fileTransferStatus(status)).toBe('completed')
    expect(fileTransferStatus('sharing')).toBe('pending')
  })
  it.each(['ZIP', 'PDF', 'DOC', 'DOCX', 'XLS', 'XLSX', 'PPT', 'PPTX', 'TXT', 'EXE'])('identifies %s files', extension => {
    expect(fileTypeLabel(`file.${extension.toLowerCase()}`)).toBe(extension)
  })
  it('identifies media and unknown extensions', () => {
    expect(['photo.png', 'clip.mp4', 'music.mp3', 'unknown'].map(name => fileTypeLabel(name))).toEqual(['IMAGE', 'VIDEO', 'AUDIO', 'OTHER'])
  })
})
