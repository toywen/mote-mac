import type {
  ContentHash,
  CreateVaultInput,
  Hit,
  NoteVersion,
  Renamed,
  SearchResult,
  VaultChange,
  VaultInfo,
  VaultPath
} from '../../core/ipc'
import { AUTOSAVE_DEBOUNCE_MS, AUTOSAVE_MAX_WAIT_MS } from '../../core/autosave'
import { dailyNotePath, dailySkeleton, previousDailyNote, writingPlace } from '../../core/daily'
import { isHtmlPath, isImagePath, isPdfPath } from '../../core/fileUrl'
import type { LinkDest } from '../../core/linkDest'
import { resolveSubpath } from '../../core/subpath'
import { sourceText } from '../../core/text'
import type { EditorMode } from './editor/preview'

// session names one opening of a note: its editor and its saves. A rename or a reload from disk
// keeps it; opening another note starts a new one. source changes whenever the editor must take
// its text from the doc, which is on open and on reload.
type Draft = { session: number; path: VaultPath; text: string; source: { text: string } }
// A null baseHash is a pending note: one not on disk yet, such as today's daily note before you
// type in it. Its first save creates the file, and fails if a file is there by then.
type DirtyDoc = Draft & { kind: 'dirty'; baseHash: ContentHash | null }
type ConflictDoc = Draft & { kind: 'conflict'; disk: NoteVersion | null }
export type HtmlDoc = { kind: 'html'; path: VaultPath }
export type ImageDoc = { kind: 'image'; path: VaultPath }
export type PdfDoc = { kind: 'pdf'; path: VaultPath }
export type Doc =
  | (Draft & { kind: 'clean' | 'saving'; baseHash: ContentHash | null })
  | (Draft & { kind: 'missing' })
  | DirtyDoc
  | ConflictDoc
  | HtmlDoc
  | ImageDoc
  | PdfDoc
type NoteDoc = Exclude<Doc, HtmlDoc | ImageDoc | PdfDoc>

const isNote = (doc: Doc | null): doc is NoteDoc =>
  doc !== null && doc.kind !== 'html' && doc.kind !== 'image' && doc.kind !== 'pdf'

type Range = { from: number; to: number }

// Where the cursor goes in a note: a range of its normalized text, a heading or block id, or
// where you go on writing, under the first heading (writingPlace).
export type Place = Range | { subpath: string } | { writing: true }

// A range the editor selects. top puts its line at the top of the editor instead of just in view.
export type Selection = Range & { path: VaultPath; top: boolean; id: number }

// One note in the navigation history, with the cursor as it was when you left it.
type Visit = { path: VaultPath; cursor: Range | null }

type WorkspaceState = {
  vault: VaultInfo | null
  tabs: VaultPath[]
  doc: Doc | null
  busy: boolean
  error: string
  // Links to the open note, from main's index. path says which note they belong to.
  backlinks: { path: VaultPath; hits: Hit[] } | null
  // A range the editor should select, in the note's normalized text.
  selection: Selection | null
  // Goes up whenever note contents may have changed: a vault change or a save.
  revision: number
  // One mode for the window. Opening another note keeps it.
  mode: EditorMode
  // Today's daily note, pinned as the first tab, or null when the vault keeps no daily notes.
  today: VaultPath | null
}

const RECENT_LIMIT = 50
const recentKey = (dir: string): string => `mote.recent:${dir}`

export function formatIpcError(error: unknown): string {
  return error instanceof Error
    ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, '')
    : String(error)
}

export class Workspace {
  private state: WorkspaceState = {
    vault: null,
    tabs: [],
    doc: null,
    busy: true,
    error: '',
    backlinks: null,
    selection: null,
    revision: 0,
    mode: 'live',
    today: null
  }
  private readonly listeners = new Set<() => void>()
  private saveTimer?: number
  private maxWaitTimer?: number
  private saving?: Promise<boolean>
  private refreshId = 0
  private backlinksId = 0
  private selectionId = 0
  private sessions = 0
  // The window's navigation history and the visit the open note belongs to.
  private visits: Visit[] = []
  private visit = -1
  private cursors = new Map<VaultPath, Range>()

  snapshot = (): WorkspaceState => this.state

  subscribe = (callback: () => void): (() => void) => {
    this.listeners.add(callback)
    return () => {
      this.listeners.delete(callback)
    }
  }

