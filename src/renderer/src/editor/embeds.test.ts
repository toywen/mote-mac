// @vitest-environment happy-dom
import { Compartment, EditorSelection, EditorState, type Extension } from '@codemirror/state'
import { drawSelection, EditorView } from '@codemirror/view'
import fc from 'fast-check'
import { beforeAll, describe, expect, it } from 'vitest'
import type { VaultConfig, VaultInfo, VaultPath } from '../../../core/ipc'
import { buildLinkIndex } from '../../../core/resolve'
import { workspace } from '../workspace'
import { queueSelectionChange, wait } from './happyDom'
import { editorMode, linkContext } from './livePreview'
import { noteView } from './noteView'

const config: VaultConfig = {
  useMarkdownLinks: false,
  newLinkFormat: 'shortest',
  alwaysUpdateLinks: true,
  newFileLocation: 'root',
  newFileFolderPath: '',
  attachmentFolderPath: '',
  daily: { folder: '', format: 'YYYY-MM-DD' }
}

// The vault's notes. Each run writes their text before it draws the note around the embeds.
const notes = new Map<VaultPath, string>(
  ['外面.md', '甲.md', '乙.md', '丙.md', '目录/丁.md'].map((path) => [path as VaultPath, ''])
)
const index = buildLinkIndex(notes.keys())
// 乙 embeds 丙, so a press can land two levels down.
const targets = ['甲', '乙', '丙', '丁', '丁#标题', '丁#^b1']

const word = fc.string({
  unit: fc.constantFrom(...'计划笔记段落正文abcxyz'),
  minLength: 1,
  maxLength: 8
})
const line = fc.oneof(
  word,
  word.map((w) => `# ${w}`),
  word.map((w) => `## ${w}`),
  word.map((w) => `- ${w}`),
  word.map((w) => `1. ${w}`),
  word.map((w) => `> ${w}`),
  word.map((w) => `- [ ] ${w}`),
  fc.tuple(word, word).map(([a, b]) => `${a} **${b}** *${a}*`),
  fc.tuple(word, word).map(([a, b]) => `${a} \`${b}\` ==${b}==`),
  // Widgets that take no events from CodeMirror: a table, a callout's title, a rule.
  fc.tuple(word, word).map(([a, b]) => `| ${a} | ${b} |\n| --- | --- |\n| ${b} | ${a} |`),
  fc.tuple(word, word).map(([a, b]) => `> [!note] ${a}\n> ${b}`),
  fc.constant('***')
)
const body = fc.array(line, { minLength: 1, maxLength: 4 }).map((lines) => lines.join('\n\n'))
const embed = fc.constantFrom(...targets).map((target) => `![[${target}]]`)
const inline = fc.tuple(word, embed, word).map(([a, e, b]) => `${a} ${e} ${b}`)
const block = fc.oneof(word, embed, inline)
const outerText = fc
  .tuple(
    fc.array(block, { maxLength: 2 }),
    fc.oneof(embed, inline),
    fc.array(block, { maxLength: 2 })
  )
  .map(([before, one, after]) => [...before, one, ...after].join('\n\n'))

// The ranges where the cursor shows an embed's source: the whole line for an embed alone on its
// line, the embed itself inside a line.
function revealRanges(text: string): [number, number][] {
  return [...text.matchAll(/!\[\[[^\]]*\]\]/g)].map((match) => {
    const from = match.index
    const to = from + match[0].length
    const start = text.lastIndexOf('\n', from - 1) + 1
    const end = text.indexOf('\n', to) < 0 ? text.length : text.indexOf('\n', to)
    return text.slice(start, end).trim() === match[0] ? [start, end] : [from, to]
  })
}

// The stretches of the note a selection can cover without touching an embed, which would show
// its source instead of the embedded note.
function gaps(text: string): [number, number][] {
  const result: [number, number][] = []
  let next = 0
  for (const [from, to] of revealRanges(text)) {
    if (from - 1 >= next) result.push([next, from - 1])
    next = to + 1
  }
  if (text.length >= next) result.push([next, text.length])
  return result
}

function modeExtensions(mode: 'live' | 'reading'): Extension {
  return mode === 'live'
    ? editorMode.of('live')
    : [
        editorMode.of('reading'),
        EditorView.editable.of(false),
        EditorState.readOnly.of(true),
        EditorView.contentAttributes.of({ tabindex: '0' })
      ]
}

// Where the focus is, in words a failure can show.
function focusOwner(view: EditorView): string {
  const active = document.activeElement
  if (active === view.contentDOM) return 'the note'
  const embed = active?.closest('.mote-embed-content .cm-editor')
  if (embed) return `the embed ${embed.querySelector('.cm-content')?.getAttribute('aria-label')}`
  return active?.tagName ?? 'nothing'
}

const ranges = (selection: EditorSelection): string =>
  selection.ranges.map((range) => `${range.anchor}-${range.head}`).join(' ')

// The pressed element, as a failure shows it: its tag, classes and text.
function elementName(target: Element): string {
  const classes = [...target.classList].map((name) => `.${name}`).join('')
  const text = target.textContent ?? ''
  return `${target.tagName.toLowerCase()}${classes} "${text.slice(0, 20)}"`
}

// What a browser does with a press nobody prevents, and happy-dom does not: it focuses the
// nearest element around the press point that takes focus, and puts the page's selection there.
function pressDefault(target: Element): void {
  const focusable = target.closest<HTMLElement>(
    '[tabindex], [contenteditable="true"], a[href], button, input, select, textarea'
  )
  if (focusable) focusable.focus()
  else if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  document.getSelection()?.collapse(target, 0)
}

