import { describe, expect, it } from 'vitest'
import type { WebContents } from 'electron'
import { installNavigationGuards } from './navigation.ts'

type Handler = (...args: never[]) => void

function fakeContents(url: string): {
  contents: WebContents
  openWindow: (url: string) => { action: string }
  navigate: (url: string) => boolean
  frameNavigate: (url: string, isMainFrame: boolean) => boolean
} {
  let openHandler: ((details: { url: string }) => { action: string }) | undefined
  const handlers = new Map<string, Handler>()
  const contents = {
    setWindowOpenHandler(handler: (details: { url: string }) => { action: string }) {
      openHandler = handler
    },
    on(event: string, handler: Handler) {
      handlers.set(event, handler)
      return contents
    },
    getURL: () => url
  }
  return {
    contents: contents as unknown as WebContents,
    openWindow: (target) => openHandler!({ url: target }),
    navigate: (target) => {
      let prevented = false
      const handler = handlers.get('will-navigate') as (event: unknown, url: string) => void
      handler({ preventDefault: () => (prevented = true) }, target)
      return prevented
    },
    frameNavigate: (target, isMainFrame) => {
      let prevented = false
      const handler = handlers.get('will-frame-navigate') as (event: {
        isMainFrame: boolean
        url: string
        preventDefault: () => void
      }) => void
      handler({ isMainFrame, url: target, preventDefault: () => (prevented = true) })
      return prevented
    }
  }
}

describe('navigation guards every mote window gets', () => {
  it('hands only http, https and mailto links from window.open to the system', () => {
    const { contents, openWindow } = fakeContents('file:///mote/index.html')
    const opened: string[] = []
    installNavigationGuards(contents, (url) => opened.push(url))

    expect(openWindow('https://example.com/a').action).toBe('deny')
    expect(openWindow('http://example.com').action).toBe('deny')
    expect(openWindow('mailto:a@example.com').action).toBe('deny')
    for (const bad of [
      'file:///etc/passwd',
      'data:text/html,<script>1</script>',
      'javascript:alert(1)',
      'about:blank',
      'mote-file://vault/note.md',
      'not a url'
    ]) {
      expect(openWindow(bad).action).toBe('deny')
    }
    expect(opened).toEqual(['https://example.com/a', 'http://example.com', 'mailto:a@example.com'])
  })

  it('cancels every main-frame navigation away from the page, keeping hash links', () => {
    const { contents, navigate } = fakeContents('file:///mote/index.html')
    installNavigationGuards(contents, () => {})
    expect(navigate('file:///mote/index.html')).toBe(false)
    expect(navigate('file:///mote/index.html#heading')).toBe(false)
    for (const target of [
      'file:///etc/passwd',
      'https://example.com',
      'about:blank',
      'data:text/html,hi',
      'mote-file://vault/note.md'
    ]) {
      expect(navigate(target)).toBe(true)
    }
  })

  it('keeps mote-file frames and sends allowed external frames to the system browser', () => {
    const { contents, frameNavigate } = fakeContents('file:///mote/index.html')
    const opened: string[] = []
    installNavigationGuards(contents, (url) => opened.push(url))
    expect(frameNavigate('mote-file://vault/image.png', false)).toBe(false)
    expect(frameNavigate('https://example.com', false)).toBe(true)
    expect(opened).toEqual(['https://example.com'])
    expect(frameNavigate('https://example.com', true)).toBe(false)
  })
})
