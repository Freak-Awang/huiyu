import { app, dialog, ipcMain, shell } from 'electron'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { DANGEROUS_FILE_OPEN_ERROR, isDangerousExecutablePath, writeMarkOfTheWeb } from './fileOpenSafety.js'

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

async function assertSafeLocalFile(file: Record): Promise<boolean> {
  try {
    const info = await lstat(file.path)
    if (info.isSymbolicLink() || !info.isFile() || info.size !== file.size) return false
    const canonical = await realpath(file.path)
    const expected = resolve(file.path)
    if (process.platform === 'win32'
      ? canonical.toLowerCase() !== expected.toLowerCase()
      : canonical !== expected) return false
    return true
  } catch {
    return false
  }
}

async function verifyFileSha256(filePath: string, expectedSha256: string): Promise<boolean> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) hash.update(chunk)
  return hash.digest('hex') === expectedSha256.toLowerCase()
}

export async function savedFile(userId: string, fileId: string): Promise<DownloadedFile | null> {
  const file = await load(userId, fileId)
  if (!file) return null
  return await assertSafeLocalFile(file)
    ? { fileId, name: file.name, size: file.size, sha256: file.sha256 }
    : null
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
    await writeMarkOfTheWeb(path)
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
  if (!file || !await assertSafeLocalFile(file)) throw new Error('本机文件已移动或删除，请重新下载')
  if (action === 'open') {
    if (!await verifyFileSha256(file.path, file.sha256)) throw new Error('本机文件已被修改，请重新下载')
    if (isDangerousExecutablePath(file.path)) {
      shell.showItemInFolder(file.path)
      throw new Error(DANGEROUS_FILE_OPEN_ERROR)
    }
    const error = await shell.openPath(file.path)
    if (error) throw new Error(error)
  } else if (action === 'reveal') shell.showItemInFolder(file.path)
  else if (action === 'saveAs') {
    if (!parent) throw new Error('应用窗口不可用')
    if (!await verifyFileSha256(file.path, file.sha256)) throw new Error('本机文件已被修改，请重新下载')
    const result = await dialog.showSaveDialog(parent, { title: '文件另存为', defaultPath: file.name })
    if (result.canceled || !result.filePath) return false
    const samePath = process.platform === 'win32'
      ? resolve(result.filePath).toLowerCase() === resolve(file.path).toLowerCase()
      : resolve(result.filePath) === resolve(file.path)
    if (!samePath) await copyFile(file.path, result.filePath)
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
