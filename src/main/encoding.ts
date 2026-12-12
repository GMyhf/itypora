import iconv from 'iconv-lite'

/**
 * 文本文件的编码：打开时识别，保存时按原编码写回。
 * 中文 Windows 上的旧文档多为 GBK，一律按 UTF-8 读会变成乱码，再保存就把原文毁掉了。
 */

export type Encoding = 'utf8' | 'utf16le' | 'utf16be' | 'gb18030' | 'big5'

export interface FileEncoding {
  name: Encoding
  bom: boolean
  /** 有字节无法识别，文字已有丢失：不能自动写回原文件 */
  lossy: boolean
}

export const UTF8: FileEncoding = { name: 'utf8', bom: false, lossy: false }

const LABELS: Record<Encoding, string> = {
  utf8: 'UTF-8',
  utf16le: 'UTF-16 LE',
  utf16be: 'UTF-16 BE',
  gb18030: 'GBK / GB18030',
  big5: 'Big5',
}

/** 可以手动指定的编码 */
export const ENCODINGS = Object.entries(LABELS) as [Encoding, string][]

/** 状态栏显示的编码名 */
export const encodingLabel = (e: FileEncoding) =>
  e.lossy ? '编码无法识别，不会自动保存' : e.name === 'utf8' && e.bom ? 'UTF-8（带 BOM）' : LABELS[e.name]

/** 用户手动指定过的编码，或已知自动识别会认错的文件应该用的编码 */
export interface EncodingChoice {
  name: Encoding
  /** 指定时自动识别的结果是 UTF-8（如“模”字的 GBK 恰好也是合法 UTF-8）。
   *  不是这种情况的话，文件后来变成了 UTF-8 就以自动识别为准，例如被别的程序转换过 */
  overUtf8: boolean
}

const BOMS: [Encoding, number[]][] = [
  ['utf8', [0xef, 0xbb, 0xbf]],
  ['utf16le', [0xff, 0xfe]],
  ['utf16be', [0xfe, 0xff]],
]

const decodeAs = (bytes: Buffer, name: Encoding) => iconv.decode(bytes, name, { stripBOM: false })

/** 能一个字节不差地还原，才算真正识别 */
function decodeExact(bytes: Buffer, name: Encoding): string | null {
  const text = decodeAs(bytes, name)
  return iconv.encode(text, name).equals(bytes) ? text : null
}

/** 双字节字符中落在常用区（标点与常用汉字）的比例，用来区分 GBK 与 Big5 */
function commonRatio(bytes: Buffer, common: (lead: number, trail: number) => boolean): number {
  let total = 0
  let hit = 0
  for (let i = 0; i + 1 < bytes.length; i++) {
    if (bytes[i] < 0x80) continue
    total++
    if (common(bytes[i], bytes[i + 1])) hit++
    i++
  }
  return total ? hit / total : 0
}
const gbCommon = (a: number, b: number) => b >= 0xa1 && ((a >= 0xa1 && a <= 0xa3) || (a >= 0xb0 && a <= 0xd7))
const big5Common = (a: number, b: number) => ((b >= 0x40 && b <= 0x7e) || b >= 0xa1) && a >= 0xa1 && a <= 0xc6

export function decodeText(bytes: Buffer): { text: string; encoding: FileEncoding } {
  for (const [name, mark] of BOMS) {
    if (!mark.every((b, i) => bytes[i] === b)) continue
    const body = bytes.subarray(mark.length)
    const text = decodeExact(body, name)
    return { text: text ?? decodeAs(body, name), encoding: { name, bom: true, lossy: text === null } }
  }
  const utf8 = decodeExact(bytes, 'utf8')
  if (utf8 !== null) return { text: utf8, encoding: { ...UTF8 } }
  const gb = decodeExact(bytes, 'gb18030')
  const big5 = decodeExact(bytes, 'big5')
  const preferBig5 = big5 !== null && (gb === null || commonRatio(bytes, big5Common) > commonRatio(bytes, gbCommon))
  if (preferBig5) return { text: big5, encoding: { name: 'big5', bom: false, lossy: false } }
  if (gb !== null) return { text: gb, encoding: { name: 'gb18030', bom: false, lossy: false } }
  return { text: decodeAs(bytes, 'utf8'), encoding: { name: 'utf8', bom: false, lossy: true } }
}

/** 按指定的编码读，不做识别 */
export function decodeTextAs(bytes: Buffer, name: Encoding): { text: string; encoding: FileEncoding } {
  const mark = BOMS.find(([n]) => n === name)?.[1]
  const bom = !!mark && mark.every((b, i) => bytes[i] === b)
  const body = bom ? bytes.subarray(mark.length) : bytes
  const text = decodeExact(body, name)
  return { text: text ?? decodeAs(body, name), encoding: { name, bom, lossy: text === null } }
}

/** 自动识别，指定过编码的按指定的来 */
export function decodeChosen(bytes: Buffer, choice: EncodingChoice | undefined) {
  const auto = decodeText(bytes)
  if (!choice || choice.name === auto.encoding.name) return auto
  if (auto.encoding.name === 'utf8' && !auto.encoding.lossy && !choice.overUtf8) return auto
  return decodeTextAs(bytes, choice.name)
}

/** 记下对一个文件的编码选择 */
export function chooseEncoding(bytes: Buffer, name: Encoding): EncodingChoice {
  const auto = decodeText(bytes).encoding
  return { name, overUtf8: auto.name === 'utf8' && !auto.lossy }
}

/** 按指定编码写出。原编码装不下的字符（如 Big5 里的 emoji）会丢，这时改用 UTF-8，返回实际使用的编码 */
export function encodeText(text: string, encoding: FileEncoding): { bytes: Buffer; encoding: FileEncoding } {
  let used: FileEncoding = { ...encoding, lossy: false }
  let body = iconv.encode(text, used.name)
  if (used.name === 'big5' && decodeAs(body, used.name) !== text) {
    used = { ...UTF8 }
    body = iconv.encode(text, 'utf8')
  }
  const mark = used.bom ? BOMS.find(([n]) => n === used.name)?.[1] : undefined
  return { bytes: mark ? Buffer.concat([Buffer.from(mark), body]) : body, encoding: used }
}
