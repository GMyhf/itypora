import { $prose } from '@milkdown/kit/utils'
import { EditorState, Plugin, PluginKey, Selection, TextSelection, Transaction } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet, EditorView } from '@milkdown/kit/prose/view'
import type { Node as PMNode } from '@milkdown/kit/prose/model'

/**
 * 标题折叠：收起一个标题到下一个同级或更高级标题之间的内容。
 * 只影响显示（给块加样式类），不改文档内容，保存、导出、字数统计都不受影响。
 * 与大纲一致，只处理文档顶层的标题。
 */

interface Section {
  /** 标题节点的位置 */
  pos: number
  level: number
  /** 标题自身结束、内容开始的位置 */
  start: number
  /** 章节结束的位置；等于 start 表示标题下没有内容，不能折叠 */
  end: number
}

interface FoldState {
  folded: Set<number>
  sections: Section[]
  decorations: DecorationSet
}

const foldKey = new PluginKey<FoldState>('itypora-fold')
/** 标题右端多宽的范围算点在箭头上（与 style.css 里箭头的宽度一致） */
const ARROW = 28

export function sectionsOf(doc: PMNode): Section[] {
  const out: Section[] = []
  const open: Section[] = []
  doc.forEach((node, pos) => {
    if (node.type.name !== 'heading') return
    const level = Number(node.attrs.level) || 1
    while (open.length && open[open.length - 1].level >= level) open.pop()!.end = pos
    if (!node.textContent.trim()) return // 空标题与大纲一样不算一节，但照样结束前面的章节
    const s = { pos, level, start: pos + node.nodeSize, end: doc.content.size }
    out.push(s)
    open.push(s)
  })
  return out
}

/** pos 落在哪些折叠起来的章节里（标题自身不算） */
const hiding = (s: Pick<FoldState, 'folded' | 'sections'>, pos: number) =>
  s.sections.filter((x) => s.folded.has(x.pos) && pos >= x.start && pos < x.end)

function build(doc: PMNode, folded: Set<number>, sections: Section[]): FoldState {
  const decos: Decoration[] = []
  let hiddenTo = 0
  let i = 0
  doc.forEach((node, pos) => {
    if (pos < hiddenTo) decos.push(Decoration.node(pos, pos + node.nodeSize, { class: 'fold-hidden' }))
    if (sections[i]?.pos !== pos) return
    const s = sections[i++]
    if (s.start === s.end) return
    const on = folded.has(pos)
    decos.push(Decoration.node(pos, s.start, { class: on ? 'foldable folded' : 'foldable' }))
    if (on) hiddenTo = Math.max(hiddenTo, s.end)
  })
  return { folded, sections, decorations: DecorationSet.create(doc, decos) }
}

const getState = (state: EditorState) => foldKey.getState(state)!

/** 换一组折叠的标题；光标若会被藏起来，就移到收起它的那个标题末尾 */
function setFolded(view: EditorView, folded: Set<number>) {
  const { sections } = getState(view.state)
  const tr: Transaction = view.state.tr.setMeta(foldKey, folded)
  const [outer] = hiding({ folded, sections }, view.state.selection.head)
  if (outer) tr.setSelection(TextSelection.create(tr.doc, outer.start - 1))
  view.dispatch(tr.setMeta('addToHistory', false))
}

function toggle(view: EditorView, pos: number) {
  const s = getState(view.state)
  const sec = s.sections.find((x) => x.pos === pos)
  if (!sec || sec.start === sec.end) return
  const folded = new Set(s.folded)
  if (!folded.delete(pos)) folded.add(pos)
  setFolded(view, folded)
}

