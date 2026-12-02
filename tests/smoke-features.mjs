// 冒烟测试（第二部分）：最小改动保存、提示块、只读、图片放大、文件操作撤销、Word 导出、公众号复制、关闭前保存
// 需要图形环境：xvfb-run -a node tests/smoke-features.mjs <工作目录>
import { _electron as electron } from 'playwright-core'
import { execFileSync } from 'child_process'
import { promises as fs } from 'fs'
import path from 'path'

import zlib from 'zlib'

function pngOf(w, h) {
  const crc = (buf) => {
    let c = ~0
    for (const b of buf) {
      c ^= b
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
    }
    return ~c >>> 0
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type), data])
    const c = Buffer.alloc(4)
    c.writeUInt32BE(crc(body))
    return Buffer.concat([len, body, c])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, Buffer.from([220, 80, 60]))])
  const raw = Buffer.concat(Array.from({ length: h }, () => row))
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

const work = path.join(process.argv[2], 'features')
await fs.rm(work, { recursive: true, force: true })
await fs.mkdir(work, { recursive: true })
const file = path.join(work, 'doc.md')
// 240x120 的纯色 PNG
await fs.writeFile(path.join(work, 'pic.png'), pngOf(240, 120))
// 故意用编辑器会“规整”的写法 + CRLF 换行
const original = [
  '# 标题',
  '',
  '* 甲',
  '* 乙',
  '',
  '|x|y|',
  '|---|---|',
  '|1|2|',
  '',
  'para one',
  '',
  '> [!NOTE]',
  '> 提示内容',
  '',
  '行内公式 $a^2+b^2=c^2$ 与[链接](https://example.com)',
  '',
  '$$',
  'E=mc^2',
  '$$',
  '',
  '![图](pic.png)',
  '',
].join('\r\n')
await fs.writeFile(file, original)

