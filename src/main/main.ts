import { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, Menu, MenuItemConstructorOptions, nativeTheme, screen, session, shell } from 'electron'
import { promises as fs, watch, FSWatcher } from 'fs'
import { randomUUID } from 'crypto'
import path from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import { writeFileAtomic } from './atomic'
import { chooseEncoding, decodeChosen, decodeTextAs, encodeText, Encoding, encodingLabel, ENCODINGS, FileEncoding, UTF8 } from './encoding'
import { renderDocxBuiltin } from './docx'
import { History } from './history'
import { renderWechat } from './wechat'
import { cancelInstall, checkForUpdates, installIfPending, scheduleUpdateCheck } from './updater'
import { renderBody, renderDocx, renderHtml, renderPdf } from './export'
import { splitSlides } from './slides'
import { isImage, mentions, searchable } from './imageclean'
import { assetsDirName, docBaseUrl, findTempImages, relativeAssetRef } from './paths'
import { uploadEnabled, uploadFile, uploadLocalImages } from './uploader'
import { getSettings, loadSettings, patchSettings, Settings } from './settings'
import { addRecent, flushSession, getBounds, getEncoding, getFolds, getRecent, getScroll, getSessionFiles, loadSession, moveEntries, removeRecent, setBounds, setEncoding, setFolds, setScroll, setSessionFiles } from './session'
import { buildMatcher, FindOptions, searchLines } from './textsearch'

interface DocInit {
  path?: string
  content?: string
  dirty?: boolean
}

interface Doc {
  win: BrowserWindow
  path: string | null
  dirty: boolean
  folder: string | null
  /** 最近一次由本应用读到/写入的磁盘内容，用来识别外部修改 */
  lastContent: string | null
  /** 文件的编码，保存时按它写回 */
  encoding: FileEncoding
  /** 正在转换编码：下一次保存改用它 */
  convertTo: FileEncoding | null
  /** 磁盘上的内容是本应用写下的（否则是打开时就有的，或外部改的） */
  ownWrite: boolean
  /** 磁盘上这份内容值得留底（手动保存过、打开时就有、外部改的），下次覆盖前一定进历史版本 */
  keepNext: boolean
  watcher: FSWatcher | null
  recoveryId: string
  init: DocInit | null
  closing: boolean
  askingExternal: boolean
  /** 正在处理关闭（保存或询问中），期间重复的关闭请求忽略 */
  closePending: boolean
  pendingSave: ((ok: boolean) => void) | null
}

const docs = new Map<number, Doc>()
const BUILTIN_THEMES = [
  ['system', '跟随系统（Typora / 夜间）'],
  ['typora', 'Typora'],
  ['light', '浅色'],
  ['dark', '深色'],
  ['github', 'GitHub'],
  ['paper', '纸张'],
  ['night', '夜间'],
]
const DARK_THEMES = new Set(['dark', 'night'])

const recoveryDir = () => path.join(app.getPath('userData'), 'recovery')
const tmpImageDir = () => path.join(app.getPath('userData'), 'tmp-images')
const themeDir = () => path.join(app.getPath('userData'), 'themes')
const history = new History(() => path.join(app.getPath('userData'), 'history'))
const isMd = (f: string) => /\.(md|markdown|mdown|txt)$/i.test(f)

/** 读文本文件：自动识别编码，用户指定过的按指定的来 */
const readText = async (file: string) => decodeChosen(await fs.readFile(file), getEncoding(file))

const docOf = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => docs.get(e.sender.id)
const focusedDoc = () => {
  const w = BrowserWindow.getFocusedWindow()
  return w ? docs.get(w.webContents.id) : undefined
}

// ---------- 标题 / 状态 ----------

function updateTitle(doc: Doc) {
  const name = doc.path ? path.basename(doc.path) : '未命名'
  doc.win.setTitle(`${doc.dirty ? '● ' : ''}${name}`)
  send(doc, 'doc:title', name, doc.dirty)
  if (process.platform === 'darwin') {
    doc.win.setRepresentedFilename(doc.path ?? '')
    doc.win.setDocumentEdited(doc.dirty)
  }
}

function send(doc: Doc, channel: string, ...args: unknown[]) {
  if (!doc.win.isDestroyed()) doc.win.webContents.send(channel, ...args)
}

function isBlank(doc: Doc) {
  return !doc.path && !doc.dirty && !doc.init?.content
}

// ---------- 恢复文件 ----------

async function writeRecovery(doc: Doc, content: string) {
  await fs.mkdir(recoveryDir(), { recursive: true })
  await writeFileAtomic(path.join(recoveryDir(), `${doc.recoveryId}.md`), content)
}

const removeRecovery = (doc: Doc) =>
  fs.unlink(path.join(recoveryDir(), `${doc.recoveryId}.md`)).catch(() => {})

// ---------- 文件监视（外部修改检测） ----------

function unwatch(doc: Doc) {
  doc.watcher?.close()
  doc.watcher = null
}

function startWatch(doc: Doc) {
  unwatch(doc)
  if (!doc.path) return
  let timer: NodeJS.Timeout | undefined
  try {
    doc.watcher = watch(doc.path, () => {
      clearTimeout(timer)
      timer = setTimeout(() => onExternalChange(doc), 300)
    })
    doc.watcher.on('error', () => unwatch(doc))
  } catch {
    // 文件暂时不可监视（如被删除），忽略
  }
}

/** 覆盖文件之前，把它现在的内容留进历史版本。留底失败不影响保存 */
async function keepHistory(file: string, next: Buffer, force: boolean) {
  if (!getSettings().history) return
  try {
    const [old, stat] = await Promise.all([fs.readFile(file), fs.stat(file)])
    if (!old.equals(next)) await history.add(file, old, stat.mtimeMs, force)
  } catch {
    // 文件还不存在，或应用数据目录写不进去
  }
}

/** 从磁盘重新载入，丢弃编辑器里的改动 */
function reload(doc: Doc, disk: { text: string; encoding: FileEncoding }) {
  // 被外部程序覆盖掉的那一版，我们手里还有：留底
  if (getSettings().history && doc.path && doc.lastContent !== null && !doc.encoding.lossy && disk.text !== doc.lastContent) {
    history.add(doc.path, encodeText(doc.lastContent, doc.encoding).bytes, Date.now(), doc.ownWrite).catch(() => {})
  }
  doc.ownWrite = false
  doc.keepNext = true // 别处写下的内容，第一次覆盖前一定留底
  doc.lastContent = disk.text
  doc.encoding = disk.encoding
  doc.dirty = false
  updateTitle(doc)
  send(doc, 'file:open', fileInfo(doc, disk.text, true))
}

/**
 * 文件被外部改过、编辑器里又有未保存的改动：问用户留哪一份。
 * 询问期间 saveDoc 一律不写盘，否则弹窗使窗口失焦触发的自动保存会抢先覆盖外部版本。
 * 返回 null 表示已有询问在进行，或文件已读不到。
 */
async function askExternal(doc: Doc): Promise<'reload' | 'keep' | null> {
  if (doc.askingExternal || !doc.path) return null
  doc.askingExternal = true
  const file = doc.path
  try {
    const seen = await readText(file)
    const r = await dialog.showMessageBox(doc.win, {
      type: 'warning',
      message: `“${path.basename(file)}”已被其他程序修改`,
      detail: '重新载入会丢弃编辑器中尚未保存的改动；保留我的版本会在保存时覆盖对方的修改。',
      buttons: ['重新载入', '保留我的版本'],
      defaultId: 1,
      cancelId: 1,
    })
    if (doc.win.isDestroyed() || doc.path !== file) return null
    if (r.response === 0) {
      reload(doc, await readText(file)) // 询问期间可能又变了，取最新的
      return 'reload'
    }
    doc.lastContent = seen.text // 用户已知情，之后保存不再为这一版询问
    doc.keepNext = true // 但对方的版本要留底
    return 'keep'
  } catch {
    return null
  } finally {
    doc.askingExternal = false
  }
}

