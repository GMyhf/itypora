import '@milkdown/crepe/theme/common/style.css'
import '@milkdown/crepe/theme/frame.css'
import './style.css'
import './themes/themes.css'
import type { FileInfo, Settings } from './api'
import { Editor, extOf } from './editor'
import { renderAllMermaid } from './mermaid'
import { extractOutline } from './outline'
import { finder, viewModes } from './plugins'
import { Palette } from './palette'
import { Presenter } from './presenter'
import { Sidebar, SidebarTab } from './sidebar'
import { countStats } from './stats'
import type { FindOptions } from '../main/textsearch'

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const api = window.api

const scroller = $('scroller')
const source = $<HTMLTextAreaElement>('source')
const root = document.documentElement
viewModes.scroller = scroller

let settings: Settings
let themeList: string[][] = []
let currentPath: string | null = null
let dirty = false
let revision = 0
let sourceMode = false
let baseline = ''
let loadedAt = 0

const debounce = <A extends unknown[]>(fn: (...a: A) => void, ms: number) => {
  let t: ReturnType<typeof setTimeout>
  return (...a: A) => {
    clearTimeout(t)
    t = setTimeout(() => fn(...a), ms)
  }
}

// ---------- 编辑器 ----------

const editor = new Editor('#app', {
  onChange: () => {
    // 载入后编辑器可能自行规整一次文档（如补尾部空段落），这不算用户改动
    if (performance.now() - loadedAt < 500 && editor.markdown() === baseline) return
    markChanged()
  },
  onSelection: () => statsSoon(),
  upload: async (file) => api.saveImage(new Uint8Array(await file.arrayBuffer()), extOf(file)),
})

const markdown = () => (sourceMode ? source.value : editor.markdown())

function markChanged() {
  revision++
  if (!dirty) {
    dirty = true
    api.setDirty(true)
  }
  autosave()
  stash()
  refreshDerived()
}

const autosave = debounce(() => {
  if (settings.autoSave && currentPath && dirty) save(false, true)
}, 2000)

// 未命名文档定期写恢复文件，崩溃后可找回
const stash = debounce(() => {
  if (!currentPath && dirty) api.recovery(markdown())
}, 3000)

let saving: Promise<void> | null = null

async function save(saveAs: boolean, silent = false) {
  // 自动保存与失焦保存可能同时触发，排队执行，避免同时写盘
  if (saving) await saving
  if (silent && !dirty) return
  const run = async () => {
    const rev = revision
    const ok = await api.save(markdown(), saveAs, silent)
    if (!ok) return
    if (rev === revision) dirty = false
    else api.setDirty(true) // 保存期间又有新输入
    if (!dirty) api.setDirty(false)
    const t = new Date()
    $('save-state').textContent = `已保存 ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`
  }
  saving = run().finally(() => (saving = null))
  return saving
}

// 切到别的应用/窗口时立即保存（Typora 的习惯），不必等 2 秒
window.addEventListener('blur', () => {
  if (settings?.autoSave && currentPath && dirty) save(false, true)
})

async function load(info: FileInfo) {
  const keep = info.reload ? scroller.scrollTop : info.scroll ?? 0
  if (sourceMode) setSourceMode(false, false)
  closeFind()
  currentPath = info.path
  editor.baseUrl = info.baseUrl
  await editor.load(info.content)
  baseline = editor.markdown()
  loadedAt = performance.now()
  revision++
  dirty = !!info.dirty
  api.setDirty(dirty)
  scroller.scrollTop = keep
  // 图片、图表加载后高度才稳定，稍后再定位一次
  if (keep && !info.reload) setTimeout(() => (scroller.scrollTop = keep), 300)
  if (info.folder && info.folder !== sidebarFolder) await setFolder(info.folder)
  sidebar.markCurrent()
  if (!info.reload) $('save-state').textContent = ''
  refreshDerived()
  if (!info.reload) editor.focus()
  if (pendingFind && pendingFind.path === info.path) {
    const q = pendingFind.query
    pendingFind = null
    openFind(false, q)
  }
}

/** 从文件夹搜索结果打开文件后，要在新文档里定位的词 */
let pendingFind: { path: string; query: string } | null = null

// 记住每个文件的阅读位置
scroller.addEventListener('scroll', debounce(() => currentPath && api.setScroll(scroller.scrollTop), 500))

