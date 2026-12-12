import { mkdtempSync, promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import { beforeEach, describe, expect, it } from 'vitest'
import { expired, History, Version, worthKeeping } from '../src/main/history'
import { diffLines } from '../src/main/linediff'

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const NOW = Date.UTC(2026, 11, 12, 12)
const v = (saved: number, time = saved): Version => ({ id: `${saved}-${time}`, saved, time })

describe('worthKeeping', () => {
  it('第一版总要留', () => expect(worthKeeping(NOW, undefined, NOW)).toBe(true))
  it('连续编辑时的自动保存合并', () => expect(worthKeeping(NOW - 2000, v(NOW - 4000), NOW)).toBe(false))
  it('距上一版够久', () => expect(worthKeeping(NOW - 1000, v(NOW - 6 * MIN), NOW)).toBe(true))
  it('上次编辑收尾的内容：离上一版很近也要留', () =>
    expect(worthKeeping(NOW - HOUR, v(NOW - HOUR - 2 * MIN), NOW)).toBe(true))
})

describe('expired', () => {
  it('一天内全留，一周内每小时一版，更早每天一版，半年以上不留', () => {
    const d3 = NOW - 3 * DAY
    const d30 = NOW - 30 * DAY
    const list = [v(NOW - MIN), v(NOW - 2 * MIN), v(d3 + 20 * MIN), v(d3 + 10 * MIN), v(d30 + 2 * HOUR), v(d30 + HOUR), v(NOW - 200 * DAY)]
    expect(expired(list, NOW)).toEqual([list[3], list[5], list[6]])
  })
  it('总数有上限，先淘汰最旧的', () => {
    const list = Array.from({ length: 205 }, (_, i) => v(NOW - i * 1000))
    expect(expired(list, NOW)).toEqual(list.slice(200))
  })
})

describe('History', () => {
  const make = (root: string) => new History(() => root)
  let h: History
  const a = path.resolve('/docs/a.md')
  const buf = (s: string) => Buffer.from(s)
  const texts = async (f: string) => Promise.all((await h.list(f)).map(async (x) => (await h.read(f, x.id)).toString()))
  beforeEach(() => void (h = make(mkdtempSync(path.join(os.tmpdir(), 'itypora-his-')))))

  it('原样保存字节，从新到旧列出', async () => {
    const gbk = Buffer.from([0xd6, 0xd0, 0xce, 0xc4])
    await h.add(a, gbk, NOW - DAY, false, NOW)
    await h.add(a, buf('二'), NOW + 1, true, NOW + 1)
    const list = await h.list(a)
    expect(list.map((x) => x.time)).toEqual([NOW + 1, NOW - DAY])
    expect((await h.read(a, list[1].id)).equals(gbk)).toBe(true)
  })
  it('内容没变、空文件都不留', async () => {
    expect(await h.add(a, buf('一'), NOW, true, NOW)).toBe(true)
    expect(await h.add(a, buf('一'), NOW + 1, true, NOW + 1)).toBe(false)
    expect(await h.add(a, buf(''), NOW + 2, true, NOW + 2)).toBe(false)
  })
  it('几年没动过的文件第一次编辑，原稿也留得住', async () => {
    await h.add(a, buf('旧稿'), NOW - 900 * DAY, false, NOW)
    await h.prune(NOW + DAY)
    expect(await texts(a)).toEqual(['旧稿'])
  })
  it('同一时刻的多次留底保持先后', async () => {
    await Promise.all(['1', '2', '3'].map((s) => h.add(a, buf(s), NOW, true, NOW)))
    expect(await texts(a)).toEqual(['3', '2', '1'])
  })
  it('文件和文件夹改名后历史跟着走，名字只是前缀相同的不受影响', async () => {
    const near = path.resolve('/docs2/a.md')
    await h.add(a, buf('甲'), NOW, true, NOW)
    await h.add(near, buf('邻'), NOW, true, NOW)
    await h.move(a, path.resolve('/docs/b.md'))
    await h.move(path.resolve('/docs'), path.resolve('/新'))
    expect(await texts(path.resolve('/新/b.md'))).toEqual(['甲'])
    expect(await texts(a)).toEqual([])
    expect(await texts(near)).toEqual(['邻'])
  })
  it('改名到有历史的路径：两边都保留', async () => {
    const b = path.resolve('/docs/b.md')
    await h.add(b, buf('乙'), NOW, true, NOW)
    await h.add(a, buf('甲'), NOW + 5, true, NOW + 5)
    await h.move(a, b)
    expect(await texts(b)).toEqual(['甲', '乙'])
  })
  it('清空与过期清理', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'itypora-his-'))
    h = make(root)
    await h.add(a, buf('甲'), NOW, true, NOW)
    await h.prune(NOW + 200 * DAY)
    expect(await fs.readdir(root)).toEqual([])
    await h.add(a, buf('甲'), NOW, true, NOW)
    await h.clear(a)
    expect(await h.list(a)).toEqual([])
  })
  it('拒绝不合法的版本号', async () => {
    await expect(h.read(a, '../path')).rejects.toThrow()
  })
})

describe('diffLines', () => {
  const show = (c: string, o: string) => diffLines(c, o).map((l) => ({ same: ' ', add: '+', del: '-' })[l.kind] + l.text)
  it('标出恢复后会回来和会消失的行', () => {
    expect(show('甲\n新\n丙', '甲\n旧\n丙')).toEqual([' 甲', '-新', '+旧', ' 丙'])
    expect(show('甲', '甲\n乙')).toEqual([' 甲', '+乙'])
    expect(show('甲\n乙', '乙')).toEqual(['-甲', ' 乙'])
  })
  it('换行符不同不算改动', () => expect(show('甲\r\n乙', '甲\n乙')).toEqual([' 甲', ' 乙']))
})