  private set(update: Partial<WorkspaceState>): void {
    this.state = { ...this.state, ...update }
    for (const callback of this.listeners) callback()
  }

  private fail(error: unknown): void {
    this.set({ error: formatIpcError(error) })
  }

  connect(): () => void {
    let connected = true
    const offChange = window.mote.onVaultChanged((change) => this.onChange(change))
    const offClose = window.mote.onCloseRequested(() => {
      if (this.state.busy) {
        window.mote.respondToClose(false)
        return
      }
      this.set({ busy: true })
      void this.flush().then((ready) => {
        window.mote.respondToClose(ready)
        if (!ready) this.set({ busy: false })
      })
    })
    void window.mote.getVault().then(
      (vault) => {
        if (!connected) return
        this.set({ vault, busy: false })
        void this.arrive()
      },
      (error: unknown) => {
        if (connected) {
          this.fail(error)
          this.set({ busy: false })
        }
      }
    )
    return () => {
      connected = false
      offChange()
      offClose()
    }
  }

  toggleMode(): void {
    this.set({ mode: this.state.mode === 'live' ? 'reading' : 'live' })
  }

  private resetForVault(vault: VaultInfo | null): void {
    this.set({ vault, doc: null, tabs: [], backlinks: null, selection: null, today: null })
    this.visits = []
    this.visit = -1
    this.cursors.clear()
  }

  private async switchVault(
    load: () => Promise<VaultInfo | null>,
    rethrow = false
  ): Promise<VaultInfo | null> {
    if (this.state.busy) return null
    this.set({ busy: true, error: '' })
    try {
      if (!(await this.flush())) return null
      const vault = await load()
      if (vault) this.resetForVault(vault)
      return vault
    } catch (error) {
      if (rethrow) throw error
      this.fail(error)
      return null
    } finally {
      this.set({ busy: false })
    }
  }

  async chooseVault(): Promise<void> {
    if (await this.switchVault(() => window.mote.chooseVault())) await this.arrive()
  }

  async openVault(dir: string): Promise<boolean> {
    const vault = await this.switchVault(() => window.mote.openVault(dir))
    if (vault) await this.arrive()
    return vault !== null
  }

  // A vault that keeps daily notes opens on today's: when it exists, or when there is one from
  // the past year. Nothing is written until you type.
  private async arrive(): Promise<void> {
    const { vault } = this.state
    if (!vault) return
    const now = new Date()
    const path = dailyNotePath(vault.config.daily, now)
    if (!path) return
    const notes = vault.entries.filter((e) => e.kind === 'note').map((e) => e.path)
    if (!notes.includes(path) && !previousDailyNote(notes, vault.config.daily, now)) return
    await this.openToday()
  }

  // Opens today's daily note in the pinned first tab, with the cursor where it was or where you
  // go on writing. A note not on disk yet opens pending, with the last daily note's headings.
  async openToday(): Promise<void> {
    const { vault, busy } = this.state
    if (!vault || busy) return
    const path = dailyNotePath(vault.config.daily, new Date())
    if (!path) {
      this.set({
        error: `mote 还不认识日记的文件名格式「${vault.config.daily.format}」，所以没有打开今天的日记`
      })
      return
    }
    const { today, tabs } = this.state
    this.set({ today: path, tabs: [path, ...tabs.filter((t) => t !== path && t !== today)] })
    await this.show(path, this.cursors.get(path) ?? { writing: true }, null)
  }

  // After midnight the pinned tab moves to the new day when the window comes back. The old day's
  // note stays open as an ordinary tab only while it has unsaved typing or a conflict.
  async checkDay(): Promise<void> {
    const { vault, today, doc, tabs, busy } = this.state
    if (!vault || !today || busy) return
    const path = dailyNotePath(vault.config.daily, new Date())
    if (!path || path === today) return
    const open = doc?.path === today
    const stay = open && doc.kind !== 'clean'
    this.set({
      today: path,
      tabs: [path, ...tabs.filter((t) => t !== path && (t !== today || stay))]
    })
    if (open && !stay) await this.show(path, { writing: true }, null)
  }

  // A new daily note starts with the headings of the latest one before it.
  private async newDailyText(vault: VaultInfo): Promise<string> {
    const notes = vault.entries.filter((e) => e.kind === 'note').map((e) => e.path)
    const previous = previousDailyNote(notes, vault.config.daily, new Date())
    if (!previous) return ''
    const version = await window.mote.readNote(vault.dir, previous)
    return version ? dailySkeleton(version.text) : ''
  }

