#!/usr/bin/env node
// Compares mote's link resolution with Obsidian's export for each vault copy:
//   node tools/compare-links.mjs ~/mote-link-check/*-copy
//   node tools/compare-links.mjs --bench 5 <dir>...   time scan + read + parse + resolve, no export needed
// Each <dir> needs <dir>.obsidian-links.json from tools/obsidian-export.mjs.
// Also checks that NoteIndex.backlinks (the main process's backlinks query) gives, for every
// note, the same sources and counts as Obsidian's resolvedLinks read backwards, and that every
// link with a #subpath lands on the same line of its target as in Obsidian.
// Exit code 1 when any file set, link count, backlink count or subpath line differs.
import { readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { performance } from 'node:perf_hooks'

process.removeAllListeners('warning')
const { scanVault, readNoteTexts } = await import('../src/main/notes.ts')
const { NoteIndex } = await import('../src/core/noteIndex.ts')
const { buildLinkIndex, resolveLink, resolveNotes } = await import('../src/core/resolve.ts')
const { resolveSubpath } = await import('../src/core/subpath.ts')

const dirs = process.argv.slice(2)
let bench = 0
if (dirs[0] === '--bench') {
  dirs.shift()
  bench = Number(dirs.shift())
}
if (dirs.length === 0) {
  console.error('usage: compare-links.mjs <vault copy>...')
  process.exit(2)
}

const sum = (counts) => Object.values(counts ?? {}).reduce((a, b) => a + b, 0)
const keys = (...objects) => [...new Set(objects.flatMap((o) => Object.keys(o ?? {})))].sort()

function lineOf(text, offset) {
  const line = text.slice(0, offset).split('\n').length
  const start = text.lastIndexOf('\n', offset - 1) + 1
  const end = text.indexOf('\n', offset)
  return { line, text: text.slice(start, end < 0 ? text.length : end).trim() }
}

// The same steps the main process runs when it opens a vault.
async function readVault(dir) {
  const entries = [...(await scanVault(dir)).values()]
  const files = entries.filter((e) => e.kind !== 'folder').map((e) => e.path)
  const index = buildLinkIndex(files)
  const paths = entries.filter((e) => e.kind === 'note').map((e) => e.path)
  const texts = await readNoteTexts(dir, paths)
  const fill = () => {
    const noteIndex = new NoteIndex()
    noteIndex.setFiles(files)
    paths.forEach((path, i) => noteIndex.set(path, texts[i] ?? ''))
    return noteIndex
  }
  // Reading every note's links parses them all, so noteIndex answers from its link table.
  // unparsed answers as a vault does before background parsing has caught up.
  const noteIndex = fill()
  const unparsed = fill()
  const notes = paths.map((path) => ({ path, ...noteIndex.get(path) }))
  return { files, index, noteIndex, unparsed, notes, mote: resolveNotes(notes, index) }
}

async function compare(input) {
  const dir = realpathSync(input)
  const exportFile = join(dirname(dir), basename(dir) + '.obsidian-links.json')
  const obsidian = JSON.parse(readFileSync(exportFile, 'utf8'))
  const { files, index, noteIndex, unparsed, notes, mote } = await readVault(dir)

  const ours = new Set(files)
  const theirs = new Set(obsidian.files)
  const onlyMote = files.filter((f) => !theirs.has(f)).sort()
  const onlyObsidian = obsidian.files.filter((f) => !ours.has(f)).sort()
  const byPath = new Map(notes.map((n) => [n.path, n]))

  let total = 0
  let agree = 0
  let moteTotal = 0
  const mismatches = []
  for (const [kind, field] of [
    ['resolved', 'resolved'],
    ['unresolved', 'unresolved']
  ]) {
    for (const source of keys(obsidian[field], mote[field])) {
      const o = obsidian[field][source] ?? {}
      const m = mote[field][source] ?? {}
      total += sum(o)
      moteTotal += sum(m)
      for (const target of keys(o, m)) {
        const oc = o[target] ?? 0
        const mc = m[target] ?? 0
        agree += Math.min(oc, mc)
        if (oc === mc) continue
        const note = byPath.get(source)
        const lines = []
        if (note) {
          for (const link of note.links) {
            const dest = resolveLink(index, link.target, source)
            const hit =
              kind === 'resolved'
                ? dest === target
                : !dest && (link.target.replace(/\.md$/i, '') === target || link.target === target)
            if (hit) lines.push(lineOf(note.text, link.range.from))
          }
          if (lines.length === 0) {
            const name = basename(target).replace(/\.md$/i, '').toLowerCase()
            let at = note.text.toLowerCase().indexOf(name)
            while (at >= 0 && lines.length < 3) {
              lines.push({ ...lineOf(note.text, at), guess: true })
              at = note.text.toLowerCase().indexOf(name, at + name.length)
            }
          }
        }
        mismatches.push({ kind, source, target, obsidian: oc, mote: mc, lines })
      }
    }
  }

  // Backlinks: Obsidian's resolved map inverted, against NoteIndex.backlinks for every note, from
  // the link table and from an index that has parsed nothing yet.
  const backlinkMismatches = []
  let backlinkTotal = 0
  for (const target of notes.map((n) => n.path)) {
    const expected = {}
    for (const [source, targets] of Object.entries(obsidian.resolved))
      if (targets[target]) expected[source] = targets[target]
    backlinkTotal += sum(expected)
    for (const [state, from] of [
      ['parsed', noteIndex],
      ['unparsed', unparsed]
    ]) {
      const actual = {}
      for (const hit of from.backlinks(target)) actual[hit.path] = (actual[hit.path] ?? 0) + 1
      for (const source of keys(expected, actual))
        if ((expected[source] ?? 0) !== (actual[source] ?? 0))
          backlinkMismatches.push({
            state,
            target,
            source,
            obsidian: expected[source] ?? 0,
            mote: actual[source] ?? 0
          })
    }
  }
  // Subpaths: for every link with a #subpath, the 0-based line it lands on in its target.
  const subpathKey = (s) => `${s.source} -> ${s.target} ${s.subpath}`
  const expectedLines = new Map()
  const actualLines = new Map()
  const add = (map, key, line) => map.set(key, [...(map.get(key) ?? []), line])
  for (const s of obsidian.subpaths ?? []) add(expectedLines, subpathKey(s), s.line)
  for (const note of notes) {
    for (const link of note.links) {
      if (link.subpath === null) continue
      const target = resolveLink(index, link.target, note.path)
      const text = target ? byPath.get(target)?.text : undefined
      const at = text === undefined ? null : resolveSubpath(text, link.subpath)
      const line = at === null ? null : text.slice(0, at).split('\n').length - 1
      add(actualLines, subpathKey({ source: note.path, target, subpath: link.subpath }), line)
    }
  }
  const subpathMismatches = []
  let subpathTotal = 0
  let subpathAgree = 0
  for (const key of [...new Set([...expectedLines.keys(), ...actualLines.keys()])].sort()) {
    const want = (expectedLines.get(key) ?? []).map(String).sort()
    const got = (actualLines.get(key) ?? []).map(String).sort()
    subpathTotal += want.length
    const left = [...got]
    for (const line of want) {
      const i = left.indexOf(line)
      if (i >= 0) {
        subpathAgree++
        left.splice(i, 1)
      }
    }
    if (want.join() !== got.join()) subpathMismatches.push({ key, obsidian: want, mote: got })
  }
  return {
    dir,
    onlyMote,
    onlyObsidian,
    total,
    agree,
    moteTotal,
    mismatches,
    backlinkTotal,
    backlinkMismatches,
    hasSubpaths: Array.isArray(obsidian.subpaths),
    subpathTotal,
    subpathAgree,
    subpathMismatches
  }
}

if (bench) {
  for (const input of dirs) {
    const dir = realpathSync(input)
    const times = []
    let notes = 0
    for (let i = 0; i < bench; i++) {
      const start = performance.now()
      notes = (await readVault(dir)).notes.length
      times.push(performance.now() - start)
    }
    times.sort((a, b) => a - b)
    const ms = (t) => +t.toFixed(1)
    console.log(
      JSON.stringify({
        vault: basename(dir),
        notes,
        runs: bench,
        medianMs: ms(times[Math.floor(bench / 2)]),
        minMs: ms(times[0]),
        maxMs: ms(times[bench - 1])
      })
    )
  }
  process.exit(0)
}

let failed = false
const summary = []
for (const input of dirs) {
  const r = await compare(input)
  const name = basename(r.dir)
  console.log(`== ${name}`)
  const sameFiles = r.onlyMote.length === 0 && r.onlyObsidian.length === 0
  console.log(
    sameFiles
      ? 'files: same'
      : `files: differ, ${r.onlyMote.length} only in mote, ${r.onlyObsidian.length} only in Obsidian`
  )
  for (const f of r.onlyMote) console.log(`  only mote: ${f}`)
  for (const f of r.onlyObsidian) console.log(`  only Obsidian: ${f}`)
  console.log(
    `links: total ${r.total}, agree ${r.agree}, mismatches ${r.mismatches.length}, mote total ${r.moteTotal}`
  )
  for (const m of r.mismatches) {
    console.log(`  [${m.kind}] ${m.source} -> ${m.target}: Obsidian ${m.obsidian}, mote ${m.mote}`)
    for (const l of m.lines)
      console.log(`      ${l.guess ? '~' : ''}L${l.line}: ${l.text.slice(0, 160)}`)
  }
  console.log(`backlinks: total ${r.backlinkTotal}, mismatches ${r.backlinkMismatches.length}`)
  for (const m of r.backlinkMismatches)
    console.log(
      `  [backlink ${m.state}] ${m.target} <- ${m.source}: Obsidian ${m.obsidian}, mote ${m.mote}`
    )
  if (r.hasSubpaths)
    console.log(
      `subpaths: total ${r.subpathTotal}, agree ${r.subpathAgree}, mismatches ${r.subpathMismatches.length}`
    )
  else console.log('subpaths: the export has none; run tools/obsidian-export.mjs again')
  for (const m of r.subpathMismatches)
    console.log(`  [subpath] ${m.key}: Obsidian line ${m.obsidian}, mote line ${m.mote}`)
  if (
    !sameFiles ||
    r.mismatches.length ||
    r.backlinkMismatches.length ||
    !r.hasSubpaths ||
    r.subpathMismatches.length
  )
    failed = true
  summary.push({
    name,
    total: r.total,
    agree: r.agree,
    mismatches: r.mismatches.length,
    backlinks: r.backlinkTotal,
    backlinkMismatches: r.backlinkMismatches.length,
    subpaths: r.subpathTotal,
    subpathMismatches: r.hasSubpaths ? r.subpathMismatches.length : 'no export'
  })
}
console.log('== summary')
for (const s of summary)
  console.log(
    `${s.name}: total ${s.total}, agree ${s.agree}, mismatches ${s.mismatches}, ` +
      `backlinks ${s.backlinks}, backlink mismatches ${s.backlinkMismatches}, ` +
      `subpaths ${s.subpaths}, subpath mismatches ${s.subpathMismatches}`
  )
process.exit(failed ? 1 : 0)
