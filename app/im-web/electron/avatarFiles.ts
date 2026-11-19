import { app } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const MAX_BYTES = 5 * 1024 * 1024

function avatarPath(key: string) {
  if (typeof key !== 'string' || !key.length || key.length > 1024) throw new Error('头像标识无效')
  const digest = createHash('sha256').update(key).digest('hex')
  return join(app.getPath('userData'), 'avatars', digest.slice(0, 2), digest)
}

function imageType(bytes: Buffer) {
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png'
  if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg'
  if (['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6))) return 'image/gif'
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  throw new Error('头像图片格式无效')
}

export async function readAvatar(key: string) {
  try {
    const bytes = await readFile(avatarPath(key))
    return { type: imageType(bytes), bytes }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

export async function writeAvatar(key: string, bytes: Uint8Array) {
  const path = avatarPath(key)
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > MAX_BYTES) {
    throw new Error('头像文件大小无效')
  }
  imageType(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
  const temporary = path + '.' + randomUUID() + '.tmp'
  await mkdir(dirname(path), { recursive: true })
  try {
    await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 })
    await rename(temporary, path)
  } finally {
    await rm(temporary, { force: true })
  }
}
