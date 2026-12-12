import { DiffLine, diffLines } from '../main/linediff'

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const api = window.api

interface Hooks {
  markdown(): string
  readonly(): boolean
  restore(text: string, label: string): Promise<void>
  closed(): void
  toast(message: string): void
}

/** “只看改动”时，改动前后各保留几行 */
const CONTEXT = 3

const pad = (n: number) => String(n).padStart(2, '0')

function formatTime(ms: number): string {
  const d = new Date(ms)
  const now = new Date()
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  const day = new Date(d).setHours(0, 0, 0, 0)
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - day) / 86_400_000)
  if (days === 0) return `今天 ${time}`
  if (days === 1) return `昨天 ${time}`
  return `${d.getFullYear() === now.getFullYear() ? '' : `${d.getFullYear()}年`}${d.getMonth() + 1}月${d.getDate()}日 ${time}`
}

/** 历史版本面板：左边是版本列表，右边是与当前内容的逐行比较 */
export class HistoryPanel {
  private el = $('history')
  private versions: { id: string; time: number }[] = []
  private selected = -1
  private lines: DiffLine[] = []
  private text = ''
  private current = ''
  /** 快速切换版本时，丢弃先发起、后返回的结果 */
  private ticket = 0

  constructor(private hooks: Hooks) {
    $('history-close').addEventListener('click', () => this.close())
    $('history-changes').addEventListener('change', () => this.render())
    $('history-restore').addEventListener('click', () => this.restore())
    $('history-export').addEventListener('click', async () => {
      const v = this.versions[this.selected]
      if (v && (await api.historyExport(v.id))) this.hooks.toast('已另存副本')
    })
    $('history-clear').addEventListener('click', async () => {
      if (await api.historyClear()) this.close()
    })
    this.el.addEventListener('mousedown', (e) => e.target === this.el && this.close())
    this.el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.close()
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') this.select(this.selected + (e.key === 'ArrowDown' ? 1 : -1))
      else return
      e.preventDefault()
      e.stopPropagation()
    })
  }

  get active() {
    return !this.el.hidden
  }

  async open(enabled: boolean) {
    const versions = await api.historyList()
    if (!versions) return this.hooks.toast('文件保存之后才有历史版本')
    if (!versions.length) return this.hooks.toast(enabled ? '这个文件还没有历史版本，修改并保存后会自动留下' : '历史版本已在偏好设置中关闭')
    this.versions = versions
    this.current = this.hooks.markdown()
    $('history-list').replaceChildren(
      ...versions.map((v, i) => {
        const row = document.createElement('div')
        row.className = 'history-row'
        row.textContent = formatTime(v.time)
        row.title = new Date(v.time).toLocaleString('zh-CN')
        row.addEventListener('click', () => this.select(i))
        return row
      }),
    )
    this.el.hidden = false
    this.el.focus()
    await this.select(0)
  }

  close() {
    if (!this.active) return
    this.ticket++
    this.el.hidden = true
    this.hooks.closed()
  }

  private async select(i: number) {
    if (i < 0 || i >= this.versions.length) return
    this.selected = i
    const ticket = ++this.ticket
    const rows = $('history-list').children
    for (let k = 0; k < rows.length; k++) rows[k].classList.toggle('current', k === i)
    rows[i].scrollIntoView({ block: 'nearest' })
    const restore = $<HTMLButtonElement>('history-restore')
    restore.disabled = true
    let lossy = false
    try {
      const r = await api.historyRead(this.versions[i].id)
      if (ticket !== this.ticket) return
      this.text = r.text
      lossy = r.lossy
    } catch {
      if (ticket !== this.ticket) return
      $('history-info').textContent = '这个版本读不出来了'
      $('history-diff').replaceChildren()
      return
    }
    this.lines = diffLines(this.current, this.text)
    const add = this.lines.filter((l) => l.kind === 'add').length
    const del = this.lines.filter((l) => l.kind === 'del').length
    $('history-info').textContent = lossy
      ? '编码无法识别，不能直接恢复，可以另存副本'
      : add || del
        ? `与当前内容相比：恢复会加回 ${add} 行，去掉 ${del} 行`
        : '与当前内容相同'
    restore.disabled = lossy || this.hooks.readonly() || !(add || del)
    this.render()
  }

  private render() {
    const only = $<HTMLInputElement>('history-changes').checked && this.lines.some((l) => l.kind !== 'same')
    const keep = new Uint8Array(this.lines.length).fill(only ? 0 : 1)
    if (only) {
      this.lines.forEach((l, i) => {
        if (l.kind !== 'same') keep.fill(1, Math.max(0, i - CONTEXT), i + CONTEXT + 1)
      })
    }
    const out: HTMLElement[] = []
    for (let i = 0; i < this.lines.length; ) {
      const row = document.createElement('div')
      if (keep[i]) {
        row.className = `diff-${this.lines[i].kind}`
        row.textContent = this.lines[i].text || ' '
        i++
      } else {
        const start = i
        while (i < this.lines.length && !keep[i]) i++
        row.className = 'diff-gap'
        row.textContent = `… ${i - start} 行没有改动 …`
      }
      out.push(row)
    }
    $('history-diff').replaceChildren(...out)
    $('history-diff').scrollTop = 0
  }

  private async restore() {
    const v = this.versions[this.selected]
    if (!v) return
    const text = await api.historyRestore(v.id, this.hooks.markdown())
    if (text === null) return
    this.close()
    await this.hooks.restore(text, formatTime(v.time))
  }
}
