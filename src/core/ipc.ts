import type { UpdateStatus } from './updaterTypes.js'

export type VaultPath = string & { readonly __brand: 'VaultPath' }
export type ContentHash = string & { readonly __brand: 'ContentHash' }

export function parseVaultPath(path: string): VaultPath {
  if (!path || path.includes('\0')) {
    throw new Error('无效的笔记库路径')
  }
  const parts = path.split('/')
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (!part) throw new Error('无效的笔记库路径')
    if (part.startsWith('.')) {
      if (i === 0 && part === '.mote' && parts.length > 1 && parts[1] === 'attachments') {
        continue
      }
      if (i === 1 && parts[0] === '.mote' && part === 'attachments') {
        continue
      }
      throw new Error('无效的笔记库路径')
    }
  }
  return path as VaultPath
}

// A file's times from the file system, in whole milliseconds, read the way Obsidian reads them.
// ctime is the birth time, not the Unix ctime.
export type FileTimes = { ctime: number; mtime: number }

// Main reads a file's times from the file system and is their only writer.
export type VaultEntry =
  | ({ path: VaultPath; kind: 'folder' } & FileTimes)
  | ({ path: VaultPath; kind: 'note' | 'file' } & FileTimes)

export type VaultConfig = {
  useMarkdownLinks: boolean
  newLinkFormat: 'shortest' | 'relative' | 'absolute'
  alwaysUpdateLinks: boolean
  newFileLocation: 'root' | 'current' | 'folder'
  newFileFolderPath: string
  attachmentFolderPath: string
  daily: { folder: string; format: string }
}

export type VaultInfo = {
  dir: string
  config: VaultConfig
  entries: VaultEntry[]
}

export type RecentVault = {
  dir: string
  name: string
  lastOpenedAt: number
  exists: boolean
  openInOtherWindow: boolean
}

export type CreateVaultInput = {
  parentDir: string
  name: string
  seedWelcome: boolean
}

export type NoteVersion = { text: string; hash: ContentHash }

export type WriteResult = { ok: true; hash: ContentHash } | { ok: false; disk: NoteVersion | null }

// A place in a note's normalized text (see sourceText), with the line around it for display.
export type Hit = {
  path: VaultPath
  from: number
  to: number
  preview: { text: string; from: number; to: number }
}

// Hits in one note. count can exceed hits.length when hits were left out.
export type HitGroup = { path: VaultPath; count: number; hits: Hit[] }

// Notes that match a search. Only the first groups carry hits; count is that note's body
// matches, total and notes cover every matching note.
export type SearchResult = {
  groups: HitGroup[]
  total: number
  notes: number
}

// One path that a rename or move changed. A folder's rename lists every entry under it.
export type Renamed = { from: VaultPath; to: VaultPath }

export type VaultChange = {
  dir: string
  entries?: VaultEntry[]
  changed: VaultPath[]
  removed: VaultPath[]
  // Set when the change is a rename or move. removed and changed also list the paths.
  renamed?: Renamed[]
}

export type ThemeSource = 'system' | 'light' | 'dark'
export type ThemeState = {
  source: ThemeSource
  shouldUseDarkColors: boolean
}

export type FontMode = 'kai' | 'song' | 'hei'

// The body font cycles in this order. Kai is the default.
export const fontModes: readonly FontMode[] = ['kai', 'song', 'hei']

export function nextFont(font: FontMode): FontMode {
  return fontModes[(fontModes.indexOf(font) + 1) % fontModes.length]
}

// Sync settings as the window sees them. The device token stays in main, encrypted at rest.
export type SyncSettingsView = {
  /** The signed-in account's username. Absent before the first sign-in. */
  account?: string
  vaultId?: string
  hasToken: boolean
}

export type SyncStatusView = {
  state: 'unset' | 'idle' | 'syncing' | 'offline' | 'error' | 'blocked'
  pending: number
  lastSyncAt?: number
  lastError?: string
}

// Which vault a status is about. A window only shows the status of its own vault.
export type SyncStatusEvent = SyncStatusView & { dir: string }

// A sign-in, a sign-up or a password reset. The window never sees the device token.
export type SyncAuthInput = {
  username: string
  password: string
  /** Only for a reset. */
  recoveryCode?: string
}

