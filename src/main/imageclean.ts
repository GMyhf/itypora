// 判断图片是否被文档引用。纯函数，不依赖 electron，便于单元测试

export const isImage = (name: string) => !name.startsWith('.') && /\.(png|jpe?g|gif|webp|svg|bmp|avif|tiff?)$/i.test(name)

const norm = (s: string) => s.normalize('NFC').toLowerCase()

/**
 * 把文本整理成便于查找文件名的样子：原文之外，再附上一份解开 %E5%9B%BE 和 &amp; 的。
 * 不解析 Markdown——HTML 标签、参考式链接、注释里的引用都要算数，只看文件名有没有出现。
 */
export function searchable(text: string): string {
  // 逐段解码：整篇一起解码，遇到一个不合法的 % 就会全部失败
  const decoded = text.replace(/(?:%[0-9a-f]{2})+/gi, (m) => {
    try {
      return decodeURIComponent(m)
    } catch {
      return m
    }
  })
  const plain = decoded.replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\\([^a-z0-9\s])/gi, '$1')
  return norm(`${text}\n${decoded}\n${plain}`)
}

export const mentions = (haystack: string, name: string) => haystack.includes(norm(name))
