// 冒烟测试（第五部分）：手动选择编码、清理未使用的图片、Front Matter 保持在文首、折叠记忆、pandoc 导出
// 需要图形环境：xvfb-run -a node tests/smoke-files.mjs <工作目录>
import { _electron as electron } from 'playwright-core'
import iconv from 'iconv-lite'
import { execFileSync } from 'child_process'
import { promises as fs } from 'fs'
import path from 'path'

const work = path.resolve(process.argv[2], 'files')
await fs.rm(work, { recursive: true, force: true })
await fs.mkdir(work, { recursive: true })
const check = (ok, msg) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`)
  if (!ok) process.exitCode = 1
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const mac = process.platform === 'darwin'
const END = mac ? 'Meta+ArrowRight' : 'End'
const errors = []

/** profile 相同的两次打开共用会话。trash 换成移到临时目录，不动真正的废纸篓 */
async function open(file, profile, run) {
  const app = await electron.launch({ args: ['.', '--no-sandbox', `--user-data-dir=${path.join(work, `profile-${profile}`)}`, file], cwd: process.cwd() })
  try {
    const win = await app.firstWindow()
    win.on('pageerror', (e) => errors.push(String(e)))
    await win.waitForSelector('.ProseMirror', { timeout: 20000 })
    await sleep(1000)
    await app.evaluate(({ dialog, shell, Menu }, bin) => {
      globalThis.asked = []
      globalThis.answer = 0
      dialog.showMessageBox = async (_w, o) => (globalThis.asked.push(o.message), { response: globalThis.answer })
      dialog.showErrorBox = (a, b) => globalThis.asked.push(`${a}：${b}`)
      shell.showItemInFolder = () => {}
      const nodeFs = process.getBuiltinModule('fs')
      nodeFs.mkdirSync(bin, { recursive: true })
      shell.trashItem = async (f) => nodeFs.renameSync(f, `${bin}/${f.split(/[\\/]/).pop()}`)
      Menu.prototype.popup = function () {
        globalThis.menu = this
      }
    }, path.join(work, 'bin'))
    await run({
      app,
      win,
      cmd: (n, a) => app.evaluate(({ BrowserWindow }, [x, y]) => BrowserWindow.getAllWindows()[0].webContents.send('cmd', x, y), [n, a]),
      read: () => fs.readFile(file),
      asked: () => app.evaluate(() => globalThis.asked.splice(0)),
      answer: (n) => app.evaluate((_e, x) => void (globalThis.answer = x), n),
      /** 点状态栏的编码，再点菜单项 */
      encoding: async (...labels) => {
        await win.click('#encoding')
        await sleep(300)
        await app.evaluate((_e, ls) => {
          let items = globalThis.menu.items
          let it
          for (const l of ls) {
            it = items.find((i) => i.label === l)
            items = it.submenu?.items
          }
          if (it.enabled) it.click()
        }, labels)
        await sleep(500)
      },
      type: async (sel, text) => {
        await win.locator(sel).first().click()
        await sleep(150)
        await win.keyboard.press(END)
        await sleep(200)
        await win.keyboard.type(text)
      },
    })
    // 正常退出，让会话写盘
    await app.evaluate(({ app }) => void setTimeout(() => app.quit(), 0)).catch(() => {})
    await new Promise((r) => (app.process().exitCode !== null ? r() : (app.process().once('exit', r), setTimeout(r, 8000))))
  } finally {
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
  }
}

// ---------- 编码 ----------
const label = (t) => t.win.locator('#encoding').innerText()
const big5 = path.join(work, 'big5.md')
// 这几个字的 Big5 会被认成 GBK
const word = ['中文', '測試', '臺灣', '繁體字', '你好', '編碼', '電腦']
const { decodeText } = await import(new URL('../dist/main/encoding.js', import.meta.url)).then((m) => m.default ?? m)
const t5 = word.find((w) => decodeText(iconv.encode(w, 'big5')).encoding.name === 'gb18030')
const raw = iconv.encode(t5, 'big5')
await fs.writeFile(big5, raw)
await open(big5, 'enc', async (t) => {
  check((await label(t)).includes('GBK') && (await t.win.locator('.ProseMirror > p').first().innerText()) !== t5, '短的 Big5 文件被认成 GBK（前提）')
  await t.encoding('用其他编码重新打开', 'Big5')
  check((await t.win.locator('.ProseMirror > p').first().innerText()) === t5 && (await label(t)) === 'Big5', '改用 Big5 重新打开后显示正确')
  check((await t.read()).equals(raw), '重新打开不改动文件')
})
await open(big5, 'enc', async (t) => {
  check((await t.win.locator('.ProseMirror > p').first().innerText()) === t5, '下次打开仍按指定的编码')
  await t.type('.ProseMirror > p', '好')
  await sleep(3000)
  check((await t.read()).equals(iconv.encode(`${t5}好`, 'big5')), '编辑后按 Big5 保存')
  check(!(await t.asked()).length, '没有误报外部修改')
  await t.encoding('转换为 UTF-8')
  await sleep(1000)
  check((await t.read()).toString() === `${t5}好` && (await label(t)) === 'UTF-8', '转换为 UTF-8')
  const v = await t.win.evaluate(async () => Promise.all((await window.api.historyList()).map((x) => window.api.historyRead(x.id))))
  check(v[0]?.text === `${t5}好` && v.at(-1)?.text === t5, '转换前的版本在历史里，文字显示正确')
  await t.type('.ProseMirror > p', '😀')
  await sleep(3000)
  check((await t.read()).toString() === `${t5}好😀`, '转换后继续按 UTF-8 保存')
  // 有未保存的改动时先询问；取消则照常保存
  await t.answer(1)
  await t.type('.ProseMirror > p', '改')
  await t.encoding('用其他编码重新打开', 'GBK / GB18030')
  check((await t.asked()).length === 1 && (await label(t)) === 'UTF-8', '选了不合适的编码先询问，取消后不变')
  await sleep(3000)
  check((await t.read()).toString() === `${t5}好😀改`, '取消后未保存的改动照常保存')
})

// ---------- 图片清理 ----------
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const notes = path.join(work, 'notes')
const assets = path.join(notes, '笔记.assets')
await fs.mkdir(assets, { recursive: true })
for (const n of ['正文 用.png', 'html_用.png', '别的文档用.png', '没用.png', '没用2.png', '历史用.png', '附件.pdf']) await fs.writeFile(path.join(assets, n), png)
const note = path.join(notes, '笔记.md')
const enc = (n) => `${encodeURIComponent('笔记.assets')}/${encodeURIComponent(n)}`
await fs.writeFile(note, `# 笔记\n\n正文\n\n![](${enc('正文 用.png')})\n\n<img src="笔记.assets/html_用.png">\n\n![](${enc('历史用.png')})\n`)
await fs.writeFile(path.join(notes, '另一篇.md'), `![](${enc('别的文档用.png')})\n`)
const ls = async () => (await fs.readdir(assets)).sort().join()
const before = await ls()
await open(note, 'img', async (t) => {
  // 删掉一张图的引用：它只剩历史版本在用
  await t.cmd('toggle-source')
  await sleep(300)
  await t.win.fill('#source', (await t.read()).toString().replace(/!\[\]\([^)]*%E5%8E%86[^)]*\)\n/, ''))
  await t.cmd('toggle-source')
  await sleep(3500)
  check(!(await t.read()).toString().includes(encodeURIComponent('历史用')), '正文里去掉一张图（前提）')
  await t.cmd('clean-images')
  await t.win.waitForSelector('#images:not([hidden])')
  await sleep(300)
  const names = await t.win.locator('.image-card .name').allInnerTexts()
  check([...names].sort().join() === ['历史用.png', '没用.png', '没用2.png'].sort().join(), `只列出没用到的图片（${names}）`)
  const on = await t.win.locator('.image-card:has(:checked) .name').allInnerTexts()
  check([...on].sort().join() === ['没用.png', '没用2.png'].sort().join(), '历史版本用过的默认不选')
  await t.win.screenshot({ path: path.join(work, 'images.png') })
  await t.win.click('#images-trash')
  await sleep(1500)
  const after = await ls()
  check(!after.includes('没用') && after.includes('历史用') && after.includes('别的文档用') && after.includes('附件.pdf'), '选中的移走，其余不动')
  await t.win.click('#toast button')
  await sleep(800)
  check((await ls()) === before, '撤销后图片都回来了')
  await t.cmd('clean-images')
  await t.win.waitForSelector('#images:not([hidden])')
  await t.win.keyboard.press('Escape')
  check(await t.win.locator('#images').isHidden(), 'Esc 关闭面板')
})

