import iconv from 'iconv-lite'
import { describe, expect, it } from 'vitest'
import { chooseEncoding, decodeChosen, decodeText, decodeTextAs, encodeText, encodingLabel } from '../src/main/encoding'

const zh = '# 中文标题\r\n\r\n这是一段国标编码的正文，含标点“引号”。\r\n'
const tw = '# 中文標題\n\n這是一段繁體中文的內容，測試編碼識別。\n'

describe('decodeText / encodeText', () => {
  it.each([
    ['utf8', zh],
    ['gb18030', zh],
    ['gb18030', '短'],
    ['big5', tw],
  ] as const)('%s 识别正确，原样写回一个字节不差', (name, text) => {
    const bytes = iconv.encode(text, name)
    const r = decodeText(bytes)
    expect(r).toEqual({ text, encoding: { name, bom: false, lossy: false } })
    expect(encodeText(r.text, r.encoding).bytes.equals(bytes)).toBe(true)
  })

  it.each(['utf8', 'utf16le', 'utf16be'] as const)('%s 带 BOM：文字里不含 BOM，写回时补上', (name) => {
    const bytes = Buffer.concat([Buffer.from({ utf8: [0xef, 0xbb, 0xbf], utf16le: [0xff, 0xfe], utf16be: [0xfe, 0xff] }[name]), iconv.encode(zh, name)])
    const r = decodeText(bytes)
    expect(r.text).toBe(zh)
    expect(r.encoding).toEqual({ name, bom: true, lossy: false })
    expect(encodeText(r.text, r.encoding).bytes.equals(bytes)).toBe(true)
  })

  it('GBK 文件里加入 emoji 仍按原编码保存且不丢字', () => {
    const { encoding } = decodeText(iconv.encode(zh, 'gbk'))
    const out = encodeText(zh + '😀', encoding)
    expect(out.encoding.name).toBe('gb18030')
    expect(decodeText(out.bytes).text).toBe(zh + '😀')
  })

  it('Big5 装不下的字符改用 UTF-8 保存', () => {
    const out = encodeText(tw + '😀', { name: 'big5', bom: false, lossy: false })
    expect(out.encoding.name).toBe('utf8')
    expect(out.bytes.toString('utf8')).toBe(tw + '😀')
  })

  it('混有坏字节的文件标记为 lossy', () => {
    const r = decodeText(Buffer.concat([Buffer.from(zh), Buffer.from([0xff, 0x20, 0xff])]))
    expect(r.encoding.lossy).toBe(true)
    expect(encodingLabel(r.encoding)).toContain('不会自动保存')
  })

  it('空文件是 UTF-8', () => {
    expect(decodeText(Buffer.alloc(0))).toEqual({ text: '', encoding: { name: 'utf8', bom: false, lossy: false } })
  })
})

describe('手动指定编码', () => {
  // 自动识别会把这几个字的 Big5 认成 GBK
  const short = ['中文', '測試', '臺灣', '繁體字', '你好', '編碼', '一二三', '電腦'].map((t) => ({ t, bytes: iconv.encode(t, 'big5') })).find((x) => decodeText(x.bytes).encoding.name !== 'big5')!

  it('认错的短文件按指定编码读，原样写回', () => {
    expect(short).toBeTruthy()
    const r = decodeChosen(short.bytes, chooseEncoding(short.bytes, 'big5'))
    expect(r).toEqual({ text: short.t, encoding: { name: 'big5', bom: false, lossy: false } })
    expect(encodeText(r.text, r.encoding).bytes.equals(short.bytes)).toBe(true)
  })
  it('指定之后文件被别的程序转成了 UTF-8：以 UTF-8 为准', () => {
    expect(decodeChosen(Buffer.from(short.t), chooseEncoding(short.bytes, 'big5')).text).toBe(short.t)
  })
  it('GBK 的“模”恰好是合法 UTF-8，也能指定回 GBK', () => {
    const bytes = iconv.encode('模', 'gb18030')
    expect(decodeText(bytes).encoding.name).toBe('utf8')
    expect(decodeChosen(bytes, chooseEncoding(bytes, 'gb18030')).text).toBe('模')
  })
  it('没有 BOM 的 UTF-16', () => {
    const bytes = iconv.encode(zh, 'utf16le')
    const r = decodeTextAs(bytes, 'utf16le')
    expect(r).toEqual({ text: zh, encoding: { name: 'utf16le', bom: false, lossy: false } })
    expect(encodeText(r.text, r.encoding).bytes.equals(bytes)).toBe(true)
  })
  it('指定了不合适的编码：标记 lossy', () => {
    expect(decodeTextAs(iconv.encode(zh, 'gb18030'), 'utf8').encoding.lossy).toBe(true)
  })
})
