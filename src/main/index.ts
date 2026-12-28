import {
  app,
  shell,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeTheme,
  protocol,
  Menu,
  webContents,
  type IpcMainInvokeEvent,
  type WebContents
} from 'electron'
import { basename, join, resolve } from 'path'
import { hostname } from 'node:os'
import { lstat, readFile, realpath, stat } from 'node:fs/promises'
import { optimizer, is } from '@electron-toolkit/utils'
import { fileScheme } from '../core/fileUrl'
import {
  channels,
  parseVaultPath,
  type AiAskInput,
  type AiEvent,
  type AiKeySource,
  type AiSettingsView,
  type ContentHash,
  type CreateVaultInput,
  fontModes,
  nextFont,
  type FontMode,
  type RecentVault,
  type SyncAuthInput,
  type SyncAuthResult,
  type SyncSettingsView,
  type SyncStatusView,
  type ThemeSource,
  type ThemeState,
  type VaultInfo,
  type VaultPath
} from '../core/ipc'
import { serveFile } from './fileProtocol'
import { createMoteWindow } from './moteWindow'
import { isAllowedExternal } from '../core/linkDest'
import { Vault } from './vault'
import { createVaultFolder, locate } from './vaultFs'
import { openPath, showInFolder, trashPath } from './shellPaths'
import {
  clearLastVault,
  clearWeReadCache,
  getJournalHandler,
  openToken,
  readRecentVaults,
  readSettings,
  readWeReadCache,
  recordRecentVault,
  removeStoredRecentVault,
  sealToken,
  writeSettings,
  writeWeReadCache
} from './appData'
import type { AppSettings, SyncSettings } from './appData'
import { SyncController } from './syncController'
import { syncServerOf } from './syncServer'
import { authenticate, type AuthSession } from './syncAuth'
import { registerUpdaterIpc, Updater } from './updater'
import { buildApplicationMenu } from './menu'
import { setupCapture } from './capture'
import { WeReadService } from './weread'
import {
  aiBaseUrlOf,
  buildMessages,
  envKey,
  resolveAiKey,
  MAX_SOURCE_CHARS,
  streamChat,
  type Source
} from './ai'
import { dailyNotesIn, localDate, resolveScopePaths } from '../core/ai'

app.setName('mote')

// `npm run dev` runs node_modules' unsigned Electron. Reading the keychain from it makes macOS ask
// for the login password. So dev keeps its own settings and a fake keychain, and never reads the
// tokens the installed app sealed.
if (process.env['ELECTRON_RENDERER_URL']) {
  app.setPath('userData', join(app.getPath('appData'), 'mote-dev'))
  app.commandLine.appendSwitch('use-mock-keychain')
}

const windows = new Set<BrowserWindow>()
const vaults = new Map<string, Vault>()
const syncControllers = new Map<string, SyncController>()
const vaultDirByWebContentsId = new Map<number, string>()
const closingWindowIds = new Set<number>()
// When each window last took focus, by webContents id. 随手记 writes to the vault of the latest.
const focusedAt = new Map<number, number>()
let focusCount = 0
let choosingVault = false
let quitting = false
let capture: ReturnType<typeof setupCapture> | null = null

// Standard, so a mote-file URL has a host and a path. Secure, so the window's images and videos
// from it are not mixed content. Stream and supportFetchAPI allow video playback and streaming.
protocol.registerSchemesAsPrivileged([
  {
    scheme: fileScheme,
    privileges: {
      standard: true,
      secure: true,
      stream: true,
      supportFetchAPI: true,
      corsEnabled: true
    }
  }
])

function currentVault(dir: string): Vault {
  const v = vaults.get(dir)
  if (!v) throw new Error(`笔记库未打开: ${dir}`)
  return v
}

let currentFont: FontMode = 'kai'

const windowBackground = (): string => (nativeTheme.shouldUseDarkColors ? '#1c1b18' : '#fcfbf8')

const weRead = new WeReadService({
  readSettings,
  writeSettings,
  readCache: readWeReadCache,
  writeCache: writeWeReadCache,
  clearCache: clearWeReadCache,
  seal: sealToken,
  open: openToken,
  onChange: (view) => {
    for (const win of windows) {
      if (!win.isDestroyed()) win.webContents.send(channels.weReadChanged, view)
    }
  },
  onSettingsChange: (view) => {
    for (const win of windows) {
      if (!win.isDestroyed()) win.webContents.send(channels.weReadSettingsChanged, view)
    }
  }
})

