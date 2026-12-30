#!/usr/bin/env node
// Checks source invariants that a type or lint rule cannot express. `npm test` runs it.
//   - Every renderer component that renders a context menu imports MenuLayer, which closes on
//     an outside click, right-click and Escape and stops the event from reopening another menu.
//   - The sidebar's total width adds the app rail to --sidebar-width, so adding the rail can
//     never shrink the notes sidebar's content width.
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

const css = readFileSync(join(RENDERER, 'assets/main.css'), 'utf8')
const sidebarRule = css.match(/\.pane\.sidebar\s*\{([^}]*)\}/)?.[1] ?? ''
if (
  !sidebarRule.includes('--sidebar-total-width: calc(var(--sidebar-width) + var(--app-rail-width))')
)
  errors.push(
    'src/renderer/src/assets/main.css: .pane.sidebar must define --sidebar-total-width as calc(var(--sidebar-width) + var(--app-rail-width)), so the app rail adds to the notes sidebar instead of narrowing it.'
  )
const sidebarWidths = [...sidebarRule.matchAll(/(?<![\w-])(?:min-|max-)?width:\s*([^;]+);/g)].map(
  (m) => m[1]
)
if (
  sidebarWidths.length < 3 ||
  sidebarWidths.some((value) => !value.includes('var(--sidebar-total-width)'))
)
  errors.push(
    'src/renderer/src/assets/main.css: .pane.sidebar width, min-width and max-width must use var(--sidebar-total-width).'
  )

if (errors.length) {
  console.error(errors.join('\n'))
  console.error(`check-guardrails: ${errors.length} problem(s)`)
  process.exit(1)
}
console.log('check-guardrails: menus and sidebar width ok')
