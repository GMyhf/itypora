import { $prose } from '@milkdown/kit/utils'
import { Plugin, PluginKey } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet, EditorView } from '@milkdown/kit/prose/view'
import type { Node as PMNode } from '@milkdown/kit/prose/model'
import { buildMatcher, findAll, FindOptions, replacementFor } from '../main/textsearch'
import { calloutMarker } from '../main/callout'
import { folding } from './fold'

// ---------- 查找替换 ----------

interface Match {
  from: number
  to: number
}
interface FindState {
  query: string
  opts: FindOptions
  current: number
  matches: Match[]
  /** 正则写错时的提示 */
  error: string
}

const findKey = new PluginKey<FindState>('itypora-find')

/**
 * 逐个文本块拼出纯文本再匹配，这样“foo **bar**”这种跨行内格式的词也能找到。
 * 图片、换行等非文本行内节点用占位字符代替，保证偏移能换算回文档位置。
 */
function computeMatches(doc: PMNode, re: RegExp | null): Match[] {
  const out: Match[] = []
  if (!re) return out
  doc.descendants((block, blockPos) => {
    if (!block.isTextblock) return true
    let text = ''
    const starts: number[] = [] // text 中第 i 个字符对应的文档位置
    block.forEach((child, offset) => {
      const pos = blockPos + 1 + offset
      if (child.isText) {
        for (let i = 0; i < child.text!.length; i++) starts.push(pos + i)
        text += child.text
      } else {
        starts.push(pos)
        text += '\uFFFC'
      }
    })
    starts.push(blockPos + 1 + block.content.size)
    for (const [a, b] of findAll(text, re)) out.push({ from: starts[a], to: starts[b - 1] + 1 })
    return false
  })
  return out
}

function matcherFor(query: string, opts: FindOptions): { re: RegExp | null; error: string } {
  try {
    return { re: buildMatcher(query, opts), error: '' }
  } catch {
    return { re: null, error: '正则有误' }
  }
}

export const findPlugin = $prose(
  () =>
    new Plugin<FindState>({
      key: findKey,
      state: {
        init: () => ({ query: '', opts: {}, current: 0, matches: [], error: '' }),
        apply(tr, prev) {
          const meta = tr.getMeta(findKey) as Partial<FindState> | undefined
          if (!meta && (!tr.docChanged || !prev.query)) return prev
          const query = meta?.query ?? prev.query
          const opts = meta?.opts ?? prev.opts
          const { re, error } = matcherFor(query, opts)
          const matches = computeMatches(tr.doc, re)
          const wanted = meta?.current ?? prev.current
          const current = matches.length ? ((wanted % matches.length) + matches.length) % matches.length : 0
          return { query, opts, matches, current, error }
        },
      },
      props: {
        decorations(state) {
          const s = findKey.getState(state)
          if (!s?.matches.length) return null
          return DecorationSet.create(
            state.doc,
            s.matches.map((m, i) =>
              Decoration.inline(m.from, m.to, { class: i === s.current ? 'find-match find-current' : 'find-match' }),
            ),
          )
        },
      },
    }),
)

export const finder = {
  state: (view: EditorView) => findKey.getState(view.state)!,
  search(view: EditorView, query: string, opts: FindOptions = {}, current = 0) {
    view.dispatch(view.state.tr.setMeta(findKey, { query, opts, current }))
    this.reveal(view)
  },
  step(view: EditorView, delta: number) {
    const s = this.state(view)
    if (!s.matches.length) return
    view.dispatch(view.state.tr.setMeta(findKey, { current: s.current + delta }))
    this.reveal(view)
  },
  reveal(view: EditorView) {
    const s = this.state(view)
    const m = s.matches[s.current]
    if (!m) return
    folding.reveal(view, m.from)
    const { node } = view.domAtPos(m.from)
    const el = node.nodeType === 3 ? node.parentElement : (node as HTMLElement)
    el?.scrollIntoView({ block: 'center' })
  },
  replaceText(view: EditorView, m: Match, text: string) {
    const s = this.state(view)
    return replacementFor(view.state.doc.textBetween(m.from, m.to, '', '\uFFFC'), s.query, text, s.opts)
  },
  replaceCurrent(view: EditorView, text: string) {
    const s = this.state(view)
    const m = s.matches[s.current]
    if (!m) return
    view.dispatch(view.state.tr.insertText(this.replaceText(view, m, text), m.from, m.to))
    this.reveal(view)
  },
  replaceAll(view: EditorView, text: string): number {
    const s = this.state(view)
    if (!s.matches.length) return 0
    const tr = view.state.tr
    // 从后往前替换，前面的位置不会被打乱
    for (const m of [...s.matches].reverse()) tr.insertText(this.replaceText(view, m, text), m.from, m.to)
    view.dispatch(tr)
    return s.matches.length
  },
}

