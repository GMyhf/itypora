import { net } from 'electron'
import { promises as fs } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

export interface ImageData {
  data: Buffer
  /** 小写扩展名：png、jpg、gif、svg、webp…… */
  ext: string
  local: boolean
}

const MIME_EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/svg+xml': 'svg' }

/** 读取 Markdown 里引用的图片：相对路径（相对文档目录）、file://、data:、http(s)://（10 秒超时） */
export async function loadImage(src: string, baseDir: string | undefined): Promise<ImageData | null> {
  try {
    if (src.startsWith('data:')) {
      const m = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(src)
      if (!m) return null
      const data = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]))
      return { data, ext: MIME_EXT[m[1]] ?? m[1].split('/')[1] ?? 'png', local: true }
    }
    if (/^https?:/i.test(src)) {
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), 10000)
      try {
        const res = await net.fetch(src, { signal: ctrl.signal })
        if (!res.ok) return null
        const type = res.headers.get('content-type')?.split(';')[0] ?? ''
        const ext = MIME_EXT[type] ?? (type.startsWith('image/') ? type.slice(6) : path.extname(new URL(src).pathname).slice(1).toLowerCase() || 'png')
        return { data: Buffer.from(await res.arrayBuffer()), ext, local: false }
      } finally {
        clearTimeout(timer)
      }
    }
    let file: string
    if (src.startsWith('file:')) file = fileURLToPath(src)
    else {
      if (!baseDir) return null
      file = path.resolve(baseDir, decodeURIComponent(src.split(/[?#]/)[0]))
    }
    return { data: await fs.readFile(file), ext: path.extname(file).slice(1).toLowerCase() || 'png', local: true }
  } catch {
    return null
  }
}
