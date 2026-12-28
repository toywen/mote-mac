// @vitest-environment happy-dom
// Renders the real App and NoteEditor, which workspace.check.ts stands in for, with a fake main
// that answers at once. The check covers the order of events; this covers what the view shows.
import { EditorView } from '@codemirror/view'
import fc from 'fast-check'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { AUTOSAVE_MAX_WAIT_MS } from '../../core/autosave'
import type { ContentHash, MoteApi, NoteVersion, VaultChange, VaultPath } from '../../core/ipc'
import type { Workspace } from './workspace'

const DIR = '/vault'
const path = (text: string): VaultPath => text as VaultPath
const version = (text: string): NoteVersion => ({ text, hash: `#${text}` as ContentHash })

// Main: the disk and the one listener for vault changes.
const disk = new Map<VaultPath, string>()
let listener: ((change: VaultChange) => void) | undefined
const entries = (): VaultChange['entries'] =>
  [...disk.keys()].sort().map((p) => ({ path: p, kind: 'note' as const, ctime: 0, mtime: 0 }))
const send = (change: Omit<VaultChange, 'dir'>): void => listener?.({ dir: DIR, ...change })

const main: Partial<MoteApi> = {
  getVault: async () => ({
    dir: DIR,
    entries: entries()!,
    config: {
      useMarkdownLinks: false,
      newLinkFormat: 'shortest',
      alwaysUpdateLinks: true,
      newFileLocation: 'root',
      newFileFolderPath: '',
      attachmentFolderPath: '.mote/attachments',
      daily: { folder: '', format: 'YYYY-MM-DD' }
    }
  }),
  readNote: async (_dir, p) => {
    const text = disk.get(p)
    return text === undefined ? null : version(text)
  },
  // vault.ts writeNote: writes only when the disk still has the version the editor started from.
  writeNote: async (_dir, p, text, baseHash) => {
    const old = disk.get(p)
    if (old === undefined) return { ok: false, disk: null }
    if (version(old).hash !== baseHash) return { ok: false, disk: version(old) }
    disk.set(p, text)
    return { ok: true, hash: version(text).hash }
  },
  // vault.ts renameOrMove: moves a note or a folder's notes, then sends one vault change.
  renameOrMove: async (_dir, from, to) => {
    const moves = [...disk.keys()]
      .filter((p) => p === from || p.startsWith(`${from}/`))
      .map((p) => [p, path(to + p.slice(from.length))] as const)
    for (const [oldPath, newPath] of moves) {
      disk.set(newPath, disk.get(oldPath)!)
      disk.delete(oldPath)
    }
    send({
      entries: entries(),
      changed: moves.map(([, newPath]) => newPath),
      removed: moves.map(([oldPath]) => oldPath),
      renamed: moves.map(([oldPath, newPath]) => ({ from: oldPath, to: newPath }))
    })
  },
  backlinks: async () => [],
  getTheme: async () => ({ source: 'light', shouldUseDarkColors: false }),
  getWeReadSettings: async () => ({ hasKey: false }),
  onWeReadSettingsChanged: () => () => {},
  onVaultChanged: (callback) => {
    listener = callback
    return () => {}
  }
}

let workspace: Workspace
let root: Root
const host = document.createElement('div')

beforeAll(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  // Autosave fires only when a step says so.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  // Anything else the window asks main for gets nothing.
  window.mote = new Proxy(main as MoteApi, {
    get: (target, key: string) =>
      target[key as keyof MoteApi] ?? (key.startsWith('on') ? () => () => {} : async () => {})
  })
  // App reads window.mote as it loads.
  const { default: App } = await import('./App')
  workspace = (await import('./workspace')).workspace
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(createElement(App)))
})

afterAll(() => {
  act(() => root.unmount())
  vi.useRealTimers()
})

const view = (): EditorView | null => {
  const content = host.querySelector<HTMLElement>('.cm-content')
  return content && EditorView.findFromDOM(content)
}

let names = 0
const steps = {
  // You type at the end of the note, where the editor takes input.
  'you type': () => {
    const v = view()
    if (!v || v.state.readOnly) return
    v.dispatch({ changes: { from: v.state.doc.length, insert: 'x' }, userEvent: 'input.type' })
  },
  'autosave fires': () => {
    vi.advanceTimersByTime(AUTOSAVE_MAX_WAIT_MS)
  },
  'you rename the note': () => {
    const from = workspace.snapshot().doc!.path
    return workspace.rename(from, path(`${from.split('/')[0]}/N${++names}.md`), true)
  },
  'you rename its folder': () => {
    const folder = workspace.snapshot().doc!.path.split('/')[0]
    return workspace.rename(path(folder), path(`G${++names}`), true)
  },
  'another program writes it': () => {
    const p = workspace.snapshot().doc!.path
    disk.set(p, `${disk.get(p)}e`)
    send({ changed: [p], removed: [] })
  }
}

// Every step leaves an open note, and the editor must show its text.
function expectShown(after: string): void {
  const { doc } = workspace.snapshot()
  if (!doc || !('text' in doc) || doc.kind === 'missing')
    throw new Error(`no note is open after ${after}`)
  expect(view()?.state.doc.toString(), `the editor after ${after}`).toBe(doc.text)
}

// Each run renders a new editor in the real App, about 150 ms, so the runs are few and long, and
// most steps are typing.
const step = fc.oneof(
  { arbitrary: fc.constant('you type' as const), weight: 3 },
  ...(Object.keys(steps) as (keyof typeof steps)[])
    .filter((name) => name !== 'you type')
    .map((name) => fc.constant(name))
)

it(
  'e29070e-editor: whatever you type, save and rename, the editor shows the note text',
  {
    timeout: 30_000
  },
  async () => {
    let run = 0
    await fc.assert(
      fc.asyncProperty(fc.array(step, { minLength: 3, maxLength: 8 }), async (taken) => {
        const note = path(`F${++run}/A.md`)
        disk.set(note, 'a')
        await act(async () => send({ entries: entries(), changed: [note], removed: [] }))
        try {
          await act(() => workspace.open(note))
          expectShown(`opening ${note}`)
          for (const name of taken) {
            await act(async () => steps[name]())
            expectShown(name)
          }
        } finally {
          // Leave no note open, so the next run starts from an empty window.
          await act(async () => {
            if (workspace.snapshot().doc?.kind === 'conflict') await workspace.useDisk()
            await workspace.closeAllTabs()
          })
        }
      }),
      { numRuns: 10 }
    )
  }
)