export const folding = {
  /** 光标所在的章节：收起或展开 */
  toggleAtCursor(view: EditorView) {
    const { sections } = getState(view.state)
    const { head } = view.state.selection
    const inside = sections.filter((x) => head >= x.pos && head <= x.end && x.start < x.end)
    const sec = inside[inside.length - 1]
    if (sec) toggle(view, sec.pos)
  },
  setAll(view: EditorView, on: boolean) {
    if (!on) return setFolded(view, new Set())
    let list = getState(view.state).sections.filter((x) => x.start < x.end)
    // 全文只有一个最高级标题、又在最前面：它是文章题目，收起来就什么都看不到了
    const top = Math.min(...list.map((x) => x.level))
    if (list.length > 1 && list[0].level === top && list.filter((x) => x.level === top).length === 1) list = list.slice(1)
    setFolded(view, new Set(list.map((x) => x.pos)))
  },
  /** 展开所有藏住 pos 的章节（跳转、查找定位之前调用） */
  reveal(view: EditorView, pos: number) {
    const s = getState(view.state)
    const hide = hiding(s, pos)
    if (!hide.length) return
    const folded = new Set(s.folded)
    for (const x of hide) folded.delete(x.pos)
    view.dispatch(view.state.tr.setMeta(foldKey, folded).setMeta('addToHistory', false))
  },
}

/** 点在标题右端的箭头上；已折叠的标题，点文字后面的任何地方都算 */
function arrowHit(view: EditorView, e: MouseEvent): number | null {
  const el = (e.target as HTMLElement | null)?.closest?.<HTMLElement>('.foldable')
  if (!el || e.button !== 0) return null
  const sec = getState(view.state).sections.find((x) => view.nodeDOM(x.pos) === el)
  if (!sec) return null
  if (e.clientX >= el.getBoundingClientRect().right - ARROW) return sec.pos
  if (!el.classList.contains('folded')) return null
  const end = view.coordsAtPos(sec.start - 1)
  return e.clientX > end.right && e.clientY >= end.top ? sec.pos : null
}

/** 方向键越过折叠的内容，不让光标走进去 */
function skipHidden(view: EditorView, key: string): boolean {
  const dir = { ArrowDown: 'down', ArrowRight: 'right', ArrowUp: 'up', ArrowLeft: 'left' }[key] as 'down' | 'right' | 'up' | 'left' | undefined
  const { selection, doc } = view.state
  const s = getState(view.state)
  if (!dir || !s.folded.size || !selection.empty || selection.$head.depth < 1) return false
  const forward = dir === 'down' || dir === 'right'
  const { $head } = selection
  const edge = forward ? $head.after(1) : $head.before(1)
  const next = forward ? edge : edge - 1
  if (next < 0 || next >= doc.content.size) return false
  const [outer] = hiding(s, next)
  if (!outer || !view.endOfTextblock(dir)) return false
  if (forward && outer.end >= doc.content.size) return true // 后面全折叠着，停在原地
  const target = forward ? Selection.near(doc.resolve(outer.end), 1) : TextSelection.create(doc, outer.start - 1)
  view.dispatch(view.state.tr.setSelection(target).scrollIntoView())
  return true
}

export const foldPlugin = $prose(
  () =>
    new Plugin<FoldState>({
      key: foldKey,
      state: {
        init: (_c, state) => build(state.doc, new Set(), sectionsOf(state.doc)),
        apply(tr, prev) {
          const meta = tr.getMeta(foldKey) as Set<number> | undefined
          if (!meta && !tr.docChanged && !tr.selectionSet) return prev
          let { sections } = prev
          let folded = meta ?? prev.folded
          if (tr.docChanged) {
            sections = sectionsOf(tr.doc)
            const valid = new Set(sections.filter((x) => x.start < x.end).map((x) => x.pos))
            folded = new Set([...folded].map((p) => tr.mapping.map(p, 1)).filter((p) => valid.has(p)))
          }
          // 光标进了折叠的内容（撤销、在标题末尾回车等）就展开，不能在看不见的地方编辑
          const { $head, $anchor } = tr.selection
          for (const $p of [$head, $anchor]) {
            for (const x of hiding({ folded, sections }, $p.pos)) {
              folded = new Set(folded)
              folded.delete(x.pos)
            }
          }
          if (!tr.docChanged && folded === prev.folded) return prev
          return build(tr.doc, folded, sections)
        },
      },
      props: {
        decorations: (state) => foldKey.getState(state)?.decorations,
        handleKeyDown: (view, e) => !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !e.isComposing && skipHidden(view, e.key),
        handleDOMEvents: {
          mousedown(view, e) {
            const pos = arrowHit(view, e)
            if (pos === null) return false
            e.preventDefault() // 不移动光标
            toggle(view, pos)
            return true
          },
        },
      },
    }),
)
