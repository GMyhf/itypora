import katex from 'katex'
import { CALLOUT_COLORS, CalloutType } from './callout'
import { footnoteNo, isChecked, loadKatexCss, md } from './export'
import { loadImage } from './imagesrc'
import { Raster, rasterize } from './raster'

/**
 * 复制为公众号格式：公众号编辑器会删掉 class 和 <style>，所以所有样式都写成内联 style；
 * 公式和 Mermaid 图表截成 PNG（公众号不支持 KaTeX/SVG 里的文字），外部链接改成文末“参考链接”
 * （公众号正文里普通账号不能放外链），本地图片内嵌为 data URI。
 */

type Token = ReturnType<typeof md.parse>[number]

const FONT = "-apple-system,BlinkMacSystemFont,'PingFang SC','Helvetica Neue','Microsoft YaHei',sans-serif"
const MONO = "Menlo,Monaco,Consolas,'Courier New',monospace"
const ACCENT = '#0969da'

const S = {
  root: `font-family:${FONT};font-size:15px;line-height:1.75;color:#333;letter-spacing:0.5px;word-break:break-word;`,
  p: 'margin:0 0 1em;',
  h1: 'margin:1.4em 0 0.8em;font-size:22px;font-weight:bold;color:#1f2328;line-height:1.4;',
  h2: `margin:1.4em 0 0.8em;padding-bottom:4px;font-size:19px;font-weight:bold;color:#1f2328;border-bottom:2px solid ${ACCENT};line-height:1.4;`,
  h3: 'margin:1.2em 0 0.6em;font-size:17px;font-weight:bold;color:#1f2328;line-height:1.4;',
  h4: 'margin:1em 0 0.5em;font-size:16px;font-weight:bold;color:#1f2328;',
  quote: 'margin:0 0 1em;padding:10px 14px;border-left:4px solid #d0d7de;background:#f6f8fa;color:#57606a;',
  code: `font-family:${MONO};font-size:0.9em;padding:2px 5px;margin:0 2px;border-radius:4px;background:#f3f4f6;color:#c7254e;`,
  pre: `margin:0 0 1em;padding:12px 14px;border-radius:6px;background:#f6f8fa;font-family:${MONO};font-size:13px;line-height:1.6;color:#24292f;overflow-x:auto;white-space:nowrap;`,
  list: 'margin:0 0 1em;padding-left:1.6em;',
  li: 'margin:0.2em 0;',
  img: 'display:block;max-width:100%;margin:1em auto;border-radius:4px;',
  table: 'border-collapse:collapse;width:100%;margin:0 0 1em;font-size:14px;',
  th: 'border:1px solid #d0d7de;padding:6px 10px;background:#f6f8fa;font-weight:bold;',
  td: 'border:1px solid #d0d7de;padding:6px 10px;',
  hr: 'border:0;border-top:1px solid #d0d7de;margin:1.6em 0;',
  link: `color:${ACCENT};`,
  refs: 'margin-top:2em;font-size:13px;color:#57606a;',
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const pngUri = (r: Raster) => `data:image/png;base64,${r.png.toString('base64')}`

interface Ctx {
  baseDir?: string
  rasters: Map<string, Raster | null>
  images: Map<string, string>
  links: { text: string; href: string }[]
  localImages: number
}

const mathKey = (tex: string, display: boolean) => `${display ? 'B' : 'I'}:${tex}`

async function prepare(tokens: Token[], ctx: Ctx, diagrams: Record<string, string>) {
  const jobs: { key: string; html: string }[] = []
  const srcs = new Set<string>()
  const visit = (list: Token[]) => {
    for (const t of list) {
      if (t.type === 'math_block' || t.type === 'math_inline') {
        const display = t.type === 'math_block'
        const key = mathKey(t.content, display)
        if (!ctx.rasters.has(key)) {
          ctx.rasters.set(key, null)
          jobs.push({ key, html: katex.renderToString(t.content, { displayMode: display, throwOnError: false, output: 'html' }) })
        }
      } else if (t.type === 'fence' && t.info.trim().toLowerCase() === 'mermaid') {
        const code = t.content.replace(/\n$/, '')
        if (diagrams[code] && !ctx.rasters.has(`mermaid:${code}`)) {
          ctx.rasters.set(`mermaid:${code}`, null)
          jobs.push({ key: `mermaid:${code}`, html: diagrams[code] })
        }
      } else if (t.type === 'image') srcs.add(String(t.attrGet('src') ?? ''))
      if (t.children) visit(t.children)
    }
  }
  visit(tokens)
  for (const src of srcs) {
    if (!src || /^https?:/i.test(src)) continue
    const img = await loadImage(src, ctx.baseDir)
    if (!img) continue
    const mime = img.ext === 'svg' ? 'image/svg+xml' : `image/${img.ext === 'jpg' ? 'jpeg' : img.ext}`
    ctx.images.set(src, `data:${mime};base64,${img.data.toString('base64')}`)
    ctx.localImages++
  }
  const shots = await rasterize(
    jobs.map((j) => j.html),
    await loadKatexCss(),
  )
  jobs.forEach((j, i) => ctx.rasters.set(j.key, shots[i]))
}

function inline(children: Token[], ctx: Ctx): string {
  let out = ''
  let link: { href: string; start: number } | null = null
  for (const t of children) {
    switch (t.type) {
      case 'text':
        out += esc(t.content)
        break
      case 'code_inline':
        out += `<code style="${S.code}">${esc(t.content)}</code>`
        break
      case 'strong_open':
        out += '<strong style="font-weight:bold;color:#1f2328;">'
        break
      case 'strong_close':
        out += '</strong>'
        break
      case 'em_open':
        out += '<em style="font-style:italic;">'
        break
      case 'em_close':
        out += '</em>'
        break
      case 's_open':
        out += '<del>'
        break
      case 's_close':
        out += '</del>'
        break
      case 'link_open':
        link = { href: String(t.attrGet('href') ?? ''), start: out.length }
        out += `<span style="${S.link}">`
        break
      case 'link_close':
        if (link) {
          const text = out.slice(link.start).replace(/<[^>]+>/g, '')
          out += '</span>'
          // 链接文字就是网址本身时不必再列
          if (/^https?:/i.test(link.href) && text !== link.href) {
            ctx.links.push({ text, href: link.href })
            out += `<sup style="color:${ACCENT};font-size:12px;">[${ctx.links.length}]</sup>`
          }
          link = null
        }
        break
      case 'softbreak':
        out += ' '
        break
      case 'hardbreak':
        out += '<br>'
        break
      case 'math_inline': {
        const r = ctx.rasters.get(mathKey(t.content, false))
        out += r
          ? `<img src="${pngUri(r)}" style="display:inline-block;vertical-align:middle;width:${r.width}px;height:${r.height}px;margin:0 1px;" alt="${esc(t.content)}">`
          : `<code style="${S.code}">${esc(t.content)}</code>`
        break
      }
      case 'image': {
        const src = String(t.attrGet('src') ?? '')
        out += `<img src="${esc(ctx.images.get(src) ?? src)}" alt="${esc(t.content)}" style="${S.img}">`
        break
      }
      case 'task_box':
        out += isChecked(t) ? '☑ ' : '☐ '
        break
      case 'footnote_ref':
        out += `<sup style="color:${ACCENT};font-size:12px;">[注${footnoteNo(t)}]</sup>`
        break
      case 'html_inline':
        out += t.content
        break
      default:
        out += esc(t.content)
    }
  }
  return out
}

/** 代码块：换行转 <br>、空格转 &nbsp;，粘贴到公众号后缩进不会丢 */
const codeHtml = (code: string) =>
  esc(code)
    .split('\n')
    .map((l) => l.replace(/^ +/, (m) => '&nbsp;'.repeat(m.length)).replace(/ {2,}/g, (m) => '&nbsp;'.repeat(m.length)) || '&nbsp;')
    .join('<br>')

function blocks(tokens: Token[], ctx: Ctx): string {
  let out = ''
  const callouts: (CalloutType | null)[] = []
  /** 脚注编号，写在该条脚注的第一段开头 */
  let note = ''
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    switch (t.type) {
      case 'heading_open': {
        const level = Math.min(4, Number(t.tag.slice(1)))
        out += `<h${level} style="${S[`h${level}` as 'h1']}">${inline(tokens[i + 1].children ?? [], ctx)}</h${level}>`
        i += 2
        break
      }
      case 'paragraph_open': {
        const body = note + inline(tokens[i + 1].children ?? [], ctx)
        note = ''
        out += t.hidden ? body : `<p style="${S.p}">${body}</p>`
        i += 2
        break
      }
      case 'bullet_list_open':
        out += `<ul style="${S.list}list-style-type:disc;">`
        break
      case 'ordered_list_open': {
        const start = Number(t.attrGet('start') ?? 1)
        out += `<ol style="${S.list}list-style-type:decimal;"${start !== 1 ? ` start="${start}"` : ''}>`
        break
      }
      case 'bullet_list_close':
        out += '</ul>'
        break
      case 'ordered_list_close':
        out += '</ol>'
        break
      case 'list_item_open':
        // 任务列表自带复选框，不再显示圆点
        out += `<li style="${S.li}${t.attrGet('class') === 'task-list-item' ? 'list-style-type:none;' : ''}"><section>`
        break
      case 'list_item_close':
        out += '</section></li>'
        break
      case 'blockquote_open': {
        const type = (t.meta?.callout as CalloutType) ?? null
        callouts.push(type)
        const color = type ? CALLOUT_COLORS[type] : null
        out += `<blockquote style="${S.quote}${color ? `border-left-color:${color};background:${color}0f;color:#333;` : ''}">`
        break
      }
      case 'blockquote_close':
        callouts.pop()
        out += '</blockquote>'
        break
      case 'html_block': {
        const title = /class="callout-title">([^<]*)</.exec(t.content)
        const type = callouts.at(-1)
        out += title
          ? `<p style="margin:0 0 0.4em;font-weight:bold;color:${type ? CALLOUT_COLORS[type] : '#333'};">${title[1]}</p>`
          : t.content
        break
      }
      case 'fence':
      case 'code_block': {
        const code = t.content.replace(/\n$/, '')
        const chart = t.type === 'fence' && t.info.trim().toLowerCase() === 'mermaid' ? ctx.rasters.get(`mermaid:${code}`) : null
        out += chart
          ? `<p style="text-align:center;margin:1em 0;"><img src="${pngUri(chart)}" style="max-width:100%;width:${chart.width}px;"></p>`
          : `<section style="${S.pre}">${codeHtml(code)}</section>`
        break
      }
      case 'math_block': {
        const r = ctx.rasters.get(mathKey(t.content, true))
        out += r
          ? `<p style="text-align:center;margin:1em 0;"><img src="${pngUri(r)}" style="max-width:100%;width:${r.width}px;" alt="${esc(t.content)}"></p>`
          : `<section style="${S.pre}">${codeHtml(t.content)}</section>`
        break
      }
      case 'hr':
        out += `<hr style="${S.hr}">`
        break
      case 'footnote_block_open':
        out += `<section style="${S.refs}"><p style="margin:0 0 0.4em;font-weight:bold;">注释</p>`
        break
      case 'footnote_block_close':
        out += '</section>'
        break
      case 'footnote_open':
        note = `[注${footnoteNo(t)}] `
        break
      case 'table_open':
        out += `<table style="${S.table}">`
        break
      case 'table_close':
        out += '</table>'
        break
      case 'thead_open':
      case 'thead_close':
      case 'tbody_open':
      case 'tbody_close':
      case 'tr_open':
      case 'tr_close':
        out += `<${t.nesting === -1 ? '/' : ''}${t.tag}>`
        break
      case 'th_open':
      case 'td_open': {
        const align = /text-align:(\w+)/.exec(String(t.attrGet('style') ?? ''))?.[1]
        out += `<${t.tag} style="${t.tag === 'th' ? S.th : S.td}${align ? `text-align:${align};` : ''}">${inline(tokens[i + 1].children ?? [], ctx)}</${t.tag}>`
        i += 2
        break
      }
    }
  }
  return out
}

export async function renderWechat(markdown: string, baseDir: string | undefined, diagrams: Record<string, string> = {}): Promise<{ html: string; localImages: number }> {
  const tokens = md.parse(markdown, { diagrams })
  const ctx: Ctx = { baseDir, rasters: new Map(), images: new Map(), links: [], localImages: 0 }
  await prepare(tokens, ctx, diagrams)
  let html = blocks(tokens, ctx)
  if (ctx.links.length) {
    html += `<section style="${S.refs}"><p style="margin:0 0 0.4em;font-weight:bold;">参考链接</p>${ctx.links
      .map((l, i) => `<p style="margin:0;word-break:break-all;">[${i + 1}] ${esc(l.text)}：${esc(l.href)}</p>`)
      .join('')}</section>`
  }
  return { html: `<section style="${S.root}">${html}</section>`, localImages: ctx.localImages }
}
