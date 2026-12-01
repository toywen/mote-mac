// Autosave timing (50640a4) with fake timers. Main answers at once, so only the two autosave
// timers decide when a save starts.
import fc from 'fast-check'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { AUTOSAVE_DEBOUNCE_MS, AUTOSAVE_MAX_WAIT_MS } from '../../core/autosave'
import type { ContentHash, MoteApi, NoteVersion, VaultInfo, VaultPath } from '../../core/ipc'
import { Workspace } from './workspace'

const NOTE = 'A.md' as VaultPath
const version = (text: string): NoteVersion => ({ text, hash: `#${text}` as ContentHash })
// Lets the Workspace finish what a keystroke or a timer started. setImmediate is not faked.
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

// In the order they happened: your keystrokes, and the saves main received.
type Event = { kind: 'key' | 'save'; at: number; text: string }

// A Workspace with NOTE open and a fake main that writes at once.
async function openNote(log: Event[]): Promise<Workspace> {
  let disk = version('a')
  const mote: Partial<MoteApi> = {
    // Workspace reads only the daily notes settings of the vault config.
    getVault: async () => ({
      dir: '/vault',
      entries: [{ path: NOTE, kind: 'note', ctime: 0, mtime: 0 }],
      config: { daily: { folder: '', format: 'YYYY-MM-DD' } } as VaultInfo['config']
    }),
    readNote: async () => disk,
    writeNote: async (_dir, _path, text, baseHash) => {
      log.push({ kind: 'save', at: Date.now(), text })
      if (baseHash !== disk.hash) return { ok: false, disk }
      disk = version(text)
      return { ok: true, hash: disk.hash }
    },
    backlinks: async () => [],
    onVaultChanged: () => () => {},
    onCloseRequested: () => () => {}
  }
  const stored = new Map<string, string>()
  Object.assign(globalThis, {
    window: {
      mote,
      setTimeout: (run: () => void, ms: number) => setTimeout(run, ms),
      clearTimeout: (id: number) => clearTimeout(id)
    },
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value)
    }
  })
  const ws = new Workspace()
  ws.connect()
  await settle()
  await ws.open(NOTE)
  return ws
}

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
})

afterAll(() => {
  vi.useRealTimers()
})

it('50640a4: while you type, a save starts within the max wait of the first unsaved keystroke, with the text typed by then', async () => {
  // The time before each keystroke, always shorter than the debounce, so it never fires.
  const gaps = fc.array(fc.integer({ min: 0, max: AUTOSAVE_DEBOUNCE_MS - 1 }), {
    minLength: 1,
    maxLength: 40,
    size: 'max'
  })
  await fc.assert(
    fc.asyncProperty(gaps, async (gaps) => {
      // A failed run can leave timers that would save into the next run's main.
      vi.clearAllTimers()
      const log: Event[] = []
      const ws = await openNote(log)
      const start = Date.now()
      let typed = 'a'
      for (const [i, gap] of gaps.entries()) {
        vi.advanceTimersByTime(gap)
        await settle()
        typed += i % 10
        log.push({ kind: 'key', at: Date.now(), text: typed })
        ws.edit(NOTE, typed)
      }
      vi.advanceTimersByTime(AUTOSAVE_MAX_WAIT_MS)
      await settle()

      // The first keystroke no save has taken yet, and the text as you last typed it.
      let unsaved: Event | null = null
      let typedNow = 'a'
      for (const event of log) {
        if (event.kind === 'key') {
          unsaved ??= event
          typedNow = event.text
          continue
        }
        const save = `the save at ${event.at - start} ms`
        if (!unsaved) throw new Error(`${save} had nothing to save`)
        expect(
          event.at - unsaved.at,
          `${save}, first unsaved keystroke at ${unsaved.at - start} ms`
        ).toBeLessThanOrEqual(AUTOSAVE_MAX_WAIT_MS)
        expect(event.text, save).toBe(typedNow)
        unsaved = null
      }
      expect(unsaved, 'a keystroke no save ever took').toBeNull()
    })
  )
})