/** 询问后选择保留时，补上被拦下的自动保存 */
async function resolveExternal(doc: Doc) {
  if ((await askExternal(doc)) === 'keep' && doc.dirty && getSettings().autoSave) await requestSave(doc, false, true)
}

async function onExternalChange(doc: Doc) {
  if (!doc.path || doc.win.isDestroyed()) return
  let disk: Awaited<ReturnType<typeof readText>>
  try {
    disk = await readText(doc.path)
  } catch {
    return
  }
  startWatch(doc) // 原子写入会让旧 watcher 失效，重新挂上
  if (disk.text === doc.lastContent) return
  if (doc.dirty) await resolveExternal(doc)
  else reload(doc, disk)
}

/** 写盘前核对：磁盘内容还是我们上次读到/写下的那份才能直接覆盖 */
async function canOverwrite(doc: Doc, silent: boolean): Promise<boolean> {
  if (doc.askingExternal) return false
  try {
    if (doc.lastContent === null || (await readText(doc.path!)).text === doc.lastContent) return true
  } catch {
    return true // 文件已不存在，照常写出
  }
  if (!silent) return (await askExternal(doc)) === 'keep'
  // 正在关闭窗口时不在这里问，静默保存失败后会走“是否保存”
  if (!doc.closePending) resolveExternal(doc)
  return false
}

// ---------- 打开 / 保存 ----------

function fileInfo(doc: Doc, content: string, reload = false) {
  return {
    path: doc.path,
    content,
    reload,
    // 重新载入（外部修改）时保持当前位置；新打开时回到上次读到的地方
    scroll: doc.path && !reload ? getScroll(doc.path) : 0,
    folder: doc.folder,
    baseUrl: doc.path ? docBaseUrl(doc.path) : null,
    encoding: doc.path ? encodingLabel(doc.encoding) : '',
    folds: doc.path ? getFolds(doc.path) : [],
  }
}

function isUnder(file: string, dir: string) {
  const rel = path.relative(dir, file)
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel)
}

async function loadInto(doc: Doc, file: string) {
  const { text: content, encoding } = await readText(file)
  doc.path = file
  doc.encoding = encoding
  doc.dirty = false
  doc.lastContent = content
  doc.ownWrite = false
  doc.keepNext = true // 别处写下的内容，第一次覆盖前一定留底
  doc.init = null
  if (!doc.folder || !isUnder(file, doc.folder)) doc.folder = path.dirname(file)
  startWatch(doc)
  updateTitle(doc)
  app.addRecentDocument(file)
  addRecent(file)
  removeRecovery(doc)
  send(doc, 'file:open', fileInfo(doc, content))
}

/** 询问是否丢弃当前未保存内容。返回 true 表示可以继续（已保存或选择不保存）。 */
async function confirmDiscard(doc: Doc): Promise<boolean> {
  if (!doc.dirty) return true
  const name = doc.path ? path.basename(doc.path) : '未命名'
  const r = await dialog.showMessageBox(doc.win, {
    type: 'warning',
    message: `是否保存对“${name}”的更改？`,
    detail: '如果不保存，你的更改将会丢失。',
    buttons: ['保存', '不保存', '取消'],
    defaultId: 0,
    cancelId: 2,
  })
  if (r.response === 2) return false
  if (r.response === 1) return true
  return requestSave(doc, false, false)
}

/** 让渲染进程保存当前内容。timeout 毫秒内没有结果按失败处理（渲染进程卡死时不至于一直等） */
function requestSave(doc: Doc, saveAs: boolean, silent: boolean, timeout = 0): Promise<boolean> {
  if (doc.win.isDestroyed() || doc.win.webContents.isCrashed()) return Promise.resolve(false)
  doc.pendingSave?.(false)
  return new Promise<boolean>((resolve) => {
    let timer: NodeJS.Timeout | undefined
    const done = (ok: boolean) => {
      clearTimeout(timer)
      if (doc.pendingSave === done) doc.pendingSave = null
      resolve(ok)
    }
    doc.pendingSave = done
    if (timeout) timer = setTimeout(() => done(false), timeout)
    send(doc, 'file:request-save', saveAs, silent)
  })
}
async function openPathInto(doc: Doc, file: string) {
  if (doc.path === file) return
  if (!(await confirmDiscard(doc))) return
  try {
    await loadInto(doc, file)
  } catch (err) {
    dialog.showErrorBox('无法打开文件', String(err))
  }
}

/** 菜单“打开”/双击文件：优先复用空白窗口，已打开的文件直接聚焦 */
async function openFileSmart(file: string) {
  for (const d of docs.values()) {
    if (d.path === file) {
      d.win.focus()
      return
    }
  }
  const blank = [...docs.values()].find(isBlank)
  if (blank) {
    blank.win.focus()
    await openPathInto(blank, file)
  } else {
    await createWindow({ path: file })
  }
}

async function pickAndOpen() {
  const r = await dialog.showOpenDialog({
    filters: [{ name: 'Markdown', extensions: ['md', 'markdown', 'mdown', 'txt'] }],
    properties: ['openFile', 'multiSelections'],
  })
  if (r.canceled) return
  for (const f of r.filePaths) await openFileSmart(f)
}

/** 未命名文档里粘贴的图片在临时目录，首次保存时迁移到 xxx.assets 并改写引用 */
async function migrateImages(content: string, doc: Doc, oldPath: string | null): Promise<string> {
  const target = doc.path!
  const assets = path.join(path.dirname(target), assetsDirName(target))

  // 另存为到新位置：把旧的 assets 目录一并带过去
  if (oldPath && oldPath !== target) {
    const oldAssets = path.join(path.dirname(oldPath), assetsDirName(oldPath))
    try {
      await fs.cp(oldAssets, assets, { recursive: true, force: false, errorOnExist: false })
      const from = encodeURIComponent(assetsDirName(oldPath)) + '/'
      const to = encodeURIComponent(assetsDirName(target)) + '/'
      content = content.split(from).join(to)
    } catch {
      // 旧目录不存在则无需迁移
    }
  }

  for (const url of findTempImages(content, tmpImageDir())) {
    const src = fileURLToPath(url)
    const name = path.basename(src)
    try {
      await fs.mkdir(assets, { recursive: true })
      await fs.copyFile(src, path.join(assets, name))
      content = content.split(url).join(relativeAssetRef(target, name))
    } catch {
      // 临时文件丢失就保留原引用
    }
  }
  return content
}

/** 刚写下的内容如果下次会被认错编码（短文件常见），现在就记住正确的 */
function rememberEncoding(file: string, bytes: Buffer, content: string, name: Encoding) {
  if (name !== 'utf8') {
    if (decodeChosen(bytes, getEncoding(file)).text !== content) setEncoding(file, chooseEncoding(bytes, name))
  } else if (getEncoding(file)?.overUtf8) setEncoding(file, undefined) // 已转成 UTF-8，原来的指定作废
}

