/**
 * 最小改动保存：只把用户真正改过的部分写回，其余行保持磁盘上的原样。
 *
 * 编辑器每次导出 Markdown 都会“规整”一遍（`*` 列表变 `-`、表格分隔行重写、补转义、
 * CRLF 变 LF……），直接写回会让没碰过的行也变掉，git diff 一大片。这里比较三份文本：
 *   original —— 编辑器载入的源文本（磁盘内容，或上次保存写下的内容）
 *   baseline —— 编辑器载入 original 后导出的结果
 *   current  —— 编辑器现在导出的结果
 * 先按 original 与 baseline 的对齐把文档切块：两边相同的行各自成块，夹在中间被规整过的行合成一块。
 * 再看 baseline → current 的改动：没被碰到的块照抄 original 的原文，被改到的块整块采用编辑器的写法，
 * 新插入的行原样插入。被规整过的段落只要没改，就一个字节都不变。
 * 换行符统一用原文的（原文含 CRLF 则全部用 CRLF）。
 */

/** 差异过大（几乎整篇重写）时放弃逐行对齐，避免卡顿 */
const MAX_EDITS = 4000

/**
 * Myers 差分：返回 a、b 中相等行的下标对（按顺序）。编辑距离超过上限时返回 null。
 */
export function matchLines(a: string[], b: string[]): Array<[number, number]> | null {
  let pre = 0
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++
  let suf = 0
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++
  const head: Array<[number, number]> = []
  for (let i = 0; i < pre; i++) head.push([i, i])
  const tail: Array<[number, number]> = []
  for (let i = suf; i > 0; i--) tail.push([a.length - i, b.length - i])

  const A = a.slice(pre, a.length - suf)
  const B = b.slice(pre, b.length - suf)
  const n = A.length
  const m = B.length
  if (!n || !m) return [...head, ...tail]

  const max = n + m
  const off = max + 1
  const v = new Int32Array(2 * max + 3)
  /** trace[d][k + d]：第 d 步之后对角线 k 上走到的最远 x */
  const trace: Int32Array[] = []
  let done = -1
  for (let d = 0; d <= max; d++) {
    if (d > MAX_EDITS) return null
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1
      let y = x - k
      while (x < n && y < m && A[x] === B[y]) {
        x++
        y++
      }
      v[off + k] = x
    }
    trace.push(v.slice(off - d, off + d + 1))
    if (trace[d].some((x, i) => x >= n && x - (i - d) >= m)) {
      done = d
      break
    }
  }

  // 回溯，收集斜线（相等行）
  const mid: Array<[number, number]> = []
  let x = n
  let y = m
  for (let d = done; d > 0; d--) {
    const prev = trace[d - 1]
    const at = (k: number) => prev[k + d - 1]
    const k = x - y
    const pk = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1
    const px = at(pk)
    const py = px - pk
    while (x > px && y > py && x > 0 && y > 0 && A[x - 1] === B[y - 1]) {
      mid.push([x - 1 + pre, y - 1 + pre])
      x--
      y--
    }
    x = px
    y = py
  }
  while (x > 0 && y > 0) {
    mid.push([x - 1 + pre, y - 1 + pre])
    x--
    y--
  }
  mid.reverse()
  return [...head, ...mid, ...tail]
}

interface Block {
  /** original 中的行范围 [o1, o2) */
  o1: number
  o2: number
  /** baseline 中的行范围 [b1, b2)；长度为 0 表示只存在于原文（如被编辑器合并掉的空行） */
  b1: number
  b2: number
}

export function preserveUntouched(original: string, baseline: string, current: string): string {
  if (baseline === current) return original
  const eol = original.includes('\r\n') ? '\r\n' : '\n'
  const withEol = (text: string) => (eol === '\r\n' ? text.replace(/\r?\n/g, '\r\n') : text)
  if (original === baseline) return withEol(current)

  const O = original.split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l))
  const B = baseline.split('\n')
  const C = current.split('\n')
  const ob = matchLines(O, B)
  const bc = ob && matchLines(B, C)
  if (!ob || !bc) return withEol(current)

  const cOfB = new Int32Array(B.length).fill(-1)
  for (const [b, c] of bc) cOfB[b] = c

  // 按 original 与 baseline 的对齐切块：相同的行各自成块，夹在中间被规整过的行合成一块
  const blocks: Block[] = []
  let po = -1
  let pb = -1
  for (const [o, b] of [...ob, [O.length, B.length] as [number, number]]) {
    if (o > po + 1 || b > pb + 1) blocks.push({ o1: po + 1, o2: o, b1: pb + 1, b2: b })
    if (o < O.length) blocks.push({ o1: o, o2: o + 1, b1: b, b2: b + 1 })
    po = o
    pb = b
  }

  const out: string[] = []
  let cursor = 0
  for (const blk of blocks) {
    const cs: number[] = []
    for (let b = blk.b1; b < blk.b2; b++) cs.push(cOfB[b])
    // 块内每行都还在、且中间没有插入新行 = 用户没动过
    const untouched = cs.every((c, i) => c >= 0 && (i === 0 || c === cs[i - 1] + 1))
    if (untouched) {
      if (cs.length) {
        out.push(...C.slice(cursor, cs[0])) // 块前新插入的行
        cursor = cs[cs.length - 1] + 1
      }
      out.push(...O.slice(blk.o1, blk.o2))
    } else {
      const last = Math.max(-1, ...cs)
      if (last >= cursor) {
        out.push(...C.slice(cursor, last + 1))
        cursor = last + 1
      }
    }
  }
  out.push(...C.slice(cursor))
  return out.join(eol)
}