export type SyncAuthResult =
  | {
      ok: true
      settings: SyncSettingsView
      /** Returned once by a registration or a reset; the user has to write it down. */
      recoveryCode?: string
    }
  | { ok: false; error: string }

// One unit in a composable assistant selection: a note, a folder, a tag, a daily range, or
// the whole vault.
export type AiScopeItem =
  | { kind: 'note'; path: VaultPath }
  | { kind: 'folder'; path: VaultPath }
  | { kind: 'tag'; tag: string }
  | { kind: 'daily'; from: string; to: string }
  | { kind: 'vault' }

// What the assistant reads. An open note's live editor text can be attached so main uses it
// instead of stale disk text when that note is part of the scope.
export type AiScope =
  | { kind: 'note'; path: VaultPath; text: string }
  | { kind: 'daily'; from: string; to: string }
  | { kind: 'pick'; items: AiScopeItem[]; openNote?: { path: VaultPath; text: string } }

export type AiTagSummary = { tag: string; count: number }

export type AiMessage = { role: 'user' | 'assistant'; content: string }

export type AiAskInput = {
  /** Chosen by the window. Every event of this answer carries it. */
  id: string
  dir: string
  scope: AiScope
  /** The conversation so far, ending with the new question. */
  messages: AiMessage[]
}

// One answer streams as sources, then deltas, then done or error.
export type AiEvent =
  | { id: string; kind: 'sources'; sources: { path: VaultPath; chars: number }[] }
  | { id: string; kind: 'delta'; text: string }
  | { id: string; kind: 'done' }
  | { id: string; kind: 'error'; message: string }

// 微信读书：主进程只读读取个人阅读数据，窗口只拿到渲染好的数据和状态。
export type WeReadPeriod = 'weekly' | 'monthly' | 'annually' | 'overall'

export type WeReadBook = {
  bookId: string
  title: string
  author?: string
  category?: string
  /** 0–100 的整数；1 是 1%。来自笔记概览的 readingProgress 或单书进度。 */
  progress?: number
  finishReading?: boolean
  readUpdateTime?: number
  secret?: boolean
  isTop?: boolean
  /** 划线数（笔记概览的 noteCount）。 */
  noteCount: number
  /** 想法和点评数（reviewCount 已包含点评）。 */
  reviewCount: number
  /** 只有数量，没有内容。 */
  bookmarkCount: number
  markedStatus?: number
  sort?: number
}

export type WeReadAlbum = {
  albumId: string
  name: string
  authorName?: string
  trackCount?: number
  finished?: boolean
  finishStatus?: string
  listenTime?: number
  lastListenAt?: number
  secret?: boolean
}

export type WeReadBar = { at: number; seconds: number }

export type WeReadLongest = {
  bookId?: string
  albumId?: string
  title: string
  author?: string
  seconds: number
  tags?: string[]
}

export type WeReadCategory = { title: string; seconds?: number; ratio?: number }

export type WeReadStat = { label: string; value: string }

export type WeReadStats = {
  totalReadTime?: number
  readDays?: number
  dayAverageReadTime?: number
  /** 与上一周期日均的对比比例，0.2 表示增长约 20%。 */
  compare?: number
  /** readTimes 的分桶，按时间升序；at 是本地时间的毫秒时间戳。 */
  bars: WeReadBar[]
  longest: WeReadLongest[]
  categories: WeReadCategory[]
  readStat: WeReadStat[]
}

export type WeReadUser = { userVid?: string; name?: string; signature?: string }

export type WeReadData = {
  user: WeReadUser | null
  books: WeReadBook[]
  albums: WeReadAlbum[]
  stats: Partial<Record<WeReadPeriod, WeReadStats>>
}

export type WeReadHighlight = {
  bookmarkId: string
  chapterUid?: number
  chapterTitle?: string
  text: string
  createTime?: number
  colorStyle?: number
  range?: string
}

export type WeReadThought = {
  reviewId: string
  content: string
  abstract?: string
  chapterUid?: number
  chapterTitle?: string
  createTime?: number
  /** 0–5，-1 为无评分。 */
  star?: number
  isFinish?: boolean
  range?: string
}

