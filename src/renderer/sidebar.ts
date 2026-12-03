import type { SearchResult } from './api'
import type { OutlineItem } from './outline'

export type SidebarTab = 'outline' | 'files' | 'search'

export interface SidebarHooks {
  jump(pos: number): void
  /** 点击搜索结果：打开文件并定位到该词 */
  openHit(file: string, query: string): void
  askName(title: string, value: string): Promise<string | null>
  currentPath(): string | null
  /** 底部提示条，可带一个操作按钮 */
  toast(message: string, action?: { label: string; run: () => void }): void
}

// 路径分隔符：macOS 为 /，Windows 为 \（也可能混用 /）
const lastSep = (p: string) => Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
const basename = (p: string) => p.slice(lastSep(p) + 1)
const dirname = (p: string) => p.slice(0, lastSep(p)) || '/'

export class Sidebar {
  private el = document.getElementById('sidebar')!
  private outlineEl = document.getElementById('outline')!
  private filesEl = document.getElementById('files')!
  private expanded = new Set<string>()
  private folder: string | null = null

  constructor(private hooks: SidebarHooks, private onTab: (tab: SidebarTab) => void) {
    this.el.querySelectorAll<HTMLButtonElement>('.tabs button').forEach((b) =>
      b.addEventListener('click', () => this.showTab(b.dataset.tab as SidebarTab, true)),
    )
    this.bindSearch()
  }

  showTab(tab: SidebarTab, notify = false) {
    this.el.dataset.tab = tab
    this.el.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', (b as HTMLElement).dataset.tab === tab))
    if (tab === 'search') this.searchInput.focus()
    if (notify) this.onTab(tab)
  }

  get tab(): SidebarTab {
    return this.el.dataset.tab as SidebarTab
  }

  // ---------- 大纲 ----------

  private outlineRows: HTMLElement[] = []
  /** 每个大纲项的父项下标（-1 为顶层） */
  private outlineParents: number[] = []
  private outlineKeys: string[] = []
  /** 展开着的大纲项（按“级别+标题”记，重建大纲后保持）；与 Typora 一样默认全部折叠 */
  private outlineOpen = new Set<string>()
  private activeRow = -1

  /** 高亮当前所在章节；它被折叠时高亮最近的可见上级（Typora 的做法） */
  setActive(index: number) {
    if (index === this.activeRow) return
    this.activeRow = index
    this.paintActive()
  }

  private paintActive() {
    this.outlineRows.forEach((r) => r.classList.remove('current'))
    let i = this.activeRow
    while (i >= 0 && this.outlineRows[i]?.hidden) i = this.outlineParents[i]
    const row = this.outlineRows[i]
    if (!row) return
    row.classList.add('current')
    row.scrollIntoView({ block: 'nearest' })
  }

  private paintOutline() {
    this.outlineRows.forEach((row, i) => {
      let p = this.outlineParents[i]
      let hidden = false
      while (p >= 0 && !hidden) {
        hidden = !this.outlineOpen.has(this.outlineKeys[p])
        p = this.outlineParents[p]
      }
      row.hidden = hidden
      row.classList.toggle('open', this.outlineOpen.has(this.outlineKeys[i]))
    })
    this.paintActive()
  }

  setOutline(items: OutlineItem[]) {
    this.outlineEl.replaceChildren()
    this.outlineRows = []
    this.outlineParents = []
    this.outlineKeys = []
    this.activeRow = -1
    if (!items.length) {
      this.outlineEl.append(this.hint('还没有标题'))
      return
    }
    const stack: number[] = []
    const seen = new Map<string, number>()
    items.forEach((it, i) => {
      while (stack.length && items[stack[stack.length - 1]].level >= it.level) stack.pop()
      const parent = stack.length ? stack[stack.length - 1] : -1
      this.outlineParents.push(parent)
      const base = `${it.level}:${it.text}`
      const n = seen.get(base) ?? 0
      seen.set(base, n + 1)
      this.outlineKeys.push(`${base}#${n}`)
      const hasChildren = i + 1 < items.length && items[i + 1].level > it.level

      const row = document.createElement('div')
      row.className = 'row outline-row'
      row.style.paddingLeft = `${4 + stack.length * 16}px`
      row.title = it.text
      const twisty = document.createElement('span')
      twisty.className = hasChildren ? 'twisty' : 'twisty leaf'
      twisty.addEventListener('click', (e) => {
        e.stopPropagation()
        const key = this.outlineKeys[i]
        if (this.outlineOpen.has(key)) this.outlineOpen.delete(key)
        else this.outlineOpen.add(key)
        this.paintOutline()
      })
      const text = document.createElement('span')
      text.className = 'text'
      text.textContent = it.text
      row.append(twisty, text)
      row.addEventListener('click', () => this.hooks.jump(it.pos))
      this.outlineEl.append(row)
      this.outlineRows.push(row)
      stack.push(i)
    })
    this.paintOutline()
  }

  async setFolder(folder: string | null) {
    this.folder = folder
    await this.refreshFiles()
    if (this.searchInput.value) this.runSearch()
  }

  get currentFolder() {
    return this.folder
  }

  // ---------- 文件夹内搜索 ----------

  private searchInput = document.getElementById('search-input') as HTMLInputElement
  private searchStatus = document.getElementById('search-status')!
  private searchResults = document.getElementById('search-results')!
  private searchSeq = 0
  private searchTimer: ReturnType<typeof setTimeout> | undefined
  /** 与编辑器查找栏共用的选项（区分大小写、全词、正则） */
  searchOptions: () => { caseSensitive?: boolean; regex?: boolean; wholeWord?: boolean } = () => ({})

