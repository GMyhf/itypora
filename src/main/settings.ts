import { app } from 'electron'
import { promises as fs } from 'fs'
import path from 'path'
import { writeFileAtomic } from './atomic'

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
  /** 页面缩放（与 Typora 的“放大/缩小”一样会记住，作用于所有窗口） */
  zoom: number
  /** 设置格式版本，用于升级时迁移旧默认值 */
  version: number
}

export const DEFAULTS: Settings = {
  theme: 'system',
  autoSave: true,
  fontSize: 16,
  /** 0 表示自动（与 Typora 一样随窗口变宽：860 / 1024 / 1200） */
  lineWidth: 0,
  fontFamily: '',
  sidebar: false,
  sidebarTab: 'outline',
  sidebarWidth: 240,
  lastFolder: null,
  imageUploader: 'none',
  picgoUrl: 'http://127.0.0.1:36677/upload',
  uploadCommand: '',
  pdfHeader: '',
  pdfFooter: '',
  pdfPageNumbers: true,
  imageAlign: 'center',
  spellcheck: true,
  restoreSession: true,
  history: true,
  docxEngine: 'builtin',
  checkUpdates: true,
  lastUpdateCheck: 0,
  zoom: 1,
  version: 2,
}

const file = () => path.join(app.getPath('userData'), 'settings.json')
let current: Settings = { ...DEFAULTS }

export async function loadSettings(): Promise<Settings> {
  try {
    const saved = JSON.parse(await fs.readFile(file(), 'utf8'))
    current = { ...DEFAULTS, ...saved }
    // v1 把正文宽度固定为 820；v2 起默认自动，旧的默认值随之迁移
    if (!saved.version) {
      if (saved.lineWidth === 820) current.lineWidth = 0
      current.version = 2
    }
  } catch {
    current = { ...DEFAULTS }
  }
  return current
}

export const getSettings = () => current

export async function patchSettings(patch: Partial<Settings>): Promise<Settings> {
  current = { ...current, ...patch }
  await fs.mkdir(path.dirname(file()), { recursive: true })
  await writeFileAtomic(file(), JSON.stringify(current, null, 2))
  return current
}
