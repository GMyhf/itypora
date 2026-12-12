import { execFile } from 'child_process'
import { BrowserWindow } from 'electron'
import { promises as fs } from 'fs'
import katex from 'katex'
import MarkdownIt from 'markdown-it'
import footnote from 'markdown-it-footnote'
import os from 'os'
import path from 'path'
import { pathToFileURL } from 'url'
import { CALLOUT_LABELS, calloutMarker } from './callout'
import { splitFrontMatter } from './frontmatter'

export const md = new MarkdownIt({ html: true, linkify: true, typographer: false })

// 开头的 Front Matter 是元数据，不进正文（HTML/PDF/Word/公众号共用）
md.core.ruler.before('block', 'front_matter', (state) => {
  const fm = splitFrontMatter(state.src)
  if (fm) state.src = fm.body
})

// 脚注 [^1]。行内写法 ^[...] 编辑器不支持，关掉以免 x^[2] 之类被误认
md.use(footnote)
md.inline.ruler.disable('footnote_inline')

type Meta = { meta: unknown }
/** 脚注的显示编号，从 1 开始（按正文中首次出现的顺序） */
export const footnoteNo = (t: Meta) => (t.meta as { id: number }).id + 1
/** 是不是对同一条脚注的再次引用 */
export const footnoteRepeat = (t: Meta) => (t.meta as { subId: number }).subId > 0
export const isChecked = (t: Meta) => (t.meta as { checked: boolean }).checked

// 任务列表：列表项开头的 [ ] / [x] 换成 task_box，由各导出格式自己画复选框
md.core.ruler.after('inline', 'task_list', (state) => {
  const t = state.tokens
  for (let i = 0; i + 2 < t.length; i++) {
    if (t[i].type !== 'list_item_open' || t[i + 1].type !== 'paragraph_open' || t[i + 2].type !== 'inline') continue
    const inline = t[i + 2]
    const first = inline.children?.[0]
    // 同时看原文：写成 \[ ] 的是普通文字
    const m = /^\[([ xX])\]\s/.test(inline.content) && first?.type === 'text' ? /^\[([ xX])\]\s+/.exec(first.content) : null
    if (!m || !first) continue
    first.content = first.content.slice(m[0].length)
    const box = new state.Token('task_box', 'input', 0)
    box.meta = { checked: m[1] !== ' ' }
    inline.children!.unshift(box)
    t[i].attrJoin('class', 'task-list-item')
  }
})
md.renderer.rules.task_box = (tokens, i) => `<input type="checkbox" disabled${isChecked(tokens[i]) ? ' checked' : ''}> `

export const mathHtml = (tex: string, displayMode: boolean) =>
  katex.renderToString(tex, { displayMode, throwOnError: false, output: 'htmlAndMathml' })

// 块级公式：独占行的 $$ ... $$（可多行，也可单行 $$ x $$）
md.block.ruler.before('fence', 'math_block', (state, start, end, silent) => {
  const first = state.src.slice(state.bMarks[start] + state.tShift[start], state.eMarks[start])
  if (!first.startsWith('$$')) return false
  let body = first.slice(2)
  let line = start
  if (body.trimEnd().endsWith('$$')) {
    body = body.trimEnd().slice(0, -2)
  } else {
    const parts = [body]
    for (line = start + 1; line < end; line++) {
      const text = state.src.slice(state.bMarks[line] + state.tShift[line], state.eMarks[line])
      if (text.trimEnd().endsWith('$$')) {
        parts.push(text.trimEnd().slice(0, -2))
        break
      }
      parts.push(text)
    }
    if (line >= end) return false
    body = parts.join('\n')
  }
  if (silent) return true
  const token = state.push('math_block', 'div', 0)
  token.content = body.trim()
  token.map = [start, line + 1]
  state.line = line + 1
  return true
})
md.renderer.rules.math_block = (tokens, i) => `<div class="math-block">${mathHtml(tokens[i].content, true)}</div>\n`

