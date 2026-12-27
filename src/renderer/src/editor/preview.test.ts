// @vitest-environment happy-dom
import { forceParsing } from '@codemirror/language'
import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import fc from 'fast-check'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { livePreview } from './livePreview'
import { markdown } from './markdown'

// mermaid and KaTeX can't lay out a drawing without a browser. These tests look at what takes
// a block's place, not at the drawing.
vi.mock('mermaid', () => ({
  default: { initialize: () => {}, render: async () => ({ svg: '<svg></svg>' }) }
}))
vi.mock('katex', () => ({
  default: { render: (math: string, element: HTMLElement) => (element.textContent = math) }
}))

// happy-dom fires selectionchange while CodeMirror is still drawing, where a browser waits.
// CodeMirror would read the DOM selection back mid-update, so the event never reaches it.
document.addEventListener('selectionchange', (event) => event.stopImmediatePropagation(), true)

let view: EditorView | undefined

afterEach(() => {
  view?.destroy()
  view = undefined
})

// A live preview editor with focus, as the note pane has it. CodeMirror hands the preview its
// focus a tick after view.focus().
async function editor(): Promise<EditorView> {
  view = new EditorView({
    state: EditorState.create({ extensions: [markdown, livePreview] }),
    parent: document.body
  })
  view.focus()
  await new Promise((resolve) => setTimeout(resolve, 20))
  return view
}

// The start, the end, or any offset. Past the end it wraps around, so any number is an offset.
const offset = fc.oneof(fc.constant(0), fc.constant(-1), fc.nat())
const at = (doc: string, n: number): number => (n < 0 ? doc.length : n % (doc.length + 1))

// Replaces the whole note, as opening another note does, and selects anchor to head.
function open(view: EditorView, doc: string, anchor = 0, head = anchor): void {
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: doc },
    selection: EditorSelection.single(at(doc, anchor), at(doc, head))
  })
  // A change parses for 20 ms and the rest of the note parses in the background, as here.
  forceParsing(view, doc.length, 5000)
  // happy-dom has no layout, so CodeMirror guesses the viewport. A line it skips can't be checked.
  expect(view.viewport.to).toBe(doc.length)
}

// What a line shows: its text, with a checkbox as ☐ or ☑. Elements that match skip are left out.
function seen(node: Node, skip?: string): string {
  if (node instanceof HTMLInputElement) return node.checked ? '☑' : '☐'
  if (node instanceof Element && skip && node.matches(skip)) return ''
  if (node.nodeType === node.TEXT_NODE) return node.textContent ?? ''
  return [...node.childNodes].map((child) => seen(child, skip)).join('')
}

// The element of each drawn line, by line number. Lines a block widget replaced have none.
function lineElements(view: EditorView): Map<number, Element> {
  const found = new Map<number, Element>()
  for (const line of view.contentDOM.querySelectorAll('.cm-line'))
    found.set(view.state.doc.lineAt(view.posAtDOM(line)).number, line)
  return found
}

// The rendered tables in order, each as its rows with cells joined by |.
function tables(view: EditorView): string[][] {
  return [...view.contentDOM.querySelectorAll('table.mote-table')].map((table) =>
    [...table.querySelectorAll('tr')].map((row) =>
      [...row.querySelectorAll('th, td')].map((cell) => cell.textContent).join('|')
    )
  )
}

// Note text without Markdown syntax.
const word = fc.string({
  unit: fc.constantFrom(...'笔记段落表格abxyz'),
  minLength: 1,
  maxLength: 5
})

// What one key press types: a letter, a character, punctuation or a space.
const key = fc.constantFrom(...'笔记打字abxyz，。 ')

// A note line and, for a list item, what it shows: its bullet or number, its checkbox, its text.
type Line = { source: string; shows?: string; text?: string }

type ListItem = { ordered: boolean; task: ' ' | 'x' | null; text: string; children: ListItem[] }

// Bullet, numbered and task items, nested up to the three levels the preview draws.
const listItems = (depth = 1): fc.Arbitrary<ListItem[]> =>
  fc.array(
    fc.record({
      ordered: fc.boolean(),
      task: fc.constantFrom(null, ' ' as const, 'x' as const),
      text: word,
      children: depth < 3 ? listItems(depth + 1) : fc.constant([])
    }),
    depth === 1 ? { minLength: 1, maxLength: 3 } : { maxLength: 2 }
  )

