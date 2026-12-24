// Alternate the pre-change and current real scanners, counting their actual lstat calls.
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
const root = await mkdtemp(join(tmpdir(), 'mote-stat-bench-'))
const vault = join(root, 'vault')
await mkdir(vault)
for (let i = 0; i < 100; i++) {
  const dir = join(vault, `folder-${i}`)
  await mkdir(dir)
  await Promise.all(Array.from({ length: 10 }, (_, j) => writeFile(join(dir, `${j}.md`), 'note')))
}
const old = join(root, 'old')
for (const path of ['src/main/notes.ts', 'src/main/vaultFs.ts', 'src/core/ipc.ts']) {
  const target = join(old, path)
  await mkdir(join(target, '..'), { recursive: true })
  await writeFile(target, execFileSync('git', ['show', `5bd67e4:${path}`]))
}
let calls = 0
const original = fs.lstat
fs.lstat = function (...args) {
  calls++
  return original(...args)
}
syncBuiltinESMExports()
const before = (await import(pathToFileURL(join(old, 'src/main/notes.ts')).href)).scanVault
const after = (await import('../src/main/notes.ts')).scanVault
const rows = []
try {
  for (let round = 0; round < 12; round++)
    for (const [name, scan] of round % 2
      ? [
          ['after', after],
          ['before', before]
        ]
      : [
          ['before', before],
          ['after', after]
        ]) {
      calls = 0
      const start = performance.now()
      const result = await scan(vault)
      rows.push({
        name,
        round,
        ms: performance.now() - start,
        statCalls: calls,
        entries: result.size
      })
    }
  const median = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]
  console.log(
    JSON.stringify(
      {
        files: 1000,
        folders: 100,
        results: ['before', 'after'].map((name) => ({
          name,
          statCalls: rows.find((r) => r.name === name).statCalls,
          medianMs: median(rows.filter((r) => r.name === name).map((r) => r.ms))
        })),
        rows
      },
      null,
      2
    )
  )
} finally {
  fs.lstat = original
  syncBuiltinESMExports()
  await rm(root, { recursive: true, force: true })
}
