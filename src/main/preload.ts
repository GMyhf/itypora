import { contextBridge, ipcRenderer, webUtils } from 'electron'

const EVENTS = ['file:open', 'file:request-save', 'cmd', 'settings:changed', 'folder:set', 'doc:path', 'doc:title']

const invoke = (ch: string, ...a: unknown[]) => ipcRenderer.invoke(ch, ...a)

contextBridge.exposeInMainWorld('api', {
  on: (channel: string, cb: (...args: any[]) => void) => {
    if (EVENTS.includes(channel)) ipcRenderer.on(channel, (_e, ...args) => cb(...args))
  },
  ready: () => invoke('app:ready'),
  save: (content: string, saveAs: boolean, silent: boolean) => invoke('file:save', content, saveAs, silent),
  setDirty: (dirty: boolean) => ipcRenderer.send('doc:dirty', dirty),
  saveDone: (ok: boolean) => ipcRenderer.send('file:save-done', ok),
  recovery: (content: string) => ipcRenderer.send('doc:recovery', content),
  setScroll: (top: number) => ipcRenderer.send('doc:scroll', top),
  openPath: (file: string) => invoke('file:open-path', file),
  readDir: (dir: string) => invoke('dir:read', dir),
  listFiles: (root: string | null) => invoke('files:list', root),
  searchFiles: (root: string, query: string, opts: Record<string, boolean>) => invoke('files:search', root, query, opts),
  treeMenu: (file: string, isDir: boolean) => invoke('tree:menu', file, isDir),
  fsCreate: (dir: string, name: string) => invoke('fs:create', dir, name),
  fsRename: (file: string, name: string) => invoke('fs:rename', file, name),
  fsTrash: (file: string) => invoke('fs:trash', file),
  fsUndo: () => invoke('fs:undo'),
  fsUndoLabel: () => invoke('fs:undo-label'),
  saveImage: (bytes: Uint8Array, ext: string) => invoke('image:save', bytes, ext),
  uploadImages: (markdown: string) => invoke('image:upload-all', markdown),
  pickImage: () => invoke('image:pick'),
  exportDoc: (kind: 'html' | 'pdf' | 'docx', markdown: string, diagrams?: Record<string, string>) =>
    invoke('export:doc', kind, markdown, diagrams),
  copyWechat: (markdown: string, diagrams: Record<string, string>) => invoke('copy:wechat', markdown, diagrams),
  patchSettings: (patch: Record<string, unknown>) => invoke('settings:patch', patch),
  themeCss: (id: string) => invoke('theme:css', id),
  renderSlides: (markdown: string, diagrams: Record<string, string>) => invoke('present:render', markdown, diagrams),
  setFullScreen: (on: boolean) => ipcRenderer.send('win:fullscreen', on),
  historyList: () => invoke('history:list'),
  historyRead: (id: string) => invoke('history:read', id),
  historyRestore: (id: string, current: string) => invoke('history:restore', id, current),
  historyExport: (id: string) => invoke('history:export', id),
  historyClear: () => invoke('history:clear'),
  setFolds: (keys: string[]) => ipcRenderer.send('doc:folds', keys),
  encodingMenu: () => ipcRenderer.send('encoding:menu'),
  unusedImages: (markdown: string) => invoke('images:unused', markdown),
  trashImages: (names: string[], markdown: string) => invoke('images:trash', names, markdown),
  pathForFile: (f: File) => webUtils.getPathForFile(f),
})
