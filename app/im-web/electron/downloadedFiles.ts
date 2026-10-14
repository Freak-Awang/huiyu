import { app, dialog, ipcMain, shell } from 'electron'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { copyFile, mkdir, readFile, rename, stat, writeFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export interface DownloadedFile { fileId: string; name: string; size: number; sha256: string }
interface Record extends DownloadedFile { path: string }
const identity = (value: string) => {
  if (!/^\d{1,20}$/.test(value)) throw new Error('文件或账号标识无效')
  return value
}
const recordPath = (userId: string, fileId: string) => join(app.getPath('userData'), 'downloaded-files', identity(userId), `${identity(fileId)}.json`)

async function load(userId: string, fileId: string): Promise<Record | null> {
  try { return JSON.parse(await readFile(recordPath(userId, fileId), 'utf8')) as Record }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error }
}

export async function savedFile(userId: string, fileId: string): Promise<DownloadedFile | null> {
  const file = await load(userId, fileId)
  if (!file) return null
  try {
    const info = await stat(file.path)
    return info.isFile() && info.size === file.size ? { fileId, name: file.name, size: file.size, sha256: file.sha256 } : null
  } catch { return null }
}

export async function saveDownloadedFile(userId: string, file: DownloadedFile, bytes: ArrayBuffer, directory: string) {
  identity(userId); identity(file.fileId)
  if (!(bytes instanceof ArrayBuffer) || bytes.byteLength !== file.size || !/^[a-f0-9]{64}$/i.test(file.sha256)
    || createHash('sha256').update(new Uint8Array(bytes)).digest('hex') !== file.sha256.toLowerCase()) throw new Error('文件校验失败，请重新下载')
  const name = file.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[ .]+$/g, '').slice(0, 180) || 'file'
  // IDs prevent same-name overwrites; renderer cannot choose a system path.
  const path = join(directory, identity(userId), 'downloads', `${identity(file.fileId)}-${name}`)
  const temporary = `${path}.${randomUUID()}.part`
  const ledger = recordPath(userId, file.fileId)
  const ledgerTemporary = `${ledger}.${randomUUID()}.tmp`
  await mkdir(dirname(path), { recursive: true })
  await mkdir(dirname(ledger), { recursive: true })
  try {
    await writeFile(temporary, new Uint8Array(bytes), { flag: 'wx' })
    await rename(temporary, path)
    await writeFile(ledgerTemporary, JSON.stringify({ ...file, path }), { flag: 'wx', mode: 0o600 })
    await rename(ledgerTemporary, ledger)
  } finally {
    await rm(temporary, { force: true })
    await rm(ledgerTemporary, { force: true })
  }
  return true
}

export async function downloadedFileAction(userId: string, fileId: string, action: string, parent?: BrowserWindow | null) {
  const file = await load(userId, fileId)
  if (!file || !await savedFile(userId, fileId)) throw new Error('本机文件已移动或删除，请重新下载')
  if (action === 'open') {
    const error = await shell.openPath(file.path)
    if (error) throw new Error(error)
  } else if (action === 'reveal') shell.showItemInFolder(file.path)
  else if (action === 'saveAs') {
    if (!parent) throw new Error('应用窗口不可用')
    const result = await dialog.showSaveDialog(parent, { title: '文件另存为', defaultPath: file.name })
    if (result.canceled || !result.filePath) return false
    if (result.filePath !== file.path) await copyFile(file.path, result.filePath)
  } else throw new Error('不支持的文件操作')
  return true
}

export function registerDownloadedFileHandlers(assertTrusted: (event: IpcMainInvokeEvent) => void,
  getDirectory: () => Promise<string>, getWindow: () => BrowserWindow | null) {
  ipcMain.handle('files:local-state', (event, userId: string, fileId: string) => {
    assertTrusted(event); return savedFile(userId, fileId)
  })
  ipcMain.handle('files:save', async (event, userId: string, file: DownloadedFile, bytes: ArrayBuffer) => {
    assertTrusted(event); return saveDownloadedFile(userId, file, bytes, await getDirectory())
  })
  ipcMain.handle('files:action', (event, userId: string, fileId: string, action: string) => {
    assertTrusted(event); return downloadedFileAction(userId, fileId, action, getWindow())
  })
}