// The windows showing a vault, the most recently focused first.
function windowsByFocus(): { win: BrowserWindow; dir: string }[] {
  return [...windows]
    .filter((win) => !win.isDestroyed() && vaultDirByWebContentsId.has(win.webContents.id))
    .map((win) => ({ win, dir: vaultDirByWebContentsId.get(win.webContents.id)! }))
    .sort(
      (a, b) =>
        (focusedAt.get(b.win.webContents.id) ?? 0) - (focusedAt.get(a.win.webContents.id) ?? 0)
    )
}

// 随手记 writes to the vault of the window you used last. With none, to the vault mote opened last.
async function captureVault(): Promise<Vault | null> {
  for (const { dir } of windowsByFocus()) {
    const vault = vaults.get(dir)
    if (vault) return vault
  }
  const last = await readSettings().then(
    (settings) => settings.lastVault,
    () => undefined
  )
  if (typeof last !== 'string' || !last) return null
  return getOrOpenVault(last).catch(() => null)
}

// Brings forward the vault's window, or opens one, and has it open today's daily note.
function openToday(vault: Vault): void {
  const shown = windowsByFocus().find(({ dir }) => dir === vault.dir)?.win
  if (shown) {
    if (shown.isMinimized()) shown.restore()
    shown.show()
    shown.focus()
    shown.webContents.send(channels.menuAction, 'open-today')
    return
  }
  void createWindow(vault.dir).then((win) =>
    win.once('ready-to-show', () => win.webContents.send(channels.menuAction, 'open-today'))
  )
}

async function getOrOpenVault(dir: string): Promise<Vault> {
  // The vault is keyed by its real path, as Vault.open resolves it, so every lookup agrees.
  const root = await realpath(resolve(dir)).catch(() => resolve(dir))
  const existing = vaults.get(root)
  if (existing) return existing
  const next = await Vault.open(
    root,
    (change) => {
      for (const [wcId, vDir] of vaultDirByWebContentsId.entries()) {
        if (vDir === change.dir) {
          const contents = webContents.fromId(wcId)
          if (contents && !contents.isDestroyed()) {
            contents.send(channels.vaultChanged, change)
          }
        }
      }
    },
    getJournalHandler(dir)
  )
  vaults.set(next.dir, next)
  void applySyncSettings(next.dir)
  return next
}

/**
 * One controller per open vault. Its status goes to the windows showing that vault, so a window
 * with another vault never shows this one's state.
 */
function syncControllerFor(dir: string): SyncController | null {
  const vault = vaults.get(dir)
  if (!vault) return null
  let controller = syncControllers.get(dir)
  if (!controller) {
    controller = new SyncController(
      vault,
      join(app.getPath('userData'), 'sync'),
      hostname(),
      basename(dir) || dir,
      (full) => trashPath(full)
    )
    controller.onStatus((status) => {
      for (const [wcId, vDir] of vaultDirByWebContentsId.entries()) {
        if (vDir !== dir) continue
        const contents = webContents.fromId(wcId)
        if (contents && !contents.isDestroyed()) {
          contents.send(channels.syncStatus, { ...status, dir })
        }
      }
    })
    syncControllers.set(dir, controller)
  }
  return controller
}

/** Starts, restarts or stops sync for one vault from what settings.json says. */
async function applySyncSettings(dir: string): Promise<SyncStatusView> {
  const controller = syncControllerFor(dir)
  if (!controller) return { state: 'unset', pending: 0 }
  const settings = await readSettings()
  const sync = settings.sync
  if (!sync) {
    await controller.apply(null)
    return controller.status()
  }
  const server = syncServerOf(settings.syncServerUrl)
  if (!server.ok) {
    await controller.apply(null)
    controller.fail(server.error)
    return controller.status()
  }
  const token = openToken(sync.tokenCipher)
  if (!token) {
    await controller.apply(null)
    controller.fail('设备令牌无法读取，请在偏好设置里重新填写')
    return controller.status()
  }
  await controller.apply({
    serverUrl: server.url,
    token,
    vaultId: sync.vaultId
  })
  return controller.status()
}

