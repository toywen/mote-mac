// @vitest-environment node
import { beforeAll, describe, expect, it, vi } from 'vitest'

// Preload exposes the bridge on import. The navigation listener is what this test checks.
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: () => {} },
  ipcRenderer: { invoke: () => {}, on: () => {}, off: () => {}, send: () => {} }
}))

let onNavigate: ((event: { destination: { url: string }; preventDefault(): void }) => void) | null

beforeAll(async () => {
  const listeners = new Map<string, (event: unknown) => void>()
  Object.assign(globalThis, {
    navigation: {
      addEventListener: (name: string, listener: (event: unknown) => void) =>
        listeners.set(name, listener)
    }
  })
  await import('./index.ts')
  onNavigate = (listeners.get('navigate') as typeof onNavigate | undefined) ?? null
})

function navigate(url: string): boolean {
  let prevented = false
  onNavigate!({ destination: { url }, preventDefault: () => (prevented = true) })
  return prevented
}

describe('preload page navigation guard', () => {
  it('bbc644b: cancels about: navigations, which main receives no will-navigate for', () => {
    expect(onNavigate).not.toBeNull()
    expect(navigate('about:blank')).toBe(true)
    expect(navigate('about:srcdoc')).toBe(true)
    expect(navigate('file:///mote/index.html')).toBe(false)
    expect(navigate('mote-file://vault/note.md')).toBe(false)
    expect(navigate('https://example.com')).toBe(false)
  })
})
