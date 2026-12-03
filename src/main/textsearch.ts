// 纯文本查找/模糊匹配。主进程（文件夹全文搜索）与渲染进程（编辑器内查找、快速打开）共用，不能依赖 electron。

export interface FindOptions {
  caseSensitive?: boolean
  regex?: boolean
  wholeWord?: boolean
}

const WORD = '[\\p{Script=Latin}\\p{Script=Greek}\\p{Script=Cyrillic}\\p{N}_]'
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** 按选项构造全局正则；查询为空返回 null，正则写错抛出 SyntaxError */
export function buildMatcher(query: string, opts: FindOptions = {}): RegExp | null {
  if (!query) return null
  let src = opts.regex ? query : escapeRe(query)
  // \b 不认识非 ASCII 字母；中文不按空格分词，紧挨汉字也算词边界
  if (opts.wholeWord) src = `(?<!${WORD})(?:${src})(?!${WORD})`
  return new RegExp(src, `g${opts.caseSensitive ? '' : 'i'}u`)
}

/** 所有匹配的 [起, 止)；跳过空匹配（如正则 a*），避免死循环 */
export function findAll(text: string, re: RegExp, limit = 10000): [number, number][] {
  const out: [number, number][] = []
  re.lastIndex = 0
  for (let m = re.exec(text); m && out.length < limit; m = re.exec(text)) {
    if (!m[0].length) {
      re.lastIndex++
      continue
    }
    out.push([m.index, m.index + m[0].length])
  }
  return out
}

/** 替换文本：正则模式下支持 $1、$& 等引用 */
export function replacementFor(matched: string, query: string, replace: string, opts: FindOptions): string {
  if (!opts.regex) return replace
  const re = buildMatcher(query, { ...opts })!
  return matched.replace(new RegExp(re.source, re.flags.replace('g', '')), replace)
}

export interface LineHit {
  line: number
  text: string
  /** 命中在 text 中的位置（text 可能被截断过） */
  start: number
  end: number
}

/** 逐行查找，返回带上下文的命中行（长行截出命中附近的一段） */
export function searchLines(content: string, re: RegExp, maxHits = 50): LineHit[] {
  const hits: LineHit[] = []
  const lines = content.split(/\r?\n/)
  for (let i = 0; i < lines.length && hits.length < maxHits; i++) {
    const line = lines[i]
    const m = findAll(line, re, 1)[0]
    if (!m) continue
    const from = Math.max(0, m[0] - 30)
    const to = Math.min(line.length, m[1] + 60)
    const prefix = from > 0 ? '…' : ''
    hits.push({
      line: i + 1,
      text: prefix + line.slice(from, to) + (to < line.length ? '…' : ''),
      start: m[0] - from + prefix.length,
      end: m[1] - from + prefix.length,
    })
  }
  return hits
}

/**
 * 模糊匹配打分：query 的字符须按顺序出现在 target 中（忽略大小写）。
 * 连续命中、命中在开头或分隔符之后得分更高；文件名部分的命中优先于目录部分。不匹配返回 -1。
 */
export function fuzzyScore(query: string, target: string): number {
  const q = query.toLowerCase().replace(/\s+/g, '')
  if (!q) return 0
  const t = target.toLowerCase()
  const nameStart = Math.max(target.lastIndexOf('/'), target.lastIndexOf('\\')) + 1
  let score = 0
  let ti = 0
  let prev = -2
  for (const ch of q) {
    const i = t.indexOf(ch, ti)
    if (i === -1) return -1
    let s = 1
    if (i === prev + 1) s += 5
    if (i === 0 || i === nameStart || /[\s/\\_\-.]/.test(t[i - 1])) s += 3
    if (i >= nameStart) s += 2
    score += s
    prev = i
    ti = i + 1
  }
  // 同分时短路径优先
  return score - target.length / 1000
}