// 大纲跟随滚动高亮当前章节
let outlinePositions: number[] = []
let activeQueued = false
function updateOutlineActive() {
  activeQueued = false
  const v = editor.view
  if (!v || sidebarEl.hidden || sidebar.tab !== 'outline' || sourceMode) return
  const top = scroller.getBoundingClientRect().top + 80
  let idx = -1
  for (let i = 0; i < outlinePositions.length; i++) {
    const dom = v.nodeDOM(outlinePositions[i]) as HTMLElement | null
    if (!dom?.getBoundingClientRect) continue
    if (dom.getBoundingClientRect().top <= top) idx = i
    else break
  }
  sidebar.setActive(idx === -1 && outlinePositions.length ? 0 : idx)
}
scroller.addEventListener('scroll', () => {
  if (!activeQueued) {
    activeQueued = true
    requestAnimationFrame(updateOutlineActive)
  }
})

// ---------- 大纲 / 状态栏 ----------

const refreshDerived = debounce(() => {
  updateStats()
  if (!settings.sidebar || sourceMode) return
  if (sidebarEl.dataset.tab === 'outline' && editor.doc) {
    const items = extractOutline(editor.doc)
    outlinePositions = items.map((i) => i.pos)
    sidebar.setOutline(items)
    updateOutlineActive()
  }
}, 200)

// 选区变化很频繁，大文档里每次都全文统计会卡，稍作节流
const statsSoon = debounce(() => updateStats(), 120)

function updateStats() {
  let text: string
  let selected = false
  if (sourceMode) {
    const sel = source.value.slice(source.selectionStart, source.selectionEnd)
    selected = !!sel
    text = sel || source.value
  } else {
    const sel = editor.selectedText()
    selected = !!sel
    text = sel || editor.fullText()
  }
  const s = countStats(text)
  $('stats').textContent = `${selected ? '选中 ' : ''}${s.words} 词 · ${s.chars} 字符${s.minutes ? ` · 约 ${s.minutes} 分钟` : ''}`
}

// ---------- 侧边栏 ----------

const sidebarEl = $('sidebar')
let sidebarFolder: string | null = null

const sidebar = new Sidebar(
  {
    jump: (pos) => {
      const dom = editor.view?.nodeDOM(pos) as HTMLElement | null
      dom?.scrollIntoView({ block: 'start', behavior: 'smooth' })
    },
    askName,
    currentPath: () => currentPath,
    openHit: (file, query) => {
      if (file === currentPath) return openFind(false, query)
      pendingFind = { path: file, query }
      api.openPath(file)
    },
  },
  (tab) => {
    api.patchSettings({ sidebarTab: tab })
    if (tab === 'outline') refreshDerived()
  },
)
sidebar.searchOptions = () => findOpts

async function setFolder(folder: string | null) {
  sidebarFolder = folder
  await sidebar.setFolder(folder)
}

function setSidebar(show: boolean, tab?: SidebarTab) {
  sidebarEl.hidden = !show
  if (tab) sidebar.showTab(tab)
  if (show) refreshDerived()
}

// 拖拽调整宽度
$('resizer').addEventListener('mousedown', (e) => {
  e.preventDefault()
  const move = (ev: MouseEvent) => {
    const w = Math.min(520, Math.max(160, ev.clientX))
    root.style.setProperty('--sidebar-width', `${w}px`)
  }
  const up = (ev: MouseEvent) => {
    window.removeEventListener('mousemove', move)
    window.removeEventListener('mouseup', up)
    api.patchSettings({ sidebarWidth: Math.min(520, Math.max(160, ev.clientX)) })
  }
  window.addEventListener('mousemove', move)
  window.addEventListener('mouseup', up)
})

// ---------- 源码模式 ----------

function setSourceMode(on: boolean, reload = true) {
  if (on === sourceMode) return
  if (on) {
    source.value = markdown()
    sourceOriginal = source.value
    source.hidden = false
    scroller.hidden = true
    $('mode-badge').textContent = '源码模式'
    sourceMode = true
    source.focus()
  } else {
    sourceMode = false
    source.hidden = true
    scroller.hidden = false
    $('mode-badge').textContent = ''
    if (reload && source.value !== sourceOriginal) {
      editor.load(source.value).then(() => {
        baseline = editor.markdown()
        loadedAt = performance.now()
        refreshDerived()
        editor.focus()
      })
    } else if (reload) editor.focus()
  }
  updateStats()
}
let sourceOriginal = ''

source.addEventListener('input', () => markChanged())
source.addEventListener('select', updateStats)
source.addEventListener('keyup', updateStats)
source.addEventListener('keydown', (e) => {
  if (e.key === 'Tab') {
    e.preventDefault()
    document.execCommand('insertText', false, '  ')
  }
})

// ---------- 查找替换 ----------

const findBar = $('findbar')
const findInput = $<HTMLInputElement>('find-input')
const replaceInput = $<HTMLInputElement>('replace-input')