  async createVault(input: CreateVaultInput): Promise<boolean> {
    const vault = await this.switchVault(() => window.mote.createVault(input), true)
    if (!vault) return false
    const welcome = vault.entries.find((e) => e.kind === 'note' && e.path === '开始使用.md')
    if (welcome) await this.open(welcome.path)
    return true
  }

  async closeVault(): Promise<void> {
    if (this.state.busy) return
    this.set({ busy: true, error: '' })
    try {
      if (!(await this.flush())) return
      await window.mote.closeVault()
      this.resetForVault(null)
    } catch (error) {
      this.fail(error)
    } finally {
      this.set({ busy: false })
    }
  }

  // Opens a note. With at, also puts the cursor there. Opening another note adds a visit to the
  // history.
  open(path: VaultPath, at?: Place): Promise<void> {
    return this.show(path, at, null)
  }

  // Goes where a link points: opens a note at its heading or block, hands a file or an address
  // to the system, or creates a missing note and opens it.
  async follow(dest: LinkDest): Promise<void> {
    const { vault } = this.state
    if (!vault) return
    try {
      switch (dest.kind) {
        case 'note':
          return await this.open(dest.path, dest.subpath ? { subpath: dest.subpath } : undefined)
        case 'file':
          if (isHtmlPath(dest.path) || isImagePath(dest.path) || isPdfPath(dest.path))
            return await this.open(dest.path)
          return await this.openFile(dest.path)
        case 'missing':
          await window.mote.createNote(vault.dir, dest.path)
          return await this.open(dest.path)
        case 'external':
          return await window.mote.openExternal(dest.url)
      }
    } catch (error) {
      this.fail(error)
    }
  }

  back(): Promise<void> {
    return this.travel(-1)
  }

  forward(): Promise<void> {
    return this.travel(1)
  }

  // The editor reports the cursor, so going back to this note puts it there again.
  cursor(path: VaultPath, at: Range): void {
    this.cursors.set(path, at)
    const visit = this.visits[this.visit]
    if (visit?.path === path) visit.cursor = at
  }

  // Moves through the history by step, skipping notes that no longer exist.
  private async travel(step: -1 | 1): Promise<void> {
    const notes = new Set(this.state.vault?.entries.map((entry) => entry.path))
    let index = this.visit + step
    while (this.visits[index] && !notes.has(this.visits[index].path)) index += step
    const visit = this.visits[index]
    if (visit) await this.show(visit.path, visit.cursor ?? undefined, index)
  }

  // visit is the history index being returned to, or null to add a visit.
  private async show(
    path: VaultPath,
    at: Place | undefined,
    visit: number | null,
    overrideTabs?: VaultPath[]
  ): Promise<void> {
    const { vault, busy, doc } = this.state
    if (!vault || busy) return
    const currentTabs = overrideTabs ?? this.state.tabs
    const tabs = currentTabs.includes(path) ? currentTabs : [...currentTabs, path]
    if (path === doc?.path) {
      if (this.state.tabs !== tabs) this.set({ tabs })
      if (visit !== null) this.visit = visit
      if (at) this.place(path, at)
      return
    }
    this.set({ busy: true, error: '' })
    try {
      if (!(await this.flush())) return
      if (isHtmlPath(path) || isImagePath(path) || isPdfPath(path)) {
        this.refreshId++
        const exists = vault.entries.some((e) => e.path === path)
        if (!exists) {
          this.set({
            tabs,
            doc: this.missing(path),
            selection: null,
            backlinks: null
          })
          return
        }
        const kind = isImagePath(path) ? 'image' : isPdfPath(path) ? 'pdf' : 'html'
        this.set({ tabs, doc: { kind, path }, selection: null, backlinks: null })
        this.remember(vault.dir, path)
        if (visit === null) {
          this.visits = [...this.visits.slice(0, this.visit + 1), { path, cursor: null }]
          this.visit = this.visits.length - 1
        } else this.visit = visit
        return
      }
      const version = await window.mote.readNote(vault.dir, path)
      const pending =
        !version && path === this.state.today ? await this.newDailyText(vault) : undefined
      this.load(path, version, tabs, pending)
      if (version || pending !== undefined) {
        if (version) this.remember(vault.dir, path)
        if (visit === null) {
          this.visits = [...this.visits.slice(0, this.visit + 1), { path, cursor: null }]
          this.visit = this.visits.length - 1
        } else this.visit = visit
        if (at) this.place(path, at)
      }
      void this.loadBacklinks()
      void this.refresh()
    } catch (error) {
      this.fail(error)
    } finally {
      this.set({ busy: false })
    }
  }

