// 冒烟测试（第四部分）：历史版本、标题折叠
// 需要图形环境：xvfb-run -a node tests/smoke-history.mjs <工作目录>
import { _electron as electron } from 'playwright-core'
import iconv from 'iconv-lite'
import { promises as fs } from 'fs'
import path from 'path'

const work = path.resolve(process.argv[2], 'history')
await fs.rm(work, { recursive: true, force: true })
await fs.mkdir(work, { recursive: true })
const check = (ok, msg) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`)
  if (!ok) process.exitCode = 1
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const errors = []
/** 点击后编辑器约 20ms 才同步完焦点与选区，立刻按键光标会跳回点击处（真人没这么快） */
const SETTLE = 150
// macOS 的 Home/End 只滚动、不移动光标
const mac = process.platform === 'darwin'
const END = mac ? 'Meta+ArrowRight' : 'End'
const HOME = mac ? 'Meta+ArrowLeft' : 'Home'

async function withDoc(name, bytes, run) {
  const file = path.join(work, name)
  const profile = path.join(work, `profile-${name}`)
  await fs.writeFile(file, bytes)
  const app = await electron.launch({ args: ['.', '--no-sandbox', `--user-data-dir=${profile}`, file], cwd: process.cwd() })
  try {
    const win = await app.firstWindow()
    win.on('pageerror', (e) => errors.push(String(e)))
    await win.waitForSelector('.ProseMirror', { timeout: 20000 })
    await sleep(1000)
    await run({
      app,
      win,
      file,
      cmd: (n, a) => app.evaluate(({ BrowserWindow }, [x, y]) => BrowserWindow.getAllWindows()[0].webContents.send('cmd', x, y), [n, a]),
      read: () => fs.readFile(file),
      type: async (sel, text) => {
        await win.locator(sel).first().click()
        await sleep(SETTLE)
        await win.keyboard.press(END)
        await sleep(200) // 等选区同步
        await win.keyboard.type(text)
      },
      rows: () => win.locator('.history-row').count(),
    })
  } finally {
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
  }
}

// ---------- 历史版本 ----------
const zh = '# 国标文档\r\n\r\n原来的正文\r\n\r\n第二段\r\n'
const original = iconv.encode(zh, 'gb18030')
await withDoc('gbk.md', original, async (t) => {
  const { win } = t
  await t.cmd('history')
  await sleep(300)
  check(await win.locator('#history').isHidden(), '没有历史时只提示，不打开面板')
  await t.type('.ProseMirror > p', '，第一次改动')
  await sleep(3000)
  await t.type('.ProseMirror > p', '，第二次改动')
  await sleep(3000)
  const edited = (await t.read()).toString('latin1')
  await t.cmd('history')
  await win.waitForSelector('#history:not([hidden])')
  await sleep(300)
  check((await t.rows()) === 1, `连续的自动保存合并，只留下原稿（${await t.rows()}）`)
  check((await win.locator('.diff-add').allInnerTexts()).join() === '原来的正文', '比较视图标出会恢复的行')
  check((await win.locator('.diff-del').allInnerTexts()).join() === '原来的正文，第一次改动，第二次改动', '比较视图标出会消失的行')
  await win.screenshot({ path: path.join(work, 'history.png') })
  await win.click('#history-restore')
  await sleep(3000)
  check((await t.read()).equals(original), '恢复后文件与原稿逐字节相同（仍是 GBK、CRLF）')
  check((await win.locator('.ProseMirror > p').first().innerText()) === '原来的正文', '编辑器显示恢复的内容')

  await t.cmd('history')
  await win.waitForSelector('#history:not([hidden])')
  await sleep(300)
  check((await t.rows()) === 2, `恢复前的内容也留了底（${await t.rows()}）`)
  await win.click('#history-restore')
  await sleep(3000)
  check((await t.read()).toString('latin1') === edited, '可以再换回恢复之前的内容')

  // 外部改写：我们写下的那一版要留底
  await fs.writeFile(t.file, iconv.encode('# 别的程序写的\r\n', 'gb18030'))
  await sleep(1500)
  check((await win.locator('.ProseMirror h1').innerText()) === '别的程序写的', '外部修改后重新载入')
  await t.cmd('history')
  await win.waitForSelector('#history:not([hidden])')
  await sleep(300)
  check((await win.locator('.diff-add').allInnerTexts()).some((x) => x.includes('第二次改动')), '被外部程序覆盖的版本可以找回')
  await win.keyboard.press('Escape')
  check(await win.locator('#history').isHidden(), 'Esc 关闭面板')

  // 改名后历史跟着走
  const renamed = await win.evaluate((f) => window.api.fsRename(f, '新名字'), t.file)
  check((await win.evaluate(() => window.api.historyList())).length >= 3 && renamed.endsWith('新名字.md'), '改名后历史还在')
  // 手动保存的每一版都留
  const before = (await win.evaluate(() => window.api.historyList())).length
  for (const s of ['甲', '乙', '丙']) {
    await t.type('.ProseMirror h1', s)
    await sleep(300)
    await t.cmd('save')
    await sleep(500)
  }
  const after = await win.evaluate(() => window.api.historyList())
  check(after.length === before + 3, `手动保存的版本不合并（${before} → ${after.length}）`)
})

// ---------- 标题折叠 ----------
const md = `# 题目

