import { app, BrowserWindow, dialog, net, shell } from 'electron'
import type { AppUpdater } from 'electron-updater'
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

// ---------- 应用内更新（仅 Windows 安装版） ----------
// macOS 上系统只允许已签名的应用自我更新，仍然打开下载链接。

let updater: AppUpdater | null = null
let state: 'idle' | 'downloading' | 'ready' = 'idle'
/** 用户选了“重启并安装”：等窗口都保存、关闭之后再启动安装程序 */
let restartToInstall = false

const canSelfUpdate = () => process.platform === 'win32' && app.isPackaged

function progress(text: string, ratio: number) {
  for (const w of BrowserWindow.getAllWindows()) {
    w.setProgressBar(ratio)
    w.webContents.send('cmd', 'update-progress', text)
  }
}

/** 下载安装包（多半只下载变化的部分），校验 SHA-512 后返回 */
async function download(expected: string) {
  if (!updater) {
    // 用到时才加载，不拖慢启动
    updater = (require('electron-updater') as typeof import('electron-updater')).autoUpdater
    updater.autoDownload = false
    updater.autoInstallOnAppQuit = true // 选了“以后再说”的，下次退出时静默安装
    updater.on('download-progress', (p) => progress(`正在下载更新 ${Math.floor(p.percent)}%`, p.percent / 100))
    updater.on('error', () => {}) // 下载的错误由调用处处理；没有监听会变成未捕获异常
  }
  const r = await updater.checkForUpdates()
  if (!r || compareVersions(r.updateInfo.version, expected) < 0) throw new Error('更新信息还没有准备好')
  await updater.downloadUpdate()
}

async function updateInApp(version: string, ask: (o: Electron.MessageBoxOptions) => Promise<Electron.MessageBoxReturnValue>, fallback: () => void) {
  state = 'downloading'
  progress('正在下载更新…', 2) // 大于 1 显示为不确定进度
  try {
    await download(version)
    state = 'ready'
  } catch (err) {
    state = 'idle'
    const r = await ask({
      type: 'warning',
      message: '自动更新没有成功',
      detail: `${(err as Error).message?.split('\n')[0] ?? err}\n\n可以改为下载安装包手动安装。`,
      buttons: ['下载安装包', '取消'],
      defaultId: 0,
      cancelId: 1,
    })
    if (r.response === 0) fallback()
    return
  } finally {
    progress('', -1)
  }
  await askRestart(version, ask)
}

async function askRestart(version: string, ask: (o: Electron.MessageBoxOptions) => Promise<Electron.MessageBoxReturnValue>) {
  const r = await ask({
    type: 'info',
    message: `${version} 已下载好`,
    detail: '现在重启会先保存打开的文档，装好后自动重新打开。也可以继续工作，退出 iTypora 时会自动安装。',
    buttons: ['重启并安装', '退出时再装'],
    defaultId: 0,
    cancelId: 1,
  })
  if (r.response !== 0) return
  restartToInstall = true
  app.quit()
}

/** 退出被用户取消：不再重启安装（下次正常退出时仍会安装） */
export const cancelInstall = () => void (restartToInstall = false)

export function installIfPending() {
  if (!restartToInstall || !updater) return
  restartToInstall = false
  updater.quitAndInstall(true, true)
}

/**
 * 查询 GitHub 上的最新版本，比当前新就提示。Windows 安装版在应用里下载安装，macOS（未签名）打开下载链接。
 * manual 为 true 时（菜单“检查更新…”）已是最新或出错也会告知；自动检查时静默。
 */
export async function checkForUpdates(manual: boolean, current: string, win?: BrowserWindow | null) {
  if (state === 'downloading') return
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
  const version = latest.replace(/^v/, '')
  if (state === 'ready') {
    if (manual) await askRestart(version, opts)
    return
  }
  const notes = (rel.body ?? '').trim()
  // 按平台挑安装包：macOS 用 dmg，Windows 用 exe 安装程序
  const dmg = rel.assets?.find((a) => a.name.endsWith(process.platform === 'win32' ? '.exe' : '.dmg'))
  const r = await opts({
    type: 'info',
    message: `发现新版本 ${version}`,
    detail: `当前版本 ${current}。${notes ? `\n\n${notes.length > 600 ? notes.slice(0, 600) + '…' : notes}` : ''}`,
    buttons: [canSelfUpdate() ? '下载并更新' : dmg ? '下载安装包' : '打开下载页', '以后再说'],
    defaultId: 0,
    cancelId: 1,
  })
  if (r.response !== 0) return
  const openDownload = () => void shell.openExternal(dmg?.browser_download_url ?? rel.html_url)
  if (canSelfUpdate()) await updateInApp(version, opts, openDownload)
  else openDownload()
}

/** 启动后自动检查：设置里开启、且距上次检查超过一天 */
export function scheduleUpdateCheck(current: string) {
  const s = getSettings()
  if (!s.checkUpdates || !app.isPackaged || Date.now() - s.lastUpdateCheck < DAY) return
  setTimeout(() => checkForUpdates(false, current, BrowserWindow.getFocusedWindow()), 8000)
}
