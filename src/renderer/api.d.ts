export interface TreeEntry {
  name: string
  path: string
  isDir: boolean
}

export interface FileInfo {
  path: string | null
  content: string
  reload: boolean
  /** 打开后滚动到的位置（上次的阅读位置） */
  scroll?: number
  folder: string | null
  baseUrl: string | null
  dirty?: boolean
  /** 状态栏显示的编码（未命名文档为空） */
  encoding?: string
  /** 上次折叠着的标题 */
  folds?: string[]
}

export interface Settings {
  theme: string
  autoSave: boolean
  fontSize: number
  lineWidth: number
  fontFamily: string
  sidebar: boolean
  sidebarTab: 'outline' | 'files' | 'search'
  sidebarWidth: number
  lastFolder: string | null
  imageUploader: 'none' | 'picgo' | 'command'
  picgoUrl: string
  uploadCommand: string
  pdfHeader: string
  pdfFooter: string
  pdfPageNumbers: boolean
  imageAlign: 'left' | 'center'
  spellcheck: boolean
  restoreSession: boolean
  /** 覆盖文件前把旧内容留进历史版本 */
  history: boolean
  /** Word 导出方式：内置（公式为图片）或 pandoc（公式为可编辑的 Word 公式，需另装 pandoc） */
  docxEngine: 'builtin' | 'pandoc'
  /** 启动时检查 GitHub 上的新版本 */
  checkUpdates: boolean
  /** 上次自动检查更新的时间（毫秒） */
  lastUpdateCheck: number
}

export interface SearchResult {
  path: string
  hits: { line: number; text: string; start: number; end: number }[]
}

export interface UnusedImages {
  images: { name: string; url: string; size: number; inHistory: boolean }[]
  /** 同一文件夹里的文档太多，没有全部检查 */
  partial: boolean
}

export interface SlideDeck {
  /** 每页渲染好的 HTML */
  pages: string[]
  size: '16:9' | '4:3'
  paginate: boolean
  header: string
  footer: string
}

export interface Api {
  on(channel: 'file:open', cb: (f: FileInfo) => void): void
  on(channel: 'file:request-save', cb: (saveAs: boolean, silent: boolean) => void): void
  on(channel: 'doc:title', cb: (name: string, dirty: boolean) => void): void
  on(channel: 'cmd', cb: (name: string, arg?: unknown) => void): void
  on(channel: 'settings:changed', cb: (s: Settings) => void): void
  on(channel: 'folder:set', cb: (folder: string) => void): void
  on(channel: 'doc:path', cb: (p: { path: string | null; baseUrl: string | null; folder: string | null; encoding?: string }) => void): void
  ready(): Promise<{ settings: Settings; themes: string[][]; platform: string; init: FileInfo | null }>
  /** 成功时返回实际写入磁盘的内容，失败或取消返回 null */
  save(content: string, saveAs: boolean, silent: boolean): Promise<string | null>
  setDirty(dirty: boolean): void
  saveDone(ok: boolean): void
  recovery(content: string): void
  setScroll(top: number): void
  openPath(file: string): Promise<void>
  readDir(dir: string): Promise<TreeEntry[]>
  listFiles(root: string | null): Promise<{ recent: string[]; files: string[] }>
  searchFiles(
    root: string,
    query: string,
    opts: { caseSensitive?: boolean; regex?: boolean; wholeWord?: boolean },
  ): Promise<{ error: string; results: SearchResult[]; truncated: boolean }>
  treeMenu(file: string, isDir: boolean): Promise<'create' | 'rename' | 'trash' | 'undo' | null>
  fsCreate(dir: string, name: string): Promise<string | null>
  fsRename(file: string, name: string): Promise<string | null>
  fsTrash(file: string): Promise<void>
  /** 撤销最近一次文件操作，返回它的描述 */
  fsUndo(): Promise<string | null>
  fsUndoLabel(): Promise<string | null>
  saveImage(bytes: Uint8Array, ext: string): Promise<string>
  pickImage(): Promise<string | null>
  uploadImages(markdown: string): Promise<string | null>
  exportDoc(kind: 'html' | 'pdf' | 'docx', markdown: string, diagrams?: Record<string, string>): Promise<boolean>
  /** 复制为公众号格式（内联样式的 HTML）；返回内嵌的本地图片数 */
  copyWechat(markdown: string, diagrams: Record<string, string>): Promise<{ localImages: number } | null>
  patchSettings(patch: Partial<Settings>): Promise<Settings>
  themeCss(id: string): Promise<string>
  renderSlides(markdown: string, diagrams: Record<string, string>): Promise<SlideDeck>
  setFullScreen(on: boolean): void
  /** 当前文件的历史版本，从新到旧；未命名文档返回 null */
  historyList(): Promise<{ id: string; time: number }[] | null>
  historyRead(id: string): Promise<{ text: string; lossy: boolean }>
  /** 先给 current 留底，再返回旧版本的文本 */
  historyRestore(id: string, current: string): Promise<string | null>
  historyExport(id: string): Promise<boolean>
  historyClear(): Promise<boolean>
  setFolds(keys: string[]): void
  /** 弹出“用其他编码重新打开 / 转换为 UTF-8”菜单 */
  encodingMenu(): void
  /** 图片目录里没有被引用的图片；未命名文档返回 null */
  unusedImages(markdown: string): Promise<UnusedImages | null>
  /** 移到废纸篓（可撤销），返回移走的数量 */
  trashImages(names: string[], markdown: string): Promise<number>
  pathForFile(f: File): string
}

declare global {
  interface Window {
    api: Api
  }
}
