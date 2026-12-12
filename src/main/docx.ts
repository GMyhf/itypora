import { nativeImage } from 'electron'
import { promises as fs } from 'fs'
import katex from 'katex'
import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  FootnoteReferenceRun,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  Packer,
  Paragraph,
  ParagraphChild,
  ShadingType,
  Table,
  TableCell,
  TableOfContents,
  TableRow,
  TextRun,
  WidthType,
} from 'docx'
import { CALLOUT_COLORS, CalloutType } from './callout'
import { footnoteNo, footnoteRepeat, isChecked, loadKatexCss, md } from './export'
import { loadImage } from './imagesrc'
import { Raster, rasterize } from './raster'

type Token = ReturnType<typeof md.parse>[number]

/**
 * 内置 Word 导出（不依赖 pandoc）：markdown-it 解析后逐个块转换成 docx 元素。
 * 公式、Mermaid 图表、SVG/WebP 等 Word 不认识的图片先截成 PNG 再嵌入。
 */

const BODY_FONT = { ascii: 'Calibri', hAnsi: 'Calibri', eastAsia: '等线' }
const CODE_FONT = 'Consolas'
const MAX_IMAGE_WIDTH = 600 // 约等于 A4 左右各 2.5cm 页边距后的正文宽度（96 dpi）
const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6]

type Block = Paragraph | Table | TableOfContents

interface Picture {
  data: Buffer
  type: 'png' | 'jpg' | 'gif' | 'bmp'
  width: number
  height: number
}

interface Ctx {
  baseDir?: string
  /** 公式/图表/图片源 -> 准备好的图片 */
  pictures: Map<string, Picture | null>
  /** 正在转换脚注内容（Word 不允许脚注里再套脚注） */
  inFootnote?: boolean
}

const mathKey = (tex: string, display: boolean) => `${display ? 'B' : 'I'}:${tex}`
const imageKey = (src: string) => `img:${src}`
const mermaidKey = (code: string) => `mermaid:${code}`

function fitWidth(p: Picture, max = MAX_IMAGE_WIDTH): { width: number; height: number } {
  const k = p.width > max ? max / p.width : 1
  return { width: Math.round(p.width * k), height: Math.round(p.height * k) }
}

const pictureRun = (p: Picture, max?: number) =>
  new ImageRun({ type: p.type, data: p.data, transformation: fitWidth(p, max) })

/** 先把文档里所有需要转成图片的东西集中处理好（截图一次性做完） */
async function preparePictures(tokens: Token[], baseDir: string | undefined, diagrams: Record<string, string>): Promise<Map<string, Picture | null>> {
  const pictures = new Map<string, Picture | null>()
  const toRaster: { key: string; html: string }[] = []
  const images: string[] = []
  const visit = (list: Token[]) => {
    for (const t of list) {
      if (t.type === 'math_block' || t.type === 'math_inline') {
        const display = t.type === 'math_block'
        const key = mathKey(t.content, display)
        if (!pictures.has(key)) {
          pictures.set(key, null)
          toRaster.push({ key, html: katex.renderToString(t.content, { displayMode: display, throwOnError: false, output: 'html' }) })
        }
      } else if (t.type === 'fence' && t.info.trim().toLowerCase() === 'mermaid') {
        const code = t.content.replace(/\n$/, '')
        const svg = diagrams[code]
        if (svg && !pictures.has(mermaidKey(code))) {
          pictures.set(mermaidKey(code), null)
          toRaster.push({ key: mermaidKey(code), html: svg })
        }
      } else if (t.type === 'image') {
        const src = String(t.attrGet('src') ?? '')
        if (src && !pictures.has(imageKey(src))) {
          pictures.set(imageKey(src), null)
          images.push(src)
        }
      }
      if (t.children) visit(t.children)
    }
  }
  visit(tokens)

  for (const src of images) {
    const img = await loadImage(src, baseDir)
    if (!img) continue
    const ext = img.ext === 'jpeg' ? 'jpg' : img.ext
    if (ext === 'png' || ext === 'jpg' || ext === 'gif' || ext === 'bmp') {
      const size = nativeImage.createFromBuffer(img.data).getSize()
      if (size.width) {
        pictures.set(imageKey(src), { data: img.data, type: ext, ...size })
        continue
      }
    }
    // SVG、WebP 等交给浏览器画出来再截图
    const mime = ext === 'svg' ? 'image/svg+xml' : `image/${ext}`
    toRaster.push({ key: imageKey(src), html: `<img src="data:${mime};base64,${img.data.toString('base64')}" style="max-width:${MAX_IMAGE_WIDTH}px">` })
  }

  const shots: (Raster | null)[] = await rasterize(
    toRaster.map((r) => r.html),
    await loadKatexCss(),
  )
  toRaster.forEach((r, i) => {
    const s = shots[i]
    if (s) pictures.set(r.key, { data: s.png, type: 'png', width: s.width, height: s.height })
  })
  return pictures
}

