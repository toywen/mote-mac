#!/usr/bin/env node
// Times what a user waits for in a large vault, on a copy of it, so a rename changes nothing.
// Runs against any checkout of mote, so two runs compare an old commit with a new one.
//
//   node --expose-gc tools/bench-perf.mjs <vault> [--repo <mote checkout>] [--runs N] [--json out.json]
//
// "settled" means the vault has been open for SETTLE_MS, as when a user opens a vault and then
// starts working. "cold" means right after Vault.open returns.
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { pathToFileURL } from 'node:url'

const args = process.argv.slice(2)
const option = (name, fallback) => {
  const at = args.indexOf(name)
  return at < 0 ? fallback : args[at + 1]
}
const source = args[0]
if (!source || source.startsWith('--')) {
  console.error('usage: node tools/bench-perf.mjs <vault> [--repo <dir>] [--runs N] [--json out]')
  process.exit(2)
}
const repo = resolve(option('--repo', new URL('..', import.meta.url).pathname))
const runs = Number(option('--runs', 3))
const jsonOut = option('--json', null)
const SETTLE_MS = 5000
const FOLDER = 'Daily'
const HUB = '00_Inbox/Hub-Note.md'

const { Vault } = await import(pathToFileURL(join(repo, 'src/main/vault.ts')).href)
const { parseVaultPath } = await import(pathToFileURL(join(repo, 'src/core/ipc.ts')).href)
const p = parseVaultPath

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
async function time(operation) {
  const start = performance.now()
  const value = await operation()
  return { ms: performance.now() - start, value }
}

const work = await mkdtemp(join(tmpdir(), 'mote-bench-'))
const dir = join(work, 'vault')
await cp(resolve(source), dir, { recursive: true })

const results = {}
const record = (name, samples, note = '') => {
  results[name] = { ms: median(samples), samples, note }
  const shown = samples.map((ms) => ms.toFixed(1)).join(', ')
  console.log(
    `${name.padEnd(18)} ${median(samples).toFixed(2).padStart(10)} ms   [${shown}] ${note}`
  )
}

async function opened(settle) {
  const vault = await Vault.open(dir, () => {})
  if (settle) await sleep(SETTLE_MS)
  return vault
}

try {
  console.log(`repo ${repo}\nvault ${resolve(source)} (copied to ${dir}), ${runs} runs\n`)
  const opens = []
  const readies = []
  const tagsCold = []
  const countCold = []
  for (let i = 0; i < runs; i++) {
    const start = performance.now()
    const vault = await Vault.open(dir, () => {})
    opens.push(performance.now() - start)
    await vault.search('原子观点', 50)
    readies.push(performance.now() - start)
    vault.close()
  }
  record('open', opens, 'Vault.open returns: file tree can show, notes can open')
  record('open.searchable', readies, 'Vault.open, then the first search answers')

  for (let i = 0; i < runs; i++) {
    const vault = await opened(false)
    tagsCold.push((await time(() => vault.listTags())).ms)
    vault.close()
    const again = await opened(false)
    countCold.push((await time(() => again.countInboundLinks(p(FOLDER)))).ms)
    again.close()
  }
  record('tags.cold', tagsCold, 'listTags right after open')

  const tagsSettled = []
  for (let i = 0; i < runs; i++) {
    const vault = await opened(true)
    tagsSettled.push((await time(() => vault.listTags())).ms)
    vault.close()
  }
  record('tags', tagsSettled, 'first listTags once settled')
  record('count.folder.cold', countCold, `countInboundLinks('${FOLDER}') right after open`)

  const vault = await opened(true)
  try {
    const notes = vault
      .info()
      .entries.filter((e) => e.kind === 'note')
      .map((e) => e.path)
    // Without --expose-gc the number includes garbage not yet collected.
    globalThis.gc?.()
    const memory = process.memoryUsage().heapUsed / 1024 / 1024
    const kind = globalThis.gc ? 'after gc' : 'with garbage, run node --expose-gc'
    console.log(`\n${notes.length} notes, heap ${memory.toFixed(0)} MB (${kind})\n`)
    results.heapMB = memory

    const search = []
    for (const query of ['原子观点', '知识库', '性能测试', '指标', '概念'])
      for (let i = 0; i < 5; i++) search.push((await time(() => vault.search(query, 50))).ms)
    record('search', search, '5 queries x 5')

    const backlinks = []
    for (let i = 0; i < 40; i++) {
      const path = notes[(i * 997) % notes.length]
      backlinks.push((await time(() => vault.backlinks(path))).ms)
    }
    backlinks.push((await time(() => vault.backlinks(p(HUB)))).ms)
    record('backlinks', backlinks, '41 notes, the hub with 100 included')

    const count = []
    let links = 0
    for (let i = 0; i < runs; i++) {
      const { ms, value } = await time(() => vault.countInboundLinks(p(FOLDER)))
      count.push(ms)
      links = value
    }
    record('count.folder', count, `countInboundLinks('${FOLDER}') = ${links}`)

    const renameNote = []
    const renameFolder = []
    for (let i = 0; i < runs; i++) {
      const to = p('00_Inbox/Hub-Note-Renamed.md')
      renameNote.push((await time(() => vault.renameOrMove(p(HUB), to, true))).ms)
      await vault.renameOrMove(to, p(HUB), true)
      const moved = p(`${FOLDER}-renamed`)
      renameFolder.push((await time(() => vault.renameOrMove(p(FOLDER), moved, true))).ms)
      await vault.renameOrMove(moved, p(FOLDER), true)
    }
    record('rename.note', renameNote, 'a note with 100 backlinks')
    record('rename.folder', renameFolder, `'${FOLDER}' and the links into it`)
  } finally {
    vault.close()
  }

  // A vault closed and opened again sees the external write; the open one hears it.
  const external = []
  const watched = await opened(false)
  try {
    await watched.search('x', 1)
    const file = join(dir, HUB)
    const original = await readFile(file, 'utf8')
    for (let i = 0; i < 5; i++) {
      const heard = new Promise((done) => {
        const stop = watched.subscribe(() => {
          stop()
          done()
        })
      })
      const start = performance.now()
      await writeFile(file, original + `\n<!-- external ${i} -->\n`)
      await heard
      external.push(performance.now() - start)
      await sleep(50)
    }
    await writeFile(file, original)
  } finally {
    watched.close()
  }
  record('external', external, 'external write until the vault has indexed it')

  if (jsonOut) await writeFile(jsonOut, JSON.stringify({ repo, runs, results }, null, 2))
} finally {
  await rm(work, { recursive: true, force: true })
}
