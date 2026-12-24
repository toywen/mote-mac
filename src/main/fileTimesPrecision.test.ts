import { mkdtemp, mkdir, open, lstat, rm, rename, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { setTimes } from './vaultFs.ts'
import { timesToSet } from './sync.ts'

describe('file times with modified before birth', () => {
  it.skipIf(process.platform !== 'darwin')(
    '3485fc9: preserves independent APFS birth and modified times for files and folders, idempotently',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'mote-birth-property-'))
      let i = 0
      try {
        await fc.assert(
          fc.asyncProperty(
            fc.record({
              ctime: fc.integer({ min: 1_500_000_000_000, max: 1_600_000_000_000 }),
              mtime: fc.integer({ min: 1_200_000_000_000, max: 1_400_000_000_000 }),
              folder: fc.boolean()
            }),
            async ({ ctime, mtime, folder }) => {
              const path = join(root, `p${i++}`)
              if (folder) await mkdir(path)
              const file = await open(path, folder ? 'r' : 'w+')
              const held = path + '-held'
              await rename(path, held)
              const outside = path + '-outside'
              if (folder) await mkdir(outside)
              else {
                const other = await open(outside, 'w')
                await other.close()
              }
              const outsideBefore = await lstat(outside)
              await symlink(outside, path)
              try {
                const desired = { ctime, mtime }
                for (let round = 0; round < 2; round++) {
                  await setTimes(file, desired)
                  const s = await lstat(held)
                  expect({
                    ctime: Math.round(s.birthtimeMs),
                    mtime: Math.round(s.mtimeMs)
                  }).toEqual(desired)
                }
                const untouched = await lstat(outside)
                expect([untouched.birthtimeMs, untouched.mtimeMs]).toEqual([
                  outsideBefore.birthtimeMs,
                  outsideBefore.mtimeMs
                ])
                expect(timesToSet(desired, { ctime, mtime: ctime })).toEqual(desired)
              } finally {
                await file.close()
              }
            }
          ),
          { numRuns: 8 }
        )
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    },
    10000
  )
})