const errors = []
const check = (ok, msg) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`)
  if (!ok) process.exitCode = 1
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const app = await electron.launch({ args: ['.', '--no-sandbox', `--user-data-dir=${path.join(work, 'profile')}`, file], cwd: process.cwd() })
const win = await app.firstWindow()
win.on('pageerror', (e) => errors.push(String(e)))
win.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
const send = (name, arg) => app.evaluate(({ BrowserWindow }, [n, a]) => BrowserWindow.getAllWindows()[0].webContents.send('cmd', n, a), [name, arg])
await win.waitForSelector('.ProseMirror h1', { timeout: 20000 })

// ---------- 提示块显示 ----------
check((await win.locator('.ProseMirror blockquote.callout-note').count()) === 1, '[!NOTE] 引用块显示为提示块')

// ---------- 最小改动保存 ----------
await win.locator('.ProseMirror p', { hasText: 'para one' }).click()
await win.keyboard.press('End')
await win.keyboard.type(' 改')
await sleep(3000)
let disk = await fs.readFile(file, 'utf8')
check(disk === original.replace('para one', 'para one 改'), '只改动编辑过的那一行，列表、表格、CRLF 保持原样')
const leftovers = (await fs.readdir(work)).filter((f) => f.endsWith('.tmp'))
check(leftovers.length === 0, '原子写入没有留下临时文件')

// ---------- 插入提示块 ----------
await win.locator('.ProseMirror p', { hasText: 'para one' }).click()
await send('callout', 'warning')
await win.keyboard.type('小心')
await win.waitForSelector('.ProseMirror blockquote.callout-warning')
check(true, '菜单插入 WARNING 提示块')
await sleep(3000)
disk = await fs.readFile(file, 'utf8')
check(/\r\n> \[!WARNING\]\r\n>\r\n> 小心\r\n/.test(disk) && !disk.includes('\\['), '保存后提示块标记未被转义')

// ---------- 只读 ----------
await send('toggle-readonly')
await win.waitForFunction(() => document.getElementById('mode-badge').textContent.includes('只读'))
const before = await win.locator('.ProseMirror').innerText()
await win.locator('.ProseMirror h1').click()
await win.keyboard.type('不应出现')
await send('bold')
check((await win.locator('.ProseMirror').innerText()) === before, '只读模式下无法输入')
await win.locator('.ProseMirror .image-wrapper').first().click()
await win.waitForSelector('#lightbox:not([hidden]) img')
check(true, '只读时单击图片放大')
await win.mouse.wheel(0, -300)
const label = await win.locator('#lightbox .lightbox-bar span').innerText()
check(label !== '', `滚轮缩放（${label}）`)
await win.keyboard.press('Escape')
await win.waitForSelector('#lightbox', { state: 'hidden' })
await send('toggle-readonly')
await win.waitForFunction(() => !document.getElementById('mode-badge').textContent.includes('只读'))
check(true, '退出只读')
await win.locator('.ProseMirror .image-wrapper').first().dblclick()
await win.waitForSelector('#lightbox:not([hidden]) img')
await win.keyboard.press('Escape')
check(true, '编辑模式下双击图片放大')

// ---------- 文件操作撤销 ----------
const exists = (p) => fs.access(p).then(() => true, () => false)
const created = await win.evaluate((dir) => window.api.fsCreate(dir, 'new1'), work)
check(await exists(created), '新建文件')
await win.evaluate(() => window.api.fsUndo())
check(!(await exists(created)), '撤销新建')
await fs.writeFile(path.join(work, 'a.md'), 'A')
const renamed = await win.evaluate((p) => window.api.fsRename(p, 'b'), path.join(work, 'a.md'))
check(renamed?.endsWith('b.md'), '重命名')
await win.evaluate(() => window.api.fsUndo())
check((await exists(path.join(work, 'a.md'))) && !(await exists(path.join(work, 'b.md'))), '撤销重命名')
try {
  await win.evaluate((p) => window.api.fsTrash(p), path.join(work, 'a.md'))
  check(!(await exists(path.join(work, 'a.md'))), '移到废纸篓')
  const label2 = await win.evaluate(() => window.api.fsUndoLabel())
  await win.evaluate(() => window.api.fsUndo())
  check((await fs.readFile(path.join(work, 'a.md'), 'utf8')) === 'A', `撤销删除（${label2}）`)
} catch (err) {
  console.log(`SKIP  本环境没有废纸篓：${String(err).split('\n')[0]}`)
}

// ---------- Word 导出（内置） ----------
const docx = path.join(work, 'out.docx')
await app.evaluate(({ dialog, shell }, out) => {
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: out })
  shell.showItemInFolder = () => {}
}, docx)
await send('export-docx')
for (let i = 0; i < 60 && !(await exists(docx)); i++) await sleep(250)
await sleep(500)
const listing = execFileSync('unzip', ['-l', docx]).toString()
const xml = execFileSync('unzip', ['-p', docx, 'word/document.xml']).toString()
const media = listing.split('\n').filter((l) => l.includes('word/media/')).length
check(xml.includes('para one 改') && xml.includes('提示内容') && xml.includes('<w:tbl>'), 'Word：正文、提示块、表格')
check(media >= 3, `Word：公式与图片嵌入为图片（${media} 个）`)
const pngs = listing.match(/word\/media\/\S+/g) ?? []
console.log('      media:', pngs.join(' '))

// ---------- 公众号复制 ----------
await send('copy-wechat')
await win.waitForFunction(() => document.getElementById('toast').textContent.includes('已复制'), null, { timeout: 20000 })
const html = await app.evaluate(async ({ clipboard }) => {
  const [item] = await clipboard.read()
  return await (await item.getType('text/html')).text()
})
check(!/class=/.test(html.replace(/class="callout-title"/g, '')) && html.includes('style='), '公众号：只用内联样式')
check((html.match(/data:image\/png;base64/g) ?? []).length >= 3, '公众号：公式截成图片、本地图片内嵌')
check(html.includes('参考链接') && html.includes('https://example.com'), '公众号：外链转成文末参考链接')
check(html.includes('提示内容') && html.includes('说明'), '公众号：提示块带标题')
await fs.writeFile(path.join(work, 'wechat.html'), `<meta charset="utf-8">${html}`)

// ---------- 关闭前保存 ----------
await win.locator('.ProseMirror h1').click()
await win.keyboard.press('End')
await win.keyboard.type('尾')
await sleep(300)
check(errors.length === 0, `无渲染进程报错 ${errors.join(' | ')}`)
await win.screenshot({ path: path.join(work, 'features.png') })
await app.close()
disk = await fs.readFile(file, 'utf8')
check(disk.startsWith('# 标题尾\r\n'), '退出时未到自动保存时间的改动也已写盘')
