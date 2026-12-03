import { fuzzyScore } from '../main/textsearch'

const lastSep = (p: string) => Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))

/** 快速打开（⌘P）：在当前文件夹与最近打开的文件里模糊查找文件名 */
export class Palette {
  private el = document.getElementById('palette')!
  private input = document.getElementById('palette-input') as HTMLInputElement
  private list = document.getElementById('palette-list')!
  private items: { path: string; label: string; recent: boolean }[] = []
  private shown: { path: string; label: string; recent: boolean }[] = []
  private selected = 0
  private onClose: () => void = () => {}

  constructor(private open: (file: string) => void) {
    this.input.addEventListener('input', () => this.filter())
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) this.move(1)
      else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) this.move(-1)
      else if (e.key === 'Enter') this.choose(this.selected)
      else if (e.key === 'Escape') this.close()
      else return
      e.preventDefault()
    })
    this.el.addEventListener('mousedown', (e) => e.target === this.el && this.close())
  }

  get active() {
    return !this.el.hidden
  }

  async show(folder: string | null, current: string | null, onClose: () => void) {
    this.onClose = onClose
    const { recent, files } = await window.api.listFiles(folder)
    const rel = (p: string) => (folder && (p.startsWith(folder + '/') || p.startsWith(folder + '\\')) ? p.slice(folder.length + 1) : p.replace(/^\/Users\/[^/]+/, '~'))
    const seen = new Set<string>()
    this.items = []
    for (const p of [...recent, ...files]) {
      if (seen.has(p) || p === current) continue
      seen.add(p)
      this.items.push({ path: p, label: rel(p), recent: recent.includes(p) })
    }
    this.input.value = ''
    this.el.hidden = false
    this.input.focus()
    this.filter()
  }

  close() {
    if (this.el.hidden) return
    this.el.hidden = true
    this.onClose()
  }

  private filter() {
    const q = this.input.value.trim()
    this.shown = q
      ? this.items
          .map((it) => ({ it, s: fuzzyScore(q, it.label) + (it.recent ? 0.5 : 0) }))
          .filter((x) => x.s >= 0)
          .sort((a, b) => b.s - a.s)
          .map((x) => x.it)
      : this.items
    this.shown = this.shown.slice(0, 100)
    this.selected = 0
    this.render()
  }

  private render() {
    this.list.replaceChildren()
    if (!this.shown.length) {
      const d = document.createElement('div')
      d.className = 'palette-empty'
      d.textContent = this.items.length ? '没有匹配的文件' : '没有可打开的文件（先打开一个文件夹）'
      this.list.append(d)
      return
    }
    this.shown.forEach((it, i) => {
      const row = document.createElement('div')
      row.className = 'palette-row' + (i === this.selected ? ' selected' : '')
      const name = document.createElement('span')
      name.className = 'palette-name'
      name.textContent = it.label.slice(lastSep(it.label) + 1)
      const dir = document.createElement('span')
      dir.className = 'palette-dir'
      dir.textContent = lastSep(it.label) >= 0 ? it.label.slice(0, lastSep(it.label)) : ''
      row.append(name, dir)
      if (it.recent) {
        const tag = document.createElement('span')
        tag.className = 'palette-tag'
        tag.textContent = '最近'
        row.append(tag)
      }
      row.title = it.path
      row.addEventListener('mousemove', () => {
        if (this.selected !== i) {
          this.selected = i
          this.highlight()
        }
      })
      row.addEventListener('click', () => this.choose(i))
      this.list.append(row)
    })
  }

  private highlight() {
    ;[...this.list.children].forEach((r, i) => r.classList.toggle('selected', i === this.selected))
    this.list.children[this.selected]?.scrollIntoView({ block: 'nearest' })
  }

  private move(d: number) {
    if (!this.shown.length) return
    this.selected = (this.selected + d + this.shown.length) % this.shown.length
    this.highlight()
  }

  private choose(i: number) {
    const it = this.shown[i]
    if (!it) return
    this.el.hidden = true
    this.open(it.path)
  }
}
