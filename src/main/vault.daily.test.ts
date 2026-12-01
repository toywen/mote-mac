import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VaultChange, VaultPath } from '../core/ipc.ts'
import { Vault } from './vault.ts'

// Runs once, just before the vault next opens a file to write over it.
const hooks = vi.hoisted(() => ({ beforeWrite: null as null | (() => Promise<void>) }))

vi.mock('./vaultFs.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('./vaultFs.ts')>()
  return {
    ...real,
    openExisting: async (...args: Parameters<typeof real.openExisting>) => {
      if (args[1] === 'readWrite' && hooks.beforeWrite) {
        const run = hooks.beforeWrite
        hooks.beforeWrite = null
        await run()
      }
      return real.openExisting(...args)
    }
  }
})

const p = (path: string): VaultPath => path as VaultPath
// 2026-12-01 in local time, as a daily note names it.
const today = new Date(2026, 11, 1, 9, 30)

let base: string
let root: string
let vault: Vault | undefined
let changes: VaultChange[]

async function open(daily: object, files: Record<string, string | Buffer>): Promise<Vault> {
  await mkdir(join(root, '.obsidian'), { recursive: true })
  await writeFile(join(root, '.obsidian', 'daily-notes.json'), JSON.stringify(daily))
  for (const [path, bytes] of Object.entries(files)) {
    await mkdir(join(root, path, '..'), { recursive: true })
    await writeFile(join(root, path), bytes)
  }
  vault = await Vault.open(root, (change) => changes.push(change))
  return vault
}

const bytesOf = (path: string): Promise<Buffer> => readFile(join(root, path))

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'mote-daily-')))
  root = join(base, 'vault')
  changes = []
  hooks.beforeWrite = null
})

afterEach(async () => {
  vault?.close()
  vault = undefined
  await rm(base, { recursive: true, force: true })
})

describe('Vault.addToDaily', () => {
  it('makes a missing daily note and its folders from the headings of the previous one', async () => {
    const v = await open(
      { folder: '日记', format: 'YYYY/MM/YYYY-MM-DD' },
      { '日记/2026/11/2026-11-29.md': '### 生活\n\n散步\n\n### 工作\n\n开会\n' }
    )
    const result = await v.addToDaily(today, '### 工作', '想到一件事')
    expect(result).toEqual({ ok: true, path: '日记/2026/12/2026-12-01.md', created: true })
    expect((await bytesOf('日记/2026/12/2026-12-01.md')).toString()).toBe(
      '### 生活\n\n### 工作\n\n想到一件事\n'
    )
    const listed = changes.find((change) => change.entries)?.entries?.map((entry) => entry.path)
    expect(listed).toEqual(expect.arrayContaining(['日记/2026/12', '日记/2026/12/2026-12-01.md']))
  })

  it('adds a paragraph under the heading and keeps every byte, BOM and CRLF', async () => {
    const before = '﻿### 生活\r\n\r\n早上跑步\r\n\r\n### 工作\r\n\r\n开会\r\n'
    const v = await open({}, { '2026-12-01.md': before })
    const result = await v.addToDaily(today, '### 生活', '晚上读书\n读到第三章')
    expect(result).toEqual({ ok: true, path: '2026-12-01.md', created: false })
    const after = await bytesOf('2026-12-01.md')
    const at = Buffer.from('﻿### 生活\r\n\r\n早上跑步').length
    const added = Buffer.from('\r\n\r\n晚上读书\r\n读到第三章')
    const was = Buffer.from(before)
    expect(after).toEqual(Buffer.concat([was.subarray(0, at), added, was.subarray(at)]))
  })

  it('without a heading, adds the paragraph at the end of the note', async () => {
    const v = await open({}, { '2026-12-01.md': '没有标题的一行' })
    await v.addToDaily(today, null, '随手一记')
    expect((await bytesOf('2026-12-01.md')).toString()).toBe('没有标题的一行\n\n随手一记')
  })

  it('refuses when the file changed under it, and keeps what the other program wrote', async () => {
    const v = await open({}, { '2026-12-01.md': '### 生活\n\n早上跑步\n' })
    hooks.beforeWrite = () => writeFile(join(root, '2026-12-01.md'), 'Obsidian 刚写的\n')
    const result = await v.addToDaily(today, '### 生活', '晚上读书')
    expect(result).toEqual({ ok: false, error: expect.stringContaining('别的程序改过') })
    expect((await bytesOf('2026-12-01.md')).toString()).toBe('Obsidian 刚写的\n')
  })

  it('refuses a note that is not UTF-8 and leaves its bytes', async () => {
    const gbk = Buffer.from([0xc9, 0xfa, 0xbb, 0xee, 0x0a])
    const v = await open({}, { '2026-12-01.md': gbk })
    expect((await v.addToDaily(today, null, '晚上读书')).ok).toBe(false)
    expect(await bytesOf('2026-12-01.md')).toEqual(gbk)
  })

  it('writes nothing when mote cannot name the daily note', async () => {
    const v = await open({ format: 'MMMM D' }, {})
    expect((await v.addToDaily(today, null, '晚上读书')).ok).toBe(false)
    expect(await readdir(root)).toEqual(['.obsidian'])
  })

  it('tells the windows the note changed, after the index has the new text', async () => {
    const v = await open({}, { '2026-12-01.md': '### 生活\n\n早上跑步\n', 'a.md': 'a' })
    changes = []
    await v.addToDaily(today, '### 生活', '提到 [[a]]')
    expect(changes).toContainEqual({
      dir: v.dir,
      entries: undefined,
      changed: [p('2026-12-01.md')],
      removed: []
    })
    expect((await v.backlinks(p('a.md'))).map((hit) => hit.path)).toEqual(['2026-12-01.md'])
  })
})
