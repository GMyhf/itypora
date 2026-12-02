// 版本号比较（检查更新用），不依赖 electron，便于单元测试

/** 解析 1.2.3 / v1.2.3 / 1.2.3-beta.1；无法解析返回 null */
export function parseVersion(raw: string): { nums: number[]; pre: string } | null {
  const m = /^v?(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?/.exec(raw.trim())
  if (!m) return null
  return { nums: [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)], pre: m[4] ?? '' }
}

/** a > b 返回正数，a < b 返回负数，相等返回 0；预发布版本小于同号的正式版 */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a)
  const y = parseVersion(b)
  if (!x || !y) return 0
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i] - y.nums[i]
  if (x.pre === y.pre) return 0
  if (!x.pre) return 1
  if (!y.pre) return -1
  return x.pre.localeCompare(y.pre, 'en', { numeric: true })
}
