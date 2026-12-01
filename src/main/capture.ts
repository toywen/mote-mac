import {
  app,
  BrowserWindow,
  globalShortcut,
  ipcMain,
  nativeImage,
  nativeTheme,
  screen,
  Tray,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type WebContents
} from 'electron'
import { join } from 'path'
import { is } from '@electron-toolkit/utils'
import { captureTarget, captureWhere } from '../core/capture'
import { channels, type CaptureInput, type CaptureResult, type CaptureTarget } from '../core/ipc'
import type { Vault } from './vault'

const SHORTCUT = 'Control+Alt+N'
const WIDTH = 560
// How far down the display the panel's top sits, as a share of the work area's height.
const TOP = 0.2
// When the panel does not report its height by then, it shows at the height it has.
const SHOW_TIMEOUT_MS = 400

export type CaptureHost = {
  // The vault a capture goes to, or null when mote has none to offer.
  pickVault(): Promise<Vault | null>
  // Brings the vault's window forward and has it open today's daily note.
  openToday(vault: Vault): void
  // The guards every mote window gets, so the panel shows only mote's own page.
  guard(contents: WebContents): void
  background(): string
}

/**
 * 随手记: a small panel that adds a paragraph to today's daily note from any app. A global
 * shortcut, a menu-bar item and a menu item toggle it. It is a non-activating panel, so showing it
 * leaves the app you are in where it is.
 */
export function setupCapture(host: CaptureHost): { toggle(): void; close(): void } {
  let panel: BrowserWindow | null = null
  let tray: Tray | null = null
  let place = { x: 0, y: 0, height: 120 }
  let showing = false
  let showTimer: NodeJS.Timeout | undefined
  // Clicking the menu-bar item takes focus from the panel first, which hides it. The click that
  // follows must not show it again.
  let hiddenAt = 0
  // The vault and day of the last target the panel asked for. A capture writes there, so the
  // day the panel names is the day it writes to.
  let target: { vault: Vault; day: Date } | null = null
  // macOS shows a window of a hidden app only by unhiding the whole app, so the panel brings back
  // the windows you hid with Cmd+H. Hiding the panel hides them again, unless you went to one.
  let hideAppAfter = false

  const create = (): BrowserWindow => {
    const win = new BrowserWindow({
      type: 'panel',
      title: '随手记',
      width: WIDTH,
      height: place.height,
      show: false,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      hiddenInMissionControl: true,
      backgroundColor: host.background(),
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    })
    host.guard(win.webContents)
    win.on('blur', () => {
      if (!win.isVisible()) return
      hiddenAt = Date.now()
      hide()
    })
    win.on('closed', () => {
      if (panel === win) panel = null
      showing = false
    })
    if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
      void win.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/capture.html`)
    } else {
      void win.loadFile(join(__dirname, '../renderer/capture.html'))
    }
    return win
  }

  const reveal = (): void => {
    clearTimeout(showTimer)
    if (!showing || !panel) return
    showing = false
    panel.setBounds({ x: place.x, y: place.y, width: WIDTH, height: place.height })
    panel.showInactive()
    panel.focus()
  }

  // Asks the panel to load its target. It reports its height, and then it shows.
  const show = (): void => {
    panel ??= create()
    hideAppAfter = process.platform === 'darwin' && app.isHidden()
    const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    place = {
      ...place,
      x: Math.round(workArea.x + (workArea.width - WIDTH) / 2),
      y: Math.round(workArea.y + workArea.height * TOP)
    }
    showing = true
    clearTimeout(showTimer)
    showTimer = setTimeout(reveal, SHOW_TIMEOUT_MS)
    // A panel still loading asks for its target as it starts.
    if (!panel.webContents.isLoading()) panel.webContents.send(channels.captureShown)
  }

  const hide = (): void => {
    showing = false
    clearTimeout(showTimer)
    if (panel?.isVisible()) panel.hide()
    if (!hideAppAfter) return
    hideAppAfter = false
    // The window you clicked takes focus a moment after the panel loses it.
    setTimeout(() => {
      if (!BrowserWindow.getFocusedWindow() && !app.isHidden()) app.hide()
    }, 100)
  }

  const toggle = (): void => {
    if (panel?.isVisible()) hide()
    else if (!showing) show()
  }

  const fromPanel = (event: IpcMainEvent | IpcMainInvokeEvent): boolean =>
    panel !== null && event.sender === panel.webContents

  ipcMain.handle(channels.captureTarget, async (event): Promise<CaptureTarget> => {
    if (!fromPanel(event)) throw new Error('只有随手记能用')
    const vault = await host.pickVault()
    if (!vault) {
      target = null
      return { ok: false, error: '先在 mote 里打开一个笔记库' }
    }
    const day = new Date()
    target = { vault, day }
    return captureTarget(vault, day)
  })

  ipcMain.handle(channels.capture, async (event, input: CaptureInput): Promise<CaptureResult> => {
    if (!fromPanel(event)) throw new Error('只有随手记能用')
    if (!target) return { ok: false, error: '先在 mote 里打开一个笔记库' }
    const { vault, day } = target
    const heading = typeof input.heading === 'string' ? input.heading : null
    try {
      const result = await vault.addToDaily(day, heading, String(input.text))
      if (!result.ok) return result
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
    if (input.open === true) {
      hideAppAfter = false
      hide()
      host.openToday(vault)
    }
    return { ok: true, where: captureWhere(day, heading) }
  })

  ipcMain.on(channels.hideCapture, (event) => {
    if (fromPanel(event)) hide()
  })

  ipcMain.on(channels.fitCapture, (event, height: number) => {
    if (!fromPanel(event) || !panel) return
    const fitted = Math.min(480, Math.max(48, Math.ceil(Number(height) || 0)))
    place = { ...place, height: fitted }
    if (panel.isVisible()) panel.setBounds({ x: place.x, y: place.y, width: WIDTH, height: fitted })
    reveal()
  })

  nativeTheme.on('updated', () => panel?.setBackgroundColor(host.background()))

  // The menu-bar item is the character 墨, drawn as the item's title, with no image.
  tray = new Tray(nativeImage.createEmpty())
  tray.setTitle('墨')
  tray.setToolTip('随手记（⌃⌥N）')
  tray.on('click', () => {
    if (!panel?.isVisible() && Date.now() - hiddenAt < 300) return
    toggle()
  })

  app.on('will-quit', () => globalShortcut.unregister(SHORTCUT))
  if (!globalShortcut.register(SHORTCUT, toggle)) {
    console.warn(`随手记：快捷键 ${SHORTCUT} 已被别的程序占用，用菜单栏的「墨」或「文件 › 随手记」`)
  }

  return {
    toggle,
    // Lets mote quit as before when its last window closes.
    close: () => {
      globalShortcut.unregister(SHORTCUT)
      tray?.destroy()
      tray = null
      panel?.destroy()
      panel = null
    }
  }
}
