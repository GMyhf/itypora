const CJK = /[぀-ヿ㐀-䶿一-鿿가-힯]/g

export interface Stats {
  words: number
  chars: number
  minutes: number
}

/** 拉丁等字母串、数字串各算一个词：0.01s 算 3 个，与 Typora 的计数接近 */
const WORD = /[\p{L}\p{M}]+|\p{N}+/gu

/** CJK 每个字算一个词，其余字母串、数字串各算一个词（与 Typora 的统计口径一致） */
export function countStats(text: string): Stats {
  const cjk = text.match(CJK)?.length ?? 0
  const latin = text.replace(CJK, ' ').match(WORD)?.length ?? 0
  const words = cjk + latin
  return {
    words,
    chars: text.replace(/\s/g, '').length,
    minutes: words ? Math.max(1, Math.round(words / 300)) : 0,
  }
}
