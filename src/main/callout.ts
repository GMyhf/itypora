// GitHub 风格提示块（> [!NOTE] 等）。主进程导出与渲染进程编辑器共用，不能依赖 electron。

export const CALLOUT_TYPES = ['note', 'tip', 'important', 'warning', 'caution'] as const
export type CalloutType = (typeof CALLOUT_TYPES)[number]

export const CALLOUT_LABELS: Record<CalloutType, string> = {
  note: '说明',
  tip: '提示',
  important: '重要',
  warning: '警告',
  caution: '注意',
}

/** 提示块颜色（导出 HTML、公众号、Word 共用） */
export const CALLOUT_COLORS: Record<CalloutType, string> = {
  note: '#0969da',
  tip: '#1a7f37',
  important: '#8250df',
  warning: '#9a6700',
  caution: '#cf222e',
}

/** 引用块第一段开头的标记，如 [!NOTE]；返回类型与标记长度 */
export function calloutMarker(text: string): { type: CalloutType; length: number } | null {
  const m = /^\[!(note|tip|important|warning|caution)\]/i.exec(text)
  return m ? { type: m[1].toLowerCase() as CalloutType, length: m[0].length } : null
}

/** 编辑器导出 Markdown 时会把行首的 [ 转义成 \[，提示块标记要还原，否则 GitHub 等认不出来 */
export function unescapeCallouts(markdown: string): string {
  return markdown.replace(/^((?:[ \t]*>[ \t]?)+)\\\[!(note|tip|important|warning|caution)\\?\]/gim, '$1[!$2]')
}