interface Style {
  bold?: boolean
  italics?: boolean
  strike?: boolean
  color?: string
}

/** 行内 token -> docx 行内元素 */
function inlineRuns(children: Token[], ctx: Ctx, base: Style = {}): ParagraphChild[] {
  const out: ParagraphChild[] = []
  const style: Style = { ...base }
  let link: { href: string; runs: TextRun[] } | null = null
  const push = (run: TextRun) => (link ? link.runs.push(run) : out.push(run))
  const text = (s: string, extra: Record<string, unknown> = {}) =>
    push(new TextRun({ text: s, ...style, ...(link ? { style: 'Hyperlink' } : {}), ...extra }))

  for (const t of children) {
    switch (t.type) {
      case 'text':
        text(t.content)
        break
      case 'code_inline':
        text(t.content, { font: CODE_FONT, shading: { type: ShadingType.CLEAR, fill: 'F3F4F6', color: 'auto' } })
        break
      case 'strong_open':
        style.bold = true
        break
      case 'strong_close':
        style.bold = base.bold
        break
      case 'em_open':
        style.italics = true
        break
      case 'em_close':
        style.italics = base.italics
        break
      case 's_open':
        style.strike = true
        break
      case 's_close':
        style.strike = base.strike
        break
      case 'link_open':
        link = { href: String(t.attrGet('href') ?? ''), runs: [] }
        break
      case 'link_close':
        if (link) {
          const l: { href: string; runs: TextRun[] } = link
          link = null
          if (/^(https?:|mailto:)/i.test(l.href)) out.push(new ExternalHyperlink({ link: l.href, children: l.runs }))
          else out.push(...l.runs)
        }
        break
      case 'softbreak':
        text(' ')
        break
      case 'hardbreak':
        push(new TextRun({ break: 1 }))
        break
      case 'math_inline': {
        const p = ctx.pictures.get(mathKey(t.content, false))
        if (p) push(pictureRun(p) as unknown as TextRun)
        else text(`$${t.content}$`, { font: CODE_FONT })
        break
      }
      case 'image': {
        const p = ctx.pictures.get(imageKey(String(t.attrGet('src') ?? '')))
        if (p) push(pictureRun(p) as unknown as TextRun)
        else text(`[图片：${t.content || String(t.attrGet('src') ?? '')}]`, { color: '888888' })
        break
      }
      case 'task_box':
        text(isChecked(t) ? '☑ ' : '☐ ')
        break
      case 'footnote_ref':
        // 同一条脚注在 Word 里只能引用一次，再次引用写成上标编号
        if (ctx.inFootnote || footnoteRepeat(t)) text(String(footnoteNo(t)), { superScript: true })
        else push(new FootnoteReferenceRun(footnoteNo(t)) as unknown as TextRun)
        break
      case 'html_inline':
        if (/^<br\s*\/?>$/i.test(t.content)) push(new TextRun({ break: 1 }))
        break
      default:
        if (t.content) text(t.content)
    }
  }
  return out
}

interface ListState {
  ordered: boolean
  instance: number
}

