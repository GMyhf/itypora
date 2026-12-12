import { matchLines } from './preserve'

export interface DiffLine {
  /** same 两边都有；add 只在旧版本里（恢复后会回来）；del 只在当前内容里（恢复后会消失） */
  kind: 'same' | 'add' | 'del'
  text: string
}

/** 以“恢复到 old 会发生什么”的角度，逐行比较当前内容与旧版本。换行符差异不算改动 */
export function diffLines(current: string, old: string): DiffLine[] {
  const A = current.split(/\r?\n/)
  const B = old.split(/\r?\n/)
  const out: DiffLine[] = []
  let a = 0
  let b = 0
  // 改动太大时 matchLines 放弃对齐，按整篇替换显示
  for (const [x, y] of [...(matchLines(A, B) ?? []), [A.length, B.length] as [number, number]]) {
    while (a < x) out.push({ kind: 'del', text: A[a++] })
    while (b < y) out.push({ kind: 'add', text: B[b++] })
    if (x < A.length && y < B.length) out.push({ kind: 'same', text: A[x] })
    a = x + 1
    b = y + 1
  }
  return out
}
