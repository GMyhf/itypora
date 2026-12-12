import { Crepe } from '@milkdown/crepe'
import { commandsCtx, editorViewCtx } from '@milkdown/kit/core'
import {
  createCodeBlockCommand,
  insertHrCommand,
  insertImageCommand,
  toggleEmphasisCommand,
  toggleInlineCodeCommand,
  toggleLinkCommand,
  toggleStrongCommand,
  turnIntoTextCommand,
  wrapInBlockquoteCommand,
  wrapInBulletListCommand,
  wrapInHeadingCommand,
  wrapInOrderedListCommand,
} from '@milkdown/kit/preset/commonmark'
import { insertTableCommand, toggleStrikethroughCommand } from '@milkdown/kit/preset/gfm'
import type { EditorView } from '@milkdown/kit/prose/view'
import type { Node as PMNode } from '@milkdown/kit/prose/model'
import { codeBlockConfig } from '@milkdown/kit/component/code-block'
import { renderMermaid } from './mermaid'
import { calloutPlugin, findPlugin, focusPlugin, imagePastePlugin } from './plugins'
import { foldPlugin } from './fold'
import { frontMatter } from './frontmatter'
import { CalloutType, unescapeCallouts } from '../main/callout'
import { TextSelection } from '@milkdown/kit/prose/state'
import { syntaxHighlighting } from '@codemirror/language'
import { classHighlighter } from '@lezer/highlight'

export interface EditorHooks {
  /** 内容有变化（用户编辑，不含程序性载入） */
  onChange(): void
  onSelection(): void
  /** 把图片文件落盘，返回写进 Markdown 的引用 */
  upload(file: File): Promise<string>
}

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/svg+xml': 'svg' }
export const extOf = (f: File) => EXT[f.type] ?? (f.type.split('/')[1] || 'png')

/** 命令名（菜单发来的）-> 具体的 Milkdown 命令 */
const COMMANDS: Record<string, [any, ((arg: any) => unknown)?]> = {
  bold: [toggleStrongCommand],
  italic: [toggleEmphasisCommand],
  'inline-code': [toggleInlineCodeCommand],
  strike: [toggleStrikethroughCommand],
  heading: [wrapInHeadingCommand, (n) => n],
  paragraph: [turnIntoTextCommand],
  blockquote: [wrapInBlockquoteCommand],
  'ordered-list': [wrapInOrderedListCommand],
  'bullet-list': [wrapInBulletListCommand],
  'code-block': [createCodeBlockCommand],
  table: [insertTableCommand, () => ({ row: 3, col: 3 })],
  hr: [insertHrCommand],
}

export class Editor {
  private crepe: Crepe | null = null
  private ready = false
  /** 相对图片路径的解析基准（当前文档所在目录的 file URL） */
  baseUrl: string | null = null
  private queue: Promise<unknown> = Promise.resolve()
  private _readonly = false

  constructor(
    private root: string,
    private hooks: EditorHooks,
  ) {}

  /** 载入一份 Markdown（替换整个编辑器）。串行执行，避免连续打开文件时互相踩踏。 */
  load(markdown: string): Promise<void> {
    const run = async () => {
      this.ready = false
      await this.crepe?.destroy()
      document.querySelector(this.root)!.innerHTML = ''
      const resolve = (url: string) =>
        this.baseUrl && !/^[a-z][a-z0-9+.-]*:/i.test(url) ? new URL(url, this.baseUrl).href : url
      const crepe = new Crepe({
        root: this.root,
        defaultValue: markdown,
        featureConfigs: {
          // 代码高亮只输出 tok-* 类名，配色交给各主题的 CSS（Typora 主题用 CodeMirror 经典配色）
          [Crepe.Feature.CodeMirror]: { theme: syntaxHighlighting(classHighlighter) },
          [Crepe.Feature.ImageBlock]: {
            onUpload: (f) => this.hooks.upload(f),
            inlineOnUpload: (f) => this.hooks.upload(f),
            blockOnUpload: (f) => this.hooks.upload(f),
            proxyDomURL: resolve,
          },
        },
      })
      crepe.editor
        .config((ctx) => {
          // mermaid 代码块显示为图表预览（与 LaTeX 预览同样的机制）
          ctx.update(codeBlockConfig.key, (prev) => ({
            ...prev,
            renderPreview: (language, content, apply) => {
              if (language.toLowerCase() !== 'mermaid' || !content.trim()) return prev.renderPreview(language, content, apply)
              const dark = ['dark', 'night'].includes(document.documentElement.dataset.theme ?? '')
              // 传 DOM 元素而不是字符串：字符串会被消毒，SVG 里的 foreignObject 标签文字会丢失
              const box = document.createElement('div')
              box.className = 'mermaid-preview'
              renderMermaid(content, dark).then(
                (svg) => {
                  box.innerHTML = svg
                  apply(box)
                },
                (err) => {
                  box.className = 'mermaid-error'
                  box.textContent = `Mermaid 语法错误：${err?.message ?? err}`
                  apply(box)
                },
              )
            },
          }))
        })
        .use(findPlugin)
        .use(focusPlugin)
        .use(calloutPlugin)
        .use(frontMatter)
        .use(foldPlugin)
        .use(imagePastePlugin((f) => this.hooks.upload(f), (src) => this.insertImage(src)))
      crepe.on((l) => {
        l.markdownUpdated(() => this.ready && this.hooks.onChange())
        l.selectionUpdated(() => this.ready && this.hooks.onSelection())
      })
      await crepe.create()
      crepe.setReadonly(this._readonly)
      this.crepe = crepe
      this.ready = true
    }
    this.queue = this.queue.then(run, run)
    return this.queue as Promise<void>
  }