// A run of ordered siblings counts from 1, so a nested list can interrupt its item's text.
function listLines(items: ListItem[], indent = ''): Line[] {
  const lines: Line[] = []
  let number = 0
  items.forEach((item, i) => {
    number = item.ordered && items[i - 1]?.ordered ? number + 1 : 1
    const marker = item.ordered ? `${number}.` : '-'
    const box = item.task ? `[${item.task}] ` : ''
    const check = item.task === 'x' ? '☑' : item.task ? '☐' : ''
    lines.push({
      source: `${indent}${marker} ${box}${item.text}`,
      shows: `${item.ordered ? marker : '•'}${check}${item.text}`,
      text: item.text
    })
    lines.push(...listLines(item.children, indent + ' '.repeat(marker.length + 1)))
  })
  return lines
}

// A top-level block of a note. A table also gives the rows it shows.
type Block = { lines: Line[]; table?: string[] }

const plain = (...sources: string[]): Block => ({ lines: sources.map((source) => ({ source })) })

const table = fc
  .array(fc.tuple(word, word), { minLength: 2, maxLength: 3 })
  .map(([head, ...rows]): Block => {
    const row = (cells: string[]): string => `| ${cells.join(' | ')} |`
    return {
      lines: [row(head), row(['---', '---']), ...rows.map(row)].map((source) => ({ source })),
      table: [head, ...rows].map((cells) => cells.join('|'))
    }
  })

const blocks = {
  paragraph: word.map((text) => plain(text)),
  heading: fc
    .tuple(fc.integer({ min: 1, max: 3 }), word)
    .map(([n, text]) => plain(`${'#'.repeat(n)} ${text}`)),
  quote: word.map((text) => plain(`> ${text}`)),
  callout: fc.tuple(word, word).map(([title, text]) => plain(`> [!note] ${title}`, `> ${text}`)),
  list: listItems().map((items): Block => ({ lines: listLines(items) })),
  table,
  code: word.map((text) => plain('```', text, '```')),
  mermaid: fc.constant(plain('```mermaid', 'graph TD', '  A --> B', '```')),
  math: word.map((text) => plain('$$', text, '$$'))
}

// Blocks with a blank line between them, as a note's text.
function note(parts: Block[]): { doc: string; lines: Line[] } {
  const lines = parts.flatMap((block, i) => (i ? [{ source: '' }, ...block.lines] : block.lines))
  return { doc: lines.map((line) => line.source).join('\n'), lines }
}

// The rows of each table in the blocks, in order.
const tablesIn = (parts: Block[]): string[][] =>
  parts.flatMap((block) => (block.table ? [block.table] : []))

// Each list line's number with what it shows, as the note text says it should.
const wanted = (lines: Line[]): [number, string][] =>
  lines.flatMap((line, i) => (line.shows === undefined ? [] : [[i + 1, line.shows]]))

// The same lines with what the editor draws on them.
function drawn(view: EditorView, lines: Line[], skip?: string): [number, string][] {
  const elements = lineElements(view)
  return wanted(lines).map(([n]) => {
    const line = elements.get(n)
    return [n, line ? seen(line, skip) : '(not drawn)']
  })
}