// ---------- 专注 / 打字机模式 ----------

export const viewModes = { typewriter: false, scroller: null as HTMLElement | null }

export const focusPlugin = $prose(
  () =>
    new Plugin({
      key: new PluginKey('itypora-focus'),
      props: {
        decorations(state) {
          const { $from } = state.selection
          if ($from.depth < 1) return null
          const start = $from.before(1)
          return DecorationSet.create(state.doc, [
            Decoration.node(start, start + $from.node(1).nodeSize, { class: 'is-focused' }),
          ])
        },
      },
      view: () => ({
        update(view, prev) {
          const sc = viewModes.scroller
          if (!viewModes.typewriter || !sc || !view.hasFocus()) return
          if (view.state.selection.eq(prev.selection) && view.state.doc.eq(prev.doc)) return
          const caret = view.coordsAtPos(view.state.selection.head)
          const box = sc.getBoundingClientRect()
          const delta = caret.top - (box.top + box.height / 2)
          if (Math.abs(delta) > 24) sc.scrollTo({ top: sc.scrollTop + delta })
        },
      }),
    }),
)

// ---------- 粘贴 / 拖入图片 ----------

export function imagePastePlugin(upload: (file: File) => Promise<string>, insert: (src: string) => void) {
  const handle = (files: FileList | null | undefined, event: Event) => {
    const images = [...(files ?? [])].filter((f) => f.type.startsWith('image/'))
    if (!images.length) return false
    event.preventDefault()
    ;(async () => {
      for (const f of images) insert(await upload(f))
    })()
    return true
  }
  return $prose(
    () =>
      new Plugin({
        key: new PluginKey('itypora-image-paste'),
        props: {
          handlePaste: (v, e) => v.editable && handle(e.clipboardData?.files, e),
          // 只读时拦下拖放，避免内容被拖进文档
          handleDrop: (v, e) => (v.editable ? handle((e as DragEvent).dataTransfer?.files, e) : (e.preventDefault(), true)),
        },
      }),
  )
}

// ---------- 提示块（> [!NOTE] 等） ----------

function calloutDecorations(doc: PMNode): DecorationSet {
  const decos: Decoration[] = []
  doc.descendants((node, pos) => {
    if (node.type.name !== 'blockquote') return true
    const first = node.firstChild
    const mark = first?.isTextblock ? calloutMarker(first.textContent) : null
    if (mark) {
      decos.push(Decoration.node(pos, pos + node.nodeSize, { class: `callout callout-${mark.type}` }))
      // 标记文字在第一段开头：blockquote 起点 +1 进入段落，再 +1 到段落内容
      decos.push(Decoration.inline(pos + 2, pos + 2 + mark.length, { class: 'callout-marker' }))
    }
    return true
  })
  return DecorationSet.create(doc, decos)
}

const calloutKey = new PluginKey<DecorationSet>('itypora-callout')

export const calloutPlugin = $prose(
  () =>
    new Plugin({
      key: calloutKey,
      state: {
        init: (_c, state) => calloutDecorations(state.doc),
        apply: (tr, old) => (tr.docChanged ? calloutDecorations(tr.doc) : old),
      },
      props: { decorations: (state) => calloutKey.getState(state) },
    }),
)
