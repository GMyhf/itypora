import { mkdtempSync, writeFileSync } from 'fs'
import os from 'os'
import path from 'path'
import { beforeAll, describe, expect, it } from 'vitest'
import { uploadCommandLine, uploadFile, uploadLocalImages } from '../src/main/uploader'

describe.skipIf(process.platform === 'win32')('自定义上传命令不受图片路径注入', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'itypora-upl-'))
  // 文件名里带 " $() ` ;，旧实现会把它当 shell 命令执行（如 "$(open -a Calculator)）
  const evil = path.join(dir, 'a"$(whoami)`whoami`;whoami;".png')
  beforeAll(() => writeFileSync(evil, 'x')) // 跳过时不执行：Windows 文件名不允许带 "
  const conf = { imageUploader: 'command' as const, picgoUrl: '', uploadCommand: 'printf "https://img/%s\\n"' }

  it('路径原样传给命令，不执行其中的命令', async () => {
    const url = await uploadFile(evil, conf)
    expect(url).toBe(`https://img/${evil}`)
  })

  it('从文档图片链接批量上传同样安全', async () => {
    const md = `![](<${path.basename(evil)}>)`
    const r = await uploadLocalImages(md, dir, conf)
    expect(r.uploaded).toBe(1)
    expect(r.markdown).toBe(`![](https://img/${evil})`)
  })
})

describe('uploadCommandLine', () => {
  it('只引用环境变量，不内联路径', () => {
    expect(uploadCommandLine('picgo u', 'darwin')).toBe('picgo u "$ITYPORA_FILE"')
    expect(uploadCommandLine('picgo u', 'win32')).toBe('picgo u "%ITYPORA_FILE%"')
  })
})