describe('live preview', () => {
  it('4c439a5: list markers, checkboxes and tables render after any blocks in any order, wherever the selection is', async () => {
    const view = await editor()
    fc.assert(
      fc.property(
        fc.array(fc.oneof(...Object.values(blocks)), { minLength: 1, maxLength: 6 }),
        offset,
        offset,
        (parts, anchor, head) => {
          const { doc, lines } = note(parts)
          open(view, doc, anchor, head)
          expect(drawn(view, lines)).toEqual(wanted(lines))
          expect(tables(view)).toEqual(tablesIn(parts))
        }
      )
    )
  })

  it('188f1f4: a table renders wherever it is and wherever the selection is, the top of the note included', async () => {
    const view = await editor()
    const text = fc.oneof(blocks.paragraph, blocks.heading, blocks.quote, blocks.list, blocks.code)
    const around = fc.array(text, { maxLength: 2 })
    // A table may also sit in a quote, where it stays in its line after the `>` marks.
    const quoted = fc.tuple(table, fc.boolean()).map(([block, quote]): Block => {
      if (!quote) return block
      return { ...block, lines: block.lines.map((line) => ({ source: `> ${line.source}` })) }
    })
    fc.assert(
      fc.property(around, quoted, around, offset, offset, (before, table, after, anchor, head) => {
        open(view, note([...before, table, ...after]).doc, anchor, head)
        expect(tables(view)).toEqual([table.table])
      })
    )
  })

  it('38a6e0c: a table renders after any block, a diagram, a formula or another table included', async () => {
    const view = await editor()
    const { table, mermaid, math, code, paragraph } = blocks
    fc.assert(
      fc.property(
        fc.array(fc.oneof(table, mermaid, math, code, paragraph), { minLength: 1, maxLength: 5 }),
        offset,
        offset,
        (parts, anchor, head) => {
          open(view, note(parts).doc, anchor, head)
          expect(tables(view)).toEqual(tablesIn(parts))
        }
      )
    )
  })

  it('fcb60b9: bullets, numbers and checkboxes stay drawn wherever the selection is and while typing in an item', async () => {
    const view = await editor()
    const typing = fc.record({
      item: fc.nat(),
      at: fc.nat(),
      keys: fc.array(key, { minLength: 1, maxLength: 3 })
    })
    fc.assert(
      fc.property(
        listItems(),
        offset,
        offset,
        typing,
        (items, anchor, head, { item, at, keys }) => {
          const lines = listLines(items)
          open(view, lines.map((line) => line.source).join('\n'), anchor, head)
          expect(drawn(view, lines)).toEqual(wanted(lines))
          // One key per change, as a keyboard types, anywhere in one item's text.
          const n = item % lines.length
          const { source, shows, text } = lines[n] as Required<Line>
          const column = at % (text.length + 1)
          // A space typed before the text is indentation, not text. It moves where the item's
          // content starts, so its children and the lines after it can become something else.
          fc.pre(column > 0 || keys[0] !== ' ')
          const from = view.state.doc.line(n + 1).to - text.length + column
          let typed = ''
          for (const press of keys) {
            view.dispatch({
              changes: { from: from + typed.length, insert: press },
              selection: { anchor: from + typed.length + press.length },
              userEvent: 'input.type'
            })
            forceParsing(view, view.state.doc.length, 5000)
            typed += press
            const now = text.slice(0, column) + typed + text.slice(column)
            lines[n] = {
              source: source.slice(0, -text.length) + now,
              shows: shows.slice(0, -text.length) + now,
              text: now
            }
            expect(drawn(view, lines)).toEqual(wanted(lines))
          }
        }
      )
    )
  })

  it('d183786-spaces: a list item in a quote or callout shows no space between the quote and its marker', async () => {
    const view = await editor()
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 3 }),
        fc.option(word, { nil: undefined }),
        listItems(),
        offset,
        offset,
        (depth, callout, items, anchor, head) => {
          const quote = '> '.repeat(depth)
          const list = listLines(items).map((line) => ({ ...line, source: quote + line.source }))
          const lines = callout ? [{ source: `${quote}[!note] ${callout}` }, ...list] : list
          open(view, lines.map((line) => line.source).join('\n'), anchor, head)
          // The `>` marks show as syntax while the selection is on their line. Each line starts
          // where a plain list's line starts, after them.
          expect(drawn(view, lines, '.mote-syntax')).toEqual(wanted(lines))
        }
      )
    )
  })

  it('7ebe35b: an element that shows its source when a composition starts keeps showing it until the composition ends', async () => {
    const view = await editor()
    // Plain words and inline elements with marks, one space apart on one line.
    const templates = ['[[_]]', '[_](x)', '**_**', '*_*', '==_==', '`_`', '~~_~~', '$_$']
    const part = fc.oneof(
      word.map((source) => ({ source, element: false })),
      fc
        .tuple(fc.constantFrom(...templates), word)
        .map(([template, text]) => ({ source: template.replace('_', text), element: true }))
    )
    // What the input method shows at each step, such as n, ni, 你.
    const steps = fc.array(fc.string({ unit: key, minLength: 1, maxLength: 3 }), {
      minLength: 1,
      maxLength: 4
    })
    fc.assert(
      fc.property(
        fc.array(part, { minLength: 1, maxLength: 4 }),
        fc.boolean(),
        fc.nat(),
        steps,
        (parts, besideElement, n, steps) => {
          const doc = parts.map((part) => part.source).join(' ')
          const spans: { from: number; to: number }[] = []
          let pos = 0
          for (const { source, element } of parts) {
            if (element) spans.push({ from: pos, to: pos + source.length })
            pos += source.length + 1
          }
          // The composition starts next to an element, or anywhere but inside one's marks.
          const edges = spans.flatMap(({ from, to }) => [from, to])
          const outside = Array.from({ length: doc.length + 1 }, (_, p) => p).filter(
            (p) => !spans.some(({ from, to }) => from < p && p < to)
          )
          const starts = besideElement && edges.length ? edges : outside
          const from = starts[n % starts.length]
          open(view, doc, from)
          const line = (): string => seen(lineElements(view).get(1)!)
          const elements = parts.filter((part) => part.element).map((part) => part.source)
          const shown = elements.filter((source) => line().includes(source))
          let composed = ''
          for (const text of steps) {
            view.dispatch({
              changes: { from, to: from + composed.length, insert: text },
              selection: { anchor: from + text.length },
              userEvent: 'input.type.compose'
            })
            composed = text
            for (const source of shown) expect(line()).toContain(source)
          }
        }
      )
    )
  })

  it('d00915b: pressing Enter at the start of a task item keeps its checkbox instead of showing [ ] source', async () => {
    const view = await editor()
    const taskOnly = (depth = 1): fc.Arbitrary<ListItem[]> =>
      fc.array(
        fc.record({
          ordered: fc.constant(false),
          task: fc.constantFrom(' ' as const, 'x' as const),
          text: word,
          children: depth < 3 ? taskOnly(depth + 1) : fc.constant([])
        }),
        depth === 1 ? { minLength: 1, maxLength: 3 } : { maxLength: 2 }
      )
    fc.assert(
      fc.property(taskOnly(), fc.nat(), fc.nat(), (items, item, at) => {
        const lines = listLines(items)
        const n = item % lines.length
        const { source, text } = lines[n] as Required<Line>
        const column = at % 2 === 0 ? 0 : at % (text.length + 1)
        const doc = lines.map((line) => line.source).join('\n')
        open(view, doc, 0)
        const pos = view.state.doc.line(n + 1).to - text.length + column
        view.dispatch({ selection: { anchor: pos } })
        view.contentDOM.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            keyCode: 13,
            bubbles: true,
            cancelable: true
          })
        )
        forceParsing(view, view.state.doc.length, 5000)

        const before = text.slice(0, column)
        const after = text.slice(column)
        const check = lines[n].shows!.includes('☑') ? '☑' : '☐'
        const updated = [
          ...lines.slice(0, n),
          { source, shows: `•${check}${before}` },
          { source, shows: `•☐${after}` },
          ...lines.slice(n + 1)
        ]
        expect(drawn(view, updated)).toEqual(wanted(updated))
      })
    )
  })

  it('f847b6d: pressing Enter on a list item continues the list when the parse budget ran out', async () => {
    const view = await editor()
    const pressEnter = (): string => {
      view.contentDOM.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          keyCode: 13,
          bubbles: true,
          cancelable: true
        })
      )
      return view.state.doc.toString()
    }
    fc.assert(
      fc.property(listItems(), fc.nat(), (items, pick) => {
        const lines = listLines(items)
        const doc = lines.map((line) => line.source).join('\n')
        const n = pick % lines.length
        const end = (): number => view.state.doc.line(n + 1).to
        open(view, doc, 0)
        view.dispatch({ selection: { anchor: end() } })
        view.dispatch(view.state.replaceSelection('abc'))
        const wanted = pressEnter()
        expect(wanted.split('\n')).toHaveLength(lines.length + 1)

        open(view, doc, 0)
        view.dispatch({ selection: { anchor: end() } })
        // A transaction parses for 20 ms. On a busy machine it runs out after the first step
        // and keeps a partial tree, with no list node at the cursor line.
        let now = 1_000_000
        const realNow = Date.now
        Date.now = () => (now += 1_000)
        try {
          view.dispatch(view.state.replaceSelection('abc'))
        } finally {
          Date.now = realNow
        }
        expect(pressEnter()).toBe(wanted)
      })
    )
  })

  it('bdbca90: a setext underline leaves the paragraph at body size while the cursor is in the heading', async () => {
    const view = await editor()
    fc.assert(
      fc.property(
        fc.array(word, { minLength: 1, maxLength: 3 }),
        fc.constantFrom('=', '-'),
        fc.integer({ min: 1, max: 4 }),
        fc.option(word, { nil: undefined }),
        fc.option(word, { nil: undefined }),
        offset,
        offset,
        (lines, mark, length, before, after, anchor, head) => {
          const text = lines.join('\n')
          const underline = mark.repeat(length)
          const doc = [
            ...(before ? [before, ''] : []),
            text,
            underline,
            ...(after ? ['', after] : [])
          ].join('\n')
          open(view, doc, anchor, head)
          const headingFrom = before ? before.length + 2 : 0
          const headingTo = headingFrom + text.length + 1 + underline.length
          const revealed = view.state.selection.ranges.some(
            (range) => range.from <= headingTo && range.to >= headingFrom
          )
          const level = mark === '=' ? 1 : 2
          const first = view.state.doc.line(before ? 3 : 1).number
          const elements = lineElements(view)
          lines.forEach((_, i) => {
            const line = elements.get(first + i)
            expect(line).toBeDefined()
            // Heading style sets the large font. While the source shows, the lines keep body text.
            expect(line!.classList.contains('mote-h')).toBe(!revealed)
            expect(line!.classList.contains(`mote-h${level}`)).toBe(!revealed)
          })
        }
      )
    )
  })
})
