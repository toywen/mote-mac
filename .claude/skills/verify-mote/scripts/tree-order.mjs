#!/usr/bin/env node
// Checks one folder's order in mote's file tree against the file system, the way Obsidian sorts:
// folders first from A to Z, then files by the order, and files that compare equal by name.
// Reads the times with lstat, so it shares no code with mote.
//
//   node tree-order.mjs <vault> <folder> <order> <shown.json>
//
// <order> is one of mtime-desc, mtime-asc, ctime-desc, ctime-asc. <shown.json> holds the paths the
// window shows in the folder, top to bottom. Prints both lists and exits 1 when they differ.
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const [vault, folder, order, shownFile] = process.argv.slice(2)
const field = { mtime: 'mtimeMs', ctime: 'birthtimeMs' }[order?.split('-')[0]]
if (!shownFile || !field) {
  console.error('usage: node tree-order.mjs <vault> <folder> <mtime|ctime>-<desc|asc> <shown.json>')
  process.exit(2)
}
const sign = order.endsWith('-desc') ? -1 : 1
const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
const name = (entry) => (entry.name.endsWith('.md') ? entry.name.slice(0, -3) : entry.name)
const byName = (a, b) => collator.compare(name(a), name(b))

const entries = readdirSync(join(vault, folder), { withFileTypes: true })
  .filter((entry) => !entry.name.startsWith('.') && (entry.isDirectory() || entry.isFile()))
  .map((entry) => {
    const stats = lstatSync(join(vault, folder, entry.name))
    return { name: entry.name, folder: entry.isDirectory(), time: Math.round(stats[field]) }
  })
const folders = entries.filter((e) => e.folder).sort(byName)
const files = entries
  .filter((e) => !e.folder)
  .sort((a, b) => sign * (a.time - b.time) || byName(a, b))
const expected = [...folders, ...files].map((e) => `${folder}/${e.name}`)
const shown = JSON.parse(readFileSync(shownFile, 'utf8'))
const times = Object.fromEntries(
  files.map((e) => [`${folder}/${e.name}`, new Date(e.time).toISOString()])
)

console.log(JSON.stringify({ folder, order, field, expected, shown, times }, null, 2))
const same = JSON.stringify(shown) === JSON.stringify(expected)
console.log(same ? 'match' : 'MISMATCH')
process.exit(same ? 0 : 1)