  get readonly() {
    return this._readonly
  }

  /** 只读模式：可以阅读、选择、复制、查找，不能修改 */
  setReadonly(on: boolean) {
    this._readonly = on
    this.crepe?.setReadonly(on)
  }

  markdown(): string {
    return unescapeCallouts(this.crepe?.getMarkdown() ?? '')
  }

  get view(): EditorView | null {
    return this.crepe ? this.crepe.editor.action((ctx) => ctx.get(editorViewCtx)) : null
  }

  get doc(): PMNode | null {
    return this.view?.state.doc ?? null
  }

  selectedText(): string {
    const v = this.view
    if (!v) return ''
    const { from, to } = v.state.selection
    return from === to ? '' : v.state.doc.textBetween(from, to, '\n')
  }

  fullText(): string {
    return this.doc?.textBetween(0, this.doc.content.size, '\n') ?? ''
  }

  focus() {
    this.view?.focus()
  }

  /** 把文档里指向 fromUrl（已解析的绝对 URL）的图片改成指向 to */
  replaceImageSrc(fromUrl: string, to: string): boolean {
    const view = this.view
    if (!view) return false
    const norm = (u: string) => {
      try {
        return new URL(u, this.baseUrl ?? undefined).href
      } catch {
        return u
      }
    }
    if (this._readonly) return false
    const target = norm(fromUrl)
    let tr = view.state.tr
    let n = 0
    view.state.doc.descendants((node, pos) => {
      if ((node.type.name === 'image-block' || node.type.name === 'image') && norm(String(node.attrs.src)) === target) {
        tr = tr.setNodeMarkup(pos, undefined, { ...node.attrs, src: to })
        n++
      }
    })
    if (n) view.dispatch(tr)
    return n > 0
  }

  insertImage(src: string) {
    if (this._readonly) return
    this.crepe?.editor.action((ctx) => ctx.get(commandsCtx).call(insertImageCommand.key, { src, alt: '' }))
  }

  /** 在当前段落之后插入提示块（当前段落为空时直接替换它），光标放进正文 */
  insertCallout(type: CalloutType) {
    const view = this.view
    if (!view || this._readonly) return
    const { schema, selection } = view.state
    const quote = schema.nodes.blockquote
    const para = schema.nodes.paragraph
    if (!quote || !para) return
    const node = quote.create(null, [para.create(null, schema.text(`[!${type.toUpperCase()}]`)), para.create()])
    const $from = selection.$from
    const depth = Math.max(1, $from.depth)
    const block = $from.node(depth)
    let tr = view.state.tr
    let at: number
    if (block.type === para && !block.content.size) {
      at = $from.before(depth)
      tr = tr.replaceWith(at, $from.after(depth), node)
    } else {
      at = $from.after(depth)
      tr = tr.insert(at, node)
    }
    // 光标放进第二段：blockquote(+1) 第一段(nodeSize) 第二段内容(+1)
    const inner = at + 1 + node.firstChild!.nodeSize + 1
    view.dispatch(tr.setSelection(TextSelection.create(tr.doc, inner)).scrollIntoView())
    view.focus()
  }

  /** 执行菜单命令。返回 false 表示不是编辑器命令。 */
  run(name: string, arg?: unknown): boolean {
    // 只读时吞掉编辑命令（ProseMirror 命令不检查 editable）
    if (this._readonly) return name in COMMANDS || name === 'link' || name === 'callout'
    if (name === 'callout') {
      this.insertCallout(arg as CalloutType)
      return true
    }
    if (name === 'link') {
      this.crepe?.editor.action((ctx) => ctx.get(commandsCtx).call(toggleLinkCommand.key, { href: '' }))
      return true
    }
    const entry = COMMANDS[name]
    if (!entry || !this.crepe) return false
    const [cmd, payload] = entry
    this.view?.focus()
    this.crepe.editor.action((ctx) => ctx.get(commandsCtx).call(cmd.key, payload?.(arg)))
    return true
  }
}
