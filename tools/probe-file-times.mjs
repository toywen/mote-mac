// APFS observations. All mutations stay in a disposable directory on this Mac.
import { execFileSync } from 'node:child_process'
import { lstat, mkdir, mkdtemp, open, rename, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const root = await mkdtemp(join(tmpdir(), 'mote-times-'))
const rows = []
const pause = () => new Promise((r) => setTimeout(r, 1100))
async function record(operation, file, dir) {
  for (const [kind, path] of [
    ['file', file],
    ['folder', dir]
  ]) {
    const s = await lstat(path)
    rows.push({
      operation,
      kind,
      path,
      stat: execFileSync('stat', ['-f', '%B %m %a %c', path], { encoding: 'utf8' }).trim(),
      birth: s.birthtimeMs,
      modified: s.mtimeMs,
      accessed: s.atimeMs,
      inodeChange: s.ctimeMs
    })
  }
}
let dir = join(root, 'folder')
await mkdir(dir)
let file = join(root, 'note.md')
await writeFile(file, 'first\n')
await writeFile(join(dir, 'child.md'), 'child\n')
await record('create', file, dir)
await pause()
await writeFile(file, 'second\n')
await writeFile(join(dir, 'child.md'), 'child edit\n')
await record('in-place save existing child', file, dir)
await pause()
await rename(file, join(root, 'renamed.md'))
file = join(root, 'renamed.md')
await rename(dir, join(root, 'renamed-folder'))
dir = join(root, 'renamed-folder')
await record('rename', file, dir)
await pause()
await mkdir(join(root, 'destination'))
await rename(file, join(root, 'destination', 'renamed.md'))
file = join(root, 'destination', 'renamed.md')
await rename(dir, join(root, 'destination', 'renamed-folder'))
dir = join(root, 'destination', 'renamed-folder')
await record('move same volume', file, dir)
await pause()
execFileSync('cp', [file, join(root, 'copied-file.md')])
execFileSync('cp', ['-R', dir, join(root, 'copy')])
await record('cp / cp -R', join(root, 'copied-file.md'), join(root, 'copy'))
execFileSync('zip', ['-qr', join(root, 'archive.zip'), 'copy', 'copied-file.md'], { cwd: root })
await mkdir(join(root, 'unzip'))
await pause()
execFileSync('unzip', ['-q', join(root, 'archive.zip'), '-d', join(root, 'unzip')])
await record('unzip', join(root, 'unzip', 'copied-file.md'), join(root, 'unzip', 'copy'))
await pause()
const born = new Date('2019-03-03T04:05:06.789Z')
const modified = new Date('2021-08-08T09:10:11.012Z')
for (const path of [file, dir]) {
  await utimes(path, born, born)
  await utimes(path, modified, modified)
}
await record('fs.utimes birth then modified', file, dir)
await mkdir(join(root, 'download'))
const download = join(root, 'download', 'note.md')
const { Vault } = await import('../src/main/vault.ts')
const vault = await Vault.open(join(root, 'download'), () => {}, undefined)
await vault.writeFile('note.md', Buffer.from('downloaded\n'), null, {
  ctime: born.getTime(),
  mtime: modified.getTime()
})
vault.close()
await record('download writer only, before folder records', download, join(root, 'download'))
// Applying the parent before a child loses its mtime; applying it last keeps both times.
for (const order of ['parent-first', 'parent-last']) {
  const parent = join(root, order)
  await mkdir(parent)
  async function stamp() {
    const fd = await open(parent, 'r')
    await fd.utimes(born, born)
    await fd.utimes(modified, modified)
    await fd.close()
  }
  if (order === 'parent-first') await stamp()
  await writeFile(join(parent, 'child'), 'child')
  if (order === 'parent-last') await stamp()
  await record(order, join(parent, 'child'), parent)
}
const { setTimes } = await import('../src/main/vaultFs.ts')
const edgeDir = join(root, 'independent-times')
await mkdir(edgeDir)
const edgeFile = join(root, 'independent-times.md')
await writeFile(edgeFile, 'edge')
for (const path of [edgeFile, edgeDir]) {
  const file = await open(path, path === edgeDir ? 'r' : 'r+')
  try {
    await setTimes(file, { ctime: modified.getTime(), mtime: born.getTime() })
  } finally {
    await file.close()
  }
}
await record('native restore when modified precedes birth', edgeFile, edgeDir)
const result = {
  root,
  platform: process.platform,
  volume: execFileSync('mount', { encoding: 'utf8' })
    .split('\n')
    .filter((l) => l.includes(' on /System/Volumes/Data ')),
  rows
}
console.log(JSON.stringify(result, null, 2))