const findOpts: FindOptions = { caseSensitive: false, wholeWord: false, regex: false }
const OPT_BUTTONS: [string, keyof FindOptions][] = [
  ['find-case', 'caseSensitive'],
  ['find-word', 'wholeWord'],
  ['find-regex', 'regex'],
]
for (const [id, key] of OPT_BUTTONS) {
  $(id).addEventListener('click', () => {
    findOpts[key] = !findOpts[key]
    $(id).classList.toggle('on', findOpts[key])
    runFind()
    findInput.focus()
    if (!sidebarEl.hidden && sidebar.tab === 'search') sidebar.runSearch()
  })
}

function openFind(withReplace: boolean, query?: string) {
  if (sourceMode) setSourceMode(false)
  findBar.hidden = false
  findBar.classList.toggle('with-replace', withReplace)
  const sel = editor.selectedText()
  if (query !== undefined) findInput.value = query
  else if (sel && !sel.includes('\n')) findInput.value = sel
  findInput.focus()
  findInput.select()
  runFind()
}

function closeFind() {
  if (findBar.hidden) return
  findBar.hidden = true
  const v = editor.view
  if (v) finder.search(v, '')
}

function runFind(current = 0) {
  const v = editor.view
  if (!v) return
  finder.search(v, findInput.value, findOpts, current)
  updateFindCount()
}

function updateFindCount() {
  const v = editor.view
  if (!v || !findInput.value) return ($('find-count').textContent = '')
  const s = finder.state(v)
  $('find-count').textContent = s.error || (s.matches.length ? `${s.current + 1}/${s.matches.length}` : '无结果')
}

const stepFind = (d: number) => {
  const v = editor.view
  if (!v) return
  finder.step(v, d)
  updateFindCount()
}

findInput.addEventListener('input', () => runFind())
findInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') stepFind(e.shiftKey ? -1 : 1)
  if (e.key === 'Escape') {
    closeFind()
    editor.focus()
  }
})
replaceInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('replace-one').click()
  if (e.key === 'Escape') closeFind()
})
$('find-next').addEventListener('click', () => stepFind(1))
$('find-prev').addEventListener('click', () => stepFind(-1))
$('find-close').addEventListener('click', () => {
  closeFind()
  editor.focus()
})
$('replace-one').addEventListener('click', () => {
  const v = editor.view
  if (!v) return
  finder.replaceCurrent(v, replaceInput.value)
  updateFindCount()
})
$('replace-all').addEventListener('click', () => {
  const v = editor.view
  if (!v) return
  const n = finder.replaceAll(v, replaceInput.value)
  updateFindCount()
  if (n) $('find-count').textContent = `已替换 ${n} 处`
})

// ---------- 快速打开 ----------

const palette = new Palette((file) => api.openPath(file))
const quickOpen = () =>
  palette.show(sidebarFolder, currentPath, () => (sourceMode ? source.focus() : editor.focus()))

// ---------- 弹窗 ----------

const modal = $('modal')
const nameForm = $<HTMLFormElement>('name-form')
const prefsForm = $<HTMLFormElement>('prefs-form')

function closeModal() {
  modal.hidden = true
  nameForm.hidden = true
  prefsForm.hidden = true
}

function askName(title: string, value: string): Promise<string | null> {
  return new Promise((resolve) => {
    const input = $<HTMLInputElement>('name-input')
    $('name-title').textContent = title
    input.value = value
    modal.hidden = false
    nameForm.hidden = false
    input.focus()
    input.select()
    const done = (v: string | null) => {
      nameForm.onsubmit = null
      $('name-cancel').onclick = null
      closeModal()
      resolve(v)
    }
    nameForm.onsubmit = (e) => {
      e.preventDefault()
      done(input.value.trim() || null)
    }
    $('name-cancel').onclick = () => done(null)
  })
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !modal.hidden) {
    if (!nameForm.hidden) $('name-cancel').click()
    else closeModal()
  }
})

