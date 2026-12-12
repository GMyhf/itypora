import type { UnusedImages } from './api'

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const api = window.api

interface Hooks {
  markdown(): string
  closed(): void
  toast(message: string, action?: { label: string; run: () => void }): void
}

const sizeText = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)

/** 列出图片目录里没被引用的图片，勾选后移到废纸篓 */
export class ImageCleaner {
  private el = $('images')
  private images: UnusedImages['images'] = []
  private busy = false

  constructor(private hooks: Hooks) {
    $('images-close').addEventListener('click', () => this.close())
    $('images-trash').addEventListener('click', () => this.trash())
    $('images-list').addEventListener('change', () => this.count())
    this.el.addEventListener('mousedown', (e) => e.target === this.el && this.close())
    this.el.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      this.close()
    })
  }

  get active() {
    return !this.el.hidden
  }

  async open() {
    if (this.busy) return
    this.busy = true
    const r = await api.unusedImages(this.hooks.markdown()).finally(() => (this.busy = false))
    if (!r) return this.hooks.toast('文档保存之后才有自己的图片文件夹')
    if (!r.images.length) return this.hooks.toast('没有未使用的图片')
    this.images = r.images
    const kept = r.images.filter((i) => i.inHistory).length
    $('images-info').textContent = [
      '下面的图片，当前文档和同文件夹的其他文档都没有用到。',
      kept ? `其中 ${kept} 张在历史版本里用过，默认不选；删掉后恢复那些旧版本会缺图。` : '',
      r.partial ? '注意：文件夹里的文档没能全部检查，请确认别处没有用到。' : '',
    ].join('')
    $('images-list').replaceChildren(
      ...r.images.map((i) => {
        const card = document.createElement('label')
        card.className = 'image-card'
        const box = document.createElement('input')
        box.type = 'checkbox'
        box.checked = !i.inHistory && !r.partial
        const img = document.createElement('img')
        img.src = i.url
        const name = document.createElement('span')
        name.className = 'name'
        name.textContent = name.title = i.name
        const note = document.createElement('span')
        note.className = 'note'
        note.textContent = `${sizeText(i.size)}${i.inHistory ? ' · 历史版本用过' : ''}`
        card.append(box, img, name, note)
        return card
      }),
    )
    this.count()
    this.el.hidden = false
    this.el.focus()
  }

  close() {
    if (!this.active) return
    this.el.hidden = true
    this.hooks.closed()
  }

  private selected() {
    const boxes = $('images-list').querySelectorAll<HTMLInputElement>('input')
    return this.images.filter((_, i) => boxes[i].checked)
  }

  private count() {
    const s = this.selected()
    $('images-count').textContent = `已选 ${s.length} / ${this.images.length} 张，共 ${s.length ? sizeText(s.reduce((n, i) => n + i.size, 0)) : '0 KB'}`
    $<HTMLButtonElement>('images-trash').disabled = !s.length
  }

  private async trash() {
    const names = this.selected().map((i) => i.name)
    this.close()
    const n = await api.trashImages(names, this.hooks.markdown())
    if (!n) return
    this.hooks.toast(`已将 ${n} 张图片移到废纸篓`, { label: '撤销', run: () => void api.fsUndo() })
  }
}
