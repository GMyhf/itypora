import { pathToFileURL } from 'url'
import { describe, expect, it } from 'vitest'
import { headerFooterHtml, pandocSource, renderBody, renderHtml } from '../src/main/export'

describe('headerFooterHtml', () => {
  it('不含 | 时居中，并替换页码占位符', () => {
    const h = headerFooterHtml('{title} 第 {page}/{total} 页', '讲义<1>', 's')
    expect(h).toContain('text-align:center')
    expect(h).toContain('讲义&lt;1&gt;')
    expect(h).toContain('<span class="pageNumber"></span>/<span class="totalPages"></span>')
  })

  it('用 | 分成左中右三栏', () => {
    const h = headerFooterHtml('左 | 中 | 右', 't', 's')
    expect(h).toMatch(/text-align:left">左<.*text-align:center">中<.*text-align:right">右</)
  })
})

describe('renderBody', () => {
  it('mermaid 代码块替换成预先渲染的 SVG，没有 SVG 时保留代码块', () => {
    const md = '```mermaid\ngraph TD; A-->B\n```\n'
    expect(renderBody(md, { 'graph TD; A-->B': '<svg id="x"></svg>' }).html).toContain('<div class="mermaid"><svg id="x"></svg></div>')
    expect(renderBody(md).html).toContain('<pre><code class="language-mermaid">')
  })
})

describe('提示块', () => {
  it('标记单独一行：引用块加类名，标记换成标题', () => {
    const html = renderBody('> [!WARNING]\n> 小心 **烫**\n').html
    expect(html).toContain('<blockquote class="callout callout-warning">')
    expect(html).toContain('<p class="callout-title">警告</p>')
    expect(html).toContain('<p>小心 <strong>烫</strong></p>')
    expect(html).not.toContain('[!WARNING]')
  })
  it('标记单独成段', () => {
    const html = renderBody('> [!tip]\n>\n> 内容\n').html
    expect(html).toContain('callout-tip')
    expect(html).toContain('<p class="callout-title">提示</p>\n<p>内容</p>')
  })
  it('普通引用不受影响', () => {
    expect(renderBody('> [!NOTE] 同一行有文字\n').html).toContain('<blockquote>')
  })
})

describe('Front Matter', () => {
  it('不进正文，也不进目录', () => {
    const r = renderBody('---\ntitle: 测试\n---\n\n# 标题\n')
    expect(r.html).toBe('<h1 id="标题">标题</h1>\n')
    expect(r.headings).toHaveLength(1)
  })
})

describe('脚注', () => {
  it('引用与文末内容互相链接，未引用的定义不输出', () => {
    const html = renderBody('正文[^a]。\n\n[^a]: 内容 **粗**\n[^b]: 没人引用\n').html
    expect(html).toContain('<a href="#fn1" id="fnref1">[1]</a>')
    expect(html).toMatch(/<li id="fn1"[^>]*><p>内容 <strong>粗<\/strong>/)
    expect(html).not.toContain('没人引用')
  })
  it('不启用行内写法，x^[2] 保持原样', () => {
    expect(renderBody('x^[2]\n').html).toBe('<p>x^[2]</p>\n')
  })
})

describe('任务列表', () => {
  it('换成复选框', () => {
    const html = renderBody('- [ ] 待办\n- [x] **完成**\n- 普通\n').html
    expect(html).toContain('<li class="task-list-item"><input type="checkbox" disabled> 待办</li>')
    expect(html).toContain('<li class="task-list-item"><input type="checkbox" disabled checked> <strong>完成</strong></li>')
    expect(html).toContain('<li>普通</li>')
  })
  it('转义的方括号和列表外的 [ ] 不算', () => {
    expect(renderBody('- \\[ ] 文字\n\n[ ] 段落\n').html).not.toContain('checkbox')
  })
})

describe('页内链接', () => {
  const md = '# 甲\n\n正文[^1]\n\n[^1]: 注\n'
  it('导出到文档所在目录：不加 <base>', async () => {
    const html = await renderHtml(md, 't', '/docs', { outFile: '/docs/a.html' })
    expect(html).not.toContain('<base')
    expect(html).toContain('href="#fn1"')
  })
  it('导出到别处：保留 <base>，页内链接写全地址', async () => {
    const html = await renderHtml(md, 't', '/docs', { outFile: '/out/a.html' })
    expect(html).toContain(`<base href="${pathToFileURL('/docs')}/">`)
    expect(html).toContain(`href="${pathToFileURL('/out/a.html')}#fn1"`)
    expect(html).toContain(`href="${pathToFileURL('/out/a.html')}#甲"`)
  })
})

describe('交给 pandoc 的内容', () => {
  it('去掉 Front Matter（带冒号的标题会让 pandoc 直接报错）', () => {
    expect(pandocSource('---\ntitle: 副题: 带冒号\n---\n\n正文').text.trim()).toBe('正文')
  })
  it('提示块换成带标题的引用，[TOC] 换成目录', () => {
    const r = pandocSource('[TOC]\n\n> [!NOTE]\n> 内容')
    expect(r).toEqual({ text: '\n> **说明**\n>\n> 内容', toc: true })
  })
  it('代码块里的原样保留', () => {
    const md = '````\n```\n[TOC]\n> [!NOTE]\n````'
    expect(pandocSource(md)).toEqual({ text: md, toc: false })
  })
})