// 行内公式：$...$（首尾不能是空白，避免把“价格 $5 和 $6”误当公式）以及 \(...\)
md.inline.ruler.before('escape', 'math_inline', (state, silent) => {
  const src = state.src
  const pos = state.pos
  let open = ''
  let close = ''
  if (src.startsWith('\\(', pos)) [open, close] = ['\\(', '\\)']
  else if (src[pos] === '$' && src[pos + 1] !== '$') [open, close] = ['$', '$']
  else return false
  let end = pos + open.length
  while (end < src.length) {
    if (src[end] === '\\' && close === '$') end += 2
    else if (src.startsWith(close, end)) break
    else end++
  }
  if (end >= src.length) return false
  const tex = src.slice(pos + open.length, end)
  if (!tex || (open === '$' && (/^\s|\s$/.test(tex) || /\d/.test(src[end + 1] ?? '')))) return false
  if (!silent) state.push('math_inline', 'span', 0).content = tex
  state.pos = end + close.length
  return true
})
md.renderer.rules.math_inline = (tokens, i) => mathHtml(tokens[i].content, false)

// GitHub 风格提示块：> [!NOTE] 开头的引用块加上类名和标题（在行内解析之前去掉标记）
md.core.ruler.before('inline', 'callout', (state) => {
  const t = state.tokens
  for (let i = 0; i + 2 < t.length; i++) {
    if (t[i].type !== 'blockquote_open' || t[i + 1].type !== 'paragraph_open' || t[i + 2].type !== 'inline') continue
    const mark = calloutMarker(t[i + 2].content)
    if (!mark || !/^[ \t]*(\n|$)/.test(t[i + 2].content.slice(mark.length))) continue
    t[i].attrJoin('class', `callout callout-${mark.type}`)
    t[i].meta = { ...t[i].meta, callout: mark.type }
    const title = new state.Token('html_block', '', 0)
    title.content = `<p class="callout-title">${CALLOUT_LABELS[mark.type]}</p>\n`
    const rest = t[i + 2].content.slice(mark.length).replace(/^[ \t]*\n?/, '')
    if (rest) {
      t[i + 2].content = rest
      t.splice(i + 1, 0, title)
    } else t.splice(i + 1, 3, title) // 标记单独成段：整段换成标题
  }
})

// mermaid 代码块：用渲染进程预先画好的 SVG 替换（env.diagrams：代码 -> SVG）
const defaultFence = md.renderer.rules.fence!
md.renderer.rules.fence = (tokens, i, options, env, self) => {
  const t = tokens[i]
  const diagrams = env?.diagrams as Record<string, string> | undefined
  const svg = t.info.trim().toLowerCase() === 'mermaid' ? diagrams?.[t.content.replace(/\n$/, '')] : undefined
  return svg ? `<div class="mermaid">${svg}</div>\n` : defaultFence(tokens, i, options, env, self)
}

const CSS = `
body{font:16px/1.7 -apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei','Helvetica Neue',sans-serif;color:#24292f;max-width:820px;margin:40px auto;padding:0 24px}
h1,h2{border-bottom:1px solid #d8dee4;padding-bottom:.3em}
code{background:#f3f4f6;padding:.15em .35em;border-radius:4px;font-family:Menlo,Monaco,monospace;font-size:.9em}
pre{background:#f6f8fa;padding:14px 16px;border-radius:6px;overflow:auto}pre code{background:none;padding:0}
blockquote{margin:0;padding:0 1em;color:#57606a;border-left:4px solid #d0d7de}
table{border-collapse:collapse}th,td{border:1px solid #d0d7de;padding:6px 13px}
img{max-width:100%}
.callout{color:inherit;border-left-width:4px;padding:.2em 1em}.callout-title{font-weight:600;margin:.4em 0}
.callout-note{border-color:#0969da}.callout-note .callout-title{color:#0969da}.callout-tip{border-color:#1a7f37}.callout-tip .callout-title{color:#1a7f37}.callout-important{border-color:#8250df}.callout-important .callout-title{color:#8250df}.callout-warning{border-color:#9a6700}.callout-warning .callout-title{color:#9a6700}.callout-caution{border-color:#cf222e}.callout-caution .callout-title{color:#cf222e}
.task-list-item{list-style:none}.task-list-item input{margin:0 .3em 0 -1.4em;vertical-align:middle}
.footnote-ref a,.footnote-backref{text-decoration:none}.footnotes{font-size:.875em;color:#57606a}.footnotes-sep{margin-top:2em}
.mermaid{text-align:center;margin:1em 0;break-inside:avoid}.mermaid svg{max-width:100%;height:auto}.img-center img{display:block;margin:0 auto}.img-center p:has(>img:only-child){text-align:center}hr{border:0;border-top:1px solid #d0d7de}
@media print{body{margin:0;max-width:none}}
`