export type WeReadChapter = {
  chapterUid: number
  chapterIdx?: number
  title: string
  level?: number
}

export type WeReadBookDetail = {
  bookId: string
  title: string
  author?: string
  category?: string
  publisher?: string
  intro?: string
  wordCount?: number
  /** 百分制评分，如 85。 */
  rating?: number
  progress?: number
  recordReadingTime?: number
  updateTime?: number
  finishTime?: number
  readingTime?: number
  readingDays?: number
  chapters: WeReadChapter[]
  highlights: WeReadHighlight[]
  thoughts: WeReadThought[]
  counts: { noteCount: number; reviewCount: number; bookmarkCount: number }
  updatedAt: number
}

export type WeReadErrorKind = 'offline' | 'auth' | 'gateway' | 'schema'

export type WeReadStatus =
  { kind: 'ok' } | { kind: 'no-key' } | { kind: WeReadErrorKind; message?: string }

export type WeReadView = {
  hasKey: boolean
  status: WeReadStatus
  data: WeReadData | null
  /** 已经拉取过的单书内容，按 bookId 存。打开书时先显示它，再刷新。 */
  details: Record<string, WeReadBookDetail>
  updatedAt: number | null
  refreshing: boolean
}

export type WeReadBookResult =
  | { ok: true; detail: WeReadBookDetail }
  | { ok: false; kind: WeReadErrorKind | 'no-key'; message?: string }

export type WeReadSettingsView = { hasKey: boolean }

// Only key availability and the selected source cross back into the window.
export type AiKeySource = 'env' | 'saved'
export type AiSettingsView = {
  keySource: AiKeySource | null
  hasEnv: boolean
  hasSaved: boolean
}

export type SavedAttachment = {
  path: VaultPath
  embedText: string
}

// 随手记: where a capture goes. `day` is how the panel names today, as in 12月1日. ok false says
// why the panel cannot write, such as no vault open.
export type CaptureTarget =
  { ok: true; day: string; headings: CaptureHeading[] } | { ok: false; error: string }

// A heading as written in the note, and its words without the #s, for a chip.
export type CaptureHeading = { line: string; label: string }

// `heading` is a CaptureHeading's line. `open` also shows today's note in the vault's window.
export type CaptureInput = { text: string; heading: string | null; open: boolean }

// `where` names the place the capture went, as in 12月1日 · 生活.
export type CaptureResult = { ok: true; where: string } | { ok: false; error: string }

export type MenuAction =
  | 'new-note'
  | 'quick-open'
  | 'save'
  | 'close-tab'
  | 'next-tab'
  | 'prev-tab'
  | 'search'
  | 'reveal-active-file'
  | 'new-vault'
  | 'switch-vault'
  | 'choose-vault'
  | 'show-in-folder'
  | 'open-with-default-app'
  | 'insert-image'
  | 'toggle-mode'
  | 'toggle-sidebar'
  | 'toggle-theme'
  | 'toggle-font'
  | 'open-settings'
  | 'format-bold'
  | 'format-italic'
  | 'format-strike'
  | 'format-highlight'
  | 'format-code'
  | 'format-link'
  | 'format-codeblock'
  | 'format-quote'
  | 'format-task'
  | 'format-bullet'
  | 'toggle-assistant'
  | 'open-today'
  | 'open-reading'

