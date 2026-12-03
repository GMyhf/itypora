import { BrowserWindow } from 'electron'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'

/** 一张位图：png 是 2 倍分辨率的图片，width/height 是按 1 倍计的显示尺寸（CSS 像素） */
export interface Raster {
  png: Buffer
  width: number
  height: number
}

const SCALE = 2

/**
 * 把若干段 HTML（KaTeX 公式、Mermaid 的 SVG 等）各自截成 PNG。
 * 用一个隐藏的离屏窗口逐个放进页面、量尺寸、截图；Word 导出和公众号复制都靠它把公式、图表变成图片。
 */
export async function rasterize(snippets: string[], css: string): Promise<(Raster | null)[]> {
  if (!snippets.length) return []
  const win = new BrowserWindow({
    show: false,
    width: 1600,
    height: 1200,
    webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false, javascript: true },
  })
  win.webContents.setFrameRate(30)
  const tmp = path.join(os.tmpdir(), `itypora-raster-${Date.now()}.html`)
  const page = `<!doctype html><html><head><meta charset="utf-8"><style>${css}
html,body{margin:0;background:#fff;color:#1f2328}
#box{position:absolute;left:0;top:0;display:inline-block;padding:2px 3px;zoom:${SCALE};white-space:nowrap;font:16px/1.4 -apple-system,'PingFang SC','Microsoft YaHei',sans-serif}
#box .katex-display{margin:0}
</style></head><body><div id="box"></div></body></html>`
  await fs.writeFile(tmp, page, 'utf8')
  const out: (Raster | null)[] = []
  try {
    await win.loadFile(tmp)
    for (const html of snippets) {
      try {
        const rect = (await win.webContents.executeJavaScript(
          `(async () => {
            const box = document.getElementById('box')
            box.innerHTML = ${JSON.stringify(html)}
            await document.fonts.ready
            await Promise.all([...box.querySelectorAll('img')].map((i) => i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r })))
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
            const b = box.getBoundingClientRect()
            return { x: 0, y: 0, width: Math.ceil(b.width), height: Math.ceil(b.height) }
          })()`,
          true,
        )) as Electron.Rectangle
        if (!rect.width || !rect.height) {
          out.push(null)
          continue
        }
        const [w, h] = win.getContentSize()
        if (rect.width > w || rect.height > h) {
          win.setContentSize(Math.max(w, rect.width + 20), Math.max(h, rect.height + 20))
          await new Promise((r) => setTimeout(r, 120))
        }
        win.webContents.invalidate()
        await new Promise((r) => setTimeout(r, 60))
        const img = await win.webContents.capturePage(rect)
        out.push({ png: img.toPNG(), width: rect.width / SCALE, height: rect.height / SCALE })
      } catch {
        out.push(null)
      }
    }
  } finally {
    win.destroy()
    fs.unlink(tmp).catch(() => {})
  }
  return out
}