function convert(tokens: Token[], ctx: Ctx): { blocks: Block[]; hasToc: boolean } {
  const blocks: Block[] = []
  const lists: ListState[] = []
  /** 当前 list_item 里是否已经输出过带编号的第一段 */
  const itemStarted: boolean[] = []
  const quotes: (CalloutType | null)[] = []
  let olInstance = 0
  let hasToc = false

  const quoteProps = () => {
    if (!quotes.length) return {}
    const callout = quotes.find((q) => q) ?? null
    const color = (callout ? CALLOUT_COLORS[callout] : '#d0d7de').slice(1)
    return {
      indent: { left: 240 * quotes.length },
      border: { left: { style: BorderStyle.SINGLE, size: 18, color, space: 8 } },
    }
  }

  const paragraphProps = () => {
    const props: Record<string, unknown> = { ...quoteProps() }
    if (lists.length) {
      const level = lists.length - 1
      const list = lists[level]
      if (!itemStarted[level]) {
        itemStarted[level] = true
        if (list.ordered) props.numbering = { reference: 'ordered', level, instance: list.instance }
        else props.bullet = { level }
      } else props.indent = { left: 720 * (level + 1) }
    }
    return props
  }

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    switch (t.type) {
      case 'heading_open': {
        const inline = tokens[i + 1]
        blocks.push(new Paragraph({ heading: HEADINGS[Number(t.tag.slice(1)) - 1], children: inlineRuns(inline.children ?? [], ctx) }))
        i += 2
        break
      }
      case 'paragraph_open': {
        const inline = tokens[i + 1]
        if (!lists.length && !quotes.length && /^\[toc\]$/i.test(inline.content.trim())) {
          hasToc = true
          blocks.push(new TableOfContents('目录', { hyperlink: true, headingStyleRange: '1-3' }))
          i += 2
          break
        }
        // 单独一张图片的段落居中
        const kids = inline.children ?? []
        const lone = kids.length === 1 && kids[0].type === 'image'
        blocks.push(
          new Paragraph({
            ...paragraphProps(),
            ...(lone && !lists.length ? { alignment: AlignmentType.CENTER } : {}),
            spacing: { after: 120 },
            children: inlineRuns(kids, ctx),
          }),
        )
        i += 2
        break
      }
      case 'bullet_list_open':
      case 'ordered_list_open':
        lists.push({ ordered: t.type === 'ordered_list_open', instance: t.type === 'ordered_list_open' ? ++olInstance : 0 })
        break
      case 'bullet_list_close':
      case 'ordered_list_close':
        lists.pop()
        itemStarted.length = lists.length
        break
      case 'list_item_open':
        itemStarted[lists.length - 1] = false
        break
      case 'blockquote_open':
        quotes.push((t.meta?.callout as CalloutType) ?? null)
        break
      case 'blockquote_close':
        quotes.pop()
        break
      case 'html_block': {
        const title = /class="callout-title">([^<]*)</.exec(t.content)
        if (title) {
          const type = quotes.at(-1)
          blocks.push(new Paragraph({ ...quoteProps(), children: [new TextRun({ text: title[1], bold: true, color: type ? CALLOUT_COLORS[type].slice(1) : undefined })] }))
        } else {
          const text = t.content.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, '').trim()
          if (text) blocks.push(new Paragraph({ ...paragraphProps(), children: [new TextRun(text)] }))
        }
        break
      }
      case 'fence':
      case 'code_block': {
        const code = t.content.replace(/\n$/, '')
        const chart = t.type === 'fence' && t.info.trim().toLowerCase() === 'mermaid' ? ctx.pictures.get(mermaidKey(code)) : null
        if (chart) {
          blocks.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [pictureRun(chart)] }))
          break
        }
        const lines = code.split('\n')
        blocks.push(
          new Paragraph({
            ...quoteProps(),
            shading: { type: ShadingType.CLEAR, fill: 'F6F8FA', color: 'auto' },
            spacing: { before: 60, after: 160 },
            children: lines.map((line, n) => new TextRun({ text: line, font: CODE_FONT, size: 19, break: n ? 1 : 0 })),
          }),
        )
        break
      }
      case 'math_block': {
        const p = ctx.pictures.get(mathKey(t.content, true))
        blocks.push(
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { before: 120, after: 120 },
            children: [p ? pictureRun(p) : new TextRun({ text: `$$${t.content}$$`, font: CODE_FONT })],
          }),
        )
        break
      }
      case 'hr':
        blocks.push(new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'D0D7DE', space: 1 } }, children: [] }))
        break
      case 'table_open': {
        const end = tokens.findIndex((x, j) => j > i && x.type === 'table_close')
        blocks.push(table(tokens.slice(i + 1, end), ctx))
        i = end
        break
      }
    }
  }
  return { blocks, hasToc }
}

