import { describe, expect, it } from 'vitest'
import { buildMatcher, findAll, fuzzyScore, replacementFor, searchLines } from '../src/main/textsearch'

describe('buildMatcher / findAll', () => {
  it('默认忽略大小写、按字面匹配', () => {
    const re = buildMatcher('a.b')!
    expect(findAll('A.B axb a.b', re)).toEqual([
      [0, 3],
      [8, 11],
    ])
  })
  it('区分大小写', () => {
    expect(findAll('Foo foo', buildMatcher('foo', { caseSensitive: true })!)).toEqual([[4, 7]])
  })
  it('正则，并跳过空匹配', () => {
    expect(findAll('a1 b22', buildMatcher('\\d+', { regex: true })!)).toEqual([
      [1, 2],
      [4, 6],
    ])
    expect(findAll('abc', buildMatcher('x*', { regex: true })!)).toEqual([])
  })
  it('正则写错时抛错，空查询返回 null', () => {
    expect(() => buildMatcher('(', { regex: true })).toThrow()
    expect(buildMatcher('')).toBeNull()
  })
  it('全词匹配（含中文边界）', () => {
    const re = buildMatcher('cat', { wholeWord: true })!
    expect(findAll('cat concat cat_x 猫cat', re)).toEqual([
      [0, 3],
      [18, 21],
    ])
  })
  it('正则替换支持分组引用', () => {
    expect(replacementFor('2026-12', '(\\d+)-(\\d+)', '$2/$1', { regex: true })).toBe('12/2026')
    expect(replacementFor('abc', 'abc', '$1', {})).toBe('$1')
  })
})

describe('searchLines', () => {
  it('返回命中行号与位置', () => {
    const hits = searchLines('第一行\n这里有 Key 词\n无', buildMatcher('key')!)
    expect(hits).toHaveLength(1)
    expect(hits[0].line).toBe(2)
    expect(hits[0].text.slice(hits[0].start, hits[0].end)).toBe('Key')
  })
  it('长行截取命中附近', () => {
    const line = 'x'.repeat(200) + 'needle' + 'y'.repeat(200)
    const [h] = searchLines(line, buildMatcher('needle')!)
    expect(h.text.startsWith('…')).toBe(true)
    expect(h.text.slice(h.start, h.end)).toBe('needle')
  })
})

describe('fuzzyScore', () => {
  it('按顺序匹配，不匹配为 -1', () => {
    expect(fuzzyScore('rdm', 'docs/readme.md')).toBeGreaterThan(0)
    expect(fuzzyScore('mdr', 'docs/readme.md')).toBe(-1)
  })
  it('文件名命中优先于目录命中，连续命中优先', () => {
    expect(fuzzyScore('note', 'a/notes.md')).toBeGreaterThan(fuzzyScore('note', 'notes/a.md'))
    expect(fuzzyScore('plan', 'plan.md')).toBeGreaterThan(fuzzyScore('plan', 'p-l-a-n.md'))
  })
})