  // Today's tab is pinned and does not close.
  async closeTab(path: VaultPath): Promise<void> {
    const { tabs, doc, busy, vault, today } = this.state
    if (!tabs.includes(path) || busy || path === today) return
    if (doc?.path !== path) {
      this.cursors.delete(path)
      this.set({ tabs: tabs.filter((t) => t !== path) })
      return
    }
    this.set({ busy: true, error: '' })
    try {
      if (!(await this.flush())) return
      const index = tabs.indexOf(path)
      const nextTabs = tabs.filter((t) => t !== path)
      this.cursors.delete(path)
      if (nextTabs.length === 0) {
        this.set({ tabs: [], doc: null, backlinks: null, selection: null })
        return
      }
      const nextPath = nextTabs[Math.min(index, nextTabs.length - 1)]
      if (!vault) {
        this.set({ tabs: nextTabs, doc: null })
        return
      }
      if (isHtmlPath(nextPath) || isImagePath(nextPath) || isPdfPath(nextPath)) {
        const exists = vault.entries.some((e) => e.path === nextPath)
        if (!exists) {
          this.set({
            tabs: nextTabs,
            doc: this.missing(nextPath),
            selection: null,
            backlinks: null
          })
        } else {
          const kind = isImagePath(nextPath) ? 'image' : isPdfPath(nextPath) ? 'pdf' : 'html'
          this.set({
            tabs: nextTabs,
            doc: { kind, path: nextPath },
            selection: null,
            backlinks: null
          })
          this.remember(vault.dir, nextPath)
        }
      } else {
        const version = await window.mote.readNote(vault.dir, nextPath)
        const pending = !version && nextPath === today ? await this.newDailyText(vault) : undefined
        this.load(nextPath, version, nextTabs, pending)
        if (version || pending !== undefined) {
          if (version) this.remember(vault.dir, nextPath)
          const at =
            this.cursors.get(nextPath) ?? (version ? undefined : ({ writing: true } as const))
          if (at) this.place(nextPath, at)
        }
        void this.loadBacklinks()
        void this.refresh()
      }
    } catch (error) {
      this.fail(error)
    } finally {
      this.set({ busy: false })
    }
  }

  closeActiveTab(): Promise<void> {
    if (this.state.doc) return this.closeTab(this.state.doc.path)
    return Promise.resolve()
  }

  async closeOtherTabs(path: VaultPath): Promise<void> {
    const { tabs, doc, busy, today } = this.state
    if (!tabs.includes(path) || busy) return
    const kept = today && today !== path ? [today, path] : [path]
    for (const t of tabs) {
      if (!kept.includes(t)) this.cursors.delete(t)
    }
    if (doc?.path === path) {
      this.set({ tabs: kept })
      return
    }
    await this.show(path, this.cursors.get(path), null, kept)
  }

  async closeTabsToTheRight(path: VaultPath): Promise<void> {
    const { tabs, doc, busy } = this.state
    const index = tabs.indexOf(path)
    if (index === -1 || index === tabs.length - 1 || busy) return
    const keptTabs = tabs.slice(0, index + 1)
    const closedTabs = tabs.slice(index + 1)
    for (const t of closedTabs) this.cursors.delete(t)
    if (doc && closedTabs.includes(doc.path)) {
      await this.show(path, this.cursors.get(path), null, keptTabs)
    } else {
      this.set({ tabs: keptTabs })
    }
  }

  // Today's pinned tab stays, and so does its note when it is the open one.
  async closeAllTabs(): Promise<void> {
    const { tabs, doc, busy, today } = this.state
    const kept = today ? [today] : []
    if (tabs.length === kept.length || busy) return
    for (const t of tabs) if (t !== today) this.cursors.delete(t)
    if (!doc || doc.path === today) {
      this.set({ tabs: kept })
      return
    }
    this.set({ busy: true, error: '' })
    try {
      if (!(await this.flush())) return
      this.set({ tabs: kept, doc: null, backlinks: null, selection: null })
    } catch (error) {
      this.fail(error)
    } finally {
      this.set({ busy: false })
    }
  }