function table(tokens: Token[], ctx: Ctx): Table {
  const rows: TableRow[] = []
  let cells: TableCell[] = []
  let header = false
  const border = { style: BorderStyle.SINGLE, size: 4, color: 'D0D7DE' }
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.type === 'thead_open') header = true
    else if (t.type === 'thead_close') header = false
    else if (t.type === 'tr_open') cells = []
    else if (t.type === 'tr_close') rows.push(new TableRow({ children: cells, tableHeader: header }))
    else if (t.type === 'th_open' || t.type === 'td_open') {
      const align = /text-align:(\w+)/.exec(String(t.attrGet('style') ?? ''))?.[1]
      const inline = tokens[i + 1]
      cells.push(
        new TableCell({
          borders: { top: border, bottom: border, left: border, right: border },
          shading: header ? { type: ShadingType.CLEAR, fill: 'F6F8FA', color: 'auto' } : undefined,
          margins: { top: 60, bottom: 60, left: 100, right: 100 },
          children: [
            new Paragraph({
              alignment: align === 'center' ? AlignmentType.CENTER : align === 'right' ? AlignmentType.RIGHT : AlignmentType.LEFT,
              children: inline.type === 'inline' ? inlineRuns(inline.children ?? [], ctx, { bold: header }) : [],
            }),
          ],
        }),
      )
    }
  }
  return new Table({ rows, width: { size: 100, type: WidthType.PERCENTAGE } })
}

/** 把文末的脚注部分拆出来，按编号转换成 Word 脚注 */
function splitFootnotes(tokens: Token[], ctx: Ctx): { body: Token[]; footnotes: Record<string, { children: Paragraph[] }> } {
  const start = tokens.findIndex((t) => t.type === 'footnote_block_open')
  const footnotes: Record<string, { children: Paragraph[] }> = {}
  if (start < 0) return { body: tokens, footnotes }
  for (let i = start + 1; i < tokens.length; i++) {
    if (tokens[i].type !== 'footnote_open') continue
    const end = tokens.findIndex((t, j) => j > i && t.type === 'footnote_close')
    const { blocks } = convert(tokens.slice(i + 1, end), { ...ctx, inFootnote: true })
    // 编号写在第一段里，脚注以表格开头或为空时补一段
    if (!(blocks[0] instanceof Paragraph)) blocks.unshift(new Paragraph({ children: [] }))
    footnotes[footnoteNo(tokens[i])] = { children: blocks as Paragraph[] }
    i = end
  }
  return { body: tokens.slice(0, start), footnotes }
}

export async function renderDocxBuiltin(markdown: string, baseDir: string | undefined, outFile: string, diagrams: Record<string, string> = {}): Promise<void> {
  const tokens = md.parse(markdown, { diagrams })
  const ctx: Ctx = { baseDir, pictures: await preparePictures(tokens, baseDir, diagrams) }
  const { body, footnotes } = splitFootnotes(tokens, ctx)
  const { blocks, hasToc } = convert(body, ctx)
  const doc = new Document({
    footnotes,
    features: hasToc ? { updateFields: true } : undefined,
    styles: {
      default: {
        document: { run: { font: BODY_FONT, size: 22 }, paragraph: { spacing: { line: 300 } } },
      },
    },
    numbering: {
      config: [
        {
          reference: 'ordered',
          levels: Array.from({ length: 9 }, (_, level) => ({
            level,
            format: [LevelFormat.DECIMAL, LevelFormat.LOWER_LETTER, LevelFormat.LOWER_ROMAN][level % 3],
            text: `%${level + 1}.`,
            alignment: AlignmentType.START,
            style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
          })),
        },
      ],
    },
    sections: [{ children: blocks.length ? blocks : [new Paragraph('')] }],
  })
  await fs.writeFile(outFile, await Packer.toBuffer(doc))
}

