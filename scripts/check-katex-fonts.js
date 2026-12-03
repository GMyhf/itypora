// 打包后检查 KaTeX 字体是否都进了安装包：缺了的话公式会退回系统默认字体，开发模式下看不出来。
// 用法：node scripts/check-katex-fonts.js [release 目录或 .app 路径]，默认找 release/ 下所有 .app 与 Windows 的 win-unpacked
const fs = require('fs')
const path = require('path')
const asar = require('@electron/asar')

// KaTeX 公式至少要用到这些字体
const REQUIRED = ['KaTeX_Main-Regular', 'KaTeX_Main-Bold', 'KaTeX_Main-Italic', 'KaTeX_Math-Italic', 'KaTeX_Size1-Regular', 'KaTeX_Size2-Regular', 'KaTeX_AMS-Regular']

function findApps(target) {
  if (target.endsWith('.app')) return [target]
  const out = []
  for (const name of fs.existsSync(target) ? fs.readdirSync(target) : []) {
    const full = path.join(target, name)
    if (name.endsWith('.app') || /^win.*unpacked$/.test(name)) out.push(full)
    else if (fs.statSync(full).isDirectory() && /^mac/.test(name)) out.push(...findApps(full))
  }
  return out
}

function check(app) {
  const archive = app.endsWith('.app') ? path.join(app, 'Contents', 'Resources', 'app.asar') : path.join(app, 'resources', 'app.asar')
  if (!fs.existsSync(archive)) return [`找不到 ${archive}`]
  const files = asar.listPackage(archive).map((f) => f.replace(/\\/g, '/'))
  const problems = []
  // 1. 编辑器里的公式预览：vite 打包进 dist/renderer/assets 的字体（文件名带哈希）
  // 2. 导出 HTML/PDF/Word 与公众号复制：主进程读取 node_modules/katex/dist/fonts
  const places = [
    ['编辑器（dist/renderer/assets）', (f) => f.startsWith('/dist/renderer/assets/'), (name) => new RegExp(`/${name}-[^/]+\\.woff2$`)],
    ['导出（node_modules/katex/dist/fonts）', (f) => f.startsWith('/node_modules/katex/dist/fonts/'), (name) => new RegExp(`/${name}\\.woff2$`)],
  ]
  for (const [label, inPlace, pattern] of places) {
    const here = files.filter(inPlace)
    const missing = REQUIRED.filter((name) => !here.some((f) => pattern(name).test(f)))
    if (missing.length) problems.push(`${label} 缺少：${missing.join('、')}`)
    else console.log(`✓ ${path.basename(app)} ${label}：${here.filter((f) => f.endsWith('.woff2')).length} 个 woff2 字体`)
  }
  if (!files.includes('/node_modules/katex/dist/katex.min.css')) problems.push('缺少 node_modules/katex/dist/katex.min.css')
  return problems
}

const apps = findApps(path.resolve(process.argv[2] ?? 'release'))
if (!apps.length) {
  console.error('没有找到打包好的 .app，请先运行 npm run dist')
  process.exit(1)
}
let failed = false
for (const app of apps) {
  for (const p of check(app)) {
    console.error(`✗ ${path.basename(app)} ${p}`)
    failed = true
  }
}
process.exit(failed ? 1 : 0)