/** 保存成功时返回实际写入的内容（图片迁移可能改写了引用），失败或取消返回 null */
async function saveDoc(doc: Doc, content: string, saveAs: boolean, silent: boolean): Promise<string | null> {
  const oldPath = doc.path
  if (doc.path && !saveAs) {
    if (!(await canOverwrite(doc, silent))) return null
    if (doc.encoding.lossy) {
      // 打开时就有认不出的字节，写回去等于毁掉原文：自动保存不动它，手动保存由用户决定
      if (silent) return null
      const r = await dialog.showMessageBox(doc.win, {
        type: 'warning',
        message: `无法识别“${path.basename(doc.path)}”的文字编码`,
        detail: '显示为“�”的内容已经丢失，覆盖原文件后无法找回。建议另存为新文件，保留原文件。',
        buttons: ['另存为…', '覆盖原文件', '取消'],
        defaultId: 0,
        cancelId: 2,
      })
      if (r.response === 2) return null
      saveAs = r.response === 0
    }
  }
  if (!doc.path || saveAs) {
    if (silent && !doc.path) return null
    const r = await dialog.showSaveDialog(doc.win, {
      defaultPath: doc.path ?? path.join(doc.folder ?? app.getPath('documents'), '未命名.md'),
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    })
    if (r.canceled || !r.filePath) return null
    doc.path = r.filePath
    if (!doc.folder || !isUnder(doc.path, doc.folder)) doc.folder = path.dirname(doc.path)
  }
  let bytes: Buffer
  try {
    content = await migrateImages(content, doc, oldPath)
    const out = encodeText(content, doc.convertTo ?? doc.encoding)
    bytes = out.bytes
    await keepHistory(doc.path, bytes, saveAs || doc.keepNext || doc.encoding.lossy)
    await writeFileAtomic(doc.path, bytes)
    doc.encoding = out.encoding
    rememberEncoding(doc.path, bytes, content, out.encoding.name)
  } catch (err) {
    doc.path = oldPath
    dialog.showErrorBox('保存失败', String(err))
    return null
  }
  doc.lastContent = decodeChosen(bytes, getEncoding(doc.path)).text // 与之后从磁盘读到的一致，避免误判为外部修改
  doc.ownWrite = true
  doc.keepNext = !silent // 手动保存是用户认可的一版
  doc.dirty = false
  startWatch(doc)
  updateTitle(doc)
  removeRecovery(doc)
  app.addRecentDocument(doc.path)
  addRecent(doc.path)
  send(doc, 'doc:path', { path: doc.path, baseUrl: docBaseUrl(doc.path), folder: doc.folder, encoding: encodingLabel(doc.encoding) })
  return content
}

// ---------- 手动选择编码 ----------

/** 自动识别认错时，按用户指定的编码重新读一遍磁盘上的文件 */
async function reopenWith(doc: Doc, name: Encoding) {
  if (!doc.path || doc.askingExternal) return
  const file = doc.path
  // 询问期间不写盘：弹窗使窗口失焦会触发自动保存，把认错的内容写回去
  doc.askingExternal = true
  let go = true
  try {
    const bytes = await fs.readFile(file)
    const lossy = decodeTextAs(bytes, name).encoding.lossy
    const label = ENCODINGS.find(([n]) => n === name)![1]
    if (lossy || doc.dirty) {
      const r = await dialog.showMessageBox(doc.win, {
        type: 'warning',
        message: lossy ? `这个文件不是有效的 ${label} 文本` : `用 ${label} 重新打开？`,
        detail: [lossy && '有些字节无法识别，会显示为“�”，也不会自动保存。', doc.dirty && '尚未保存的改动会丢失。'].filter(Boolean).join('\n'),
        buttons: ['重新打开', '取消'],
        defaultId: lossy ? 1 : 0,
        cancelId: 1,
      })
      go = r.response === 0
    }
    if (go && !doc.win.isDestroyed() && doc.path === file) {
      const now = await fs.readFile(file)
      setEncoding(file, chooseEncoding(now, name))
      const { text, encoding } = decodeTextAs(now, name)
      Object.assign(doc, { lastContent: text, encoding, dirty: false, ownWrite: false, keepNext: true })
      updateTitle(doc)
      send(doc, 'file:open', fileInfo(doc, text, true))
    }
  } catch (err) {
    dialog.showErrorBox('无法重新打开', String(err))
  } finally {
    doc.askingExternal = false
  }
  if (!go && doc.dirty && getSettings().autoSave) await requestSave(doc, false, true)
}

async function convertToUtf8(doc: Doc) {
  if (!doc.path || doc.encoding.lossy) return
  doc.convertTo = { ...UTF8 }
  doc.keepNext = true // 转换前的原始字节留进历史版本
  try {
    await requestSave(doc, false, false)
  } finally {
    doc.convertTo = null
  }
}

function encodingItems(doc: Doc | undefined): MenuItemConstructorOptions[] {
  const e = doc?.path ? doc.encoding : null
  return [
    {
      label: '用其他编码重新打开',
      enabled: !!e,
      submenu: ENCODINGS.map(([name, label]) => ({
        label,
        type: 'checkbox' as const,
        checked: !!e && !e.lossy && e.name === name,
        click: () => doc && reopenWith(doc, name),
      })),
    },
    {
      label: '转换为 UTF-8',
      enabled: !!e && !e.lossy && (e.name !== 'utf8' || e.bom),
      click: () => doc && convertToUtf8(doc),
    },
  ]
}

ipcMain.on('encoding:menu', (e) => {
  const doc = docOf(e)
  if (doc?.path) Menu.buildFromTemplate(encodingItems(doc)).popup({ window: doc.win })
})

// ---------- IPC ----------

ipcMain.handle('app:ready', async (e) => {
  const doc = docOf(e)
  const init = doc?.init ?? null
  if (doc) doc.init = null
  return {
    settings: getSettings(),
    themes: await listThemes(),
    platform: process.platform,
    init: doc && init ? { ...fileInfo(doc, init.content ?? ''), dirty: !!init.dirty } : null,
  }
})

ipcMain.handle('file:save', async (e, content: string, saveAs: boolean, silent: boolean) => {
  const doc = docOf(e)
  if (!doc) return null
  return saveDoc(doc, content, saveAs, silent)
})

// 渲染进程处理完 file:request-save 后回报：ok 表示内容已全部落盘
ipcMain.on('file:save-done', (e, ok: boolean) => docOf(e)?.pendingSave?.(ok))

ipcMain.on('doc:dirty', (e, dirty: boolean) => {
  const doc = docOf(e)
  if (!doc || doc.dirty === dirty) return
  doc.dirty = dirty
  updateTitle(doc)
})

ipcMain.on('doc:scroll', (e, top: number) => {
  const doc = docOf(e)
  if (doc?.path) setScroll(doc.path, top)
})

ipcMain.on('doc:folds', (e, keys: string[]) => {
  const doc = docOf(e)
  if (doc?.path) setFolds(doc.path, keys)
})

ipcMain.on('doc:recovery', (e, content: string) => {
  const doc = docOf(e)
  if (doc && !doc.path && doc.dirty) writeRecovery(doc, content).catch(() => {})
})

ipcMain.handle('file:open-path', (e, file: string) => {
  const doc = docOf(e)
  return doc ? openPathInto(doc, file) : undefined
})

ipcMain.handle('dir:read', async (_e, dir: string) => {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true })
    return entries
      .filter((d) => !d.name.startsWith('.') && d.name !== 'node_modules')
      .filter((d) => d.isDirectory() ? !d.name.endsWith('.assets') : isMd(d.name))
      .map((d) => ({ name: d.name, path: path.join(dir, d.name), isDir: d.isDirectory() }))
      .sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name, 'zh'))
  } catch {
    return []
  }
})

const SKIP_DIR = (name: string) => name.startsWith('.') || name === 'node_modules' || name.endsWith('.assets')

/** 递归列出文件夹下的 Markdown 文件（限制深度与数量，避免误开到家目录时卡住） */
async function walkMarkdown(root: string, limit = 5000): Promise<string[]> {
  const out: string[] = []
  const visit = async (dir: string, depth: number) => {
    if (depth > 8 || out.length >= limit) return
    let entries: import('fs').Dirent[]
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const d of entries) {
      if (out.length >= limit) return
      const full = path.join(dir, d.name)
      if (d.isDirectory()) {
        if (!SKIP_DIR(d.name)) await visit(full, depth + 1)
      } else if (isMd(d.name) && !d.name.startsWith('.')) out.push(full)
    }
  }
  await visit(root, 0)
  return out
}

