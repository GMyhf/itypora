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
  /** Word 导出方式：内置（公式为图片）或 pandoc（公式为可编辑的 Word 公式，需另装 pandoc） */
  docxEngine: 'builtin' | 'pandoc'
  /** 启动时检查 GitHub 上的新版本 */
  checkUpdates: boolean
  /** 上次自动检查更新的时间（毫秒） */
  lastUpdateCheck: number
}

export const DEFAULTS: Settings = {
  theme: 'system',
  autoSave: true,
  fontSize: 16,
  lineWidth: 820,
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
  docxEngine: 'builtin',
  checkUpdates: true,
  lastUpdateCheck: 0,
}

const file = () => path.join(app.getPath('userData'), 'settings.json')
let current: Settings = { ...DEFAULTS }

export async function loadSettings(): Promise<Settings> {
  try {
    current = { ...DEFAULTS, ...JSON.parse(await fs.readFile(file(), 'utf8')) }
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
