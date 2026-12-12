import iconv from 'iconv-lite'
import { promises as fs } from 'fs'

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

/** 状态栏显示的编码名；普通 UTF-8 不必显示 */
export const encodingLabel = (e: FileEncoding) => (e.lossy ? '编码无法识别，不会自动保存' : e.name === 'utf8' ? '' : LABELS[e.name])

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

export const readText = async (file: string) => decodeText(await fs.readFile(file))