  private bindSearch() {
    this.searchInput.addEventListener('input', () => {
      clearTimeout(this.searchTimer)
      this.searchTimer = setTimeout(() => this.runSearch(), 250)
    })
    this.searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        clearTimeout(this.searchTimer)
        this.runSearch()
      }
    })
  }

  focusSearch(query?: string) {
    this.showTab('search', true)
    if (query) this.searchInput.value = query
    this.searchInput.select()
    if (this.searchInput.value) this.runSearch()
  }

  async runSearch() {
    const query = this.searchInput.value
    const seq = ++this.searchSeq
    this.searchResults.replaceChildren()
    if (!this.folder) return void (this.searchStatus.textContent = '先通过“文件 ▸ 打开文件夹…”选择一个目录')
    if (!query) return void (this.searchStatus.textContent = '')
    this.searchStatus.textContent = '搜索中…'
    const r = await window.api.searchFiles(this.folder, query, this.searchOptions())
    if (seq !== this.searchSeq) return // 已有更新的搜索
    if (r.error) return void (this.searchStatus.textContent = r.error)
    const count = r.results.reduce((n, f) => n + f.hits.length, 0)
    this.searchStatus.textContent = count
      ? `${r.results.length} 个文件，${count} 处${r.truncated ? '（结果过多，只显示前一部分）' : ''}`
      : '无结果'
    for (const f of r.results) this.searchResults.append(this.resultGroup(f, query))
  }

  private resultGroup(f: SearchResult, query: string) {
    const group = document.createElement('div')
    const head = document.createElement('div')
    head.className = 'row search-file'
    head.textContent = `${basename(f.path)}  (${f.hits.length})`
    head.title = f.path
    head.addEventListener('click', () => this.hooks.openHit(f.path, query))
    group.append(head)
    for (const h of f.hits) {
      const row = document.createElement('div')
      row.className = 'row search-hit'
      const mark = document.createElement('mark')
      mark.textContent = h.text.slice(h.start, h.end)
      row.append(`${h.line}: ${h.text.slice(0, h.start)}`, mark, h.text.slice(h.end))
      row.title = h.text
      row.addEventListener('click', () => this.hooks.openHit(f.path, mark.textContent!))
      group.append(row)
    }
    return group
  }

  /** 当前打开的文件变了：只更新高亮 */
  markCurrent() {
    const cur = this.hooks.currentPath()
    this.filesEl.querySelectorAll<HTMLElement>('.file-row').forEach((r) => r.classList.toggle('current', r.dataset.path === cur))
  }

  async refreshFiles() {
    this.filesEl.replaceChildren()
    if (!this.folder) {
      this.filesEl.append(this.hint('通过“文件 ▸ 打开文件夹…”选择一个目录'))
      return
    }
    const title = document.createElement('div')
    title.className = 'folder-title'
    title.textContent = basename(this.folder)
    title.title = this.folder
    this.filesEl.append(title)
    await this.renderDir(this.filesEl, this.folder, 0)
    this.markCurrent()
  }

  private hint(text: string) {
    const d = document.createElement('div')
    d.className = 'hint'
    d.textContent = text
    return d
  }

  private async renderDir(into: HTMLElement, dir: string, depth: number) {
    const entries = await window.api.readDir(dir)
    for (const e of entries) {
      const row = document.createElement('div')
      row.className = 'row file-row'
      row.dataset.path = e.path
      row.style.paddingLeft = `${10 + depth * 14}px`
      const open = this.expanded.has(e.path)
      row.textContent = (e.isDir ? (open ? '▾ ' : '▸ ') : '· ') + e.name
      row.title = e.path
      into.append(row)

      row.addEventListener('click', async () => {
        if (!e.isDir) return window.api.openPath(e.path)
        if (this.expanded.has(e.path)) this.expanded.delete(e.path)
        else this.expanded.add(e.path)
        await this.refreshFiles()
      })
      row.addEventListener('contextmenu', (ev) => {
        ev.preventDefault()
        this.contextMenu(e.path, e.isDir)
      })
      if (e.isDir && open) await this.renderDir(into, e.path, depth + 1)
    }
  }

  /** 文件操作完成后提示，并提供“撤销” */
  private offerUndo(message: string) {
    this.hooks.toast(message, {
      label: '撤销',
      run: async () => {
        const label = await window.api.fsUndo()
        await this.refreshFiles()
        if (label) this.hooks.toast(`已撤销${label}`)
      },
    })
  }

  private async contextMenu(file: string, isDir: boolean) {
    const action = await window.api.treeMenu(file, isDir)
    if (action === 'undo') {
      const label = await window.api.fsUndo()
      await this.refreshFiles()
      if (label) this.hooks.toast(`已撤销${label}`)
    } else if (action === 'create') {
      const dir = isDir ? file : dirname(file)
      const name = await this.hooks.askName('新建文件', 'untitled')
      if (!name) return
      const created = await window.api.fsCreate(dir, name)
      if (isDir) this.expanded.add(file)
      await this.refreshFiles()
      if (created) {
        this.offerUndo(`已新建“${basename(created)}”`)
        await window.api.openPath(created)
      }
    } else if (action === 'rename') {
      const name = await this.hooks.askName('重命名', basename(file))
      if (name && name !== basename(file)) {
        const target = await window.api.fsRename(file, name)
        await this.refreshFiles()
        if (target) this.offerUndo(`已重命名为“${basename(target)}”`)
      }
    } else if (action === 'trash') {
      if (confirm(`将“${basename(file)}”移到废纸篓？`)) {
        await window.api.fsTrash(file)
        await this.refreshFiles()
        if (await window.api.fsUndoLabel()) this.offerUndo(`已将“${basename(file)}”移到废纸篓`)
      }
    }
  }
}
