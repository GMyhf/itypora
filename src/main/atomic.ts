import { randomBytes } from 'crypto'
import { constants, promises as fs } from 'fs'
import path from 'path'

/**
 * 原子写入：先写到同目录的临时文件并刷盘，再改名覆盖目标。
 * 磁盘满、无权限或写到一半崩溃时，原文件保持不变，不会留下被截断的半个文件。
 * - 目标是软链接时写到它指向的真实文件，链接本身保留
 * - 沿用原文件的权限位；只读文件照样报错（改名会绕过文件自身的权限，所以先检查）
 */
export async function writeFileAtomic(target: string, data: string | Uint8Array): Promise<void> {
  let real = target
  let mode: number | undefined
  try {
    real = await fs.realpath(target)
    mode = (await fs.stat(real)).mode & 0o7777
    await fs.access(real, constants.W_OK)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  const tmp = path.join(path.dirname(real), `.${path.basename(real)}.${randomBytes(4).toString('hex')}.tmp`)
  try {
    const fh = await fs.open(tmp, 'w', mode ?? 0o666)
    try {
      await fh.writeFile(data, typeof data === 'string' ? 'utf8' : undefined)
      await fh.sync()
    } finally {
      await fh.close()
    }
    if (mode !== undefined) await fs.chmod(tmp, mode)
    await fs.rename(tmp, real)
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {})
    throw err
  }
}