function openPrefs() {
  const sel = $<HTMLSelectElement>('pref-theme')
  sel.replaceChildren(...themeList.map(([id, label]) => new Option(label, id, false, id === settings.theme)))
  $<HTMLInputElement>('pref-font-size').value = String(settings.fontSize)
  $<HTMLInputElement>('pref-line-width').value = String(settings.lineWidth)
  $<HTMLInputElement>('pref-font-family').value = settings.fontFamily
  $<HTMLInputElement>('pref-auto-save').checked = settings.autoSave
  $<HTMLSelectElement>('pref-uploader').value = settings.imageUploader
  $<HTMLInputElement>('pref-picgo-url').value = settings.picgoUrl
  $<HTMLInputElement>('pref-upload-cmd').value = settings.uploadCommand
  $<HTMLSelectElement>('pref-image-align').value = settings.imageAlign
  $<HTMLInputElement>('pref-pdf-header').value = settings.pdfHeader
  $<HTMLInputElement>('pref-pdf-footer').value = settings.pdfFooter
  $<HTMLInputElement>('pref-pdf-pages').checked = settings.pdfPageNumbers
  $<HTMLInputElement>('pref-spellcheck').checked = settings.spellcheck
  $<HTMLInputElement>('pref-restore-session').checked = settings.restoreSession
  syncUploaderRows()
  modal.hidden = false
  prefsForm.hidden = false
}

function syncUploaderRows() {
  const v = $<HTMLSelectElement>('pref-uploader').value
  $('row-picgo').hidden = v !== 'picgo'
  $('row-cmd').hidden = v !== 'command'
}
$('pref-uploader').addEventListener('change', (e) => {
  syncUploaderRows()
  api.patchSettings({ imageUploader: (e.target as HTMLSelectElement).value as Settings['imageUploader'] })
})
$('pref-picgo-url').addEventListener('change', (e) => api.patchSettings({ picgoUrl: (e.target as HTMLInputElement).value.trim() }))
$('pref-upload-cmd').addEventListener('change', (e) => api.patchSettings({ uploadCommand: (e.target as HTMLInputElement).value.trim() }))
$('pref-image-align').addEventListener('change', (e) => api.patchSettings({ imageAlign: (e.target as HTMLSelectElement).value as Settings['imageAlign'] }))
$('pref-pdf-header').addEventListener('change', (e) => api.patchSettings({ pdfHeader: (e.target as HTMLInputElement).value.trim() }))
$('pref-pdf-footer').addEventListener('change', (e) => api.patchSettings({ pdfFooter: (e.target as HTMLInputElement).value.trim() }))
$('pref-pdf-pages').addEventListener('change', (e) => api.patchSettings({ pdfPageNumbers: (e.target as HTMLInputElement).checked }))
$('pref-spellcheck').addEventListener('change', (e) => api.patchSettings({ spellcheck: (e.target as HTMLInputElement).checked }))
$('pref-restore-session').addEventListener('change', (e) => api.patchSettings({ restoreSession: (e.target as HTMLInputElement).checked }))
prefsForm.addEventListener('submit', (e) => e.preventDefault())
$('prefs-close').addEventListener('click', closeModal)
$('pref-theme').addEventListener('change', (e) => api.patchSettings({ theme: (e.target as HTMLSelectElement).value }))
$('pref-font-size').addEventListener('change', (e) => {
  const n = Number((e.target as HTMLInputElement).value)
  if (n >= 12 && n <= 28) api.patchSettings({ fontSize: n })
})
$('pref-line-width').addEventListener('change', (e) => {
  const n = Number((e.target as HTMLInputElement).value)
  if (n >= 480 && n <= 1600) api.patchSettings({ lineWidth: n })
})
$('pref-font-family').addEventListener('change', (e) => api.patchSettings({ fontFamily: (e.target as HTMLInputElement).value.trim() }))
$('pref-auto-save').addEventListener('change', (e) => api.patchSettings({ autoSave: (e.target as HTMLInputElement).checked }))

// ---------- 设置 / 主题 ----------

const dark = matchMedia('(prefers-color-scheme: dark)')

async function applySettings(s: Settings) {
  const prevTheme = settings?.theme
  settings = s
  root.dataset.imageAlign = s.imageAlign
  root.style.setProperty('--font-size', `${s.fontSize}px`)
  root.style.setProperty('--line-width', `${s.lineWidth}px`)
  root.style.setProperty('--sidebar-width', `${s.sidebarWidth}px`)
  if (s.fontFamily) root.style.setProperty('--font-family', s.fontFamily)
  else root.style.removeProperty('--font-family')

  if (s.theme !== prevTheme) {
    const custom = s.theme.startsWith('custom:')
    $('custom-theme').textContent = custom ? await api.themeCss(s.theme) : ''
  }
  root.dataset.theme = s.theme === 'system' ? (dark.matches ? 'dark' : 'light') : s.theme.startsWith('custom:') ? 'light' : s.theme
}
dark.addEventListener('change', () => settings && applySettings(settings))

// ---------- 命令分发 ----------

// ---------- 演示 ----------

const presenter = new Presenter(() => {
  api.setFullScreen(false)
  if (sourceMode) source.focus()
  else editor.focus()
})

