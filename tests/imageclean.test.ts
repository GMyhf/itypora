import { describe, expect, it } from 'vitest'
import { isImage, mentions, searchable } from '../src/main/imageclean'

describe('图片是否被引用', () => {
  const used = (text: string, name: string) => mentions(searchable(text), name)
  it.each([
    ['普通链接', '![](a.assets/1.png)', '1.png'],
    ['URL 编码', '![](a.assets/%E5%9B%BE%201.png)', '图 1.png'],
    ['小写编码', '![](a.assets/%e5%9b%be%201.png)', '图 1.png'],
    ['尖括号里不编码', '![](<a.assets/图 1.png>)', '图 1.png'],
    ['HTML 标签与实体', '<img src="a.assets/x&amp;y.png">', 'x&y.png'],
    ['反斜杠转义', '![](a.assets/x\\_1\\(2\\).png)', 'x_1(2).png'],
    ['大小写不同', '![](a.assets/A.PNG)', 'a.png'],
    ['参考式链接', '[p]: a.assets/1.png', '1.png'],
    ['注释里也算', '<!-- a.assets/1.png -->', '1.png'],
    ['别处有不合法的 %', '100% 与 %E5 坏的 ![](%E5%9B%BE.png)', '图.png'],
    ['分解形式的字符', `![](a.assets/${encodeURIComponent('é'.normalize('NFD'))}.png)`, 'é.png'],
    ['文件名本身带 %', '![](a.assets/50%25.png)', '50%.png'],
  ])('%s', (_n, text, name) => expect(used(text, name)).toBe(true))
  it('没出现过的不算', () => expect(used('![](a.assets/2.png)', '1.png')).toBe(false))
  it('只认图片文件', () => {
    expect(['a.png', 'b.JPG', 'c.svg', '.DS_Store', 'd.pdf', '.x.png'].filter(isImage)).toEqual(['a.png', 'b.JPG', 'c.svg'])
  })
})