ipcMain.handle('files:list', async (_e, root: string | null) => {
  const recent: string[] = []
  for (const f of getRecent()) {
    if (await fs.access(f).then(() => true, () => false)) recent.push(f)
    else removeRecent(f)
  }
  return { recent, files: root ? await walkMarkdown(root) : [] }
})

ipcMain.handle('files:search', async (_e, root: string, query: string, opts: FindOptions) => {
  let re: RegExp | null
  try {
    re = buildMatcher(query, opts)
  } catch {
    return { error: '正则有误', results: [], truncated: false }
  }
  if (!re) return { error: '', results: [], truncated: false }
  const results: { path: string; hits: ReturnType<typeof searchLines> }[] = []
  let total = 0
  let truncated = false
  for (const file of await walkMarkdown(root)) {
    if (total >= 1000) {
      truncated = true
      break
    }
    let content: string
    try {
      const st = await fs.stat(file)
      if (st.size > 5 * 1024 * 1024) continue
      content = (await readText(file)).text
    } catch {
      continue
    }
    const hits = searchLines(content, re, 50)
    if (hits.length) {
      results.push({ path: file, hits })
      total += hits.length
    }
  }
  return { error: '', results, truncated }
})

ipcMain.handle('tree:menu', (e, file: string, isDir: boolean) => {
  const doc = docOf(e)
  return new Promise<string | null>((resolve) => {
    const item = (label: string, action: string): MenuItemConstructorOptions => ({
      label,
      click: () => resolve(action),
    })
    const template: MenuItemConstructorOptions[] = [
      item(isDir ? '在此新建文件' : '在同级新建文件', 'create'),
      item('重命名', 'rename'),
      item('移到废纸篓', 'trash'),
      { type: 'separator' },
      { label: '在 Finder 中显示', click: () => { shell.showItemInFolder(file); resolve(null) } },
    ]
    const last = fileOps.at(-1)
    if (last) template.push({ type: 'separator' }, item(`撤销${last.label}`, 'undo'))
    Menu.buildFromTemplate(template).popup({
      window: doc?.win,
      // 菜单关闭的回调可能先于 click 触发，稍后再兜底
      callback: () => setTimeout(() => resolve(null), 150),
    })
  })
})

// ---------- 侧边栏文件操作（可撤销） ----------

interface FileOp {
  label: string
  undo: () => Promise<void>
  /** 丢弃这条记录时清理（如删除备份） */
  drop?: () => void
}

const fileOps: FileOp[] = []
const undoBackupDir = () => path.join(app.getPath('userData'), 'undo-backup')
const exists = (p: string) => fs.access(p).then(() => true, () => false)

function pushFileOp(op: FileOp) {
  fileOps.push(op)
  while (fileOps.length > 20) fileOps.shift()!.drop?.()
}

/** 文件或文件夹改名后，打开着的相关文档跟着改路径 */
function retargetDocs(from: string, to: string) {
  history.move(from, to).catch(() => {})
  moveEntries(from, to)
  for (const d of docs.values()) {
    if (!d.path || (d.path !== from && !isUnder(d.path, from))) continue
    removeRecent(d.path)
    d.path = to + d.path.slice(from.length)
    if (d.folder && (d.folder === from || isUnder(d.folder, from))) d.folder = to + d.folder.slice(from.length)
    startWatch(d)
    updateTitle(d)
    send(d, 'doc:path', { path: d.path, baseUrl: docBaseUrl(d.path), folder: d.folder })
  }
}

/** 文件被删：打开着的文档保留内容，变成未命名文档，避免丢字 */
function detachDocs(file: string) {
  for (const d of docs.values()) {
    if (!d.path || (d.path !== file && !isUnder(d.path, file))) continue
    unwatch(d)
    d.path = null
    d.dirty = true
    updateTitle(d)
    send(d, 'doc:path', { path: null, baseUrl: null, folder: d.folder })
  }
}

/** 文件夹大小（超过 limit 就提前返回），用来决定删除前要不要做备份 */
async function sizeWithin(p: string, limit: number): Promise<boolean> {
  let total = 0
  const visit = async (q: string): Promise<boolean> => {
    const st = await fs.lstat(q)
    total += st.size
    if (total > limit) return false
    if (!st.isDirectory()) return true
    for (const name of await fs.readdir(q)) if (!(await visit(path.join(q, name)))) return false
    return true
  }
  return visit(p).catch(() => false)
}

function notifyFilesChanged() {
  for (const d of docs.values()) send(d, 'cmd', 'refresh-files')
}

ipcMain.handle('fs:create', async (_e, dir: string, name: string) => {
  const clean = path.basename(name.trim())
  if (!clean) return null
  const file = path.join(dir, path.extname(clean) ? clean : `${clean}.md`)
  try {
    await fs.writeFile(file, '', { flag: 'wx' })
  } catch (err) {
    dialog.showErrorBox('无法创建文件', String(err))
    return null
  }
  pushFileOp({
    label: `新建“${path.basename(file)}”`,
    undo: async () => {
      // 还是空文件就直接删掉；写过内容的移到废纸篓，留条后路
      if ((await fs.stat(file)).size === 0) await fs.unlink(file)
      else await shell.trashItem(file)
      detachDocs(file)
    },
  })
  return file
})

ipcMain.handle('fs:rename', async (_e, file: string, name: string) => {
  const clean = path.basename(name.trim())
  if (!clean) return null
  const stat = await fs.stat(file).catch(() => null)
  const finalName = stat?.isDirectory() || path.extname(clean) ? clean : `${clean}.md`
  const target = path.join(path.dirname(file), finalName)
  if (await exists(target)) {
    dialog.showErrorBox('无法重命名', '同名文件已存在。')
    return null
  }
  await fs.rename(file, target)
  retargetDocs(file, target)
  pushFileOp({
    label: `重命名“${path.basename(file)}”`,
    undo: async () => {
      if (await exists(file)) throw new Error(`“${path.basename(file)}”已存在`)
      await fs.rename(target, file)
      retargetDocs(target, file)
    },
  })
  return target
})

/** 移到废纸篓并留备份，返回撤销所需的操作；太大没法备份时返回 null */
async function trashWithBackup(file: string): Promise<Pick<FileOp, 'undo' | 'drop'> | null> {
  // 先在应用数据目录留一份备份（废纸篓没有“放回原处”的接口），撤销时从备份拷回
  let backup: string | null = null
  if (await sizeWithin(file, 200 * 1024 * 1024)) {
    backup = path.join(undoBackupDir(), randomUUID(), path.basename(file))
    try {
      await fs.cp(file, backup, { recursive: true })
    } catch {
      backup = null
    }
  }
  const dropBackup = () => void (backup && fs.rm(path.dirname(backup), { recursive: true, force: true }).catch(() => {}))
  try {
    await shell.trashItem(file)
  } catch (err) {
    dropBackup()
    throw err
  }
  if (!backup) return null
  return {
    undo: async () => {
      if (await exists(file)) throw new Error(`“${path.basename(file)}”已存在`)
      await fs.cp(backup!, file, { recursive: true })
      dropBackup()
    },
    drop: dropBackup,
  }
}

ipcMain.handle('fs:trash', async (_e, file: string) => {
  const op = await trashWithBackup(file)
  detachDocs(file)
  if (op) pushFileOp({ label: `删除“${path.basename(file)}”`, ...op })
})

// ---------- 清理未使用的图片 ----------