  // Opens an empty panel: no note is open, so the main area shows 选择一篇笔记 and the tabs stay.
  // A dirty note saves first, as when its tab closes.
  async newPanel(): Promise<void> {
    const { doc, busy } = this.state
    if (!doc || busy) return
    this.set({ busy: true })
    try {
      if (!(await this.flush())) return
      this.set({ doc: null, backlinks: null, selection: null })
    } catch (error) {
      this.fail(error)
    } finally {
      this.set({ busy: false })
    }
  }

  cycleTab(step: -1 | 1): void {
    const { tabs, doc } = this.state
    if (tabs.length <= 1) return
    const index = doc ? tabs.indexOf(doc.path) : -1
    if (index === -1) {
      void this.open(tabs[0])
      return
    }
    const nextIndex = (index + step + tabs.length) % tabs.length
    void this.open(tabs[nextIndex])
  }

  // Renames or moves a note or folder from the file tree. The open note and the tabs follow
  // main's vault change, in this window and in any other.
  async rename(from: VaultPath, to: VaultPath, updateLinks: boolean): Promise<void> {
    const { vault } = this.state
    if (vault) await window.mote.renameOrMove(vault.dir, from, to, updateLinks)
  }

  // An HTML file, image or PDF that is not in the vault.
  private missing(path: VaultPath): NoteDoc {
    return { kind: 'missing', session: ++this.sessions, path, text: '', source: { text: '' } }
  }

  // A subpath that names no heading or block leaves the cursor where it is.
  private place(path: VaultPath, at: Place): void {
    const { doc } = this.state
    if ('writing' in at) {
      if (doc?.path === path && isNote(doc)) {
        const from = writingPlace(sourceText(doc.text).text)
        this.select(path, { from, to: from }, false)
      }
      return
    }
    if (!('subpath' in at)) {
      this.select(path, at, false)
      return
    }
    const from =
      doc?.path === path && doc.kind !== 'html' && doc.kind !== 'image' && doc.kind !== 'pdf'
        ? resolveSubpath(sourceText(doc.text).text, at.subpath)
        : null
    if (from !== null) this.select(path, { from, to: from }, true)
  }

  private select(path: VaultPath, at: Range, top: boolean): void {
    this.set({ selection: { path, from: at.from, to: at.to, top, id: ++this.selectionId } })
  }

  private async loadBacklinks(): Promise<void> {
    const { vault, doc } = this.state
    const id = ++this.backlinksId
    if (!vault || !doc) return
    try {
      const hits = await window.mote.backlinks(vault.dir, doc.path)
      if (id === this.backlinksId && this.state.doc?.path === doc.path)
        this.set({ backlinks: { path: doc.path, hits } })
    } catch (error) {
      if (id === this.backlinksId) this.fail(error)
    }
  }

  search(query: string, limit: number): Promise<SearchResult> | null {
    const { vault } = this.state
    return vault ? window.mote.search(vault.dir, query, limit) : null
  }

  // A note's text for an embed, read without opening the note: the editor's text for the open
  // note, the disk's for any other. Null when the note is gone. Like the backlinks, the result
  // is a read-only query; ask again when revision goes up.
  async noteText(path: VaultPath): Promise<string | null> {
    const { vault, doc } = this.state
    if (!vault) return null
    if (
      doc?.path === path &&
      doc.kind !== 'missing' &&
      doc.kind !== 'html' &&
      doc.kind !== 'image' &&
      doc.kind !== 'pdf'
    )
      return doc.text
    return (await window.mote.readNote(vault.dir, path))?.text ?? null
  }

