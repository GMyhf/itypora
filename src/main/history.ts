import { createHash } from 'crypto'
import { promises as fs } from 'fs'
import path from 'path'
import { writeFileAtomic } from './atomic'

/**
 * 历史版本：覆盖一份文件之前，把它原来的字节原样留一份底。
 *
 * 存在应用数据目录的 history/<路径哈希>/ 下，不往用户的文件夹里放东西：
 *   path.txt                          原文件的完整路径（改名时据此找到并迁移）
 *   <留底时间>-<内容写下的时间>.bak     原文件的字节，编码不变
 * 当前内容就是磁盘上的文件本身，不在历史里。
 */

export interface Version {
  id: string
  /** 留底的时间：淘汰旧版本按它算（很久没动的文件，内容时间可能是几年前） */
  saved: number
  /** 这份内容写下的时间，显示给用户看 */
  time: number
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** 自动保存很频繁，连续编辑时最多每隔这么久留一版 */
const INTERVAL = 5 * MINUTE
const MAX_AGE = 180 * DAY
const MAX_VERSIONS = 200
/** 超过这个大小的文件不留历史 */
const MAX_SIZE = 20 * 1024 * 1024

const NAME = /^(\d+)-(\d+)\.bak$/

/** 连续编辑中途的自动保存不留；隔够了时间，或这份内容已经放了一阵子（上次编辑的收尾）才留 */
export function worthKeeping(time: number, last: Version | undefined, now: number): boolean {
  return !last || time - last.time >= INTERVAL || now - time >= INTERVAL
}

/** 该淘汰的版本：一天内全留，一周内每小时留最后一版，更早的每天留最后一版。versions 从新到旧 */
export function expired(versions: Version[], now: number): Version[] {
  const seen = new Set<string>()
  let kept = 0
  return versions.filter((v) => {
    const age = now - v.saved
    if (age > MAX_AGE || kept >= MAX_VERSIONS) return true
    if (age > DAY) {
      const slot = age > 7 * DAY ? `d${Math.floor(v.saved / DAY)}` : `h${Math.floor(v.saved / HOUR)}`
      if (seen.has(slot)) return true
      seen.add(slot)
    }
    kept++
    return false
  })
}

export class History {
  /** 同一进程内的写入排队执行，避免留底、迁移、清理互相踩踏 */
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private root: () => string) {}

  private run<T>(job: () => Promise<T>): Promise<T> {
    const p = this.queue.then(job, job)
    this.queue = p.catch(() => {})
    return p
  }

  private dir(file: string) {
    return path.join(this.root(), createHash('sha256').update(file).digest('hex').slice(0, 32))
  }

  private async scan(dir: string): Promise<Version[]> {
    const names = await fs.readdir(dir).catch(() => [] as string[])
    return names
      .flatMap((n) => {
        const m = NAME.exec(n)
        return m ? [{ id: n.slice(0, -4), saved: Number(m[1]), time: Number(m[2]) }] : []
      })
      .sort((a, b) => b.saved - a.saved)
  }

  /** 从新到旧 */
  list(file: string): Promise<Version[]> {
    return this.run(() => this.scan(this.dir(file)))
  }

  read(file: string, id: string): Promise<Buffer> {
    if (!NAME.test(`${id}.bak`)) return Promise.reject(new Error('无效的版本'))
    return this.run(() => fs.readFile(path.join(this.dir(file), `${id}.bak`)))
  }

  /** 留一版。force 为假时由 worthKeeping 决定；与最近一版相同则不重复留 */
  add(file: string, bytes: Uint8Array, time: number, force: boolean, now = Date.now()): Promise<boolean> {
    return this.run(async () => {
      if (!bytes.length || bytes.length > MAX_SIZE) return false
      const dir = this.dir(file)
      const versions = await this.scan(dir)
      const last = versions[0]
      if (!force && !worthKeeping(time, last, now)) return false
      if (last && (await fs.readFile(path.join(dir, `${last.id}.bak`))).equals(bytes)) return false
      await fs.mkdir(dir, { recursive: true })
      await fs.writeFile(path.join(dir, 'path.txt'), file)
      // 同一毫秒内连续留底时错开，保证先后顺序
      const saved = Math.max(now, (last?.saved ?? 0) + 1)
      const v = { id: `${saved}-${Math.round(time)}`, saved, time: Math.round(time) }
      await writeFileAtomic(path.join(dir, `${v.id}.bak`), bytes)
      for (const old of expired([v, ...versions], now)) await fs.rm(path.join(dir, `${old.id}.bak`), { force: true })
      return true
    })
  }

  clear(file: string): Promise<void> {
    return this.run(() => fs.rm(this.dir(file), { recursive: true, force: true }))
  }

  private async entries(): Promise<{ dir: string; file: string }[]> {
    const out: { dir: string; file: string }[] = []
    for (const name of await fs.readdir(this.root()).catch(() => [] as string[])) {
      const dir = path.join(this.root(), name)
      const file = await fs.readFile(path.join(dir, 'path.txt'), 'utf8').catch(() => null)
      if (file) out.push({ dir, file })
    }
    return out
  }

  /** 文件或文件夹在应用里改名后，历史跟着走 */
  move(from: string, to: string): Promise<void> {
    return this.run(async () => {
      for (const { dir, file } of await this.entries()) {
        if (file !== from && !file.startsWith(from + path.sep)) continue
        const next = to + file.slice(from.length)
        const target = this.dir(next)
        // 新路径上以前有过别的文件：两边的版本并到一起，不丢任何一方
        await fs.mkdir(target, { recursive: true })
        for (const n of await fs.readdir(dir)) if (NAME.test(n)) await fs.rename(path.join(dir, n), path.join(target, n))
        await fs.writeFile(path.join(target, 'path.txt'), next)
        await fs.rm(dir, { recursive: true, force: true })
      }
    })
  }

  /** 启动时清理过期的版本（很久没再编辑的文件不会触发 add 里的清理） */
  prune(now = Date.now()): Promise<void> {
    return this.run(async () => {
      for (const { dir } of await this.entries()) {
        const versions = await this.scan(dir)
        const old = expired(versions, now)
        if (old.length === versions.length) await fs.rm(dir, { recursive: true, force: true })
        else for (const v of old) await fs.rm(path.join(dir, `${v.id}.bak`), { force: true })
      }
    })
  }
}
