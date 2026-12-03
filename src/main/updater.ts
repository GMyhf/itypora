import { app, BrowserWindow, dialog, net, shell } from 'electron'
import { getSettings, patchSettings } from './settings'
import { compareVersions } from './version'

const REPO = 'GMyhf/itypora'
const DAY = 24 * 3600 * 1000

interface Release {
  tag_name: string
  name?: string
  body?: string
  html_url: string
  draft?: boolean
  prerelease?: boolean
  assets?: { name: string; browser_download_url: string }[]
}

async function latestRelease(): Promise<Release> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 15000)
  try {
    const res = await net.fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'iTypora-update-check' },
      signal: ctrl.signal,
    })
    if (res.status === 404) throw new Error('还没有发布任何版本')
    if (!res.ok) throw new Error(`GitHub 返回 ${res.status}`)
    return (await res.json()) as Release
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 查询 GitHub 上的最新版本，比当前新就提示下载（只打开下载页，不自动安装：应用未签名，无法自动更新）。
 * manual 为 true 时（菜单“检查更新…”）已是最新或出错也会告知；自动检查时静默。
 */
export async function checkForUpdates(manual: boolean, current: string, win?: BrowserWindow | null) {
  let rel: Release
  try {
    rel = await latestRelease()
  } catch (err) {
    if (manual) dialog.showErrorBox('检查更新失败', (err as Error).name === 'AbortError' ? '连接 GitHub 超时，请检查网络或代理。' : String((err as Error).message ?? err))
    return
  }
  if (!manual) patchSettings({ lastUpdateCheck: Date.now() }).catch(() => {})
  const latest = rel.tag_name
  const opts = (o: Electron.MessageBoxOptions) => (win && !win.isDestroyed() ? dialog.showMessageBox(win, o) : dialog.showMessageBox(o))
  if (compareVersions(latest, current) <= 0) {
    if (manual) opts({ type: 'info', message: '已是最新版本', detail: `当前版本 ${current}。` })
    return
  }
  const notes = (rel.body ?? '').trim()
  // 按平台挑安装包：macOS 用 dmg，Windows 用 exe 安装程序
  const dmg = rel.assets?.find((a) => a.name.endsWith(process.platform === 'win32' ? '.exe' : '.dmg'))
  const r = await opts({
    type: 'info',
    message: `发现新版本 ${latest.replace(/^v/, '')}`,
    detail: `当前版本 ${current}。${notes ? `\n\n${notes.length > 600 ? notes.slice(0, 600) + '…' : notes}` : ''}`,
    buttons: [dmg ? '下载安装包' : '打开下载页', '以后再说'],
    defaultId: 0,
    cancelId: 1,
  })
  if (r.response === 0) shell.openExternal(dmg?.browser_download_url ?? rel.html_url)
}

/** 启动后自动检查：设置里开启、且距上次检查超过一天 */
export function scheduleUpdateCheck(current: string) {
  const s = getSettings()
  if (!s.checkUpdates || !app.isPackaged || Date.now() - s.lastUpdateCheck < DAY) return
  setTimeout(() => checkForUpdates(false, current, BrowserWindow.getFocusedWindow()), 8000)
}
