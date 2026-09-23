import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'
import type { Conversation } from '../api/conversation'
import { useConversationTyping, TYPING_IDLE_MS, TYPING_TTL_MS } from './conversationTyping'

function conversation(id = '10', type: 'SINGLE' | 'GROUP' = 'SINGLE') {
  return { conversationId: id, type, members: [
    { userId: '1', nickname: '自己' }, { userId: '2', nickname: '小李' },
    ...(type === 'GROUP' ? [{ userId: '3', nickname: '小王' }] : []),
  ] } as Conversation
}

describe('ephemeral conversation typing', () => {
  const scopes: ReturnType<typeof effectScope>[] = []
  function mount() {
    const scope = effectScope(); scopes.push(scope)
    const user = ref('1'), current = ref<Conversation | null>(conversation())
    const send = vi.fn(() => true)
    const typing = scope.run(() => useConversationTyping(user, current, send))!
    const receive = (senderId = '2', conversationId = '10', command: 'typing.start' | 'typing.stop' = 'typing.start') =>
      typing.receive(command, { senderId, conversationId })
    return { scope, user, current, send, typing, receive }
  }
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(100000) })
  afterEach(() => { scopes.splice(0).forEach(scope => scope.stop()); vi.useRealTimers() })

  it('sends only a conversation ID, throttles renewal, and stops 2.5 seconds after the last input', () => {
    const { typing, send } = mount()
    typing.input(false)
    expect(send).not.toHaveBeenCalled()
    typing.input(true)
    for (let i = 0; i < 19; i++) { vi.advanceTimersByTime(100); typing.input(true) }
    expect(send.mock.calls).toEqual([['typing.start', { conversationId: '10' }]])
    vi.advanceTimersByTime(100); typing.input(true)
    expect(send).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(TYPING_IDLE_MS - 1)
    expect(send).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(1)
    expect(send).toHaveBeenLastCalledWith('typing.stop', { conversationId: '10' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('shows only the current peer and excludes own and unrelated users/conversations', () => {
    const { typing, receive } = mount()
    receive('1'); receive('3'); receive('2', '11')
    expect(typing.label.value).toBe('')
    receive()
    expect(typing.label.value).toBe('正在输入…')
    receive('2', '10', 'typing.stop')
    expect(typing.label.value).toBe('')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('expires lost stops after five seconds and renews expiry on fresh input', () => {
    const { typing, receive } = mount()
    receive(); vi.advanceTimersByTime(4000); receive()
    expect(typing.typingUsers.value.get('10')?.get('2')).toBe(Date.now() + TYPING_TTL_MS)
    vi.advanceTimersByTime(TYPING_TTL_MS - 1)
    expect(typing.label.value).toBe('正在输入…')
    vi.advanceTimersByTime(1)
    expect(typing.label.value).toBe('')
    expect(typing.typingUsers.value.size).toBe(0)
  })

  it('tracks group members independently and removes a sender when a message arrives', () => {
    const { typing, current, receive } = mount()
    current.value = conversation('10', 'GROUP')
    receive()
    expect(typing.label.value).toBe('小李正在输入…')
    vi.advanceTimersByTime(1000); receive('3')
    expect(typing.label.value).toBe('多人正在输入…')
    typing.removeSender('10', '2')
    expect(typing.label.value).toBe('小王正在输入…')
    vi.advanceTimersByTime(TYPING_TTL_MS)
    expect(typing.label.value).toBe('')
  })

  it('stops the previous conversation synchronously without starting restored drafts', () => {
    const { typing, current, send, receive } = mount()
    typing.input(true); receive()
    current.value = conversation('11')
    expect(send).toHaveBeenLastCalledWith('typing.stop', { conversationId: '10' })
    expect(typing.label.value).toBe('')
    current.value = conversation('10')
    expect(send).toHaveBeenCalledTimes(2)
    typing.input(true)
    current.value = conversation('12')
    typing.input(true)
    expect(send).toHaveBeenLastCalledWith('typing.start', { conversationId: '12' })
  })

  it('clears input, blur/send stops and scope disposal without leaving timers', () => {
    const { typing, send, receive, scope } = mount()
    typing.input(true); typing.input(false)
    expect(send).toHaveBeenLastCalledWith('typing.stop', { conversationId: '10' })
    typing.input(true); typing.stop(); typing.stop()
    expect(send).toHaveBeenCalledTimes(4)
    typing.input(true); receive(); scope.stop()
    expect(send).toHaveBeenLastCalledWith('typing.stop', { conversationId: '10' })
    expect(vi.getTimerCount()).toBe(0)
    expect(typing.label.value).toBe('')
    receive(); typing.input(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('forgets disconnected/account state and never replays offline typing', () => {
    const { typing, send, receive, user } = mount()
    typing.input(true); receive(); typing.disconnected()
    expect(typing.label.value).toBe('')
    expect(vi.getTimerCount()).toBe(0)
    send.mockReturnValue(false); typing.input(true)
    expect(vi.getTimerCount()).toBe(0)
    send.mockReturnValue(true); vi.advanceTimersByTime(10000)
    expect(send).toHaveBeenCalledTimes(2)
    typing.input(true); receive(); user.value = 'other-account'
    expect(typing.label.value).toBe('')
    expect(vi.getTimerCount()).toBe(0)
    expect(mount().typing.label.value).toBe('')
  })
})
