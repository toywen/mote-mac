import { BrowserWindow, shell, type BrowserWindowConstructorOptions } from 'electron'
import { join } from 'node:path'
import { installNavigationGuards } from './navigation'

// The only place mote makes a BrowserWindow. Every window gets the same preload, the isolation
// flags and the navigation guard, so a new window cannot forget one. Callers may set the
// window's own options, but not its webPreferences.
export type MoteWindowOptions = Omit<BrowserWindowConstructorOptions, 'webPreferences'> & {
  plugins?: boolean
}

export function createMoteWindow(options: MoteWindowOptions): BrowserWindow {
  const { plugins, ...rest } = options
  // Tests set MOTE_E2E_OFFSCREEN (tests/e2e/app.ts) so their windows never take over the
  // screen being used beside them: fully transparent, parked off-screen (macOS clamps the
  // position to the nearest display edge; the opacity hides the sliver). Clicks, keyboard
  // and screenshots keep working at opacity 0; minimized or hidden windows time out
  // screenshots instead. Set it to 0 to watch the tests run.
  const offscreen = process.env['MOTE_E2E_OFFSCREEN'] === '1'
  const win = new BrowserWindow({
    ...rest,
    ...(offscreen ? { x: -10000, y: -10000, opacity: 0 } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      ...(plugins === undefined ? {} : { plugins })
    }
  })
  installNavigationGuards(win.webContents, (url) => void shell.openExternal(url))
  return win
}
