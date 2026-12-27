#!/usr/bin/env node
// Checks source invariants that a type or lint rule cannot express. `npm test` runs it.
//   - Every renderer component that renders a context menu imports MenuLayer, which closes on
//     an outside click, right-click and Escape and stops the event from reopening another menu.
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const RENDERER = join(ROOT, 'src/renderer/src')
const errors = []

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) yield* walk(path)
    else yield path
  }
}

for (const file of walk(RENDERER)) {
  if (!file.endsWith('.tsx') || file.endsWith('MenuLayer.tsx')) continue
  const text = readFileSync(file, 'utf8')
  if (!text.includes('context-menu')) continue
  if (!/from\s+['"][^'"]*\/MenuLayer['"]|from\s+['"]\.\/MenuLayer['"]/.test(text))
    errors.push(
      `${relative(process.cwd(), file)}: renders a context menu without MenuLayer. Fix: wrap it in MenuLayer from ./MenuLayer so outside clicks, right-clicks and Escape close it.`
    )
}

if (errors.length) {
  console.error(errors.join('\n'))
  console.error(`check-guardrails: ${errors.length} problem(s)`)
  process.exit(1)
}
console.log('check-guardrails: menus ok')
