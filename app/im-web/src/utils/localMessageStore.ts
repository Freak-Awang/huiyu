/**
 * 本地消息存储桥接模块
 *
 * 渲染进程侧对 Electron 主进程本地消息存储的封装。
 * 通过 imDesktop preload API 调用主进程的加密消息缓存能力。
 * 待收消息必须成功保存到本机后才能 ACK，缺失桌面桥接时不再静默降级。
 */
import { normalizeMessage, type Message, type RawMessage } from '../api/message'
import { getDesktop } from './desktop'

/** 获取当前登录用户ID */
export function getLocalMessageUserId() {
  return localStorage.getItem('imCurrentUserId') || ''
}

/** 本地消息缓存统计 */
export interface LocalMessageStats {
  conversationCount: number
  messageCount: number
  cacheSize: number
}

/** Electron IPC requires plain objects, including nested fields from reactive chat rows. */
export function snapshotLocalMessage(message: Message): Message {
  return {
    ...message,
    mentions: message.mentions?.map(mention => ({ ...mention })),
    replyTo: message.replyTo && { ...message.replyTo },
  }
}

/**
 * 保存消息到本地加密缓存
 * @param message - 消息对象
 * @param userId - 用户ID（默认从 localStorage 获取）
 */
export async function upsertLocalMessage(message: Message, userId = getLocalMessageUserId(), required = false) {
  try {
    if (!userId) {
      if (required) throw new Error('无法确定本机消息所属账号')
      return
    }
    if (!await getDesktop().upsertMessage(userId, snapshotLocalMessage(message))) throw new Error('本机消息保存失败')
  } catch (error) {
    if (required) throw error
    console.warn('本地加密消息缓存不可用', error)
  }
}

/**
 * 分页查询本地消息历史
 * @param conversationId - 会话ID
 * @param beforeMessageId - 分页游标
 * @param pageSize - 每页条数
 * @param userId - 用户ID
 * @returns 规范化后的消息列表
 */
export async function listLocalMessages(
  conversationId: string,
  beforeMessageId?: string,
  pageSize = 50,
  userId = getLocalMessageUserId(),
): Promise<Message[]> {
  if (!userId) return []
  try {
    const records = await getDesktop().listMessages(userId, conversationId, beforeMessageId, pageSize)
    return records.map((item) => normalizeMessage(item as RawMessage))
  } catch (error) {
    console.warn('本地加密消息缓存不可用', error)
    return []
  }
}

/**
 * 搜索本地消息
 * @param conversationId - 会话ID
 * @param keyword - 搜索关键词
 * @param limit - 返回条数上限
 * @param userId - 用户ID
 */
export async function searchLocalMessages(
  conversationId: string,
  keyword: string,
  limit = 20,
  userId = getLocalMessageUserId(),
): Promise<Message[]> {
  if (!userId) return []
  try {
    const records = await getDesktop().searchMessages(userId, conversationId, keyword, limit)
    return records.map((item) => normalizeMessage(item as RawMessage))
  } catch (error) {
    console.warn('本地加密消息缓存不可用', error)
    return []
  }
}

/**
 * 获取本地消息缓存统计
 * @param userId - 用户ID
 * @returns 统计信息，不可用时返回 null
 */
export async function getLocalMessageStats(userId = getLocalMessageUserId()): Promise<LocalMessageStats | null> {
  if (!userId) return null
  try {
    return await getDesktop().getMessageStats(userId)
  } catch (error) {
    console.warn('本地加密消息缓存不可用', error)
    return null
  }
}

/**
 * 清空本地消息缓存
 * @param userId - 用户ID
 * @returns 是否成功清空
 */
export async function clearLocalMessages(userId = getLocalMessageUserId()): Promise<boolean> {
  if (!userId) return false
  try {
    return await getDesktop().clearMessages(userId)
  } catch (error) {
    console.warn('本地加密消息缓存不可用', error)
    return false
  }
}

/**
 * 清空当前设备上指定会话的本地消息缓存。
 */
export async function clearLocalConversationMessages(
  conversationId: string,
  userId = getLocalMessageUserId(),
): Promise<boolean> {
  if (!userId || !conversationId) {
    return false
  }
  try {
    return await getDesktop().clearConversationMessages(userId, conversationId)
  } catch (error) {
    console.warn('清理会话本地消息缓存失败', error)
    return false
  }
}