引言

## 第一节

第一节正文

\`\`\`js
let a = 1
\`\`\`

| x | y |
| - | - |
| 1 | 2 |

### 小节

小节正文藏着针

## 第二节

第二节正文
`
await withDoc('fold.md', md, async (t) => {
  const { win } = t
  // 按整块文字找（查找高亮会把文字拆进 span，不能用 :text-is）
  const seen = (text) => win.locator('.ProseMirror > *').filter({ hasText: new RegExp(`^${text}$`) }).first().isVisible()
  const arrow = async (n) => {
    const b = await win.locator('.ProseMirror > h2').nth(n).boundingBox()
    await win.mouse.click(b.x + b.width - 10, b.y + b.height / 2)
    await sleep(200)
  }
  const visible = () => win.locator('.ProseMirror > *:visible').count()
  const all = await visible()
  await win.locator('.ProseMirror > h2').first().hover()
  await win.screenshot({ path: path.join(work, 'fold-hover.png') })
  await arrow(0)
  check(!(await seen('第一节正文')) && !(await seen('小节')) && (await seen('第二节正文')), '点箭头收起第一节（含下级标题），第二节不受影响')
  check((await win.locator('.ProseMirror > .fold-hidden:visible').count()) === 0, '代码块、表格也一起收起')
  await win.screenshot({ path: path.join(work, 'fold.png') })
  await sleep(2500)
  check((await t.read()).toString() === md, '折叠不改文件内容')

  await win.locator('.ProseMirror > h2').first().click({ position: { x: 20, y: 10 } })
  await sleep(SETTLE)
  await win.keyboard.press(END)
  await sleep(200)
  await win.keyboard.press('ArrowDown')
  await sleep(200)
  await win.keyboard.press(HOME)
  await sleep(200)
  await win.keyboard.type('新')
  await sleep(300)
  check((await win.locator('.ProseMirror > h2').nth(1).innerText()) === '新第二节' && !(await seen('第一节正文')), '方向键越过折叠的内容')
  await win.keyboard.press('Backspace')

  await t.cmd('find')
  await win.fill('#find-input', '藏着针')
  await sleep(300)
  check(await seen('小节正文藏着针'), '查找命中时自动展开')
  await win.keyboard.press('Escape')

  await t.cmd('fold-all')
  await sleep(300)
  check((await seen('题目')) && (await seen('引言')) && (await seen('第一节')) && !(await seen('第二节正文')), '全部折叠保留题目和各节标题')
  await t.cmd('sidebar-outline')
  await sleep(600)
  await win.locator('.outline-row .twisty').first().click()
  await sleep(200)
  if (await win.locator('.outline-row', { hasText: '第一节' }).locator('.twisty').isVisible()) await win.locator('.outline-row', { hasText: '第一节' }).locator('.twisty').click()
  await win.locator('.outline-row .text', { hasText: '小节' }).click()
  await sleep(500)
  check(await seen('小节'), '从大纲跳到藏起来的标题时自动展开')

  await t.cmd('fold-all')
  await sleep(300) // 等折叠后的版面稳定再点
  await win.locator('.ProseMirror > h2').first().click({ position: { x: 20, y: 10 } })
  await sleep(SETTLE)
  await win.keyboard.press(END)
  await sleep(200)
  await win.keyboard.press('Enter')
  await sleep(200)
  await win.keyboard.type('插入')
  await sleep(300)
  check((await seen('插入')) && (await seen('第一节正文')), '在折叠的标题后回车会展开，不会写到看不见的地方')
  await t.cmd('unfold-all')
  await sleep(300)
  check((await visible()) === all + 1, '全部展开')

  // 光标在被收起的内容里：移到标题上，文件照常保存
  await win.locator('.ProseMirror > p', { hasText: '第二节正文' }).click()
  await sleep(200)
  await t.cmd('fold-toggle')
  await sleep(300)
  await win.keyboard.type('改')
  await sleep(300)
  check(!(await seen('第二节正文')) && (await win.locator('.ProseMirror > h2').nth(1).innerText()) === '第二节改', '收起光标所在章节后，光标停在标题末尾')
  await sleep(2800)
  check((await t.read()).toString().endsWith('## 第二节改\n\n第二节正文\n'), '折叠状态下保存，藏起来的内容都在')
  await t.cmd('toggle-readonly')
  await t.cmd('unfold-all')
  await sleep(200)
  await arrow(1)
  check(!(await seen('第二节正文')), '只读模式也能折叠')
})
check(errors.length === 0, `无渲染进程报错 ${errors.join(' | ')}`)
