import { mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createVaultFolder } from './vaultFs.ts'

let base: string

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'mote-vaultfs-')))
})

afterEach(async () => {
  await rm(base, { recursive: true, force: true })
})

describe('createVaultFolder', () => {
  it('creates an empty vault folder or seeds a welcome note', async () => {
    const emptyDir = await createVaultFolder(base, '空白库', false)
    expect(emptyDir).toBe(join(base, '空白库'))
    expect(await readdir(emptyDir)).toEqual([])

    const seededDir = await createVaultFolder(base, '入门库', true)
    expect(await readdir(seededDir)).toEqual(['开始使用.md'])
    const content = await readFile(join(seededDir, '开始使用.md'), 'utf8')
    expect(content).toContain('# 开始使用')
    expect(content.toLowerCase()).not.toContain('obsidian')
  })

  it('rejects invalid names and existing folders', async () => {
    await expect(createVaultFolder(base, '   ', false)).rejects.toThrow('笔记库名称')
    await expect(createVaultFolder(base, '.hidden', false)).rejects.toThrow('笔记库名称')
    await expect(createVaultFolder(base, 'a/b', false)).rejects.toThrow('笔记库名称')

    await createVaultFolder(base, '重复库', false)
    await expect(createVaultFolder(base, '重复库', false)).rejects.toThrow('已存在')
  })
})
