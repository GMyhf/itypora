// 冒烟测试（第三部分）：文件编码、Front Matter、外部修改冲突、脚注与任务列表的导出
// 需要图形环境：xvfb-run -a node tests/smoke-docs.mjs <工作目录>
import { _electron as electron } from 'playwright-core'
import iconv from 'iconv-lite'
import { execFileSync } from 'child_process'
import { promises as fs } from 'fs'
import path from 'path'

const work = path.join(process.argv[2], 'docs')
await fs.rm(work, { recursive: true, force: true })
await fs.mkdir(work, { recursive: true })
const check = (ok, msg) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`)
  if (!ok) process.exitCode = 1
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const errors = []

/** 打开一份文档，跑完后直接退出（不走关闭前保存） */
async function withDoc(name, bytes, run) {
  const file = path.join(work, name)
  await fs.writeFile(file, bytes)
  const app = await electron.launch({ args: ['.', '--no-sandbox', `--user-data-dir=${path.join(work, `profile-${name}`)}`, file], cwd: process.cwd() })
  try {
    const win = await app.firstWindow()
    win.on('pageerror', (e) => errors.push(String(e)))
    await win.waitForSelector('.ProseMirror', { timeout: 20000 })
    await sleep(1000)
    // 弹窗换成可控的假实现：记录内容，等测试给出按钮序号
    await app.evaluate(({ dialog, shell }) => {
      globalThis.asked = []
      dialog.showMessageBox = (_w, o) => new Promise((resolve) => globalThis.asked.push({ message: o.message, answer: (response) => resolve({ response }) }))
      shell.showItemInFolder = () => {}
    })
    const t = {
      app,
      win,
      file,
      type: async (text) => {
        await win.locator('.ProseMirror > p').first().click()
        await win.keyboard.press('End')
        await win.keyboard.type(text)
      },
      cmd: (n, a) => app.evaluate(({ BrowserWindow }, [x, y]) => BrowserWindow.getAllWindows()[0].webContents.send('cmd', x, y), [n, a]),
      asked: () => app.evaluate(() => globalThis.asked.map((a) => a.message)),
      answer: (i, r) => app.evaluate((_e, [x, y]) => globalThis.asked[x].answer(y), [i, r]),
      read: () => fs.readFile(file),
    }
    await run(t)
  } finally {
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
  }
}

// ---------- 编码 ----------
const zh = '# 中文标题\r\n\r\n这是一段国标编码的正文。\r\n\r\n第二段。\r\n'
await withDoc('gbk.md', iconv.encode(zh, 'gb18030'), async (t) => {
  check((await t.win.locator('.ProseMirror h1').innerText()) === '中文标题', 'GBK 文件正确显示')
  check((await t.win.locator('#encoding').innerText()).includes('GBK'), '状态栏显示 GBK')
  await t.type('加一句')
  await sleep(3000)
  check((await t.read()).equals(iconv.encode(zh.replace('正文。', '正文。加一句'), 'gb18030')), 'GBK 文件自动保存后仍是 GBK，其余内容不变')
})
const broken = Buffer.concat([Buffer.from('# 坏\n\n正文\n\n'), Buffer.from([0xff, 0x20, 0xff, 0x0a])])
await withDoc('broken.md', broken, async (t) => {
  await t.type('改')
  await sleep(3000)
  check((await t.read()).equals(broken) && !(await t.asked()).length, '编码无法识别的文件不会被自动保存覆盖')
  await t.cmd('save')
  await sleep(500)
  check((await t.asked()).some((m) => m.includes('无法识别')), '手动保存时先询问')
  await t.answer(0, 2)
  await sleep(300)
  check((await t.read()).equals(broken), '取消后原文件不变')
})

// ---------- Front Matter ----------
const front = '---\ntitle: 测试\ntags: [a, b]\n---\n\n# 标题\n\n正文\n'
await withDoc('front.md', front, async (t) => {
  check((await t.win.locator('.ProseMirror pre.front-matter').innerText()).trim() === 'title: 测试\ntags: [a, b]', 'Front Matter 单独成块')
  check((await t.win.locator('.ProseMirror h2, .ProseMirror > hr').count()) === 0, 'Front Matter 没有变成标题和分隔线')
  await t.win.screenshot({ path: path.join(work, 'front.png') })
  await t.type('甲')
  await sleep(3000)
  check((await t.read()).toString() === front.replace('正文', '正文甲'), '改正文时 Front Matter 不变')
  await t.win.locator('.ProseMirror pre.front-matter').click()
  await t.win.keyboard.press('Control+Home')
  await sleep(200) // 等选区同步
  await t.win.keyboard.press('End')
  await sleep(200)
  await t.win.keyboard.press('Enter')
  await t.win.keyboard.type('date: 2026-01-01')
  await sleep(3000)
  const want = front.replace('正文', '正文甲').replace('测试\n', '测试\ndate: 2026-01-01\n')
  const got = (await t.read()).toString()
  check(got === want, `编辑 Front Matter 后正确写回${got === want ? '' : ' ' + JSON.stringify(got)}`)
  await t.cmd('toggle-source')
  check((await t.win.locator('#source').inputValue()) === want, '源码模式内容一致')
})
await withDoc('front2.md', '---\na: 1\n---\n\n正文\n', async (t) => {
  await t.win.locator('.ProseMirror > p').first().click()
  await t.win.keyboard.press('Home')
  await t.win.keyboard.press('Backspace')
  await t.win.keyboard.type('新')
  await sleep(3000)
  check((await t.read()).toString() === '---\na: 1\n---\n\n新正文\n', '正文开头按退格不会并入 Front Matter')
  await t.win.locator('.ProseMirror pre.front-matter').click()
  await t.win.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+Home')
  await sleep(200) // 等选区同步
  for (let i = 0; i < 4; i++) await t.win.keyboard.press('Delete')
  await t.win.keyboard.press('Backspace')
  await sleep(3000)
  const got = (await t.read()).toString()
  check(got === '新正文\n', `删空后退格移除 Front Matter ${JSON.stringify(got)}`)
})

// ---------- 外部修改冲突 ----------
await withDoc('conflict.md', '# 标题\n\n正文\n', async (t) => {
  await t.type('我的')
  await fs.writeFile(t.file, '# 标题\n\n外部版本\n')
  await sleep(1000)
  check((await t.asked()).length === 1, '外部修改时询问')
  await t.win.evaluate(() => window.dispatchEvent(new Event('blur')))
  await sleep(3000)
  check((await t.read()).toString() === '# 标题\n\n外部版本\n', '询问期间自动保存不覆盖外部版本')
  await t.answer(0, 0)
  await sleep(1500)
  check((await t.win.locator('.ProseMirror > p').first().innerText()) === '外部版本', '选择重新载入')
  await sleep(2500)
  check((await t.read()).toString() === '# 标题\n\n外部版本\n', '重新载入后旧内容没有写回')

  await t.type('，我的')
  await fs.writeFile(t.file, '# 标题\n\n外部版本二\n')
  await sleep(1000)
  await t.answer(1, 1)
  await sleep(1500)
  check((await t.read()).toString() === '# 标题\n\n外部版本，我的\n', '选择保留我的版本后写盘')
  check((await t.asked()).length === 2, '没有重复询问')
})

// ---------- 导出 ----------
const rich = '---\ntitle: 元数据\n---\n\n# 标题\n\n正文[^1]，再引[^1]，又[^two]。\n\n- [ ] 待办\n- [x] 完成\n\n[^1]: 注一 $a^2$\n[^two]: 注二 ![图](pic.svg)\n'
await fs.writeFile(path.join(work, 'pic.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="red"/></svg>')
await withDoc('rich.md', rich, async (t) => {
  const exportTo = async (kind) => {
    const out = path.join(work, `out.${kind}`)
    await t.app.evaluate(({ dialog }, f) => (dialog.showSaveDialog = async () => ({ canceled: false, filePath: f })), out)
    await t.cmd(`export-${kind}`)
    for (let i = 0; i < 80 && !(await fs.access(out).then(() => true, () => false)); i++) await sleep(250)
    await sleep(500)
    return out
  }
  const html = await fs.readFile(await exportTo('html'), 'utf8')
  check(!html.includes('元数据') && html.includes('type="checkbox"') && html.includes('id="fn2"'), 'HTML：无元数据，有复选框和脚注')
  // 真的点一下脚注链接，确认停在本页
  const hash = await t.app.evaluate(async ({ BrowserWindow }, f) => {
    const w = new BrowserWindow({ show: false })
    await w.loadFile(f)
    await w.webContents.executeJavaScript(`document.querySelector('.footnote-ref a').click()`)
    await new Promise((r) => setTimeout(r, 300))
    const url = w.webContents.getURL()
    w.destroy()
    return url
  }, path.join(work, 'out.html'))
  check(hash.endsWith('/out.html#fn1'), 'HTML：脚注链接跳到本页脚注')
  check((await fs.readFile(await exportTo('pdf'))).length > 1000, 'PDF 导出成功')
  const docx = await exportTo('docx')
  const part = (p) => execFileSync('unzip', ['-p', docx, p]).toString()
  const body = part('word/document.xml')
  const notes = part('word/footnotes.xml')
  check(!body.includes('元数据') && body.includes('☐') && body.includes('☑'), 'Word：无元数据，有复选框')
  check((body.match(/<w:footnoteReference /g) ?? []).length === 2 && notes.includes('注一') && notes.includes('注二'), 'Word：原生脚注')
  const ids = [...notes.matchAll(/r:embed="([^"]+)"/g)].map((m) => m[1])
  const rels = part('word/_rels/footnotes.xml.rels')
  check(ids.length === 2 && ids.every((id) => rels.includes(`"${id}"`)), 'Word：脚注里的公式和图片引用有效')
  await t.cmd('copy-wechat')
  await t.win.waitForFunction(() => document.getElementById('toast').textContent.includes('已复制'), null, { timeout: 20000 })
  const wx = await t.app.evaluate(async ({ clipboard }) => (await (await clipboard.read())[0].getType('text/html')).text())
  check(wx.includes('[注1]') && wx.includes('注释') && wx.includes('☑') && !wx.includes('元数据'), '公众号：脚注、复选框')
})

check(errors.length === 0, `无渲染进程报错 ${errors.join(' | ')}`)
