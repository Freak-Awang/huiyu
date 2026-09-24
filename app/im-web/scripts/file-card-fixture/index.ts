import { createApp, h, nextTick, ref } from 'vue'
import FileMessageCard from '../../src/components/FileMessageCard.vue'
import type { TransferAction, TransferCenterItem } from '../../src/components/TransferCenter.vue'
import '../../src/style.css'

const base: TransferCenterItem = { transferId: 'p2p_one', name: 'Clash.for.Windows.zip', direction: 'send', status: 'completed',
  totalBytes: 108.8 * 1024 ** 2, transferredBytes: 108.8 * 1024 ** 2, speedBytesPerSecond: 3.2 * 1024 ** 2, etaSeconds: 9, shareState: 'ACTIVE' }
const cards = ref<TransferCenterItem[]>([
  { ...base },
  { ...base, name: '项目方案.pdf', direction: 'receive' },
  { ...base, name: '设计源文件与交付说明文档_文件名很长时应当显示最多两行并且正确截断.docx' },
  { ...base, status: 'sending', transferredBytes: 78.3 * 1024 ** 2 },
  { ...base, name: '演示视频.mp4', direction: 'receive', status: 'receiving', transferredBytes: 34 * 1024 ** 2 },
  { ...base, name: '团队数据.xlsx', status: 'paused', transferredBytes: 24 * 1024 ** 2 },
  { ...base, name: '语音素材.mp3', direction: 'receive', status: 'failed', error: '网络连接中断' },
  { ...base, name: '应用程序.exe', status: 'cancelled' },
  { ...base, name: '交付素材', kind: 'folder', status: 'committing', fileCount: 16 },
])
const events: string[] = []
const app = createApp({ setup: () => () => h('main', { style: 'padding:32px;max-width:1024px;margin:auto' }, [
  h('h1', { style: 'font-size:20px;margin:0 0 8px' }, '聊天文件'),
  h('p', { style: 'margin:0 0 24px;color:var(--text-secondary);font-size:13px' }, '完成 · 传输中 · 暂停 · 失败 · 取消'),
  h('div', { style: 'display:grid;grid-template-columns:repeat(3,280px);gap:24px;align-items:start' }, cards.value.map((item, index) =>
    h(FileMessageCard, { item, onAction: (action: TransferAction) => events.push(`${index}:${action}`), onDetails: () => events.push(`${index}:details`) }))),
]) })
app.mount('#app')
function assert(value: unknown, message: string) { if (!value) throw new Error(message) }
const elements = () => Array.from(document.querySelectorAll<HTMLElement>('.file-message-card'))
Object.assign(window, { fileCardRegression: {
  async run() {
    await nextTick()
    const all = elements()
    for (const card of all) {
      const box = card.getBoundingClientRect()
      assert(box.width >= 250 && box.width <= 300, 'Card width outside requested range')
      assert(card.scrollWidth <= card.clientWidth, 'Card overflows horizontally')
    }
    assert(all[2]!.querySelector('.file-name')!.getBoundingClientRect().height <= 40, 'Filename exceeds two lines')
    for (const index of [0, 1, 2]) {
      assert(!/仍在分享|暂停|取消|正在发送|MB\/s|剩余/.test(all[index]!.innerText), 'Completed card exposes live transfer state')
      assert(!all[index]!.querySelector('progress'), 'Completed card has progress bar')
    }
    all[0]!.click()
    assert(events.pop() === '0:open', 'Completed card click does not open')
    all[3]!.click()
    assert(events.length === 0, 'Transferring card must not open')
    const buttons = (index: number) => Array.from(all[index]!.querySelectorAll<HTMLButtonElement>('button'))
    buttons(0).find(button => button.textContent === '定位')!.click()
    assert(events.pop() === '0:reveal' && events.length === 0, 'Reveal bubbled into card open')
    buttons(0).find(button => button.textContent === '详情')!.click()
    assert(events.pop() === '0:details' && events.length === 0, 'Details bubbled into card open')
    all[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    assert(events.pop() === '1:open', 'Keyboard open failed')
    buttons(3).find(button => button.textContent === '暂停')!.click()
    assert(events.pop() === '3:pause', 'Pause action failed')
    buttons(3).find(button => button.textContent === '取消')!.click()
    assert(events.pop() === '3:stopSharing', 'Sender cancel must stop sharing')
    buttons(5).find(button => button.textContent === '继续')!.click()
    assert(events.pop() === '5:resume', 'Continue action failed')
    buttons(6).find(button => button.textContent === '重试')!.click()
    assert(events.pop() === '6:resume', 'Retry action failed')
    const original = cards.value[3]!
    cards.value[3] = { ...original, status: 'completed' }
    await nextTick()
    assert(all[3]!.innerText.includes('已发送') && !all[3]!.querySelector('progress'), 'Completion did not refresh immediately')
    all[3]!.click()
    assert(events.pop() === '3:open', 'Newly completed card does not open')
    cards.value[3] = original
    await nextTick()
    return ['nine lifecycle/direction examples fit 250–300px cards', 'long filename clamps to two lines',
      'completed cards hide sharing/progress/live controls', 'card click and keyboard open only after completion',
      'reveal/details do not bubble into open', 'pause/continue/cancel/retry dispatch correct actions', 'reactive completion immediately removes progress']
  },
  async theme(dark: boolean) { document.documentElement.classList.toggle('dark-theme', dark); await nextTick() },
  dispose() { app.unmount() },
} })
