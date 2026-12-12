import { describe, expect, it } from 'vitest'
import { splitFrontMatter } from '../src/main/frontmatter'

describe('splitFrontMatter', () => {
  it('拆出元数据与正文，兼容 CRLF、注释和中文键', () => {
    expect(splitFrontMatter('---\ntitle: 测试\ntags: [a]\n---\n\n# 标题\n')).toEqual({ value: 'title: 测试\ntags: [a]', body: '\n# 标题\n' })
    expect(splitFrontMatter('---\r\n# 注释\r\n标题: 甲\r\n---\r\n正文')).toEqual({ value: '# 注释\n标题: 甲', body: '正文' })
    expect(splitFrontMatter('---\n---\n正文')).toEqual({ value: '', body: '正文' })
  })
  it('用 --- 分隔的正文不算', () => {
    expect(splitFrontMatter('---\n\n# 第一页\n\n---\n\n# 第二页\n')).toBeNull()
    expect(splitFrontMatter('---\n\n# 第一页\n\n作者: 甲\n\n---\n')).toBeNull()
    expect(splitFrontMatter('---\n# 第一页\n---\n')).toBeNull()
    expect(splitFrontMatter('---\n\n---\n')).toBeNull()
    expect(splitFrontMatter('正文\n\n---\na: 1\n---\n')).toBeNull()
    expect(splitFrontMatter('---\na: 1\n')).toBeNull()
  })
})