export interface MoteApi {
  getVault(): Promise<VaultInfo | null>
  chooseVault(): Promise<VaultInfo | null>
  openVault(dir: string): Promise<VaultInfo | null>
  createVault(input: CreateVaultInput): Promise<VaultInfo>
  closeVault(): Promise<void>
  defaultVaultParentDir(): Promise<string>
  pickVaultParentDir(): Promise<string | null>
  getRecentVaults(): Promise<RecentVault[]>
  removeRecentVault(dir: string): Promise<RecentVault[]>
  readNote(dir: string, path: VaultPath): Promise<NoteVersion | null>
  writeNote(
    dir: string,
    path: VaultPath,
    text: string,
    baseHash: ContentHash | null
  ): Promise<WriteResult>
  openWithDefaultApp(dir: string, path: VaultPath): Promise<void>
  saveAttachment(
    dir: string,
    notePath: VaultPath,
    fileName: string,
    data: Uint8Array
  ): Promise<SavedAttachment>
  chooseAndSaveImage(dir: string, notePath: VaultPath): Promise<SavedAttachment | null>
  // Creates an empty note, and any folders it needs, for a link to a missing note. A note that
  // exists by then is left as it is. Resolves after the vault change is sent.
  createNote(dir: string, path: VaultPath): Promise<void>
  // Hands an http, https or mailto address to the system.
  openExternal(url: string): Promise<void>
  createNoteInVault(dir: string, parentFolder?: VaultPath, initialName?: string): Promise<VaultPath>
  createFolder(dir: string, parentFolder?: VaultPath, initialName?: string): Promise<VaultPath>
  deleteEntry(dir: string, path: VaultPath): Promise<void>
  showInFolder(dir: string, path?: VaultPath): Promise<void>
  renameOrMove(dir: string, from: VaultPath, to: VaultPath, updateLinks: boolean): Promise<void>
  countInboundLinks(dir: string, path: VaultPath): Promise<number>
  backlinks(dir: string, path: VaultPath): Promise<Hit[]>
  search(dir: string, query: string, limit: number): Promise<SearchResult>
  onVaultChanged(callback: (change: VaultChange) => void): () => void
  onCloseRequested(callback: () => void): () => void
  respondToClose(ready: boolean): void
  getTheme(): Promise<ThemeState>
  setTheme(theme: ThemeSource): Promise<ThemeState>
  toggleTheme(): Promise<ThemeState>
  onThemeChanged(callback: (state: ThemeState) => void): () => void
  getFont(): Promise<FontMode>
  setFont(font: FontMode): Promise<FontMode>
  toggleFont(): Promise<FontMode>
  onFontChanged(callback: (font: FontMode) => void): () => void
  onFullScreenChanged(callback: (fullScreen: boolean) => void): () => void
  checkForUpdates(): Promise<UpdateStatus>
  downloadUpdate(): Promise<void>
  installUpdate(): Promise<void>
  getAppVersion(): Promise<string>
  onUpdateStatus(callback: (status: UpdateStatus) => void): () => void
  onMenuAction(callback: (action: MenuAction) => void): () => void
  newWindow(dir?: string): Promise<void>
  getSyncSettings(): Promise<SyncSettingsView>
  syncLogin(input: SyncAuthInput): Promise<SyncAuthResult>
  syncRegister(input: SyncAuthInput): Promise<SyncAuthResult>
  syncRecover(input: SyncAuthInput): Promise<SyncAuthResult>
  clearSyncSettings(): Promise<SyncSettingsView>
  getSyncStatus(dir: string): Promise<SyncStatusView>
  confirmSyncDeletions(dir: string): Promise<void>
  onSyncStatus(callback: (status: SyncStatusEvent) => void): () => void
  getAiSettings(): Promise<AiSettingsView>
  onAiSettingsChanged(callback: (view: AiSettingsView) => void): () => void
  selectAiKey(source: AiKeySource): Promise<AiSettingsView>
  setAiKey(key: string): Promise<AiSettingsView>
  clearAiKey(): Promise<AiSettingsView>
  listTags(dir: string): Promise<AiTagSummary[]>
  // Resolves once the answer has started; the answer itself arrives through onAiEvent.
  aiAsk(input: AiAskInput): Promise<void>
  aiCancel(id: string): void
  onAiEvent(callback: (event: AiEvent) => void): () => void
  // For the 随手记 panel only. Main picks the vault and the day each time the panel shows.
  captureTarget(): Promise<CaptureTarget>
  capture(input: CaptureInput): Promise<CaptureResult>
  hideCapture(): void
  // The panel's content height in CSS pixels. Main fits the panel to it and shows it.
  fitCapture(height: number): void
  onCaptureShown(callback: () => void): () => void
  // 微信读书。主进程负责联网、密钥和缓存；笔记库窗口里选中「读」后经这些接口读取。
  getWeRead(): Promise<WeReadView>
  refreshWeRead(): Promise<WeReadView>
  getWeReadBook(bookId: string): Promise<WeReadBookResult>
  getWeReadSettings(): Promise<WeReadSettingsView>
  setWeReadKey(key: string): Promise<WeReadSettingsView>
  clearWeReadKey(): Promise<WeReadSettingsView>
  onWeReadChanged(callback: (view: WeReadView) => void): () => void
  onWeReadSettingsChanged(callback: (view: WeReadSettingsView) => void): () => void
}

