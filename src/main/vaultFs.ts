import { spawn } from 'node:child_process'
import { constants, type Stats } from 'node:fs'
import { lstat, mkdir, open, realpath, rename, rmdir, type FileHandle } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { parseVaultPath, type FileTimes } from '../core/ipc.ts'

export type InVault = string & { readonly __brand: 'InVault' }

const refuse = (): Error => new Error('路径经过符号链接，无法访问')

export async function locate(root: string, path: string): Promise<InVault> {
  const full = join(root, parseVaultPath(path))
  if ((await realpath(dirname(full))) !== dirname(full)) throw refuse()
  return full as InVault
}

export async function ensureFolder(root: string, folder: string): Promise<InVault> {
  let dir = root
  for (const part of folder ? parseVaultPath(folder).split('/') : []) {
    dir = join(dir, part)
    await mkdir(dir).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    })
    if (!(await lstat(dir)).isDirectory()) throw refuse()
  }
  return dir as InVault
}

// Fails with EEXIST when anything is already there, a symlink included.
export async function createFile(full: InVault, data?: Buffer, times?: FileTimes): Promise<void> {
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW
  const file = await open(full, flags, 0o666)
  try {
    if (data) await file.writeFile(data)
    if (times) await setTimes(file, times)
  } finally {
    await file.close()
  }
}

// Rounded to whole milliseconds, as Obsidian reads them.
export function timesOf(stats: Stats): FileTimes {
  return { ctime: Math.round(stats.birthtimeMs), mtime: Math.round(stats.mtimeMs) }
}

// Node cannot set birth time directly. The fast path moves it earlier with utimes.
// If mtime precedes birth, restore birth with Foundation on the inherited descriptor;
// the child receives no vault path and cannot follow a replaced path or symlink.
export async function setTimes(file: FileHandle, times: FileTimes): Promise<void> {
  const restore =
    process.platform === 'darwin' && times.mtime < times.ctime
      ? Math.min(times.ctime, Math.round((await file.stat()).birthtimeMs))
      : null
  const ctime = new Date(times.ctime)
  await file.utimes(ctime, ctime)
  const mtime = new Date(times.mtime)
  await file.utimes(mtime, mtime)
  if (restore !== null && restore > times.mtime) await restoreBirth(file, restore)
}

function restoreBirth(file: FileHandle, ms: number): Promise<void> {
  const script = `ObjC.import("Foundation");var error=Ref();var date=$.NSDate.dateWithTimeIntervalSince1970(${ms / 1000});var attrs=$.NSDictionary.dictionaryWithObjectForKey(date,$.NSFileCreationDate);if(!$.NSFileManager.defaultManager.setAttributesOfItemAtPathError(attrs,"/dev/fd/3",error))throw Error("Cannot restore birth time");`
  return new Promise((done, fail) => {
    const child = spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script], {
      stdio: ['ignore', 'ignore', 'pipe', file.fd],
      timeout: 5000
    })
    child.on('error', fail)
    child.on('exit', (code) => (code === 0 ? done() : fail(new Error('无法恢复创建时间'))))
  })
}

export function openExisting(full: InVault, access: 'read' | 'readWrite'): Promise<FileHandle> {
  const mode = access === 'read' ? constants.O_RDONLY : constants.O_RDWR
  return open(full, mode | constants.O_NOFOLLOW | constants.O_NONBLOCK)
}

// Writes over the file in place. A temp file and a rename would change the creation time.
export async function overwrite(file: FileHandle, bytes: Buffer): Promise<void> {
  for (let offset = 0; offset < bytes.length;) {
    const { bytesWritten } = await file.write(bytes, offset, bytes.length - offset, offset)
    if (!bytesWritten) throw new Error('无法写入笔记')
    offset += bytesWritten
  }
  await file.truncate(bytes.length)
}

export function move(from: InVault, to: InVault): Promise<void> {
  return rename(from, to)
}

const WELCOME_NOTE = `# 开始使用

欢迎来到你的新笔记库。这里的所有笔记都以纯本地 Markdown 文件保存。

## 常用操作

- **新建笔记**：按 \`⌘N\`，或点击左侧栏右上角的新建按钮
- **快速打开**：按 \`⌘O\`，输入笔记名立即跳转
- **建立双链**：输入 \`[[\` 自动补全笔记名，例如 [[开始使用]]
- **切换笔记库**：按 \`⌘⇧O\`，或点击左侧栏顶部的笔记库名称
- **切换阅读模式**：按 \`⌘E\`
`

export async function createVaultFolder(
  parentDir: string,
  name: string,
  seedWelcome: boolean
): Promise<string> {
  const cleanName = name.trim()
  if (
    !cleanName ||
    cleanName === '.' ||
    cleanName === '..' ||
    cleanName.startsWith('.') ||
    /[\\/\0:]/.test(cleanName)
  ) {
    throw new Error('笔记库名称不能包含斜杠、冒号或以点开头')
  }

  let parentReal: string
  try {
    const info = await lstat(parentDir)
    if (!info.isDirectory()) throw new Error('保存位置不是文件夹')
    parentReal = await realpath(parentDir)
  } catch (error) {
    if (error instanceof Error && error.message === '保存位置不是文件夹') throw error
    throw new Error('保存位置不存在或无法访问', { cause: error })
  }

  const target = join(parentReal, cleanName)
  try {
    await mkdir(target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error(`「${cleanName}」已存在，请换一个名称`, { cause: error })
    }
    throw error
  }

  const targetReal = await realpath(target)
  if (seedWelcome) {
    const welcomeFile = await locate(targetReal, '开始使用.md')
    await createFile(welcomeFile, Buffer.from(WELCOME_NOTE, 'utf8'))
  }
  return targetReal
}

export async function removeEmptyFolder(full: InVault): Promise<boolean> {
  try {
    await rmdir(full)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return true
    if (code === 'ENOTEMPTY' || code === 'EEXIST') return false
    throw error
  }
}
