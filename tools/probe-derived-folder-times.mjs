// Alternative to raw directory mtime: derive updated from synced live child file times.
import assert from 'node:assert/strict'
import {
  mkdtemp,
  mkdir,
  writeFile,
  lstat,
  readdir,
  readFile,
  utimes,
  rename,
  rm
} from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
const root = await mkdtemp(join(tmpdir(), 'mote-derived-times-'))
const a = join(root, 'a'),
  b = join(root, 'b')
await mkdir(a)
await mkdir(b)
const birth = 1500000000000
const snapshots = []
let commits = 0
async function scan(dir) {
  const entries = []
  for (const name of await readdir(dir)) {
    const s = await lstat(join(dir, name))
    entries.push({
      name,
      mtime: Math.round(s.mtimeMs),
      bytes: (await readFile(join(dir, name))).toString('base64')
    })
  }
  return entries.sort((x, y) => x.name.localeCompare(y.name))
}
async function sync() {
  const source = await scan(a),
    target = await scan(b)
  for (const entry of source)
    if (!target.some((e) => JSON.stringify(e) === JSON.stringify(entry))) {
      await writeFile(join(b, entry.name), Buffer.from(entry.bytes, 'base64'))
      await utimes(join(b, entry.name), new Date(entry.mtime), new Date(entry.mtime))
      commits++
    }
  for (const entry of target)
    if (!source.some((e) => e.name === entry.name)) {
      await rm(join(b, entry.name))
      commits++
    }
}
async function file(name, time) {
  await writeFile(join(a, name), name)
  await utimes(join(a, name), new Date(time), new Date(time))
}
async function verify(stage) {
  await sync()
  const updated = async (dir) => Math.max(birth, ...(await scan(dir)).map((e) => e.mtime))
  const left = await updated(a),
    right = await updated(b)
  assert.equal(left, right)
  const before = commits
  await sync()
  assert.equal(commits, before)
  snapshots.push({
    stage,
    derivedA: left,
    derivedB: right,
    rawA: Math.round((await lstat(a)).mtimeMs),
    rawB: Math.round((await lstat(b)).mtimeMs),
    secondRoundCommits: commits - before
  })
}
await file('first.md', 1600000000000)
await verify('add')
await file('newest.md', 1700000000000)
await verify('add newest')
await rename(join(a, 'first.md'), join(a, 'renamed.md'))
await verify('rename')
await rm(join(a, 'newest.md'))
await verify('delete newest')
await rm(join(a, 'renamed.md'))
await verify('empty')
const raw = { path: 'folder', ctime: birth, mtime: 1600000000000 }
const creationOnly = { path: 'folder', ctime: birth }
console.log(
  JSON.stringify(
    {
      snapshots,
      commits,
      rawTimesRecordBytes: Buffer.byteLength(JSON.stringify(raw)),
      creationOnlyRecordBytes: Buffer.byteLength(JSON.stringify(creationOnly)),
      meaning:
        'derived converges, but differs from filesystem mtime and can go backwards after delete; creation only uses the same derived updated'
    },
    null,
    2
  )
)
await rm(root, { recursive: true, force: true })