export const channels = {
  getVault: 'mote:get-vault',
  chooseVault: 'mote:choose-vault',
  openVault: 'mote:open-vault',
  createVault: 'mote:create-vault',
  closeVault: 'mote:close-vault',
  defaultVaultParentDir: 'mote:default-vault-parent-dir',
  pickVaultParentDir: 'mote:pick-vault-parent-dir',
  getRecentVaults: 'mote:get-recent-vaults',
  removeRecentVault: 'mote:remove-recent-vault',
  newWindow: 'mote:new-window',
  readNote: 'mote:read-note',
  writeNote: 'mote:write-note',
  openWithDefaultApp: 'mote:open-with-default-app',
  saveAttachment: 'mote:save-attachment',
  chooseAndSaveImage: 'mote:choose-and-save-image',
  createNote: 'mote:create-note',
  openExternal: 'mote:open-external',
  createNoteInVault: 'mote:create-note-in-vault',
  createFolder: 'mote:create-folder',
  deleteEntry: 'mote:delete-entry',
  showInFolder: 'mote:show-in-folder',
  renameOrMove: 'mote:rename-or-move',
  countInboundLinks: 'mote:count-inbound-links',
  backlinks: 'mote:backlinks',
  search: 'mote:search',
  vaultChanged: 'mote:vault-changed',
  closeRequested: 'mote:close-requested',
  respondToClose: 'mote:respond-to-close',
  getTheme: 'mote:get-theme',
  setTheme: 'mote:set-theme',
  toggleTheme: 'mote:toggle-theme',
  themeChanged: 'mote:theme-changed',
  getFont: 'mote:get-font',
  setFont: 'mote:set-font',
  toggleFont: 'mote:toggle-font',
  fontChanged: 'mote:font-changed',
  fullScreenChanged: 'mote:full-screen-changed',
  checkForUpdates: 'mote:check-for-updates',
  downloadUpdate: 'mote:download-update',
  installUpdate: 'mote:install-update',
  getAppVersion: 'mote:get-app-version',
  updateStatus: 'mote:update-status',
  menuAction: 'mote:menu-action',
  getSyncSettings: 'mote:get-sync-settings',
  syncLogin: 'mote:sync-login',
  syncRegister: 'mote:sync-register',
  syncRecover: 'mote:sync-recover',
  clearSyncSettings: 'mote:clear-sync-settings',
  getSyncStatus: 'mote:get-sync-status',
  confirmSyncDeletions: 'mote:confirm-sync-deletions',
  syncStatus: 'mote:sync-status',
  getAiSettings: 'mote:get-ai-settings',
  aiSettingsChanged: 'mote:ai-settings-changed',
  selectAiKey: 'mote:select-ai-key',
  setAiKey: 'mote:set-ai-key',
  clearAiKey: 'mote:clear-ai-key',
  listTags: 'mote:list-tags',
  aiAsk: 'mote:ai-ask',
  aiCancel: 'mote:ai-cancel',
  aiEvent: 'mote:ai-event',
  captureTarget: 'mote:capture-target',
  capture: 'mote:capture',
  hideCapture: 'mote:hide-capture',
  fitCapture: 'mote:fit-capture',
  captureShown: 'mote:capture-shown',
  getWeRead: 'mote:get-weread',
  refreshWeRead: 'mote:refresh-weread',
  getWeReadBook: 'mote:get-weread-book',
  getWeReadSettings: 'mote:get-weread-settings',
  setWeReadKey: 'mote:set-weread-key',
  clearWeReadKey: 'mote:clear-weread-key',
  weReadChanged: 'mote:weread-changed',
  weReadSettingsChanged: 'mote:weread-settings-changed'
} as const
