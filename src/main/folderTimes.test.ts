import { mkdtemp, mkdir, lstat, rm, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import fc from 'fast-check'
import { describe, it, expect } from 'vitest'
import { mergeFolderTimes, type Times, parseChangesPage, parseVaultList } from 'mote-sync-protocol'
import { parseVaultPath } from '../core/ipc.ts'
import { Vault } from './vault.ts'

const times = fc.record({
  ctime: fc.integer({ min: 1_000_000_000_000, max: 1_400_000_000_000 }),
  mtime: fc.integer({ min: 1_500_000_000_000, max: 1_700_000_000_000 })
})

describe('folder times', () => {
  it('concurrent add delete rename and skew converge independently of order and are idempotent', () => {
    fc.assert(
      fc.property(fc.array(times, { minLength: 1, maxLength: 30 }), (changes) => {
        const forward = changes.reduce<Times>(mergeFolderTimes, { ctime: null, mtime: null })
        const backward = [...changes]
          .reverse()
          .reduce<Times>(mergeFolderTimes, { ctime: null, mtime: null })
        expect(forward).toEqual(backward)
        expect(forward).toEqual({
          ctime: Math.min(...changes.map((t) => t.ctime)),
          mtime: Math.max(...changes.map((t) => t.mtime))
        })
        expect(mergeFolderTimes(forward, forward)).toEqual(forward)
        for (const change of changes) expect(mergeFolderTimes(forward, change)).toEqual(forward)
      })
    )
  })

  it('remote child writes preserve fresh directory stat and repeating the apply is idempotent', async () => {
    const root = await mkdtemp(join(tmpdir(), 'mote-folder-property-'))
    const vault = await Vault.open(root, () => {})
    let index = 0
    try {
      await fc.assert(
        fc.asyncProperty(times, async (expected) => {
          const path = parseVaultPath(`folder-${index++}`)
          await vault.setFolderTimes(path, expected)
          await vault.writeFile(
            parseVaultPath(`${path}/child.md`),
            Buffer.from('child'),
            null,
            expected,
            true
          )
          const stat = await lstat(join(root, path))
          expect({ ctime: Math.round(stat.birthtimeMs), mtime: Math.round(stat.mtimeMs) }).toEqual(
            expected
          )
          expect(await vault.setFolderTimes(path, expected)).toEqual(expected)
          expect(vault.info().entries.find((e) => e.path === path)).toMatchObject(expected)
        }),
        { numRuns: 20 }
      )
    } finally {
      vault.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('folder snapshots wait for queued remote mutations and never publish sync-caused temporary times', async () => {
    const root = await mkdtemp(join(tmpdir(), 'mote-folder-snapshot-'))
    const vault = await Vault.open(root, () => {})
    let i = 0
    try {
      await fc.assert(
        fc.asyncProperty(times, async (expected) => {
          const folder = parseVaultPath(`snapshot-${i++}`)
          const child = parseVaultPath(`${folder}/child.md`)
          await vault.setFolderTimes(folder, expected)
          await vault.writeFile(child, Buffer.from('child'), null, expected, true)
          let entered!: () => void, release!: () => void
          const started = new Promise<void>((done) => {
            entered = done
          })
          const gate = new Promise<void>((done) => {
            release = done
          })
          const mutation = vault.trash(
            child,
            async (full) => {
              await rename(full, join(root, `trash-${i}`))
              entered()
              await gate
            },
            undefined,
            true
          )
          await started
          const snapshot = vault.listFolders()
          // Hold the queued remote write long enough for an unqueued scanner to see its
          // temporary parent mtime. The correct scanner waits for the write to finish.
          await new Promise((done) => setTimeout(done, 20))
          release()
          await mutation
          expect((await snapshot).find((e) => e.path === folder)).toMatchObject(expected)
        }),
        { numRuns: 5 }
      )
    } finally {
      vault.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('fresh scans include empty folders and their APFS birth time, never Unix inode-change time', async () => {
    const root = await mkdtemp(join(tmpdir(), 'mote-folder-scan-'))
    await mkdir(join(root, 'empty'))
    const vault = await Vault.open(root, () => {})
    try {
      const stat = await lstat(join(root, 'empty'))
      expect(vault.info().entries).toContainEqual({
        path: 'empty',
        kind: 'folder',
        ctime: Math.round(stat.birthtimeMs),
        mtime: Math.round(stat.mtimeMs)
      })
    } finally {
      vault.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('old servers have no folder capability; old pages still parse and file parsers keep their hash requirement', () => {
    expect(parseVaultList({ vaults: [], fileTimes: true }).folderTimes).toBeUndefined()
    expect(parseChangesPage({ changes: [], next: 0, complete: true })).toEqual({
      changes: [],
      next: 0,
      complete: true
    })
    expect(() =>
      parseChangesPage({
        changes: [{ path: 'folder', seq: 1, deleted: false, ctime: 10, mtime: 20 }],
        next: 1,
        complete: true
      })
    ).toThrow()
    expect(
      parseChangesPage({
        changes: [],
        folders: [{ path: 'folder', seq: 1, deleted: false, ctime: 10, mtime: 20 }],
        next: 1,
        complete: true
      }).folders
    ).toHaveLength(1)
  })
})