let katexCss: string | null = null

/** KaTeX 样式，字体内联成 data URI，使导出的 HTML 单文件可独立打开 */
export async function loadKatexCss(): Promise<string> {
  if (katexCss !== null) return katexCss
  const cssPath = require.resolve('katex/dist/katex.min.css')
  const raw = await fs.readFile(cssPath, 'utf8')
  const dir = path.dirname(cssPath)
  const fonts = new Map<string, string>()
  for (const m of raw.matchAll(/url\((fonts\/[^)]+\.woff2)\)/g)) {
    if (!fonts.has(m[1])) fonts.set(m[1], (await fs.readFile(path.join(dir, m[1]))).toString('base64'))
  }
  katexCss = raw
    .replace(/url\((fonts\/[^)]+\.woff2)\)/g, (_m, f) => `url(data:font/woff2;base64,${fonts.get(f)})`)
    .replace(/,\s*url\(fonts\/[^)]+\.(woff|ttf)\)\s*format\([^)]*\)/g, '')
  return katexCss
}

const slug = (text: string) =>
  text.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'section'

interface Heading {
  level: number
  text: string
  id: string
}

/** 渲染正文，同时给标题加上 id 并收集目录 */
export function renderBody(markdown: string, diagrams: Record<string, string> = {}): { html: string; headings: Heading[] } {
  const env = { diagrams }
  const tokens = md.parse(markdown, env)
  const headings: Heading[] = []
  const used = new Map<string, number>()
  tokens.forEach((t, i) => {
    if (t.type !== 'heading_open') return
    const text = tokens[i + 1].children?.map((c) => c.content).join('') ?? ''
    const base = slug(text)
    const n = used.get(base) ?? 0
    used.set(base, n + 1)
    const id = n ? `${base}-${n}` : base
    t.attrSet('id', id)
    headings.push({ level: Number(t.tag.slice(1)), text, id })
  })
  let html = md.renderer.render(tokens, md.options, env)
  // Typora 的 [TOC]：独占一段时，替换为文内目录
  if (headings.length) {
    const min = Math.min(...headings.map((h) => h.level))
    const list = headings
      .map((h) => `<div class="toc-item" style="margin-left:${(h.level - min) * 1.4}em"><a href="#${h.id}">${esc(h.text)}</a></div>`)
      .join('')
    html = html.replace(/<p>\[TOC\]<\/p>/gi, `<div class="toc-inline">${list}</div>`)
  }
  return { html, headings }
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const NAV_CSS = `
.toc-inline{margin:1em 0;line-height:1.8}.toc-inline a{color:inherit;text-decoration:none}.toc-inline a:hover{color:#0969da}
#toc{position:fixed;top:0;left:0;bottom:0;width:260px;overflow:auto;padding:16px 12px;box-sizing:border-box;border-right:1px solid #d8dee4;background:#f6f8fa;font-size:14px;line-height:1.5}
#toc a{display:block;color:#24292f;text-decoration:none;padding:2px 0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#toc a:hover{color:#0969da}
body.has-toc{margin:0;max-width:none;padding:0 24px 40px 284px}
body.has-toc main{max-width:820px;margin:40px auto}
@media print{#toc{display:none}body.has-toc{padding:0}body.has-toc main{margin:0;max-width:none}}
`

export async function renderHtml(
  markdown: string,
  title: string,
  baseDir?: string,
  opts: { toc?: boolean; imageAlign?: string; diagrams?: Record<string, string>; /** 写到哪个文件，用来处理页内链接 */ outFile?: string } = {},
): Promise<string> {
  // 与文档同目录时相对路径本来就对，不需要 <base>。加了 <base> 页内链接（目录、脚注）会跳去别处，要写全地址
  const base = baseDir && !(opts.outFile && path.dirname(opts.outFile) === baseDir) ? `<base href="${pathToFileURL(baseDir).toString()}/">` : ''
  const inPage = (s: string) => (base && opts.outFile ? s.replace(/(<a\b[^>]*\shref=")#/g, `$1${pathToFileURL(opts.outFile)}#`) : s)
  const { html, headings } = renderBody(markdown, opts.diagrams)
  const toc = opts.toc !== false && headings.length > 0
  const minLevel = Math.min(...headings.map((h) => h.level))
  const nav = toc
    ? `<nav id="toc">${headings
        .map((h) => `<a href="#${h.id}" style="padding-left:${(h.level - minLevel) * 14}px">${esc(h.text)}</a>`)
        .join('')}</nav>`
    : ''
  return `<!doctype html><html><head><meta charset="utf-8">${base}<title>${esc(title)}</title><style>${await loadKatexCss()}${CSS}${NAV_CSS}</style></head><body class="${toc ? 'has-toc ' : ''}${opts.imageAlign === 'left' ? '' : 'img-center'}">${inPage(nav)}<main>${inPage(html)}</main></body></html>`
}

export interface PdfOptions {
  header: string
  footer: string
  pageNumbers: boolean
  imageAlign: string
  diagrams?: Record<string, string>
}

/** 页眉页脚文本：支持 {title}、{date}、{page}、{total} 占位符 */
const fill = (text: string, title: string) =>
  esc(text)
    .replace(/\{title\}/g, esc(title))
    .replace(/\{date\}/g, new Date().toLocaleDateString('zh-CN'))
    .replace(/\{page\}/g, '<span class="pageNumber"></span>')
    .replace(/\{total\}/g, '<span class="totalPages"></span>')

/** 用 | 分隔成左、中、右三栏（如“{title} | | 第 {page} 页”）；不含 | 时居中 */
export function headerFooterHtml(text: string, title: string, style: string): string {
  const parts = text.split('|').map((p) => fill(p.trim(), title))
  if (parts.length === 1) return `<div style="${style};text-align:center">${parts[0]}</div>`
  const [left, center, right] = parts.length === 2 ? [parts[0], '', parts[1]] : parts
  const cell = (html: string, align: string) => `<span style="flex:1;text-align:${align}">${html}</span>`
  return `<div style="${style};display:flex">${cell(left, 'left')}${cell(center, 'center')}${cell(right ?? '', 'right')}</div>`
}

export async function renderPdf(markdown: string, title: string, baseDir: string | undefined, o: PdfOptions): Promise<Buffer> {
  const tmp = path.join(os.tmpdir(), `itypora-${Date.now()}.html`)
  await fs.writeFile(tmp, await renderHtml(markdown, title, baseDir, { toc: false, imageAlign: o.imageAlign, diagrams: o.diagrams, outFile: tmp }), 'utf8')
  const win = new BrowserWindow({ show: false })
  const style = 'font-size:9px;width:100%;margin:0 24px;color:#666;font-family:-apple-system,PingFang SC,Microsoft YaHei,sans-serif'
  const show = !!(o.header || o.footer || o.pageNumbers)
  // 页脚里已经自己写了 {page} 就不再追加页码
  const pages = o.pageNumbers && !/\{page\}/.test(o.header + o.footer) ? '{page} / {total}' : ''
  // 页码接在页脚末尾（分栏时落在最右一栏）
  const footer = [o.footer, pages].filter(Boolean).join('\u00a0\u00a0\u00a0')
  try {
    await win.loadFile(tmp)
    return await win.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      generateDocumentOutline: true,
      generateTaggedPDF: true, // 书签导航依赖带标签的 PDF
      displayHeaderFooter: show,
      headerTemplate: headerFooterHtml(o.header, title, style),
      footerTemplate: headerFooterHtml(footer, title, style),
      margins: show ? { top: 0.7, bottom: 0.7, left: 0.4, right: 0.4 } : undefined,
    })
  } finally {
    win.destroy()
    fs.unlink(tmp).catch(() => {})
  }
}

/**
 * pandoc 的 markdown 读法与编辑器（GFM）不同，逐项对齐：
 * 列表、标题、引用可以紧跟在正文后面；裸网址成链接；@名字 不是文献引用；~ ^ 不是上下标；不改引号和破折号。
 */
const PANDOC_FORMAT = [
  'markdown',
  '+tex_math_dollars+tex_math_single_backslash+pipe_tables+lists_without_preceding_blankline+autolink_bare_uris',
  '-blank_before_header-blank_before_blockquote-yaml_metadata_block-pandoc_title_block-citations-subscript-superscript-smart',
  '-fancy_lists-example_lists-definition_lists-line_blocks-inline_notes-simple_tables-multiline_tables-grid_tables-table_captions',
].join('')

/** 交给 pandoc 之前的处理：去掉 Front Matter，提示块换成带标题的引用，取出 [TOC] */
export function pandocSource(markdown: string): { text: string; toc: boolean } {
  let toc = false
  let fence = ''
  const out: string[] = []
  for (const line of (splitFrontMatter(markdown)?.body ?? markdown).split(/\r?\n/)) {
    const mark = /^\s*(?:>\s*)*(`{3,}|~{3,})(.*)$/.exec(line)
    if (mark && (fence ? mark[1].startsWith(fence) && !mark[2].trim() : true)) fence = fence ? '' : mark[1]
    if (!fence && /^\[TOC\]\s*$/i.test(line)) {
      toc = true
      continue
    }
    const quote = fence ? null : /^((?:\s*>)+\s?)(\[!\w+\])\s*$/.exec(line)
    const callout = quote && calloutMarker(quote[2])
    if (callout) out.push(`${quote[1]}**${CALLOUT_LABELS[callout.type]}**`, quote[1].trimEnd())
    else out.push(line)
  }
  return { text: out.join('\n'), toc }
}

/** 用 pandoc 导出 Word（公式转为原生 Word 公式，可选；默认用 docx.ts 的内置导出）。macOS 图形界面应用的 PATH 不含 Homebrew，需补上。 */
export function renderDocx(markdown: string, baseDir: string | undefined, outFile: string): Promise<void> {
  const env = { ...process.env, PATH: `${process.env.PATH ?? ''}:/opt/homebrew/bin:/usr/local/bin` }
  const { text, toc } = pandocSource(markdown)
  const args = ['-f', PANDOC_FORMAT, '-t', 'docx', '-o', outFile]
  if (toc) args.push('--toc', '-M', 'toc-title=目录')
  if (baseDir) args.push('--resource-path', baseDir)
  return new Promise((resolve, reject) => {
    const p = execFile('pandoc', args, { env }, (err, _out, stderr) => {
      if (!err) return resolve()
      reject(
        (err as NodeJS.ErrnoException).code === 'ENOENT'
          ? new Error('未找到 pandoc。请先安装（brew install pandoc），或在 偏好设置 中把 Word 导出方式改为“内置”。')
          : new Error(stderr || err.message),
      )
    })
    p.stdin?.end(text)
  })
}
