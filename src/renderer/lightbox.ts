/**
 * 图片放大查看：滚轮或 +/- 缩放（以鼠标位置为中心），拖动平移，0 或双击复位，Esc/点空白处关闭。
 */
const MIN = 0.1
const MAX = 10

export class Lightbox {
  private el: HTMLDivElement
  private img: HTMLImageElement
  private label: HTMLSpanElement
  private scale = 1
  private x = 0
  private y = 0
  private restoreFocus: (() => void) | null = null

  constructor() {
    this.el = document.createElement('div')
    this.el.id = 'lightbox'
    this.el.hidden = true
    this.img = document.createElement('img')
    this.img.draggable = false
    const bar = document.createElement('div')
    bar.className = 'lightbox-bar'
    const btn = (text: string, title: string, fn: () => void) => {
      const b = document.createElement('button')
      b.textContent = text
      b.title = title
      b.addEventListener('click', (e) => {
        e.stopPropagation()
        fn()
      })
      return b
    }
    this.label = document.createElement('span')
    bar.append(
      btn('−', '缩小（-）', () => this.zoomBy(1 / 1.25)),
      this.label,
      btn('+', '放大（+）', () => this.zoomBy(1.25)),
      btn('1:1', '原始大小', () => this.setScale(1)),
      btn('适应', '复位（0）', () => this.fit()),
      btn('✕', '关闭（Esc）', () => this.close()),
    )
    this.el.append(this.img, bar)
    document.body.append(this.el)

    this.el.addEventListener('click', (e) => e.target === this.el && this.close())
    this.el.addEventListener('wheel', (e) => {
      e.preventDefault()
      this.zoomBy(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)), e.clientX, e.clientY)
    }, { passive: false })
    this.img.addEventListener('dblclick', () => this.fit())
    this.img.addEventListener('mousedown', (e) => {
      e.preventDefault()
      const sx = e.clientX - this.x
      const sy = e.clientY - this.y
      const move = (ev: MouseEvent) => {
        this.x = ev.clientX - sx
        this.y = ev.clientY - sy
        this.apply()
      }
      const up = () => {
        window.removeEventListener('mousemove', move)
        window.removeEventListener('mouseup', up)
        this.img.classList.remove('dragging')
      }
      this.img.classList.add('dragging')
      window.addEventListener('mousemove', move)
      window.addEventListener('mouseup', up)
    })
    window.addEventListener('keydown', (e) => {
      if (this.el.hidden) return
      const k = e.key
      if (k === 'Escape') this.close()
      else if (k === '+' || k === '=') this.zoomBy(1.25)
      else if (k === '-') this.zoomBy(1 / 1.25)
      else if (k === '0') this.fit()
      else return
      e.preventDefault()
      e.stopPropagation()
    }, true)
    window.addEventListener('resize', () => !this.el.hidden && this.fit())
  }

  get active() {
    return !this.el.hidden
  }

  open(src: string, restoreFocus?: () => void) {
    this.restoreFocus = restoreFocus ?? null
    this.el.hidden = false
    this.img.style.visibility = 'hidden'
    this.img.onload = () => {
      this.fit()
      this.img.style.visibility = ''
    }
    this.img.src = src
    if (this.img.complete && this.img.naturalWidth) this.img.onload(new Event('load'))
  }

  close() {
    this.el.hidden = true
    this.img.removeAttribute('src')
    this.restoreFocus?.()
  }

  /** 适应窗口：大图缩小到能完整显示，小图保持原大小 */
  private fit() {
    const w = this.img.naturalWidth || 1
    const h = this.img.naturalHeight || 1
    this.scale = Math.min(1, (innerWidth * 0.92) / w, (innerHeight * 0.85) / h)
    this.x = (innerWidth - w * this.scale) / 2
    this.y = (innerHeight - h * this.scale) / 2
    this.apply()
  }

  private setScale(s: number) {
    this.zoomBy(s / this.scale)
  }

  /** 以 (cx, cy) 为中心缩放，默认窗口中心 */
  private zoomBy(f: number, cx = innerWidth / 2, cy = innerHeight / 2) {
    const next = Math.min(MAX, Math.max(MIN, this.scale * f))
    const k = next / this.scale
    this.x = cx - (cx - this.x) * k
    this.y = cy - (cy - this.y) * k
    this.scale = next
    this.apply()
  }

  private apply() {
    this.img.style.width = `${this.img.naturalWidth * this.scale}px`
    this.img.style.transform = `translate(${this.x}px, ${this.y}px)`
    this.label.textContent = `${Math.round(this.scale * 100)}%`
  }
}
