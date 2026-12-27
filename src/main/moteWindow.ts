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
  const win = new BrowserWindow({
    ...rest,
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