async function present() {
  if (presenter.active) return presenter.stop()
  const md = markdown()
  const dark = root.dataset.theme === 'dark' || root.dataset.theme === 'night'
  const deck = await api.renderSlides(md, await renderAllMermaid(md, dark))
  api.setFullScreen(true)
  presenter.start(deck, editor.baseUrl)
}

async function exportDoc(kind: 'html' | 'pdf' | 'docx') {
  const md = markdown()
  // Word 由 pandoc 转换，保留 mermaid 代码块原样
  await api.exportDoc(kind, md, kind === 'docx' ? {} : await renderAllMermaid(md))
}

api.on('cmd', async (name, arg) => {
  switch (name) {
    case 'save': return save(false)
    case 'save-as': return save(true)
    case 'export-html': return exportDoc('html')
    case 'export-pdf': return exportDoc('pdf')
    case 'export-docx': return exportDoc('docx')
    case 'find': return openFind(false)
    case 'replace': return openFind(true)
    case 'find-next':
    case 'find-prev':
      if (findBar.hidden || !findInput.value) return openFind(false)
      return stepFind(name === 'find-next' ? 1 : -1)
    case 'present': return present()
    case 'preferences': return openPrefs()
    case 'toggle-sidebar': {
      const show = !!sidebarEl.hidden
      setSidebar(show)
      return void api.patchSettings({ sidebar: show })
    }
    case 'quick-open': return palette.active ? palette.close() : quickOpen()
    case 'search-folder': {
      setSidebar(true)
      sidebar.focusSearch(editor.selectedText().split('\n')[0] || undefined)
      return void api.patchSettings({ sidebar: true, sidebarTab: 'search' })
    }
    case 'sidebar-outline':
    case 'sidebar-files':
    case 'sidebar-search': {
      const tab = name.slice(8) as SidebarTab
      setSidebar(true, tab)
      return void api.patchSettings({ sidebar: true, sidebarTab: tab })
    }
    case 'toggle-source': return setSourceMode(!sourceMode)
    case 'toggle-focus': return void document.body.classList.toggle('focus-mode')
    case 'toggle-typewriter': {
      viewModes.typewriter = !viewModes.typewriter
      document.body.classList.toggle('typewriter', viewModes.typewriter)
      return
    }
    case 'replace-image': {
      const { from, to } = arg as { from: string; to: string }
      if (!sourceMode && editor.replaceImageSrc(from, to)) markChanged()
      return
    }
    case 'upload-images': {
      const md = await api.uploadImages(markdown())
      if (md === null) return
      if (sourceMode) source.value = md
      else {
        await editor.load(md)
        baseline = editor.markdown()
        loadedAt = performance.now()
      }
      markChanged()
      return
    }
    case 'insert-image': {
      if (sourceMode) return
      const ref = await api.pickImage()
      if (ref) editor.insertImage(ref)
      return
    }
    default:
      if (!sourceMode) editor.run(name, arg)
  }
})

api.on('file:open', (info) => load(info))
api.on('file:request-save', (saveAs) => save(saveAs))
api.on('settings:changed', (s) => applySettings(s))
api.on('folder:set', (folder) => {
  setSidebar(true, 'files')
  api.patchSettings({ sidebar: true, sidebarTab: 'files', lastFolder: folder })
  setFolder(folder)
})
api.on('doc:path', (p) => {
  currentPath = p.path
  editor.baseUrl = p.baseUrl
  if (!p.path) {
    // 文件被删除：内容保留为未命名文档
    dirty = true
    revision++
  }
  if (p.folder && p.folder !== sidebarFolder) setFolder(p.folder)
  else sidebar.refreshFiles()
})

// 把 .md 文件拖进窗口：打开它（图片的拖入由编辑器插件处理）
window.addEventListener(
  'dragover',
  (e) => e.preventDefault(),
  true,
)
window.addEventListener(
  'drop',
  (e) => {
    const files = [...(e.dataTransfer?.files ?? [])]
    const md = files.find((f) => /\.(md|markdown|mdown|txt)$/i.test(f.name))
    if (!md) return
    e.preventDefault()
    e.stopPropagation()
    api.openPath(api.pathForFile(md))
  },
  true,
)

// ---------- 启动 ----------

;(async () => {
  const boot = await api.ready()
  themeList = boot.themes
  root.dataset.platform = boot.platform
  await applySettings(boot.settings)
  setSidebar(boot.settings.sidebar, boot.settings.sidebarTab)
  await load(boot.init ?? { path: null, content: '', reload: false, folder: boot.settings.lastFolder, baseUrl: null })
  if (boot.settings.sidebarTab === 'files' || boot.settings.sidebar) refreshDerived()
})()
