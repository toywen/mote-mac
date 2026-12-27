import type { WebContents } from 'electron'
import { isAllowedExternal } from '../core/linkDest'

// A window shows only mote's own pages, since a page it navigates to would get window.mote.
// Every BrowserWindow gets these guards through createMoteWindow, the only place that makes one.
export type OpenExternal = (url: string) => void

export function installNavigationGuards(contents: WebContents, openExternal: OpenExternal): void {
  contents.setWindowOpenHandler((details) => {
    if (isAllowedExternal(details.url)) openExternal(details.url)
    return { action: 'deny' }
  })
  contents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame) return
    const url = event.url
    if (url.startsWith('mote-file:')) return
    if (isAllowedExternal(url)) {
      event.preventDefault()
      openExternal(url)
    }
  })
  contents.on('will-navigate', (event, url) => {
    if (url.split('#')[0] !== contents.getURL().split('#')[0]) event.preventDefault()
  })
}
