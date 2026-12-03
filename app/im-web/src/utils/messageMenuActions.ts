import { imageSource, readChatImage } from './chatImages'
import { isExpiredDownload } from './fileTransfer'
import type { Message } from '../api/message'
import { safeHttpUrl } from '../components/context-menu/builders'
import { emojiToPlainText } from '../features/emoji/utils/emojiMessage'
import { getDesktop } from './desktop'

export async function copyMessageText(text: string) {
  text = emojiToPlainText(text)
  if (!await getDesktop().copyText(text)) throw new Error('复制失败')
}

export async function messageImageBlob(message: Message): Promise<Blob> {
  const { fileId } = imageSource(message.content)
  if (!fileId) throw new Error('图片地址无效或图片已不可用')
  try { return await readChatImage(fileId) }
  catch (error) {
    if (isExpiredDownload(error)) throw new Error('图片已过期，请发送方重发')
    throw error
  }
}

export async function copyMessageImage(message: Message) {
  const blob = await messageImageBlob(message)
  if (blob.size > 20 * 1024 * 1024) throw new Error('复制图片支持最大 20MB')
  if (!await getDesktop().copyImage(await blob.arrayBuffer())) throw new Error('复制图片失败')
}

export async function saveMessageImage(message: Message) {
  const blob = await messageImageBlob(message)
  return getDesktop().saveImageAs(await blob.arrayBuffer(), `图片-${message.messageId}`)
}

export async function openMessageLink(value: string) {
  const url = safeHttpUrl(value)
  if (!url) throw new Error('仅支持有效的 http/https 链接')
  if (!await getDesktop().openExternal(url)) throw new Error('无法打开链接')
}
