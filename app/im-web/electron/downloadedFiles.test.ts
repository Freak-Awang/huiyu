import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const native = vi.hoisted(() => ({ root: '', open: vi.fn(async () => ''), reveal: vi.fn(), dialog: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => native.root }, shell: { openPath: native.open, showItemInFolder: native.reveal },
  dialog: { showSaveDialog: native.dialog }, ipcMain: { handle: vi.fn() } }))
import { downloadedFileAction, saveDownloadedFile, savedFile } from './downloadedFiles'
const bytes = new TextEncoder().encode('abc').buffer as ArrayBuffer
const file = (fileId = '7') => ({ fileId, name: 'report.pdf', size: 3, sha256: createHash('sha256').update('abc').digest('hex') })
beforeEach(async () => { vi.clearAllMocks(); native.root = await mkdtemp(join(tmpdir(), 'huiyu-download-test-')) })
afterEach(async () => { await rm(native.root, { recursive: true, force: true }) })

describe('native server file persistence', () => {
  it('persists metadata across module restart, isolates accounts and same-name files', async () => {
    await saveDownloadedFile('11', file(), bytes, native.root)
    await saveDownloadedFile('11', file('8'), bytes, native.root)
    vi.resetModules()
    const restored = await import('./downloadedFiles')
    expect(await restored.savedFile('11', '7')).toEqual(file())
    expect(await restored.savedFile('11', '8')).toEqual(file('8'))
    expect(await restored.savedFile('12', '7')).toBeNull()
    await restored.downloadedFileAction('11', '7', 'open')
    const first = native.open.mock.calls[0]![0]
    await restored.downloadedFileAction('11', '8', 'open')
    expect(native.open.mock.calls[1]![0]).not.toBe(first)
  })
  it('rejects corruption and path traversal before writing a file', async () => {
    await expect(saveDownloadedFile('11', { ...file(), sha256: '0'.repeat(64) }, bytes, native.root)).rejects.toThrow('校验')
    await expect(saveDownloadedFile('../11', file(), bytes, native.root)).rejects.toThrow('标识')
    expect(await savedFile('11', '7')).toBeNull()
  })
  it('saves as only to the OS-selected path and handles missing files', async () => {
    await saveDownloadedFile('11', file(), bytes, native.root)
    const destination = join(native.root, 'copy.pdf')
    native.dialog.mockResolvedValueOnce({ canceled: true })
    expect(await downloadedFileAction('11', '7', 'saveAs', {} as never)).toBe(false)
    native.dialog.mockResolvedValueOnce({ canceled: false, filePath: destination })
    await downloadedFileAction('11', '7', 'saveAs', {} as never)
    expect(await readFile(destination, 'utf8')).toBe('abc')
    await downloadedFileAction('11', '7', 'open')
    await rm(native.open.mock.calls[0]![0] as unknown as string)
    expect(await savedFile('11', '7')).toBeNull()
    await expect(downloadedFileAction('11', '7', 'open')).rejects.toThrow('重新下载')
  })
  it('blocks direct shell.openPath on dangerous executable attachments and reveals them in folder instead', async () => {
    await saveDownloadedFile('11', { ...file('9'), name: 'invoice.bat' }, bytes, native.root)
    await expect(downloadedFileAction('11', '9', 'open')).rejects.toThrow('不允许直接运行')
    expect(native.open).not.toHaveBeenCalled()
    expect(native.reveal).toHaveBeenCalledTimes(1)
  })
})
