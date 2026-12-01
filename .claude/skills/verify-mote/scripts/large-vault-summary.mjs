#!/usr/bin/env node
// Prints the timings of large-vault-journey.sh runs side by side, from their evidence dirs:
//   node .claude/skills/verify-mote/scripts/large-vault-summary.mjs <old evidence> <new evidence>
// It also says whether the runs left the vault in the same bytes.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

function timings(dir) {
  let perf = JSON.parse(readFileSync(join(dir, 'perf.json'), 'utf8'))
  if (typeof perf === 'string') perf = JSON.parse(perf)
  const { marks, events, beats } = perf
  const at = (kind, label, after = 0) =>
    events.find(([k, l, t]) => k === kind && l === label && t >= after)?.[2]
  const query = events.filter(([k, l]) => k === 'input' && l === '原子观点').at(-1)?.[2]
  const enters = events.filter(([k, l]) => k === 'key' && l === 'Enter').map((e) => e[2])
  const confirms = events.filter(([k, l]) => k === 'click' && l === '更新链接').map((e) => e[2])
  const open = at('click', '打开笔记库')
  const noteEnter = enters.find((t) => t > (query ?? 0))
  const folderEnter = enters.find((t) => t > marks.noteRenamed)
  // The longest a heartbeat sent to the main process waited for its answer.
  const stall = Math.max(
    0,
    ...beats.filter(([s]) => s >= open && s <= marks.folderRenamed).map(([, ms]) => ms)
  )
  return {
    'open → file tree shows': marks.tree - open,
    'click note → backlink count': marks.backlinks - at('click', 'Hub-Note'),
    'type query → results, 150 ms debounce included': marks.results - query,
    'Enter on note name → link dialog': marks.noteDialog - noteEnter,
    'confirm → note renamed in tree': marks.noteRenamed - confirms[0],
    'Enter on folder name → link dialog': marks.folderDialog - folderEnter,
    'confirm → folder renamed in tree': marks.folderRenamed - confirms[1],
    'longest main-process stall': stall
  }
}

const dirs = process.argv.slice(2)
if (!dirs.length) {
  console.error('usage: large-vault-summary.mjs <evidence dir> [<evidence dir>]')
  process.exit(2)
}
const runs = dirs.map(timings)
console.log(['ms', ...dirs.map((d, i) => (dirs.length > 1 ? ['old', 'new'][i] : 'run'))].join('\t'))
for (const key of Object.keys(runs[0])) {
  const values = runs.map((r) => r[key])
  const ratio = values.length === 2 ? `\t${(values[0] / values[1]).toFixed(1)}x` : ''
  console.log([key, ...values.map((v) => v.toFixed(0))].join('\t') + ratio)
}
if (dirs.length === 2) {
  const [a, b] = dirs.map((d) => readFileSync(join(d, 'vault-after.txt'), 'utf8'))
  console.log(a === b ? 'vault after: same bytes in both runs' : 'vault after: DIFFERENT')
}
