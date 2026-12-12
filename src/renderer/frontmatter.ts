import { $nodeSchema, $prose, $remark } from '@milkdown/kit/utils'
import { Plugin, PluginKey, TextSelection } from '@milkdown/kit/prose/state'
import { splitFrontMatter } from '../main/frontmatter'

/**
 * 开头的 YAML Front Matter 作为单独一块显示和编辑。
 * 不处理的话会被当成“分隔线 + 二级标题”，混进大纲，一编辑就写坏。
 */

const remarkFrontMatter = $remark('remarkFrontMatter', () => function (this: any) {
  // 先拆下 Front Matter 再解析正文，YAML 里的内容不会被当成 Markdown
  const parse = this.parser
  this.parser = (text: unknown, file: unknown) => {
    const fm = splitFrontMatter(String(text))
    if (!fm) return parse(text, file)
    const tree = parse(fm.body, file)
    tree.children.unshift({ type: 'yaml', value: fm.value })
    return tree
  }
  const data = this.data()
  const yaml = (node: { value: string }) => {
    const value = node.value.replace(/^(?:[ \t]*\n)+/, '') // 以空行开头的重新打开时认不出来
    return value.trim() ? `---\n${value}\n---` : '---\n---'
  }
  const ext = { handlers: { yaml } }
  ;(data.toMarkdownExtensions ??= []).push(ext)
})

const frontMatterSchema = $nodeSchema('front_matter', () => ({
  content: 'text*',
  group: 'block',
  marks: '',
  code: true,
  defining: true,
  parseDOM: [{ tag: 'pre[data-type="front-matter"]', preserveWhitespace: 'full' as const, priority: 100 }],
  toDOM: () => ['pre', { 'data-type': 'front-matter', class: 'front-matter', spellcheck: 'false' }, 0] as const,
  parseMarkdown: {
    match: (node) => node.type === 'yaml',
    runner: (state, node, type) => {
      state.openNode(type)
      if (node.value) state.addText(node.value as string)
      state.closeNode()
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === 'front_matter',
    runner: (state, node) => {
      state.addNode('yaml', undefined, node.textContent)
    },
  },
}))

/**
 * 内容删空后再按退格，整块去掉；其余情况下不让它与正文合并。
 * （不用 isolating：那样块前会出现间隙光标，文字可能打到 Front Matter 上面去）
 */
const frontMatterKeys = $prose(
  () =>
    new Plugin({
      key: new PluginKey('itypora-front-matter'),
      /** 拖动块、用“+”插入等把内容放到了 Front Matter 上面：它不在文首就失效了，移回去 */
      appendTransaction(trs, _old, state) {
        if (!trs.some((t) => t.docChanged)) return null
        let at = -1
        state.doc.forEach((node, pos) => {
          if (at < 0 && node.type.name === 'front_matter') at = pos
        })
        if (at <= 0) return null
        const node = state.doc.nodeAt(at)!
        const { $head } = state.selection
        // 光标在块里面（刚拖完它自己）时，跟着它走
        const inside = $head.pos > at && $head.pos < at + node.nodeSize ? $head.pos - at : 0
        const tr = state.tr.delete(at, at + node.nodeSize).insert(0, node)
        return inside ? tr.setSelection(TextSelection.create(tr.doc, inside)) : tr
      },
      props: {
        handleKeyDown(view, e) {
          const { $from, empty } = view.state.selection
          if ((e.key !== 'Backspace' && e.key !== 'Delete') || !view.editable || !empty || $from.depth < 1) return false
          const isFront = (i: number) => view.state.doc.maybeChild(i)?.type.name === 'front_matter'
          const { parent, parentOffset } = $from
          if (parent.type.name !== 'front_matter') {
            // 紧跟在后面的段落开头按退格
            return e.key === 'Backspace' && $from.depth === 1 && parent.type.name === 'paragraph' && !parentOffset && isFront($from.index(0) - 1)
          }
          if (parent.content.size) return e.key === 'Delete' ? parentOffset === parent.content.size : !parentOffset
          if (e.key === 'Delete') return true
          const at = $from.before()
          const only = view.state.doc.childCount === 1
          const tr = only
            ? view.state.tr.replaceWith(at, $from.after(), view.state.schema.nodes.paragraph.create())
            : view.state.tr.delete(at, $from.after())
          view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(at))))
          return true
        },
      },
    }),
)

export const frontMatter = [remarkFrontMatter, frontMatterSchema, frontMatterKeys].flat()