// ---------- Front Matter 保持在文首 ----------
const fm = path.join(work, 'fm.md')
await fs.writeFile(fm, '---\ntitle: 甲\n---\n\n第一段\n\n第二段\n')
await open(fm, 'fm', async (t) => {
  const { win } = t
  const b = await win.locator('.ProseMirror pre.front-matter').boundingBox()
  // “+”：在 Front Matter 上点，新段落加在它下面
  await win.mouse.move(b.x + 60, b.y + 15, { steps: 5 })
  await sleep(500)
  const plus = await win.locator('.milkdown-block-handle .operation-item').first().boundingBox()
  await win.mouse.move(plus.x + plus.width / 2, plus.y + plus.height / 2, { steps: 5 })
  await win.mouse.down()
  await sleep(50)
  await win.mouse.up()
  await sleep(400)
  await win.keyboard.press('Escape')
  await win.keyboard.type('插入')
  await sleep(3000)
  const s = (await t.read()).toString()
  check(s.startsWith('---\ntitle: 甲\n---\n') && s.includes('插入'), `用“+”插入内容，Front Matter 仍在文首 ${JSON.stringify(s)}`)
})
const drag = path.join(work, 'drag.md')
await fs.writeFile(drag, '---\ntitle: 甲\n---\n\n第一段\n\n第二段\n')
await open(drag, 'fm', async (t) => {
  const { win } = t
  // 把最后一段拖到最上面
  const p = win.locator('.ProseMirror > p', { hasText: '第二段' })
  const pb = await p.boundingBox()
  await win.mouse.move(pb.x + 60, pb.y + 10, { steps: 5 })
  await sleep(500)
  const grip = await win.locator('.milkdown-block-handle .operation-item').nth(1).boundingBox()
  await win.mouse.move(grip.x + 10, grip.y + 10)
  await win.mouse.down()
  const top = await win.locator('.ProseMirror pre.front-matter').boundingBox()
  await win.mouse.move(top.x + 80, top.y + 40, { steps: 8 })
  await win.mouse.move(top.x + 80, top.y + 2, { steps: 8 })
  await sleep(200)
  await win.mouse.up()
  await sleep(3000)
  const d = (await t.read()).toString()
  check(d.startsWith('---\ntitle: 甲\n---\n') && d.indexOf('第二段') < d.indexOf('第一段') && d.indexOf('第二段') > 0, `把段落拖到最上面，Front Matter 仍在文首 ${JSON.stringify(d)}`)
})

