import { writeFile } from 'node:fs/promises'
import { extname } from 'node:path'

/**
 * Dangerous executable, script, shortcut, and shell-handler extensions that must never
 * be launched directly via shell.openPath() from chat attachments.
 */
const DANGEROUS_OPEN_EXTENSIONS = new Set([
  '.exe', '.bat', '.cmd', '.com', '.pif', '.scr', '.msi', '.msp', '.mst',
  '.ps1', '.psm1', '.psd1', '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh',
  '.hta', '.lnk', '.url', '.cpl', '.reg', '.jar', '.msc', '.inf', '.scf',
  '.sh', '.command', '.app', '.appref-ms', '.diagcab', '.iso', '.img', '.vhd', '.vhdx',
])

export const DANGEROUS_FILE_OPEN_ERROR = '出于安全考虑，不允许直接运行可执行或脚本类附件，已为您定位到所在文件夹'

export function isDangerousExecutablePath(filePath: string): boolean {
  const ext = extname(filePath.trim()).toLowerCase()
  return !!ext && DANGEROUS_OPEN_EXTENSIONS.has(ext)
}

/**
 * Best-effort Windows Mark-of-the-Web (ZoneId=3, Internet Zone) so Explorer/SmartScreen
 * recognizes downloaded or P2P-received attachments as untrusted remote files.
 */
export async function writeMarkOfTheWeb(filePath: string): Promise<void> {
  if (process.platform !== 'win32') return
  try {
    await writeFile(`${filePath}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n', 'utf8')
  } catch {
    // Non-NTFS volumes (e.g., FAT32/exFAT/network shares) do not support ADS; ignore safely.
  }
}