// Whether the page's selection lies in the note's own text, not inside an embed.
function domSelectionInNote(view: EditorView): boolean {
  const selection = document.getSelection()
  return [selection?.anchorNode, selection?.focusNode].every((node) => {
    const element = node instanceof Element ? node : node?.parentElement
    return !!element && view.contentDOM.contains(element) && !element.closest('.mote-embed')
  })
}

// Waits until every embed, nested ones included, has drawn its note.
async function embedsDrawn(view: EditorView): Promise<void> {
  for (let i = 0; i < 20; i++) {
    await wait()
    const contents = [...view.contentDOM.querySelectorAll('.mote-embed-content')]
    if (contents.every((content) => content.childElementCount > 0)) return
  }
  throw new Error('the embeds never drew their notes')
}

beforeAll(async () => {
  queueSelectionChange()
  const vault: VaultInfo = {
    dir: '/vault',
    config,
    entries: [...notes.keys()].map((path) => ({ path, kind: 'note', ctime: 0, mtime: 0 }))
  }
  Object.assign(window, {
    mote: {
      getVault: async () => vault,
      onVaultChanged: () => () => {},
      onCloseRequested: () => () => {},
      readNote: async (_dir: string, path: VaultPath) => {
        const text = notes.get(path)
        return text === undefined ? null : { hash: path, text }
      }
    }
  })
  workspace.connect()
  await wait(10)
})

describe('embedded notes', () => {
  it('ef4ac34, ef32746: a press inside an embed leaves the focus and the selection in the note', async () => {
    const press = fc.record({
      at: fc.nat({ max: 255 }),
      button: fc.constantFrom(0, 0, 1, 2),
      detail: fc.integer({ min: 1, max: 3 }),
      shiftKey: fc.boolean(),
      altKey: fc.boolean(),
      ctrlKey: fc.boolean(),
      metaKey: fc.boolean()
    })
    const selection = fc.record({ gap: fc.nat(), anchor: fc.nat(), head: fc.nat() })
    const mode = fc.constantFrom<'live' | 'reading'>('live', 'reading')
    // One view for every run: a new note's text replaces the last, so the view keeps the focus
    // it got once instead of waiting for it each run.
    const modes = new Compartment()
    const view = new EditorView({
      parent: document.body,
      extensions: [
        noteView(),
        drawSelection(),
        linkContext.of({ index, path: '外面.md' as VaultPath, config }),
        modes.of([])
      ]
    })
    try {
      await fc.assert(
        fc.asyncProperty(
          fc.tuple(body, body, body, body, body),
          outerText,
          mode,
          selection,
          fc.array(press, { minLength: 1, maxLength: 4 }),
          async ([a, b, c, d, e], text, mode, selection, presses) => {
            const free = gaps(text)
            fc.pre(free.length > 0)
            notes.set('甲.md' as VaultPath, a)
            notes.set('乙.md' as VaultPath, `${b}\n\n![[丙]]\n`)
            notes.set('丙.md' as VaultPath, c)
            notes.set('目录/丁.md' as VaultPath, `${d}\n\n# 标题\n\n${e}\n\n段落 ^b1\n`)
            // Emptied first, so no embed from the last run stays with its old text.
            view.dispatch({
              changes: { from: 0, to: view.state.doc.length },
              effects: modes.reconfigure(modeExtensions(mode))
            })
            view.dispatch({ changes: { from: 0, insert: text } })
            await embedsDrawn(view)
            if (!view.hasFocus) {
              view.focus()
              await wait(20)
            }
            const [from, to] = free[selection.gap % free.length]
            const offset = (n: number): number => from + (n % (to - from + 1))
            const before = EditorSelection.create([
              EditorSelection.range(offset(selection.anchor), offset(selection.head))
            ])
            view.dispatch({ selection: before })
            await wait()
            // The embedded notes' text first and the views' frames last, so a failure shrinks to
            // a press on the text. A frame has no embedded view's text around it.
            const frame = (element: Element): boolean =>
              element.closest('.cm-content') === view.contentDOM
            const inside = [
              ...new Set(
                [...view.contentDOM.querySelectorAll('.mote-embed-content .cm-editor')].flatMap(
                  (editor) => [editor, ...editor.querySelectorAll('*')]
                )
              )
            ].sort((a, b) => Number(frame(a)) - Number(frame(b)))
            for (const { at, ...button } of presses) {
              const target = inside[at % inside.length]
              const init = { bubbles: true, cancelable: true, composed: true, ...button }
              if (target.dispatchEvent(new MouseEvent('mousedown', init))) pressDefault(target)
              target.dispatchEvent(new MouseEvent('mouseup', init))
              target.dispatchEvent(new MouseEvent('click', init))
              await wait()
              const pressed = `a press on ${elementName(target)}`
              expect(focusOwner(view), pressed).toBe('the note')
              expect(ranges(view.state.selection), pressed).toBe(ranges(before))
              expect(domSelectionInNote(view), pressed).toBe(true)
              expect(view.state.doc.toString(), pressed).toBe(text)
            }
          }
        ),
        // Drawing the embedded notes takes most of a run. 30 runs of up to four presses each
        // stay under two seconds.
        { numRuns: 30 }
      )
    } finally {
      view.destroy()
    }
  }, 20_000)
})
