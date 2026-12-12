import { app, Rectangle } from 'electron'
import { promises as fs } from 'fs'
import path from 'path'
import { writeFileAtomic } from './atomic'
import type { EncodingChoice } from './encoding'

/** 会话状态：窗口位置大小、退出时打开的文件、各文件的阅读位置。与设置分开存，频繁写入不触发设置广播。 */
interface SessionState {
  bounds: Rectangle | null
  files: string[]
  scroll: Record<string, number>
  /** 最近打开/保存过的文件，最新的在前 */
  recent: string[]
  /** 自动识别会认错的文件：用户指定的编码 */
  encodings: Record<string, EncodingChoice>
  /** 各文件折叠着的标题 */
  folds: Record<string, string[]>
}

const MAX_SCROLL_ENTRIES = 200
const MAX_FILE_ENTRIES = 500
const file = () => path.join(app.getPath('userData'), 'session.json')
let state: SessionState = { bounds: null, files: [], scroll: {}, recent: [], encodings: {}, folds: {} }
const MAX_RECENT = 50
let timer: NodeJS.Timeout | undefined

export async function loadSession(): Promise<void> {
  try {
    state = { ...state, ...JSON.parse(await fs.readFile(file(), 'utf8')) }
  } catch {
    // 首次启动或文件损坏，用默认值
  }
}

async function write() {
  await fs.mkdir(path.dirname(file()), { recursive: true })
  await writeFileAtomic(file(), JSON.stringify(state, null, 2))
}

function persist() {
  clearTimeout(timer)
  timer = setTimeout(() => write().catch(() => {}), 1000)
}

/** 退出前立即写盘 */
export function flushSession(): Promise<void> {
  clearTimeout(timer)
  return write().catch(() => {})
}

export const getBounds = () => state.bounds

export function setBounds(b: Rectangle) {
  state.bounds = b
  persist()
}

export const getSessionFiles = () => state.files

export function setSessionFiles(files: string[]) {
  state.files = files
  persist()
}

export const getScroll = (file: string) => state.scroll[file] ?? 0

export function setScroll(file: string, top: number) {
  // 删除再插入，让最近用到的排在后面，超出上限时淘汰最早的
  delete state.scroll[file]
  if (top > 0) state.scroll[file] = Math.round(top)
  const keys = Object.keys(state.scroll)
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_SCROLL_ENTRIES))) delete state.scroll[k]
  persist()
}

/** 设置某个文件的一项记录（undefined 为删除）；最近用到的排在后面，超出上限淘汰最早的 */
function setEntry<T>(map: Record<string, T>, file: string, value: T | undefined) {
  delete map[file]
  if (value !== undefined) map[file] = value
  const keys = Object.keys(map)
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_FILE_ENTRIES))) delete map[k]
  persist()
}

export const getEncoding = (file: string): EncodingChoice | undefined => state.encodings[file]
export const setEncoding = (file: string, e: EncodingChoice | undefined) => setEntry(state.encodings, file, e)

export const getFolds = (file: string) => state.folds[file] ?? []
export const setFolds = (file: string, keys: string[]) => setEntry(state.folds, file, keys.length ? keys : undefined)

/** 文件或文件夹改名后，编码选择、折叠状态和阅读位置跟着走 */
export function moveEntries(from: string, to: string) {
  for (const map of [state.encodings, state.folds, state.scroll] as Record<string, unknown>[]) {
    for (const k of Object.keys(map)) {
      if (k !== from && !k.startsWith(from + path.sep)) continue
      map[to + k.slice(from.length)] = map[k]
      delete map[k]
    }
  }
  persist()
}

export const getRecent = () => state.recent

export function addRecent(file: string) {
  state.recent = [file, ...state.recent.filter((f) => f !== file)].slice(0, MAX_RECENT)
  persist()
}

export function removeRecent(file: string) {
  state.recent = state.recent.filter((f) => f !== file)
  persist()
}
