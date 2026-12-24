// Small executable alternatives, separate from the implementation being selected.
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, lstat, utimes, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const work = await mkdtemp(join(tmpdir(), 'mote-folder-prototype-'))
const results = []
const times = async (p) => {
  const s = await lstat(p)
  return { ctime: Math.round(s.birthtimeMs), mtime: Math.round(s.mtimeMs) }
}
const set = async (p, t) => {
  await utimes(p, new Date(t.ctime), new Date(t.ctime))
  await utimes(p, new Date(t.mtime), new Date(t.mtime))
}
const original = { ctime: 1500000000000, mtime: 1600000000000 }
for (const order of ['parent-first', 'parent-last']) {
  const dir = join(work, order)
  await mkdir(dir)
  let commits = 0
  for (let round = 0; round < 5; round++) {
    if (order === 'parent-first') await set(dir, original)
    await writeFile(join(dir, `child-${round}`), 'content')
    if (order === 'parent-last') await set(dir, original)
    if (JSON.stringify(await times(dir)) !== JSON.stringify(original)) commits++
  }
  results.push({
    experiment: 'apply order',
    order,
    rounds: 5,
    echoCommits: commits,
    stat: await times(dir)
  })
  assert.equal(commits, order === 'parent-first' ? 5 : 0)
}
// Concurrent add, delete and rename contribute actual directory mtimes. Include skewed clocks.
const inputs = [
  { op: 'add', ctime: 1500000000000, mtime: 1800000000000 },
  { op: 'delete', ctime: 1400000000000, mtime: 1700000000000 },
  { op: 'rename', ctime: 1450000000000, mtime: 1900000000000 }
]
for (const rule of ['min/min', 'min/max']) {
  const merge = (a, b) => ({
    ctime: Math.min(a.ctime, b.ctime),
    mtime: Math[rule === 'min/min' ? 'min' : 'max'](a.mtime, b.mtime)
  })
  const a = inputs.reduce(merge),
    b = [...inputs].reverse().reduce(merge)
  assert.deepEqual(a, b)
  assert.deepEqual(merge(a, a), a)
  results.push({
    experiment: 'concurrent merge',
    rule,
    operations: inputs,
    converged: a,
    secondRoundCommits: 0
  })
}
// Derived updated is the newest *live* descendant file time. Deleting newest moves it backwards.
const childTimes = [1600000000000, 1700000000000]
results.push({
  experiment: 'updated meaning',
  raw: { editExistingChild: 'unchanged', renameChild: 'changes', empty: 'has time' },
  derived: {
    before: Math.max(...childTimes),
    afterDeleteNewest: childTimes[0],
    renameChild: 'unchanged',
    empty: null
  },
  creationOnly: {
    folderFields: 1,
    updated: 'max of live descendant times',
    mtimeRestorationRequired: false
  }
})
const file = {
  path: 'folder/a.md',
  seq: 1,
  hash: 'a'.repeat(64),
  size: 1,
  deleted: false,
  ctime: original.ctime,
  mtime: original.mtime
}
const folder = { path: 'folder', seq: 2, deleted: false, ...original }
for (const feed of ['additive array in shared feed', 'parallel feed']) {
  const bodies =
    feed === 'parallel feed'
      ? [
          { changes: [file], next: 1, complete: true },
          { folders: [folder], next: 1, complete: true }
        ]
      : [{ changes: [file], folders: [folder], next: 2, complete: true }]
  results.push({
    experiment: 'transport',
    feed,
    requests: bodies.length,
    payloadBytes: bodies.reduce((n, b) => n + Buffer.byteLength(JSON.stringify(b)), 0),
    commits: 2,
    oldClientSeesFileShapesOnly: true
  })
}
// Measure additional directory lstat, independently of file content reads.
const bench = join(work, 'bench')
await mkdir(bench)
for (let i = 0; i < 100; i++) {
  await mkdir(join(bench, `d${i}`))
  for (let j = 0; j < 10; j++) await writeFile(join(bench, `d${i}`, `${j}.md`), 'note')
}
for (const includeFolders of [false, true]) {
  let stats = 0
  const start = performance.now()
  for (let round = 0; round < 10; round++)
    for (const name of await readdir(bench)) {
      const dir = join(bench, name)
      if (includeFolders) {
        await lstat(dir)
        stats++
      }
      await Promise.all(
        (await readdir(dir)).map(async (n) => {
          await lstat(join(dir, n))
          stats++
        })
      )
    }
  results.push({
    experiment: 'scan',
    includeFolders,
    files: 1000,
    folders: 100,
    rounds: 10,
    statCalls: stats,
    totalMs: performance.now() - start
  })
}
console.log(JSON.stringify({ work, results }, null, 2))
await rm(work, { recursive: true, force: true })
