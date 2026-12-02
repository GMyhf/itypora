import { describe, expect, it } from 'vitest'
import { unescapeCallouts } from '../src/main/callout'
import { matchLines, preserveUntouched } from '../src/main/preserve'

describe('matchLines', () => {
  it('找出相等行的对应关系', () => {
    expect(matchLines(['a', 'b', 'c', 'd'], ['a', 'x', 'c', 'd', 'e'])).toEqual([
      [0, 0],
      [2, 2],
      [3, 3],
    ])
  })
  it('一边为空', () => {
    expect(matchLines([], ['a'])).toEqual([])
    expect(matchLines(['a', 'b'], ['a'])).toEqual([[0, 0]])
  })
  it('结果是一个最长公共子序列', () => {
    const a = 'abcabba'.split('')
    const b = 'cbabac'.split('')
    const pairs = matchLines(a, b)!
    expect(pairs.length).toBe(4)
    for (const [i, j] of pairs) expect(a[i]).toBe(b[j])
  })
})

describe('preserveUntouched', () => {
  const original = '* a\n* b\n\npara one\n\n|x|y|\n|---|---|\n|1|2|\n'
  const baseline = '- a\n- b\n\npara one\n\n| x | y |\n| - | - |\n| 1 | 2 |\n'

  it('没有改动时原样返回磁盘内容', () => {
    expect(preserveUntouched(original, baseline, baseline)).toBe(original)
  })

  it('只替换改过的段落，被规整的列表和表格保持原样', () => {
    const current = baseline.replace('para one', 'para two')
    expect(preserveUntouched(original, baseline, current)).toBe(original.replace('para one', 'para two'))
  })

  it('改了被规整的块时，整块采用编辑器写法', () => {
    const current = baseline.replace('| 1 | 2 |', '| 1 | 3 |')
    expect(preserveUntouched(original, baseline, current)).toBe(
      '* a\n* b\n\npara one\n\n| x | y |\n| - | - |\n| 1 | 3 |\n',
    )
  })

  it('新增与删除段落', () => {
    const added = baseline.replace('para one\n', 'para one\n\nnew\n')
    expect(preserveUntouched(original, baseline, added)).toBe(original.replace('para one\n', 'para one\n\nnew\n'))
    const removed = baseline.replace('para one\n\n', '')
    expect(preserveUntouched(original, baseline, removed)).toBe(original.replace('para one\n\n', ''))
  })

  it('保留 CRLF 换行，新内容也用 CRLF', () => {
    const o = 'a\r\n\r\nb\r\n'
    const b = 'a\n\nb\n'
    expect(preserveUntouched(o, b, 'a\n\nc\n')).toBe('a\r\n\r\nc\r\n')
    expect(preserveUntouched(o, b, 'a\n\nb\n\nd\n')).toBe('a\r\n\r\nb\r\n\r\nd\r\n')
  })

  it('原文与编辑器输出一致时直接用当前内容', () => {
    expect(preserveUntouched('x\n', 'x\n', 'y\n')).toBe('y\n')
  })
})

describe('unescapeCallouts', () => {
  it('还原编辑器转义的提示块标记', () => {
    expect(unescapeCallouts('> \\[!NOTE]\n> x\n\n> > \\[!tip\\]\n\\[!NOTE]\n')).toBe('> [!NOTE]\n> x\n\n> > [!tip]\n\\[!NOTE]\n')
  })
})