  recent(): VaultPath[] {
    const { vault } = this.state
    if (!vault) return []
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(recentKey(vault.dir)) ?? '[]')
      return Array.isArray(saved)
        ? saved.filter((path): path is VaultPath => typeof path === 'string')
        : []
    } catch {
      return []
    }
  }

  private remember(dir: string, path: VaultPath): void {
    const recent = [path, ...this.recent().filter((item) => item !== path)]
    localStorage.setItem(recentKey(dir), JSON.stringify(recent.slice(0, RECENT_LIMIT)))
  }

  async openFile(path: VaultPath): Promise<void> {
    const { vault } = this.state
    if (vault)
      await window.mote
        .openWithDefaultApp(vault.dir, path)
        .catch((error: unknown) => this.fail(error))
  }

  // pending is the text of a note that is not on disk yet; without it, a missing note is missing.
  private load(
    path: VaultPath,
    disk: NoteVersion | null,
    tabs?: VaultPath[],
    pending?: string
  ): void {
    this.refreshId++
    const text = disk?.text ?? pending ?? ''
    const current = this.state.doc
    // Reloading the open note keeps its session, so the editor stays.
    const session = isNote(current) && current.path === path ? current.session : ++this.sessions
    // A selection made for an earlier visit to this note must not apply when it opens again.
    const selection = path === current?.path ? this.state.selection : null
    const currentTabs = tabs ?? this.state.tabs
    const nextTabs = currentTabs.includes(path) ? currentTabs : [...currentTabs, path]
    this.set({
      tabs: nextTabs,
      doc:
        disk || pending !== undefined
          ? { kind: 'clean', session, path, text, source: { text }, baseHash: disk?.hash ?? null }
          : { kind: 'missing', session, path, text, source: { text } },
      selection,
      error: ''
    })
  }

  edit(path: VaultPath, text: string): void {
    const { doc } = this.state
    if (
      doc?.path !== path ||
      doc.kind === 'missing' ||
      doc.kind === 'html' ||
      doc.kind === 'image' ||
      doc.kind === 'pdf' ||
      doc.text === text
    )
      return
    if (doc.kind === 'conflict' || doc.kind === 'saving') {
      this.set({ doc: { ...doc, text } })
    } else {
      this.set({ doc: { ...doc, kind: 'dirty', text }, error: '' })
      this.scheduleSave()
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer) {
      window.clearTimeout(this.saveTimer)
    }
    this.saveTimer = window.setTimeout(() => {
      this.clearSaveTimers()
      void this.save()
    }, AUTOSAVE_DEBOUNCE_MS)

    if (!this.maxWaitTimer) {
      this.maxWaitTimer = window.setTimeout(() => {
        this.clearSaveTimers()
        void this.save()
      }, AUTOSAVE_MAX_WAIT_MS)
    }
  }

  private clearSaveTimers(): void {
    if (this.saveTimer) {
      window.clearTimeout(this.saveTimer)
      this.saveTimer = undefined
    }
    if (this.maxWaitTimer) {
      window.clearTimeout(this.maxWaitTimer)
      this.maxWaitTimer = undefined
    }
  }

  async flush(): Promise<boolean> {
    while (await this.save()) {
      if (this.state.doc?.kind !== 'dirty') return this.state.doc?.kind !== 'conflict'
    }
    return false
  }

  save(keepMine = false): Promise<boolean> {
    this.clearSaveTimers()
    // A save asked for while another runs, such as an autosave timer, waits for it and then
    // saves what is left. Returning the running save would drop the request.
    if (this.saving) return this.saving.then(() => this.save(keepMine))
    const { doc, vault } = this.state
    if (
      !doc ||
      !vault ||
      doc.kind === 'clean' ||
      doc.kind === 'missing' ||
      doc.kind === 'html' ||
      doc.kind === 'image' ||
      doc.kind === 'pdf'
    )
      return Promise.resolve(true)
    if (doc.kind !== 'dirty' && (doc.kind !== 'conflict' || !keepMine))
      return Promise.resolve(false)
    this.saving = this.write(vault.dir, doc).finally(() => {
      this.saving = undefined
    })
    return this.saving
  }

  // The reply belongs to the session the write started for, wherever its note is now.
  private async write(dir: string, doc: DirtyDoc | ConflictDoc): Promise<boolean> {
    const baseHash = doc.kind === 'conflict' ? (doc.disk?.hash ?? null) : doc.baseHash
    this.set({ doc: { ...doc, kind: 'saving', baseHash }, error: '' })
    try {
      const result = await window.mote.writeNote(dir, doc.path, doc.text, baseHash)
      const current = this.state.doc
      if (!isNote(current) || current.session !== doc.session || current.kind === 'missing')
        return false
      if (!result.ok) {
        // Main moved the note after this write left, so the write found nothing at the old
        // path. The vault change has moved the note already; write to where it is now.
        if (!result.disk && current.path !== doc.path)
          return this.write(dir, { ...doc, path: current.path, text: current.text })
        this.receiveConflict(current, result.disk)
        return this.state.doc?.kind === 'clean'
      }
      const isClean = current.text === doc.text
      this.set({
        doc: isClean
          ? { ...current, kind: 'clean', baseHash: result.hash }
          : { ...current, kind: 'dirty', baseHash: result.hash },
        error: ''
      })
      if (!isClean) this.scheduleSave()
      this.set({ revision: this.state.revision + 1 })
      void this.loadBacklinks()
      return this.refresh()
    } catch (error) {
      const current = this.state.doc
      if (isNote(current) && current.session === doc.session)
        this.set({ doc: { ...doc, path: current.path, text: current.text } })
      this.fail(error)
      return false
    }
  }

  async useDisk(): Promise<void> {
    const { vault, doc } = this.state
    if (!vault || doc?.kind !== 'conflict' || this.saving) return
    try {
      const disk = await window.mote.readNote(vault.dir, doc.path)
      if (this.state.doc !== doc) return
      if (disk?.hash !== doc.disk?.hash) this.receiveConflict(doc, disk)
      else this.load(doc.path, disk)
    } catch (error) {
      this.fail(error)
    }
  }

  private receiveConflict(doc: NoteDoc, disk: NoteVersion | null): void {
    this.clearSaveTimers()
    if (disk?.text === doc.text) this.load(doc.path, disk)
    else this.set({ doc: { ...doc, kind: 'conflict', disk }, error: '' })
  }

  // Main renamed or moved notes, for this window or another. The open note keeps its session,
  // text and save state, and only its path changes. write() resends a write that left for the
  // old path.
  private move(renamed: Renamed[]): void {
    const to = new Map(renamed.map((r) => [r.from, r.to]))
    const moved = (path: VaultPath): VaultPath => to.get(path) ?? path
    const { tabs, doc } = this.state
    this.cursors = new Map([...this.cursors].map(([path, at]) => [moved(path), at]))
    this.visits = this.visits.map((visit) => ({ ...visit, path: moved(visit.path) }))
    // Today's note moved away is no longer today's: its tab stays, and the pinned tab stays first.
    const { today } = this.state
    const next = tabs.map(moved)
    this.set({
      tabs: today && !next.includes(today) ? [today, ...next] : next,
      doc: doc && to.has(doc.path) ? { ...doc, path: moved(doc.path) } : doc
    })
  }

  private onChange(change: VaultChange): void {
    if (this.state.vault?.dir !== change.dir) return
    if (change.renamed?.length) this.move(change.renamed)
    const { vault, doc } = this.state
    if (!vault) return
    if (change.entries) this.set({ vault: { ...vault, entries: change.entries } })
    this.set({ revision: this.state.revision + 1 })
    void this.loadBacklinks()
    if (doc && (change.changed.includes(doc.path) || change.removed.includes(doc.path))) {
      if (doc.kind === 'html' || doc.kind === 'image' || doc.kind === 'pdf') {
        if (change.removed.includes(doc.path)) {
          this.set({ doc: this.missing(doc.path) })
        }
      } else {
        void this.refresh()
      }
    }
  }

  private async refresh(): Promise<boolean> {
    const { doc, vault } = this.state
    if (
      !doc ||
      !vault ||
      doc.kind === 'saving' ||
      doc.kind === 'html' ||
      doc.kind === 'image' ||
      doc.kind === 'pdf'
    )
      return true
    const refreshId = ++this.refreshId
    try {
      const disk = await window.mote.readNote(vault.dir, doc.path)
      const current = this.state.doc
      if (
        refreshId !== this.refreshId ||
        current?.path !== doc.path ||
        this.state.vault?.dir !== vault.dir ||
        current.kind === 'saving'
      )
        return true
      const knownHash =
        current.kind === 'conflict'
          ? current.disk?.hash
          : current.kind === 'missing' ||
              current.kind === 'html' ||
              current.kind === 'image' ||
              current.kind === 'pdf'
            ? undefined
            : current.baseHash
      // A pending note and a deleted one both have no hash: nothing changed between them.
      if ((disk?.hash ?? null) !== (knownHash ?? null)) {
        if (current.kind === 'clean' || current.kind === 'missing') this.load(current.path, disk)
        else if (current.kind !== 'html' && current.kind !== 'image' && current.kind !== 'pdf')
          this.receiveConflict(current, disk)
      }
      return this.state.doc?.kind !== 'conflict'
    } catch (error) {
      if (refreshId === this.refreshId) this.fail(error)
      return false
    }
  }
}

export const workspace = new Workspace()