function syncView(sync?: SyncSettings): SyncSettingsView {
  if (!sync) return { hasToken: false }
  return { account: sync.account, vaultId: sync.vaultId, hasToken: true }
}

/** What the panel shows: who is signed in. */
async function currentSyncView(): Promise<SyncSettingsView> {
  const settings = await readSettings()
  return syncView(settings.sync)
}

function releaseVaultIfUnused(dir: string): void {
  if (Array.from(vaultDirByWebContentsId.values()).includes(dir)) return
  const oldV = vaults.get(dir)
  if (oldV) {
    oldV.close()
    vaults.delete(dir)
  }
  const oldSync = syncControllers.get(dir)
  if (oldSync) {
    syncControllers.delete(dir)
    void oldSync.stop()
  }
}

async function switchWindowVault(sender: WebContents, picked: string): Promise<VaultInfo | null> {
  const dir = await realpath(resolve(picked)).catch(() => resolve(picked))
  const dirStat = await stat(dir).catch(() => null)
  if (!dirStat || !dirStat.isDirectory()) {
    throw new Error('找不到该文件夹')
  }

  for (const [wcId, vDir] of vaultDirByWebContentsId.entries()) {
    if (vDir === dir && wcId !== sender.id) {
      const otherWin = BrowserWindow.getAllWindows().find((w) => w.webContents.id === wcId)
      if (otherWin && !otherWin.isDestroyed()) {
        otherWin.focus()
        return null
      }
    }
  }

  const next = await getOrOpenVault(dir)
  const oldDir = vaultDirByWebContentsId.get(sender.id)
  vaultDirByWebContentsId.set(sender.id, next.dir)

  try {
    await recordRecentVault(next.dir)
  } catch {
    // ignore settings write failure
  }

  if (oldDir && oldDir !== next.dir) {
    releaseVaultIfUnused(oldDir)
  }

  return next.info()
}

async function listRecentVaultsFor(senderId: number): Promise<RecentVault[]> {
  const stored = await readRecentVaults()
  return Promise.all(
    stored.map(async (item) => {
      const exists = await stat(item.dir).then(
        (s) => s.isDirectory(),
        () => false
      )
      const openInOtherWindow = Array.from(vaultDirByWebContentsId.entries()).some(
        ([wcId, vDir]) => vDir === item.dir && wcId !== senderId
      )
      return {
        dir: item.dir,
        name: item.name,
        lastOpenedAt: item.lastOpenedAt,
        exists,
        openInOtherWindow
      }
    })
  )
}

ipcMain.handle(channels.getVault, (event) => {
  const dir = vaultDirByWebContentsId.get(event.sender.id)
  if (dir) return vaults.get(dir)?.info() ?? null
  return null
})

ipcMain.handle(channels.chooseVault, async (event) => {
  const owner = BrowserWindow.fromWebContents(event.sender)
  if (!owner || choosingVault) return null
  choosingVault = true
  try {
    const currentDir = vaultDirByWebContentsId.get(event.sender.id)
    const choice = await dialog.showOpenDialog(owner, {
      title: '打开笔记库',
      defaultPath: currentDir,
      properties: ['openDirectory']
    })
    const picked = choice.filePaths[0]
    if (choice.canceled || !picked) return null
    return await switchWindowVault(event.sender, picked)
  } finally {
    choosingVault = false
  }
})

ipcMain.handle(channels.openVault, (_event, dir: string) => {
  return switchWindowVault(_event.sender, dir)
})

ipcMain.handle(channels.createVault, async (event, input: CreateVaultInput) => {
  const dir = await createVaultFolder(input.parentDir, input.name, input.seedWelcome)
  const opened = await switchWindowVault(event.sender, dir)
  if (!opened) throw new Error('无法打开新建的笔记库')
  return opened
})

ipcMain.handle(channels.closeVault, async (event) => {
  const oldDir = vaultDirByWebContentsId.get(event.sender.id)
  vaultDirByWebContentsId.delete(event.sender.id)
  if (oldDir) releaseVaultIfUnused(oldDir)
  try {
    await clearLastVault()
  } catch {
    // ignore settings write failure
  }
})