/** 图片目录里没有被引用的图片。宁可漏掉也不误删：文件名只要在任何相关文本里出现过就算用到 */
async function unusedImages(doc: Doc, markdown: string) {
  const file = doc.path!
  const dir = path.join(path.dirname(file), assetsDirName(file))
  const names = (await fs.readdir(dir, { withFileTypes: true }).catch(() => [])).filter((d) => d.isFile() && isImage(d.name)).map((d) => d.name)
  if (!names.length) return { images: [], partial: false }
  let left = new Set(names)
  const drop = (text: string) => {
    const hay = searchable(text)
    left = new Set([...left].filter((n) => !mentions(hay, n)))
  }
  drop(markdown)
  // 其他文档也可能引用这里的图片：检查打开着的，以及所在文件夹（侧边栏的文件夹更大时用它）里的全部文档
  for (const d of docs.values()) if (d.lastContent !== null) drop(d.lastContent)
  const LIMIT = 5000
  const others = await walkMarkdown(doc.folder && isUnder(file, doc.folder) ? doc.folder : path.dirname(file), LIMIT)
  let partial = others.length >= LIMIT
  for (const f of others) {
    if (!left.size) break
    try {
      drop((await readText(f)).text)
    } catch {
      partial = true
    }
  }
  // 只有历史版本用到的：列出来但默认不选
  const versions = left.size ? await history.list(file) : []
  const old: ReturnType<typeof searchable>[] = []
  for (const v of versions) old.push(searchable(decodeChosen(await history.read(file, v.id), getEncoding(file)).text))
  const images = await Promise.all(
    [...left].sort().map(async (name) => {
      const full = path.join(dir, name)
      return { name, url: pathToFileURL(full).toString(), size: (await fs.stat(full)).size, inHistory: old.some((h) => mentions(h, name)) }
    }),
  )
  return { images, partial }
}

ipcMain.handle('images:unused', async (e, markdown: string) => {
  const doc = docOf(e)
  return doc?.path ? unusedImages(doc, markdown) : null
})

ipcMain.handle('images:trash', async (e, names: string[], markdown: string) => {
  const doc = docOf(e)
  if (!doc?.path) return 0
  const dir = path.join(path.dirname(doc.path), assetsDirName(doc.path))
  // 面板开着的时候情况可能变了，动手前重新核对一遍
  const still = new Set((await unusedImages(doc, markdown)).images.map((i) => i.name))
  const ops: Pick<FileOp, 'undo' | 'drop'>[] = []
  let done = 0
  let error = ''
  for (const name of names.filter((n) => still.has(n))) {
    try {
      const op = await trashWithBackup(path.join(dir, name))
      if (op) ops.push(op)
      done++
    } catch (err) {
      error = String((err as Error).message ?? err)
    }
  }
  if (ops.length) {
    pushFileOp({
      label: `清理 ${ops.length} 张图片`,
      undo: async () => {
        // 一张放不回去不影响其他的
        const failed = (await Promise.allSettled(ops.map((op) => op.undo()))).find((r) => r.status === 'rejected')
        if (failed) throw (failed as PromiseRejectedResult).reason
      },
      drop: () => ops.forEach((op) => op.drop?.()),
    })
  }
  if (error) dialog.showErrorBox('有图片没能移到废纸篓', error)
  return done
})

ipcMain.handle('fs:undo-label', () => fileOps.at(-1)?.label ?? null)

/** 撤销最近一次文件操作，返回它的描述；没有可撤销的返回 null */
async function undoFileOp(win?: BrowserWindow): Promise<string | null> {
  const op = fileOps.pop()
  if (!op) return null
  try {
    await op.undo()
  } catch (err) {
    const msg = `无法撤销${op.label}：${(err as Error).message}`
    if (win) dialog.showMessageBox(win, { type: 'warning', message: msg })
    else dialog.showErrorBox('撤销失败', msg)
    return null
  }
  notifyFilesChanged()
  return op.label
}

ipcMain.handle('fs:undo', (e) => undoFileOp(docOf(e)?.win))

async function storeImage(doc: Doc, bytes: Uint8Array, ext: string): Promise<string> {
  const clean = ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'png'
  const name = `${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-${randomUUID().slice(0, 6)}.${clean}`
  if (doc.path) {
    const dir = path.join(path.dirname(doc.path), assetsDirName(doc.path))
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(dir, name), bytes)
    return relativeAssetRef(doc.path, name)
  }
  await fs.mkdir(tmpImageDir(), { recursive: true })
  const file = path.join(tmpImageDir(), name)
  await fs.writeFile(file, bytes)
  return pathToFileURL(file).toString()
}

ipcMain.handle('image:save', async (e, bytes: Uint8Array, ext: string) => {
  const doc = docOf(e)
  return doc ? storeImage(doc, bytes, ext) : null
})

ipcMain.handle('image:pick', async (e) => {
  const doc = docOf(e)
  if (!doc) return null
  const r = await dialog.showOpenDialog(doc.win, {
    filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'] }],
    properties: ['openFile'],
  })
  if (r.canceled) return null
  const file = r.filePaths[0]
  return storeImage(doc, await fs.readFile(file), path.extname(file).slice(1))
})

ipcMain.handle('image:upload-all', async (e, markdown: string) => {
  const doc = docOf(e)
  if (!doc) return null
  if (!uploadEnabled(getSettings())) {
    dialog.showErrorBox('未启用图床', '请先在 偏好设置 → 图像 中选择上传服务（PicGo 或自定义命令）。')
    return null
  }
  const r = await uploadLocalImages(markdown, doc.path ? path.dirname(doc.path) : null, getSettings())
  if (r.failed.length) dialog.showErrorBox(`有 ${r.failed.length} 张图片上传失败`, r.failed.join('\n'))
  else if (!r.uploaded) dialog.showMessageBox(doc.win, { message: '没有需要上传的本地图片。' })
  return r.uploaded ? r.markdown : null
})

ipcMain.handle('export:doc', async (e, kind: 'html' | 'pdf' | 'docx', markdown: string, diagrams: Record<string, string> = {}) => {
  const doc = docOf(e)
  if (!doc) return false
  const base = doc.path ? path.basename(doc.path, path.extname(doc.path)) : '未命名'
  const r = await dialog.showSaveDialog(doc.win, {
    defaultPath: path.join(doc.path ? path.dirname(doc.path) : app.getPath('documents'), `${base}.${kind}`),
    filters: [{ name: kind.toUpperCase(), extensions: [kind] }],
  })
  if (r.canceled || !r.filePath) return false
  const baseDir = doc.path ? path.dirname(doc.path) : undefined
  try {
    const s = getSettings()
    if (kind === 'html') await fs.writeFile(r.filePath, await renderHtml(markdown, base, baseDir, { imageAlign: s.imageAlign, diagrams, outFile: r.filePath }), 'utf8')
    else if (kind === 'docx') {
      if (s.docxEngine === 'pandoc') await renderDocx(markdown, baseDir, r.filePath)
      else await renderDocxBuiltin(markdown, baseDir, r.filePath, diagrams)
    }
    else {
      const pdf = await renderPdf(markdown, base, baseDir, {
        header: s.pdfHeader,
        footer: s.pdfFooter,
        pageNumbers: s.pdfPageNumbers,
        imageAlign: s.imageAlign,
        diagrams,
      })
      await fs.writeFile(r.filePath, pdf)
    }
  } catch (err) {
    dialog.showErrorBox('导出失败', String(err))
    return false
  }
  shell.showItemInFolder(r.filePath)
  return true
})

ipcMain.handle('copy:wechat', async (e, markdown: string, diagrams: Record<string, string> = {}) => {
  const doc = docOf(e)
  if (!doc) return null
  try {
    const r = await renderWechat(markdown, doc.path ? path.dirname(doc.path) : undefined, diagrams)
    await clipboard.write([new ClipboardItem({ 'text/html': r.html, 'text/plain': markdown })])
    return { localImages: r.localImages }
  } catch (err) {
    dialog.showErrorBox('复制失败', String(err))
    return null
  }
})

// ---------- 历史版本 ----------

ipcMain.handle('history:list', async (e) => {
  const doc = docOf(e)
  return doc?.path ? history.list(doc.path) : null
})

ipcMain.handle('history:read', async (e, id: string) => {
  const file = docOf(e)!.path!
  const { text, encoding } = decodeChosen(await history.read(file, id), getEncoding(file))
  return { text, lossy: encoding.lossy }
})