// ---------- 折叠记忆 ----------
const fold = path.join(work, 'fold.md')
await fs.writeFile(fold, '# 题目\n\n## 节\n\n甲内容\n\n## 节\n\n乙内容\n\n## 尾\n\n丙内容\n')
const shown = (t, s) => t.win.locator('.ProseMirror > p', { hasText: s }).isVisible()
await open(fold, 'fold', async (t) => {
  await t.win.locator('.ProseMirror > p', { hasText: '乙内容' }).click()
  await sleep(150)
  await t.cmd('fold-toggle')
  await sleep(300)
  check(!(await shown(t, '乙内容')), '收起第二个同名章节（前提）')
  await t.cmd('toggle-source')
  await sleep(200)
  await t.win.fill('#source', (await t.read()).toString().replace('丙内容', '丙内容改'))
  await t.cmd('toggle-source')
  await sleep(800)
  check(!(await shown(t, '乙内容')) && (await shown(t, '甲内容')), '从源码模式回来后仍然收起')
  await sleep(2500)
})
await open(fold, 'fold', async (t) => {
  check(!(await shown(t, '乙内容')) && (await shown(t, '甲内容')) && (await shown(t, '丙内容改')), '重新打开后仍然收起，同名章节没有弄混')
  await t.cmd('unfold-all')
  await sleep(300)
})
await open(fold, 'fold', async (t) => check(await shown(t, '乙内容'), '全部展开后，重新打开也是展开的'))

// ---------- pandoc 导出 ----------
const PATH = `${process.env.PATH}${path.delimiter}/opt/homebrew/bin${path.delimiter}/usr/local/bin`
const pandoc = (...a) => execFileSync('pandoc', a, { env: { ...process.env, PATH } }).toString()
let has = true
try {
  pandoc('--version')
} catch {
  has = false
  console.log('SKIP  本机没有 pandoc')
}
if (has) {
  const src = path.join(work, 'pd.md')
  const out = path.join(work, 'pd.docx')
  await fs.writeFile(src, '---\ntitle: 副题: 带冒号\n---\n\n# 标题\n\n[TOC]\n\n正文\n- 甲\n- [x] 乙\n\n$a^2$ 脚注[^1] @某人\n\n[^1]: 注\n\n> [!TIP]\n> 内容\n\n![](pic.png)\n')
  await fs.writeFile(path.join(work, 'pic.png'), png)
  await open(src, 'pd', async (t) => {
    await t.app.evaluate(({ dialog }, f) => void (dialog.showSaveDialog = async () => ({ canceled: false, filePath: f })), out)
    await t.win.evaluate(() => window.api.patchSettings({ docxEngine: 'pandoc' }))
    await t.cmd('export-docx')
    await sleep(5000)
    const err = await t.asked()
    const md = await fs.access(out).then(() => pandoc(out, '-t', 'gfm+tex_math_dollars', '--wrap=none'), () => '')
    check(!err.length && !!md, `pandoc 导出成功 ${err}`)
    check(/^- 甲$/m.test(md) && /\[x\] 乙/.test(md), '紧跟正文的列表和任务列表')
    check(/\$`?a\^\{2\}`?\$/.test(md) && /\[\^1\]: 注/.test(md) && md.includes('**提示**') && !md.includes('带冒号'), '公式、脚注、提示块，不输出 Front Matter')
    check(execFileSync('unzip', ['-l', out]).toString().includes('media/'), '图片嵌入')
  })
}
check(errors.length === 0, `无渲染进程报错 ${errors.join(' | ')}`)