ipcMain.handle(channels.defaultVaultParentDir, () => app.getPath('documents'))

ipcMain.handle(channels.pickVaultParentDir, async (event) => {
  const owner = BrowserWindow.fromWebContents(event.sender)
  if (!owner || choosingVault) return null
  choosingVault = true
  try {
    const choice = await dialog.showOpenDialog(owner, {
      title: '选择保存位置',
      defaultPath: app.getPath('documents'),
      properties: ['openDirectory', 'createDirectory']
    })
    if (choice.canceled || !choice.filePaths[0]) return null
    return await realpath(choice.filePaths[0]).catch(() => choice.filePaths[0])
  } finally {
    choosingVault = false
  }
})

ipcMain.handle(channels.getRecentVaults, (event) => listRecentVaultsFor(event.sender.id))

ipcMain.handle(channels.removeRecentVault, async (event, dir: string) => {
  await removeStoredRecentVault(dir)
  return listRecentVaultsFor(event.sender.id)
})

ipcMain.handle(channels.newWindow, async (event, dir?: string) => {
  const targetDir = dir ?? vaultDirByWebContentsId.get(event.sender.id)
  await createWindow(targetDir)
})

ipcMain.handle(channels.getSyncSettings, currentSyncView)

/** Saves the session the service issued, starts sync, and says what the window should show. */
async function signIn(
  dir: string,
  serverUrl: string,
  session: AuthSession
): Promise<SyncAuthResult> {
  const controller = syncControllerFor(dir)
  if (!controller) return { ok: false, error: '笔记库未打开' }
  let tokenCipher: string
  try {
    tokenCipher = sealToken(session.token)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  await controller.apply({
    serverUrl,
    token: session.token,
    vaultId: session.vaultId
  })
  const next: SyncSettings = {
    tokenCipher,
    account: session.username,
    vaultId: controller.resolvedVaultId()
  }
  await writeSettings({ sync: next })
  const status = controller.status()
  if (status.state === 'error') {
    return { ok: false, error: status.lastError ?? '连不上同步服务' }
  }
  return { ok: true, settings: syncView(next), recoveryCode: session.recoveryCode }
}

/** The part every sign-in shares: find the service, call it, then connect. */
async function handleAuth(
  event: IpcMainInvokeEvent,
  input: SyncAuthInput,
  call: (target: { serverUrl: string }, value: SyncAuthInput) => Promise<AuthSession>
): Promise<SyncAuthResult> {
  const dir = vaultDirByWebContentsId.get(event.sender.id)
  if (!dir) return { ok: false, error: '先打开一个笔记库' }
  const server = syncServerOf((await readSettings()).syncServerUrl)
  if (!server.ok) return server
  if (!input.username.trim()) return { ok: false, error: '请填写用户名' }
  if (!input.password) return { ok: false, error: '请填写密码' }
  try {
    return await signIn(dir, server.url, await call({ serverUrl: server.url }, input))
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

ipcMain.handle(channels.syncLogin, (event, input: SyncAuthInput) =>
  handleAuth(event, input, (target, value) =>
    authenticate(target, {
      kind: 'login',
      username: value.username.trim(),
      password: value.password,
      deviceName: hostname()
    })
  )
)

ipcMain.handle(channels.syncRegister, (event, input: SyncAuthInput) =>
  handleAuth(event, input, (target, value) =>
    authenticate(target, {
      kind: 'register',
      username: value.username.trim(),
      password: value.password
    })
  )
)

ipcMain.handle(channels.syncRecover, (event, input: SyncAuthInput) =>
  handleAuth(event, input, (target, value) =>
    authenticate(target, {
      kind: 'recover',
      username: value.username.trim(),
      recoveryCode: value.recoveryCode?.trim() ?? '',
      password: value.password
    })
  )
)

ipcMain.handle(channels.clearSyncSettings, async (): Promise<SyncSettingsView> => {
  await writeSettings({ sync: undefined })
  await Promise.all([...syncControllers.values()].map((controller) => controller.apply(null)))
  return currentSyncView()
})

ipcMain.handle(
  channels.getSyncStatus,
  (_event, dir: string): SyncStatusView =>
    syncControllers.get(dir)?.status() ?? { state: 'unset', pending: 0 }
)

ipcMain.handle(channels.confirmSyncDeletions, (_event, dir: string) => {
  syncControllers.get(dir)?.confirmDeletions()
})

async function aiKey(settings: AppSettings): Promise<ReturnType<typeof resolveAiKey>> {
  const env = await envKey(process.env, app.isPackaged)
  const cipher = settings.ai?.keyCipher
  return resolveAiKey(env, cipher ? openToken(cipher) : null, settings.aiKeySource)
}

const aiView = async (): Promise<AiSettingsView> => (await aiKey(await readSettings())).view

async function changeAiSettings(
  update: Pick<AppSettings, 'ai' | 'aiKeySource'>
): Promise<AiSettingsView> {
  await writeSettings(update)
  const view = await aiView()
  for (const win of windows) {
    if (!win.isDestroyed()) win.webContents.send(channels.aiSettingsChanged, view)
  }
  return view
}

ipcMain.handle(channels.getAiSettings, aiView)

ipcMain.handle(channels.setAiKey, (_event, key: string) => {
  const clean = key.trim()
  if (!clean) throw new Error('请输入 API key')
  return changeAiSettings({ ai: { keyCipher: sealToken(clean) }, aiKeySource: 'saved' })
})

ipcMain.handle(channels.selectAiKey, async (_event, source: AiKeySource) => {
  const view = await aiView()
  if (!(source === 'env' && view.hasEnv) && !(source === 'saved' && view.hasSaved)) {
    throw new Error('所选 API key 不可用')
  }
  return changeAiSettings({ aiKeySource: source })
})

ipcMain.handle(channels.clearAiKey, () =>
  changeAiSettings({ ai: undefined, aiKeySource: undefined })
)

ipcMain.handle(channels.listTags, (_event, dir: string) => currentVault(dir).listTags())

// Answers being streamed, by the id the window chose, so the window can stop one.
const aiRuns = new Map<string, AbortController>()

// Every outcome, failures included, reaches the window as an event, so it has one path to show.
ipcMain.handle(channels.aiAsk, async (event, input: AiAskInput): Promise<void> => {
  const { sender } = event
  const id = String(input.id)
  const emit = (next: AiEvent): void => {
    if (!sender.isDestroyed()) sender.send(channels.aiEvent, next)
  }
  const fail = (message: string): void => emit({ id, kind: 'error', message })

  const settings = await readSettings()
  const { key } = await aiKey(settings)
  if (!key) return fail('请在偏好设置的助手页填写 DeepSeek API key')
  const base = aiBaseUrlOf(settings.aiBaseUrl)
  if (!base.ok) return fail(base.error)

  let sources: Source[]
  const { scope } = input
  if (scope.kind === 'note') {
    sources = [{ path: parseVaultPath(scope.path), text: String(scope.text) }]
  } else if (scope.kind === 'daily') {
    const vault = currentVault(input.dir)
    const { entries, config } = vault.info()
    const notes = entries.filter((e) => e.kind === 'note').map((e) => e.path)
    sources = await vault.noteTexts(
      dailyNotesIn(notes, config.daily.folder, String(scope.from), String(scope.to))
    )
    if (!sources.length) return fail('这段时间没有日记')
  } else {
    const vault = currentVault(input.dir)
    const { entries, config } = vault.info()
    const notes = entries.filter((e) => e.kind === 'note').map((e) => e.path)
    const items = scope.items.map((item) => {
      if (item.kind === 'note' || item.kind === 'folder') {
        return { ...item, path: parseVaultPath(item.path) }
      }
      return item
    })
    const tagged = new Map<string, VaultPath[]>()
    for (const item of items)
      if (item.kind === 'tag') tagged.set(item.tag, await vault.notesWithTag(String(item.tag)))
    const paths = resolveScopePaths({
      items,
      notes,
      dailyFolder: config.daily.folder,
      notesWithTag: (tag) => tagged.get(tag) ?? []
    })
    const live = scope.openNote
      ? { path: parseVaultPath(scope.openNote.path), text: String(scope.openNote.text) }
      : null
    sources = (await vault.noteTexts(paths)).map((s) =>
      live && s.path === live.path ? { path: s.path, text: live.text } : s
    )
    if (!sources.length) return fail('所选范围内没有笔记')
  }
  const chars = sources.reduce((sum, s) => sum + s.text.length, 0)
  if (chars > MAX_SOURCE_CHARS) {
    return fail(`选中的笔记共 ${chars.toLocaleString('en-US')} 字，超过上限，缩小范围再试`)
  }

  const controller = new AbortController()
  aiRuns.set(id, controller)
  sender.once('destroyed', () => controller.abort())
  emit({
    id,
    kind: 'sources',
    sources: sources.map((s) => ({ path: s.path, chars: s.text.length }))
  })
  streamChat({
    baseUrl: base.url,
    key,
    messages: buildMessages(sources, input.messages, localDate(new Date())),
    signal: controller.signal,
    onDelta: (text) => emit({ id, kind: 'delta', text })
  })
    .then(() => emit({ id, kind: 'done' }))
    .catch((error: unknown) => {
      // A stop keeps what arrived so far.
      if (controller.signal.aborted) emit({ id, kind: 'done' })
      else fail(error instanceof Error ? error.message : String(error))
    })
    .finally(() => aiRuns.delete(id))
})

ipcMain.on(channels.aiCancel, (_event, id: string) => aiRuns.get(String(id))?.abort())

ipcMain.handle(channels.readNote, (_event, dir: string, path: VaultPath) =>
  currentVault(dir).readNote(path)
)
ipcMain.handle(
  channels.writeNote,
  (_event, dir: string, path: VaultPath, text: string, baseHash: ContentHash | null) =>
    currentVault(dir).writeNote(path, text, baseHash)
)
ipcMain.handle(channels.backlinks, (_event, dir: string, path: VaultPath) =>
  currentVault(dir).backlinks(path)
)
ipcMain.handle(channels.search, (_event, dir: string, query: string, limit: number) =>
  currentVault(dir).search(query, limit)
)
ipcMain.handle(channels.openWithDefaultApp, async (_event, dir: string, path: VaultPath) => {
  const file = await currentVault(dir).filePath(path)
  if (!(await lstat(file)).isFile()) throw new Error('无法打开该文件')
  const error = await openPath(file)
  if (error) throw new Error(error)
})
ipcMain.handle(
  channels.saveAttachment,
  (_event, dir: string, notePath: VaultPath, fileName: string, data: Uint8Array) =>
    currentVault(dir).saveAttachment(notePath, fileName, Buffer.from(data))
)
ipcMain.handle(channels.chooseAndSaveImage, async (event, dir: string, notePath: VaultPath) => {
  const win = BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getFocusedWindow()
  if (!win) return null
  const result = await dialog.showOpenDialog(win, {
    title: '插入图片',
    properties: ['openFile'],
    filters: [
      {
        name: '图片',
        extensions: ['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp', 'avif']
      }
    ]
  })
  if (result.canceled || result.filePaths.length === 0) return null
  const filePath = result.filePaths[0]
  const fileName = basename(filePath)
  const data = await readFile(filePath)
  return currentVault(dir).saveAttachment(notePath, fileName, data)
})
ipcMain.handle(channels.createNote, (_event, dir: string, path: VaultPath) =>
  currentVault(dir).createNote(path)
)
ipcMain.handle(
  channels.createNoteInVault,
  (_event, dir: string, parentFolder?: VaultPath, initialName?: string) =>
    currentVault(dir).createNoteInVault(parentFolder, initialName)
)
ipcMain.handle(
  channels.createFolder,
  (_event, dir: string, parentFolder?: VaultPath, initialName?: string) =>
    currentVault(dir).createFolder(parentFolder, initialName)
)
ipcMain.handle(channels.deleteEntry, async (_event, dir: string, path: VaultPath) => {
  await currentVault(dir).trash(path, (full) => trashPath(full))
})
ipcMain.handle(channels.showInFolder, async (_event, dir: string, path?: VaultPath) => {
  const v = currentVault(dir)
  if (!path) {
    await openPath(await locate(v.dir, ''))
    return
  }
  showInFolder(await v.filePath(path))
})
ipcMain.handle(
  channels.renameOrMove,
  (_event, dir: string, from: VaultPath, to: VaultPath, updateLinks: boolean) =>
    currentVault(dir).renameOrMove(from, to, updateLinks, getJournalHandler(dir))
)
ipcMain.handle(channels.countInboundLinks, (_event, dir: string, path: VaultPath) =>
  currentVault(dir).countInboundLinks(path)
)
ipcMain.handle(channels.getWeRead, () => weRead.view())
ipcMain.handle(channels.refreshWeRead, () => weRead.refresh())
ipcMain.handle(channels.getWeReadBook, (_event, bookId: string) =>
  weRead.bookDetail(String(bookId))
)
ipcMain.handle(channels.getWeReadSettings, () => weRead.settingsView())
ipcMain.handle(channels.setWeReadKey, (_event, key: string) => weRead.setKey(key))
ipcMain.handle(channels.clearWeReadKey, () => weRead.clearKey())

ipcMain.handle(channels.openExternal, async (_event, url: string) => {
  if (typeof url !== 'string' || !isAllowedExternal(url)) throw new Error('无法打开该地址')
  await shell.openExternal(url)
})

function themeState(): ThemeState {
  return { source: nativeTheme.themeSource, shouldUseDarkColors: nativeTheme.shouldUseDarkColors }
}

function publishTheme(): void {
  for (const win of windows) {
    if (win.isDestroyed()) continue
    win.setBackgroundColor(windowBackground())
    win.webContents.send(channels.themeChanged, themeState())
  }
}

async function setTheme(theme: ThemeSource): Promise<ThemeState> {
  await writeSettings({ theme })
  const before = nativeTheme.shouldUseDarkColors
  nativeTheme.themeSource = theme
  // Electron only emits "updated" when the effective appearance changes.
  if (before === nativeTheme.shouldUseDarkColors) publishTheme()
  return themeState()
}

ipcMain.handle(channels.getTheme, themeState)
ipcMain.handle(channels.setTheme, (_event, theme: ThemeSource) => setTheme(theme))
ipcMain.handle(channels.toggleTheme, () =>
  setTheme(nativeTheme.shouldUseDarkColors ? 'light' : 'dark')
)

ipcMain.handle(channels.getFont, (): FontMode => currentFont)

ipcMain.handle(channels.setFont, async (_event, font: FontMode): Promise<FontMode> => {
  currentFont = font
  await writeSettings({ font })
  for (const win of windows) {
    if (!win.isDestroyed()) win.webContents.send(channels.fontChanged, currentFont)
  }
  return currentFont
})

ipcMain.handle(channels.toggleFont, async (): Promise<FontMode> => {
  currentFont = nextFont(currentFont)
  await writeSettings({ font: currentFont })
  for (const win of windows) {
    if (!win.isDestroyed()) win.webContents.send(channels.fontChanged, currentFont)
  }
  return currentFont
})

ipcMain.on(channels.respondToClose, (event, ready: boolean) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  if (!win || !closingWindowIds.has(win.id)) return
  closingWindowIds.delete(win.id)
  if (ready) {
    win.destroy()
  } else {
    quitting = false
  }
})

app.on('before-quit', (event) => {
  quitting = true
  for (const controller of syncControllers.values()) void controller.stop()
  if (windows.size === 0) return
  event.preventDefault()
  for (const win of windows) {
    if (!win.isDestroyed()) win.close()
  }
})

async function createWindow(targetVaultDir?: string): Promise<BrowserWindow> {
  let initialVaultDir = targetVaultDir
  if (!initialVaultDir && vaults.size === 0) {
    try {
      const settings = await readSettings()
      if (typeof settings.lastVault === 'string') {
        initialVaultDir = settings.lastVault
      }
    } catch {
      // ignore
    }
  }

  if (initialVaultDir) {
    try {
      const opened = await getOrOpenVault(initialVaultDir)
      initialVaultDir = opened.dir
      void recordRecentVault(opened.dir).catch(() => {})
    } catch {
      initialVaultDir = undefined
    }
  }

  const mainWindow = createMoteWindow({
    title: 'mote',
    width: 1200,
    height: 800,
    show: false,
    backgroundColor: windowBackground(),
    titleBarStyle: 'hiddenInset',
    // The 16px button frames centered on the 44px strip that holds the tabs and the sidebar
    // toggle. hiddenInset alone puts them 3px higher.
    trafficLightPosition: { x: 12, y: 14 },
    plugins: true
  })

  const windowId = mainWindow.id
  const webContentsId = mainWindow.webContents.id

  windows.add(mainWindow)
  if (initialVaultDir) {
    vaultDirByWebContentsId.set(webContentsId, initialVaultDir)
  }
  mainWindow.on('focus', () => focusedAt.set(webContentsId, ++focusCount))

  mainWindow.on('close', (event) => {
    if (
      mainWindow.isDestroyed() ||
      mainWindow.webContents.isCrashed() ||
      mainWindow.webContents.isLoadingMainFrame()
    )
      return
    if (closingWindowIds.has(windowId)) return
    event.preventDefault()
    closingWindowIds.add(windowId)
    mainWindow.webContents.send(channels.closeRequested)
  })

  mainWindow.on('closed', () => {
    closingWindowIds.delete(windowId)
    windows.delete(mainWindow)
    focusedAt.delete(webContentsId)
    const dir = vaultDirByWebContentsId.get(webContentsId)
    vaultDirByWebContentsId.delete(webContentsId)
    if (dir) releaseVaultIfUnused(dir)
    // The hidden panel is a window too. Without this, mote would no longer quit with its last window.
    if (windows.size === 0) {
      capture?.close()
      capture = null
    }
    if (quitting && windows.size === 0) app.quit()
  })

  mainWindow.on('ready-to-show', () => mainWindow.show())
  const sendFullScreen = (): void =>
    mainWindow.webContents.send(channels.fullScreenChanged, mainWindow.isFullScreen())
  mainWindow.on('enter-full-screen', sendFullScreen)
  mainWindow.on('leave-full-screen', sendFullScreen)
  mainWindow.webContents.on('did-finish-load', sendFullScreen)

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return mainWindow
}

app.whenReady().then(async () => {
  let defaultDir: string | undefined
  try {
    const settings = await readSettings()
    if (typeof settings.lastVault === 'string') defaultDir = settings.lastVault
    if (settings.theme === 'light' || settings.theme === 'dark' || settings.theme === 'system') {
      nativeTheme.themeSource = settings.theme
    }
    if (settings.font && fontModes.includes(settings.font)) {
      currentFont = settings.font
    }
  } catch {
    // An unavailable vault can be selected again in the window.
  }
  Menu.setApplicationMenu(
    buildApplicationMenu({
      onCreateWindow: (targetWin) => {
        const win =
          (targetWin instanceof BrowserWindow ? targetWin : null) ??
          BrowserWindow.getFocusedWindow()
        const targetDir = win ? vaultDirByWebContentsId.get(win.webContents.id) : undefined
        void createWindow(targetDir)
      },
      onQuickCapture: () => capture?.toggle(),
      pickVaultWindow: (targetWin) => {
        const focused = BrowserWindow.getFocusedWindow()
        if (focused && windows.has(focused)) return focused
        if (targetWin instanceof BrowserWindow && windows.has(targetWin)) return targetWin
        return windowsByFocus()[0]?.win ?? null
      }
    })
  )
  capture = setupCapture({
    pickVault: captureVault,
    openToday,
    background: windowBackground
  })
  registerUpdaterIpc()
  protocol.handle(fileScheme, (request) => {
    const focused = BrowserWindow.getFocusedWindow()
    const focusedVaultDir = focused
      ? vaultDirByWebContentsId.get(focused.webContents.id)
      : undefined
    const focusedVault = focusedVaultDir ? vaults.get(focusedVaultDir) : undefined
    const list: Vault[] = []
    if (focusedVault) list.push(focusedVault)
    for (const v of vaults.values()) {
      if (v !== focusedVault) list.push(v)
    }
    return serveFile(list, request)
  })
  app.on('browser-window-created', (_, window) => optimizer.watchWindowShortcuts(window))
  nativeTheme.on('updated', publishTheme)
  await createWindow(defaultDir)
  // Only a packaged app can install an update. Dev and e2e builds must not reach the network.
  if (app.isPackaged)
    setTimeout(() => {
      void Updater.getInstance().checkForUpdates()
    }, 3000)
  app.on('activate', () => {
    if (windows.size > 0) return
    void createWindow()
  })
})
