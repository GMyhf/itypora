// 开头的 YAML Front Matter。编辑器、导出、演示共用，不能依赖 electron。

export interface FrontMatter {
  /** 两条 --- 之间的内容（换行统一为 LF） */
  value: string
  body: string
}

/**
 * 拆出文首的 Front Matter；没有则返回 null。
 * 只有紧跟着 --- 就写、且第一行有效内容是“键: 值”才算，避免把用 --- 分隔的正文（如幻灯片第一页）当成元数据吞掉。
 */
export function splitFrontMatter(markdown: string): FrontMatter | null {
  const m = /^﻿?---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)??---[ \t]*(?:\r?\n|$)/.exec(markdown)
  if (!m) return null
  const value = (m[1] ?? '').replace(/\r\n/g, '\n')
  if (m[1] !== undefined) {
    const lines = value.split('\n')
    const first = lines.find((l) => l.trim() && !l.startsWith('#'))
    if (!lines[0].trim() || !first || !/^["']?[\p{L}\p{N}_][^:]*:(\s|$)/u.test(first)) return null
  }
  return { value, body: markdown.slice(m[0].length) }
}