/** 恢复前先把编辑器里现在的内容留底，恢复错了还能再换回来。返回旧版本的文本，由渲染进程载入 */
ipcMain.handle('history:restore', async (e, id: string, current: string) => {
  const doc = docOf(e)
  if (!doc?.path) return null
  try {
    const { text } = decodeChosen(await history.read(doc.path, id), getEncoding(doc.path))
    await history.add(doc.path, encodeText(current, doc.encoding).bytes, Date.now(), true)
    doc.keepNext = true
    return text
  } catch (err) {
    dialog.showErrorBox('无法恢复', String(err))
    return null
  }
})

ipcMain.handle('history:export', async (e, id: string) => {
  const doc = docOf(e)
  if (!doc?.path) return false
  const ext = path.extname(doc.path)
  const r = await dialog.showSaveDialog(doc.win, {
    defaultPath: path.join(path.dirname(doc.path), `${path.basename(doc.path, ext)} 旧版本${ext}`),
    filters: [{ name: 'Markdown', extensions: [ext.slice(1) || 'md'] }],
  })
  if (r.canceled || !r.filePath) return false
  try {
    await writeFileAtomic(r.filePath, await history.read(doc.path, id))
    return true
  } catch (err) {
    dialog.showErrorBox('保存失败', String(err))
    return false
  }
})

ipcMain.handle('history:clear', async (e) => {
  const doc = docOf(e)
  if (!doc?.path) return false
  const r = await dialog.showMessageBox(doc.win, {
    type: 'warning',
    message: `清空“${path.basename(doc.path)}”的全部历史版本？`,
    detail: '文件现在的内容不受影响，但清空后旧版本无法找回。',
    buttons: ['清空', '取消'],
    defaultId: 1,
    cancelId: 1,
  })
  if (r.response !== 0) return false
  await history.clear(doc.path)
  return true
})

// ---------- 演示模式 ----------

ipcMain.handle('present:render', (_e, markdown: string, diagrams: Record<string, string> = {}) => {
  const deck = splitSlides(markdown)
  return { ...deck, pages: deck.pages.map((p) => renderBody(p, diagrams).html) }
})

ipcMain.on('win:fullscreen', (e, on: boolean) => docOf(e)?.win.setFullScreen(on))

// ---------- 设置 / 主题 ----------

async function listThemes() {
  const custom: string[][] = []
  try {
    for (const f of await fs.readdir(themeDir())) {
      if (f.endsWith('.css')) custom.push([`custom:${f}`, f.replace(/\.css$/, '')])
    }
  } catch {
    // 没有自定义主题目录
  }
  return [...BUILTIN_THEMES, ...custom]
}

function applySpellcheck(on: boolean) {
  const ses = session.defaultSession
  ses.setSpellCheckerEnabled(on)
  // 中英文混写：同时检查英文与美式英文词典即可，中文不参与拼写检查
  if (process.platform !== 'darwin') ses.setSpellCheckerLanguages(['en-US'])
}

function applyNativeTheme(theme: string) {
  nativeTheme.themeSource = theme === 'system' ? 'system' : DARK_THEMES.has(theme) ? 'dark' : 'light'
}

/** 缩放按 10% 一档，范围 50%–200%（Typora 的做法） */
const stepZoom = (dir: number) => Math.min(2, Math.max(0.5, Math.round((getSettings().zoom + dir * 0.1) * 10) / 10))

async function applySettings(patch: Partial<Settings>) {
  const s = await patchSettings(patch)
  if ('zoom' in patch) for (const d of docs.values()) d.win.webContents.setZoomFactor(s.zoom)
  if ('theme' in patch) applyNativeTheme(s.theme)
  if ('spellcheck' in patch) applySpellcheck(s.spellcheck)
  for (const d of docs.values()) send(d, 'settings:changed', s)
  buildMenu()
  return s
}

ipcMain.handle('settings:patch', (_e, patch: Partial<Settings>) => applySettings(patch))

ipcMain.handle('theme:css', async (_e, id: string) => {
  if (!id.startsWith('custom:')) return ''
  try {
    return await fs.readFile(path.join(themeDir(), path.basename(id.slice(7))), 'utf8')
  } catch {
    return ''
  }
})

// ---------- 菜单 ----------

