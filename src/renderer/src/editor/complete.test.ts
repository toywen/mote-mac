// @vitest-environment happy-dom
import { defaultKeymap } from '@codemirror/commands'
import { EditorState } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import fc from 'fast-check'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { VaultConfig, VaultPath } from '../../../core/ipc'
import { buildLinkIndex } from '../../../core/resolve'
import { suggest } from '../quickOpenMatch'
import { completeContext, linkCompletion } from './complete'
import { queueSelectionChange } from './happyDom'
import { linkContext } from './livePreview'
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
const here = '外面.md' as VaultPath

// Names share characters, so a query often matches several notes and the order matters. Each
// name is unique in the vault, so the shortest wiki link to a note is [[name]].
const name = fc.string({
  unit: fc.constantFrom(...'计划日记笔项目abxy'),
  minLength: 1,
  maxLength: 5
})
const vault = fc
  .uniqueArray(fc.tuple(name, fc.constantFrom('', '项目/', '旧/')), {
    minLength: 1,
    maxLength: 6,
    selector: ([name]) => name
  })
  .map((notes) => notes.map(([name, folder]) => `${folder}${name}.md` as VaultPath))
const word = fc.string({ unit: fc.constantFrom(...'今天写字abc '), minLength: 1, maxLength: 6 })
const line = fc.oneof(
  word,
  word.map((w) => `- ${w}`),
  word.map((w) => `1. ${w}`),
  word.map((w) => `# ${w}`),
  word.map((w) => `> ${w}`)
)
const text = fc.array(line, { minLength: 1, maxLength: 4 }).map((lines) => lines.join('\n'))
// The time between two keys. 0 is the same task: the browser runs no timer in between, as when
// the keys queue up on a busy main thread.
const pause = (max: number): fc.Arbitrary<number> =>
  fc.oneof(fc.constant(0), fc.integer({ min: 0, max }))

const noteName = (path: VaultPath): string => path.slice(path.lastIndexOf('/') + 1, -3)

// Types a key as CodeMirror does once it reads the typed character from the page.
function type(view: EditorView, key: string): void {
  const at = view.state.selection.main.head
  view.dispatch({
    changes: { from: at, insert: key },
    selection: { anchor: at + key.length },
    userEvent: 'input.type'
  })
}

function pressEnter(view: EditorView): void {
  const init = { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }
  view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', init))
}

async function after(ms: number): Promise<void> {
  if (ms > 0) await vi.advanceTimersByTimeAsync(ms)
}

beforeAll(() => {
  queueSelectionChange()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('[[ link completion', () => {
  it('8790135, e0fefbb: Enter 0 to 200 ms after typing [[ and a query inserts the first suggestion', async () => {
    vi.useFakeTimers()
    await fc.assert(
      fc.asyncProperty(
        vault,
        text,
        fc.nat(),
        fc.record({ note: fc.nat(), start: fc.nat(), length: fc.nat() }),
        fc.array(pause(150), { minLength: 6, maxLength: 6 }),
        pause(200),
        async (paths, text, cursor, pick, pauses, delay) => {
          const notes = [here, ...paths]
          const target = noteName(paths[pick.note % paths.length])
          const start = pick.start % target.length
          const query = target.slice(start, start + 1 + (pick.length % (target.length - start)))
          const pos = cursor % (text.length + 1)
          const view = new EditorView({
            parent: document.body,
            state: EditorState.create({
              doc: text,
              selection: { anchor: pos },
              extensions: [
                noteView(),
                linkCompletion,
                completeContext.of({ notes, recent: [], format: config }),
                linkContext.of({ index: buildLinkIndex(notes), path: here, config }),
                keymap.of(defaultKeymap)
              ]
            })
          })
          try {
            // The list and Enter do not read the focus, so the run does not wait for it to settle.
            view.focus()
            const keys = ['[', '[', ...query]
            for (const [i, key] of keys.entries()) {
              type(view, key)
              if (i < keys.length - 1) await after(pauses[i])
            }
            await after(delay)
            pressEnter(view)
            // The first row of the list: quick open's order for the query.
            const first = suggest(notes, [], query)[0]
            const link = `[[${noteName(first.path)}]]`
            const expected = text.slice(0, pos) + link + text.slice(pos)
            expect(view.state.doc.toString()).toBe(expected)
            expect(view.state.selection.main.toJSON()).toEqual({
              anchor: pos + link.length,
              head: pos + link.length
            })
            await after(300)
            expect(view.state.doc.toString()).toBe(expected)
          } finally {
            view.destroy()
          }
        }
      ),
      // Each timer the fake clock fires costs a real task, about 15 ms a run.
      { numRuns: 50 }
    )
  }, 20_000)
})