async function buildMenu() {
  const cmd = (name: string, arg?: unknown) => () => focusedDoc() && send(focusedDoc()!, 'cmd', name, arg)
  const s = getSettings()
  const themes = await listThemes()

  const item = (label: string, accelerator: string | undefined, name: string, arg?: unknown): MenuItemConstructorOptions => ({
    label,
    accelerator,
    click: cmd(name, arg),
  })

  const template: MenuItemConstructorOptions[] = [
    ...(process.platform === 'darwin'
      ? ([
          {
            label: app.name,
            submenu: [
              { role: 'about', label: '关于 iTypora' },
              { label: '检查更新…', click: () => checkForUpdates(true, appVersion, BrowserWindow.getFocusedWindow()) },
              { type: 'separator' },
              item('偏好设置…', 'CmdOrCtrl+,', 'preferences'),
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' },
            ],
          },
        ] as MenuItemConstructorOptions[])
      : []),
    {
      label: '文件',
      submenu: [
        { label: '新建', accelerator: 'CmdOrCtrl+N', click: () => createWindow() },
        { label: '打开…', accelerator: 'CmdOrCtrl+O', click: () => pickAndOpen() },
        item('快速打开…', 'CmdOrCtrl+P', 'quick-open'),
        {
          label: '打开文件夹…',
          accelerator: 'CmdOrCtrl+Shift+O',
          click: async () => {
            const doc = focusedDoc()
            if (!doc) return
            const r = await dialog.showOpenDialog(doc.win, { properties: ['openDirectory'] })
            if (r.canceled) return
            doc.folder = r.filePaths[0]
            patchSettings({ lastFolder: doc.folder })
            send(doc, 'folder:set', doc.folder)
          },
        },
        { role: 'recentDocuments', label: '打开最近', submenu: [{ role: 'clearRecentDocuments', label: '清除菜单' }] },
        { type: 'separator' },
        item('保存', 'CmdOrCtrl+S', 'save'),
        item('另存为…', 'CmdOrCtrl+Shift+S', 'save-as'),
        item('历史版本…', 'Shift+CmdOrCtrl+H', 'history'),
        item('文件编码…', undefined, 'encoding-menu'),
        item('清理未使用的图片…', undefined, 'clean-images'),
        { type: 'separator' },
        {
          label: '导出',
          submenu: [item('HTML…', undefined, 'export-html'), item('PDF…', undefined, 'export-pdf'), item('Word (.docx)…', undefined, 'export-docx')],
        },
        { type: 'separator' },
        { role: 'close', label: '关闭窗口' },
        // macOS 的这几项在应用菜单里
        ...(process.platform === 'darwin'
          ? []
          : ([
              { type: 'separator' },
              item('偏好设置…', 'Ctrl+,', 'preferences'),
              { type: 'separator' },
              { role: 'quit', label: '退出' },
            ] as MenuItemConstructorOptions[])),
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '拷贝' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
        { type: 'separator' },
        {
          label: '拼写检查',
          type: 'checkbox',
          checked: s.spellcheck,
          click: (mi) => applySettings({ spellcheck: mi.checked }),
        },
        item('查找…', 'CmdOrCtrl+F', 'find'),
        item('查找并替换…', 'Alt+CmdOrCtrl+F', 'replace'),
        item('查找下一个', 'CmdOrCtrl+G', 'find-next'),
        item('查找上一个', 'Shift+CmdOrCtrl+G', 'find-prev'),
        item('复制为公众号格式', 'Alt+Shift+CmdOrCtrl+C', 'copy-wechat'),
        { type: 'separator' },
        item('插入图片…', 'Ctrl+CmdOrCtrl+I', 'insert-image'),
        item('上传所有本地图片', undefined, 'upload-images'),
        { type: 'separator' },
        item('在文件夹中搜索…', 'Shift+CmdOrCtrl+F', 'search-folder'),
        { label: '撤销文件操作', click: () => undoFileOp(focusedDoc()?.win) },
      ],
    },
    {
      label: '段落',
      submenu: [
        ...[1, 2, 3, 4, 5, 6].map((n) => item(`标题 ${n}`, `CmdOrCtrl+${n}`, 'heading', n)),
        item('正文', 'CmdOrCtrl+0', 'paragraph'),
        { type: 'separator' },
        item('引用', 'Alt+CmdOrCtrl+Q', 'blockquote'),
        {
          label: '提示块',
          submenu: (
            [
              ['说明 (NOTE)', 'note'],
              ['提示 (TIP)', 'tip'],
              ['重要 (IMPORTANT)', 'important'],
              ['警告 (WARNING)', 'warning'],
              ['注意 (CAUTION)', 'caution'],
            ] as const
          ).map(([label, type]) => item(label, undefined, 'callout', type)),
        },
        item('有序列表', 'Alt+CmdOrCtrl+O', 'ordered-list'),
        item('无序列表', 'Alt+CmdOrCtrl+U', 'bullet-list'),
        { type: 'separator' },
        item('代码块', 'Alt+CmdOrCtrl+C', 'code-block'),
        item('表格', 'Alt+CmdOrCtrl+T', 'table'),
        item('分隔线', undefined, 'hr'),
      ],
    },
    {
      label: '格式',
      submenu: [
        item('加粗', 'CmdOrCtrl+B', 'bold'),
        item('斜体', 'CmdOrCtrl+I', 'italic'),
        item('行内代码', 'CmdOrCtrl+Shift+`', 'inline-code'),
        item('删除线', 'Alt+Shift+5', 'strike'),
        item('超链接', 'CmdOrCtrl+K', 'link'),
      ],
    },
    {
      label: '视图',
      submenu: [
        { ...item('显示/隐藏侧边栏', 'CmdOrCtrl+Shift+L', 'toggle-sidebar') },
        item('大纲', 'Ctrl+CmdOrCtrl+1', 'sidebar-outline'),
        item('文件', 'Ctrl+CmdOrCtrl+2', 'sidebar-files'),
        item('搜索', 'Ctrl+CmdOrCtrl+3', 'sidebar-search'),
        { type: 'separator' },
        item('源码模式', 'CmdOrCtrl+/', 'toggle-source'),
        item('只读模式', 'Alt+CmdOrCtrl+R', 'toggle-readonly'),
        item('专注模式', 'F8', 'toggle-focus'),
        item('打字机模式', 'F9', 'toggle-typewriter'),
        item('演示（幻灯片）', 'F5', 'present'),
        { type: 'separator' },
        item('折叠/展开当前章节', 'Alt+CmdOrCtrl+[', 'fold-toggle'),
        item('全部折叠', undefined, 'fold-all'),
        item('全部展开', 'Alt+CmdOrCtrl+]', 'unfold-all'),
        { type: 'separator' },
        {
          label: '主题',
          submenu: [
            ...themes.map(([id, label]): MenuItemConstructorOptions => ({
              label,
              type: 'radio',
              checked: s.theme === id,
              click: () => applySettings({ theme: id }),
            })),
            { type: 'separator' },
            {
              label: '打开主题文件夹',
              click: async () => {
                await fs.mkdir(themeDir(), { recursive: true })
                shell.openPath(themeDir())
              },
            },
          ],
        },
        { type: 'separator' },
        { label: '实际大小', accelerator: 'Shift+CmdOrCtrl+0', click: () => applySettings({ zoom: 1 }) },
        { label: '放大', accelerator: 'Shift+CmdOrCtrl+=', click: () => applySettings({ zoom: stepZoom(1) }) },
        { label: '缩小', accelerator: 'Shift+CmdOrCtrl+-', click: () => applySettings({ zoom: stepZoom(-1) }) },
        { role: 'togglefullscreen', label: '进入全屏' },
        { type: 'separator' },
        { role: 'toggleDevTools', label: '开发者工具' },
      ],
    },
    { role: 'windowMenu', label: '窗口' },
    ...(process.platform === 'darwin'
      ? []
      : ([
          {
            label: '帮助',
            submenu: [
              { label: '检查更新…', click: () => checkForUpdates(true, appVersion, BrowserWindow.getFocusedWindow()) },
              { role: 'about', label: '关于 iTypora' },
            ],
          },
        ] as MenuItemConstructorOptions[])),
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

// ---------- 窗口 ----------

/** 新窗口的位置大小：沿用上次的；已有窗口时在当前窗口基础上错开一点 */
function initialBounds(): Partial<Electron.Rectangle> {
  const size = { width: 1040, height: 780 }
  const saved = getBounds()
  const anchor = BrowserWindow.getFocusedWindow()?.getNormalBounds() ?? (docs.size ? null : saved)
  if (!anchor) return saved ? { width: saved.width, height: saved.height } : size
  const offset = anchor === saved ? 0 : 24
  const b = { ...anchor, x: anchor.x + offset, y: anchor.y + offset }
  // 上次的显示器可能已经拔掉，窗口落在屏幕外就只用尺寸
  const area = screen.getDisplayMatching(b).workArea
  const visible = b.x < area.x + area.width - 100 && b.y < area.y + area.height - 100 && b.x + b.width > area.x + 100 && b.y >= area.y - 10
  return visible ? b : { width: b.width, height: b.height }
}

async function createWindow(init?: DocInit): Promise<Doc> {
  let encoding = UTF8
  if (init?.path) {
    const disk = await readText(init.path)
    encoding = disk.encoding
    init = { ...init, content: disk.text }
  }
  const win = new BrowserWindow({
    ...initialBounds(),
    minWidth: 480,
    minHeight: 320,
    titleBarStyle: 'hiddenInset',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  const doc: Doc = {
    win,
    path: init?.path ?? null,
    dirty: !!init?.dirty,
    folder: init?.path ? path.dirname(init.path) : getSettings().lastFolder,
    lastContent: init?.path ? init.content ?? null : null,
    encoding,
    convertTo: null,
    ownWrite: false,
    keepNext: true,
    watcher: null,
    recoveryId: randomUUID(),
    init: init ?? null,
    closing: false,
    askingExternal: false,
    closePending: false,
    pendingSave: null,
  }
  const id = win.webContents.id
  docs.set(id, doc)

  win.once('ready-to-show', () => win.show())
  win.webContents.on('did-finish-load', () => win.webContents.setZoomFactor(getSettings().zoom))
  // 窗口标题由 updateTitle 管理，不让网页的 <title> 覆盖成“iTypora”
  win.on('page-title-updated', (e) => e.preventDefault())
  let boundsTimer: NodeJS.Timeout | undefined
  const saveBounds = () => {
    clearTimeout(boundsTimer)
    boundsTimer = setTimeout(() => !win.isDestroyed() && !win.isFullScreen() && setBounds(win.getNormalBounds()), 500)
  }
  win.on('resize', saveBounds)
  win.on('move', saveBounds)
  win.webContents.on('context-menu', (_e, p) => {
    const items: MenuItemConstructorOptions[] = []
    if (p.misspelledWord) {
      for (const w of p.dictionarySuggestions.slice(0, 5)) {
        items.push({ label: w, click: () => win.webContents.replaceMisspelling(w) })
      }
      if (!p.dictionarySuggestions.length) items.push({ label: '无拼写建议', enabled: false })
      items.push(
        { label: '添加到词典', click: () => win.webContents.session.addWordToSpellCheckerDictionary(p.misspelledWord) },
        { type: 'separator' },
      )
    }
    if (p.mediaType === 'image' && p.srcURL) {
      items.push({ label: '查看大图', click: () => send(doc, 'cmd', 'view-image', p.srcURL) })
      if (!p.srcURL.startsWith('file:')) items.push({ type: 'separator' })
    }
    if (p.mediaType === 'image' && p.srcURL.startsWith('file:')) {
      items.push({
        label: '上传图片到图床',
        click: async () => {
          if (!uploadEnabled(getSettings())) {
            dialog.showErrorBox('未启用图床', '请先在 偏好设置 中选择图床（PicGo 或自定义命令）。')
            return
          }
          try {
            const url = await uploadFile(fileURLToPath(p.srcURL), getSettings())
            send(doc, 'cmd', 'replace-image', { from: p.srcURL, to: url })
          } catch (err) {
            dialog.showErrorBox('图片上传失败', (err as Error).message)
          }
        },
      })
      items.push({ type: 'separator' })
    }
    if (p.isEditable) items.push({ role: 'cut', label: '剪切' })
    if (p.isEditable || p.selectionText) items.push({ role: 'copy', label: '拷贝' })
    if (p.isEditable) items.push({ role: 'paste', label: '粘贴' }, { role: 'selectAll', label: '全选' })
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win })
  })
  win.webContents.on('will-navigate', (e, url) => {
    e.preventDefault()
    if (/^https?:|^mailto:/i.test(url)) shell.openExternal(url)
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:|^mailto:/i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })

  win.on('close', (e) => {
    if (doc.closing || !doc.dirty) return
    e.preventDefault()
    if (doc.closePending) return
    doc.closePending = true
    closeGuard(doc).then((ok) => {
      doc.closePending = false
      if (ok) {
        doc.closing = true
        win.close()
        // 关闭被拦下时退出也被取消了，处理完后继续退出
        if (quitting) app.quit()
      } else {
        quitting = sessionFlushed = false // 用户取消，退出作罢
        cancelInstall()
      }
    })
  })
  win.on('closed', () => {
    unwatch(doc)
    removeRecovery(doc)
    docs.delete(id)
    // Windows：关掉最后一个窗口即退出，记下它以便下次启动时重新打开
    if (!docs.size && process.platform !== 'darwin') lastClosed = doc.path
  })

  if (doc.path) startWatch(doc)
  updateTitle(doc)
  await win.loadFile(path.join(__dirname, '../renderer/index.html'))
  return doc
}

// ---------- 关闭 / 退出 ----------

let quitting = false

/**
 * 关闭窗口前处理未保存的内容。开启自动保存且文件已有路径时直接静默保存（最多等 3 秒），
 * 不打扰用户；保存失败或未命名文档才弹出“是否保存”。
 */
async function closeGuard(doc: Doc): Promise<boolean> {
  if (doc.path && getSettings().autoSave && (await requestSave(doc, false, true, 3000))) return true
  if (doc.win.isDestroyed()) return true
  if (doc.win.webContents.isCrashed()) {
    const r = await dialog.showMessageBox(doc.win, {
      type: 'warning',
      message: '编辑器已崩溃，未保存的内容无法取回',
      buttons: ['关闭窗口', '取消'],
      defaultId: 0,
      cancelId: 1,
    })
    return r.response === 0
  }
  return confirmDiscard(doc)
}

// ---------- 启动 ----------

async function restoreRecovered() {
  let files: string[] = []
  try {
    files = (await fs.readdir(recoveryDir())).filter((f) => f.endsWith('.md'))
  } catch {
    return false
  }
  if (!files.length) return false
  const r = await dialog.showMessageBox({
    type: 'question',
    message: `检测到 ${files.length} 个上次未保存的文档，是否恢复？`,
    buttons: ['恢复', '丢弃'],
    defaultId: 0,
    cancelId: 1,
  })
  let restored = false
  for (const f of files) {
    const full = path.join(recoveryDir(), f)
    if (r.response === 0) {
      const content = await fs.readFile(full, 'utf8')
      const doc = await createWindow({ content, dirty: true })
      doc.recoveryId = path.basename(f, '.md')
      restored = true
    }
    if (r.response === 1) await fs.unlink(full).catch(() => {})
  }
  // 恢复出来的窗口已用原 id 接管；丢弃时文件已删除
  return restored
}

async function cleanOldTmpImages() {
  try {
    const limit = Date.now() - 7 * 24 * 3600 * 1000
    for (const f of await fs.readdir(tmpImageDir())) {
      const p = path.join(tmpImageDir(), f)
      if ((await fs.stat(p)).mtimeMs < limit) await fs.unlink(p)
    }
  } catch {
    // 目录不存在
  }
}

const pendingOpen: string[] = []
let appReady = false
let lastClosed: string | null = null

// Windows：双击另一个 .md 时交给已运行的实例打开，而不是再起一个进程
if (process.platform !== 'darwin') {
  if (!app.requestSingleInstanceLock()) app.exit(0)
  app.on('second-instance', (_e, argv, cwd) => {
    const files = argv.slice(1).filter((a) => !a.startsWith('-') && isMd(a)).map((f) => path.resolve(cwd, f))
    if (!appReady) return void pendingOpen.push(...files)
    for (const f of files) openFileSmart(f)
    if (!files.length) {
      const w = BrowserWindow.getAllWindows()[0]
      if (w) {
        if (w.isMinimized()) w.restore()
        w.focus()
      } else createWindow()
    }
  })
}

app.on('open-file', (e, file) => {
  e.preventDefault()
  if (appReady) openFileSmart(file)
  else pendingOpen.push(file)
})

const appVersion: string = require('../../package.json').version
app.setName('iTypora')
// 开发模式下 app.getVersion() 返回的是 Electron 自己的版本号，这里显式用 package.json 的
app.setAboutPanelOptions({ applicationName: 'iTypora', applicationVersion: appVersion, version: '' })

app.whenReady().then(async () => {
  const s = await loadSettings()
  await loadSession()
  // 开发模式下没有 .app 包，手动设置 Dock 图标
  if (!app.isPackaged) app.dock?.setIcon(path.join(__dirname, '../../build/icon.png'))
  applyNativeTheme(s.theme)
  applySpellcheck(s.spellcheck)
  buildMenu()
  cleanOldTmpImages()
  history.prune().catch(() => {})
  fs.rm(undoBackupDir(), { recursive: true, force: true }).catch(() => {}) // 上次会话的撤销备份
  appReady = true

  const restored = await restoreRecovered()
  const argFiles = process.argv.slice(app.isPackaged ? 1 : 2).filter((a) => !a.startsWith('-') && isMd(a))
  for (const f of [...pendingOpen, ...argFiles]) await openFileSmart(path.resolve(f))
  // 没有指定文件时，重新打开上次退出时开着的文档
  if (!restored && !docs.size && s.restoreSession) {
    for (const f of getSessionFiles()) {
      if (await fs.access(f).then(() => true, () => false)) await openFileSmart(f)
    }
  }
  if (!restored && !docs.size) await createWindow()
  scheduleUpdateCheck(appVersion)

  app.on('activate', () => {
    if (!BrowserWindow.getAllWindows().length) createWindow()
  })
})

let sessionFlushed = false

app.on('before-quit', (e) => {
  // 有窗口要先保存时退出会被打断再继续，只在第一次记录会话（那时窗口都还在）
  if (!quitting) {
    quitting = true
    const open = [...docs.values()].map((d) => d.path).filter((p): p is string => !!p)
    setSessionFiles(open.length || !lastClosed ? open : [lastClosed])
  }
  // 会话是异步原子写入，Electron 退出时不会等它；先拦下退出，写完再继续
  if (!sessionFlushed) {
    e.preventDefault()
    flushSession().finally(() => {
      sessionFlushed = true
      app.quit()
    })
  }
})

// 到这里窗口都已保存并关闭，可以放心启动更新的安装程序
app.on('will-quit', installIfPending)

app.on('window-all-closed', () => process.platform !== 'darwin' && app.quit())
