import { watch, type FSWatcher } from 'node:fs'
import { lstat, readFile, realpath, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  parseVaultPath,
  type AiTagSummary,
  type ContentHash,
  type FileTimes,
  type Hit,
  type SearchResult,
  type NoteVersion,
  type VaultChange,
  type VaultConfig,
  type VaultEntry,
  type VaultInfo,
  type VaultPath,
  type WriteResult,
  type SavedAttachment
} from '../core/ipc.ts'
import {
  formatImageEmbed,
  nextAvailableAttachmentPath,
  resolveAttachmentFolder
} from '../core/attachments.ts'
import {
  dailyNotePath,
  dailySkeleton,
  insertIntoSection,
  previousDailyNote
} from '../core/daily.ts'
import { NoteIndex } from '../core/noteIndex.ts'
import { search } from '../core/search.ts'
import { buildRenameMapping, rewriteNoteLinks } from '../core/rename.ts'
import { extractLinks } from '../core/markdown.ts'
import {
  hash,
  kind,
  missing,
  noteVersion,
  readNoteFile,
  readNoteTexts,
  scanVault
} from './notes.ts'
import {
  createFile,
  ensureFolder,
  locate,
  move,
  removeEmptyFolder,
  openExisting,
  overwrite,
  setTimes,
  timesOf,
  type InVault
} from './vaultFs.ts'

// How long one slice of background parsing holds the main process.
const PARSE_SLICE_MS = 4
// How many notes a rename reads and rewrites at once.
const REWRITE_CONCURRENCY = 16
// New file times reach the window once the file watcher has been quiet this long, and no later
// than the max wait while writes go on. A rename that rewrites the links in 10,000 notes then
// sends the entries a few times, not once per batch of events.
const TIMES_QUIET_MS = 500
const TIMES_MAX_WAIT_MS = 5000

export type RenameJournal = {
  dir: string
  from: VaultPath
  to: VaultPath
  kind: 'note' | 'folder'
  updateLinks: boolean
}

/** A file in the vault, with the SHA-256 and length of its bytes, and its times. */
export type VaultFile = { path: VaultPath; hash: ContentHash; size: number; times: FileTimes }

/**
 * What the file watcher saw, mote's own writes included. A path may be a file or a folder, and
 * may be gone. `rescan` means the watcher lost track, so anything may have changed.
 */
export type DiskChange = { paths: VaultPath[]; rescan: boolean }

export type FileWriteResult = { ok: true } | { ok: false; disk: ContentHash | null }

/** The daily note a capture went into, or why it wrote nothing. */
export type DailyAddResult =
  { ok: true; path: VaultPath; created: boolean } | { ok: false; error: string }

export interface JournalHandler {
  read(): Promise<RenameJournal | null>
  write(journal: RenameJournal): Promise<void>
  clear(): Promise<void>
}

async function readConfig(root: string): Promise<VaultConfig> {
  const moteSettings = join(root, '.mote', 'settings.json')
  const obsidian = join(root, '.obsidian')

  async function readJson(file: string): Promise<Record<string, unknown>> {
    try {
      if ((await realpath(file)) !== file || !(await lstat(file)).isFile()) return {}
      const value: unknown = JSON.parse(await readFile(file, 'utf8'))
      return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
    } catch {
      return {}
    }
  }

  const mote = await readJson(moteSettings)
  const [app, daily] = await Promise.all([
    readJson(join(obsidian, 'app.json')),
    readJson(join(obsidian, 'daily-notes.json'))
  ])

  const dailySettings =
    mote.daily && typeof mote.daily === 'object' ? (mote.daily as Record<string, unknown>) : daily

  return {
    useMarkdownLinks:
      typeof mote.useMarkdownLinks === 'boolean'
        ? mote.useMarkdownLinks
        : app.useMarkdownLinks === true,
    newLinkFormat:
      mote.newLinkFormat === 'relative' || mote.newLinkFormat === 'absolute'
        ? mote.newLinkFormat
        : app.newLinkFormat === 'relative' || app.newLinkFormat === 'absolute'
          ? app.newLinkFormat
          : 'shortest',
    alwaysUpdateLinks:
      typeof mote.alwaysUpdateLinks === 'boolean'
        ? mote.alwaysUpdateLinks
        : app.alwaysUpdateLinks !== false,
    newFileLocation:
      mote.newFileLocation === 'current' || mote.newFileLocation === 'folder'
        ? mote.newFileLocation
        : app.newFileLocation === 'current' || app.newFileLocation === 'folder'
          ? app.newFileLocation
          : 'root',
    newFileFolderPath:
      typeof mote.newFileFolderPath === 'string'
        ? mote.newFileFolderPath
        : typeof app.newFileFolderPath === 'string'
          ? app.newFileFolderPath
          : '',
    attachmentFolderPath:
      typeof mote.attachmentFolderPath === 'string'
        ? mote.attachmentFolderPath
        : typeof app.attachmentFolderPath === 'string' && app.attachmentFolderPath
          ? app.attachmentFolderPath
          : '.mote/attachments',
    daily: {
      folder: typeof dailySettings.folder === 'string' ? dailySettings.folder : '',
      format:
        typeof dailySettings.format === 'string' && dailySettings.format
          ? dailySettings.format
          : 'YYYY-MM-DD'
    }
  }
}

export class Vault {
  private entries = new Map<VaultPath, VaultEntry>()
  private readonly index = new NoteIndex(() => this.parseLater())
  // Settles once every note found at open is in the index. Queries that read note text wait for it.
  private loaded: Promise<void> = Promise.resolve()
  private parsing?: NodeJS.Immediate
  // Whether an operation of the queue is running. Background parsing waits for it.
  private busy = false
  // Whether an operation of the queue holds the disk right now. Watcher work waits for it.
  private running = false
  private readonly parsedWaiters: (() => void)[] = []
  private readonly ownWrites = new Map<VaultPath, ContentHash>()
  private readonly pending = new Set<VaultPath>()
  private readonly listeners = new Set<(change: DiskChange) => void>()
  private queue: Promise<unknown> = Promise.resolve()
  private timer?: NodeJS.Timeout
  private timesTimer?: NodeJS.Timeout
  private timesDue?: number
  private timesPending = false
  private watcher?: FSWatcher
  private closed = false
  private rescan = false

  readonly dir: string
  private readonly config: VaultConfig
  private readonly notify: (event: VaultChange) => void

  private constructor(dir: string, config: VaultConfig, notify: (event: VaultChange) => void) {
    this.dir = dir
    this.config = config
    // Entries sent for any reason carry the latest times.
    this.notify = (event) => {
      if (event.entries) {
        clearTimeout(this.timesTimer)
        this.timesTimer = this.timesDue = undefined
        this.timesPending = false
      }
      notify(event)
    }
  }

  static async open(
    dir: string,
    notify: (event: VaultChange) => void,
    journal?: JournalHandler
  ): Promise<Vault> {
    const root = await realpath(resolve(dir))
    const vault = new Vault(root, await readConfig(root), notify)
    try {
      vault.watcher = watch(root, { recursive: true }, (_event, name) => vault.schedule(name))
      vault.watcher.on('error', () => vault.schedule(null))
      await vault.run(async () => {
        vault.entries = await vault.scan()
        vault.indexFiles()
      })
      // Open returns before the notes are read, so the window shows the file list at once.
      // Parsing may use the time this spends waiting on the disk.
      vault.loaded = vault.run(
        () => vault.indexNotes([...vault.entries.values()].filter((e) => e.kind === 'note')),
        false
      )
      vault.loaded.catch(() => {})
      if (journal) {
        const saved = await journal.read()
        if (saved && saved.dir === vault.dir) {
          try {
            await vault.renameOrMove(saved.from, saved.to, saved.updateLinks, journal)
          } catch (err) {
            console.error('Failed to replay journal:', err)
          }
        }
      }
      return vault
    } catch (error) {
      vault.close()
      throw error
    }
  }

  info(): VaultInfo {
    return { dir: this.dir, entries: [...this.entries.values()], config: this.config }
  }

  close(): void {
    this.closed = true
    this.watcher?.close()
    clearTimeout(this.timer)
    clearTimeout(this.timesTimer)
    this.timesPending = false
    clearImmediate(this.parsing)
    this.parsedWaiters.splice(0).forEach((done) => done())
  }

  // Parses waiting notes a slice at a time between other events, so backlinks and tags are ready
  // when asked for and IPC never waits more than one slice. An operation of the queue goes first.
  private parseLater(): void {
    if (this.parsing || this.closed || this.busy) return
    this.parsing = setImmediate(() => {
      this.parsing = undefined
      if (this.closed || this.busy) return
      if (this.index.parseSome(PARSE_SLICE_MS)) this.parseLater()
      else this.parsedWaiters.splice(0).forEach((done) => done())
    })
  }

  // Settles once background parsing has caught up. Only for speed: queries are right either way.
  // An operation of the queue must not wait for it, since parsing waits for the operation.
  private async parsed(): Promise<void> {
    await this.loaded
    if (this.index.parsedAll() || this.closed) return
    await new Promise<void>((done) => {
      this.parsedWaiters.push(done)
      this.parseLater()
    })
  }

  private run<T>(operation: () => Promise<T>, pausesParsing = true): Promise<T> {
    const result = this.queue.then(async () => {
      this.running = true
      this.busy = pausesParsing
      try {
        return await operation()
      } finally {
        this.running = false
        this.busy = false
        this.parseLater()
        this.armWatcher()
        if (this.timesPending) this.pushTimesLater()
      }
    })
    this.queue = result.catch(() => {})
    return result
  }

  private scan(): Promise<Map<VaultPath, VaultEntry>> {
    return scanVault(this.dir)
  }

  private indexFiles(): void {
    const files = [...this.entries.values()].filter((entry) => entry.kind !== 'folder')
    this.index.setFiles(files.map((entry) => entry.path))
  }

  private async indexNotes(notes: VaultEntry[]): Promise<void> {
    const paths = notes.map((entry) => entry.path)
    const texts = await readNoteTexts(this.dir, paths)
    paths.forEach((path, i) => {
      const text = texts[i]
      if (text !== null) this.index.set(path, text)
      else this.index.delete(path)
    })
  }

  async search(query: string, limit: number): Promise<SearchResult> {
    await this.loaded
    return search(this.index.entries(), String(query), Math.max(1, Math.floor(Number(limit) || 50)))
  }

  // The indexed text of each note that is in the index, in the order asked. The assistant reads
  // daily notes from here, so a question never waits on the disk.
  async noteTexts(paths: readonly VaultPath[]): Promise<{ path: VaultPath; text: string }[]> {
    await this.loaded
    return paths.flatMap((path) => {
      const note = this.index.get(path)
      return note ? [{ path, text: note.text }] : []
    })
  }

  async backlinks(path: VaultPath): Promise<Hit[]> {
    await this.loaded
    return this.index
      .backlinks(parseVaultPath(path))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.from - b.from))
  }

  async listTags(): Promise<AiTagSummary[]> {
    await this.parsed()
    return this.index.listTags()
  }

  async notesWithTag(tag: string): Promise<VaultPath[]> {
    await this.parsed()
    return this.index.notesWithTag(tag)
  }

  private schedule(name: string | null): void {
    if (this.closed) return
    if (name) {
      try {
        this.pending.add(parseVaultPath(name))
      } catch {
        return
      }
    } else {
      this.rescan = true
    }
    this.armWatcher()
  }

  // Watcher paths wait while an operation of the queue runs, so a long rename does not stack
  // refresh batches ahead of a save. The run that ends arms the timer again.
  private armWatcher(): void {
    if (this.closed || this.running || this.timer) return
    if (!this.pending.size && !this.rescan) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      if (this.closed || this.running) return
      const paths = new Set(this.pending)
      const rescan = this.rescan
      this.pending.clear()
      this.rescan = false
      void this.run(() => this.refresh(paths, rescan)).catch((error: unknown) =>
        console.error(error)
      )
    }, 12)
  }

  private async refresh(paths: Set<VaultPath>, rescan: boolean): Promise<void> {
    if (this.closed) return
    const removed: VaultPath[] = []
    let entries: VaultEntry[] | undefined
    const stats = await Promise.all(
      [...paths].map((path) =>
        lstat(join(this.dir, path)).catch((error: unknown) => {
          if (!missing(error)) throw error
          return null
        })
      )
    )
    const structural = [...paths].some((path, i) => {
      const before = this.entries.get(path)
      const after = stats[i]
      return (
        before?.kind === 'folder' ||
        after?.isDirectory() ||
        Boolean(before) !== Boolean(after?.isFile())
      )
    })
    if (rescan || structural) {
      const previous = this.entries
      this.entries = await this.scan()
      entries = [...this.entries.values()]
      for (const path of previous.keys()) {
        if (!this.entries.has(path)) {
          this.ownWrites.delete(path)
          this.index.delete(path)
          removed.push(path)
        }
      }
      this.indexFiles()
      for (const { path, kind } of entries) {
        if (
          kind === 'note' &&
          (rescan ||
            !previous.has(path) ||
            [...paths].some((ancestor) => path.startsWith(ancestor + '/')))
        ) {
          paths.add(path)
        }
      }
    } else {
      // A file written in place keeps its path, so only its times tell the file tree.
      let timed = false
      for (const [i, path] of [...paths].entries()) {
        const before = this.entries.get(path)
        const after = stats[i]
        if (!before || before.kind === 'folder' || !after) continue
        const times = timesOf(after)
        if (times.ctime === before.ctime && times.mtime === before.mtime) continue
        this.entries.set(path, { ...before, ...times })
        timed = true
      }
      if (timed) this.pushTimesLater()
    }
    await this.indexNotes(
      [...paths].flatMap((path) => {
        const entry = this.entries.get(path)
        return entry?.kind === 'note' ? [entry] : []
      })
    )
    const changed: VaultPath[] = []
    for (const path of paths) {
      if (this.entries.get(path)?.kind !== 'note') continue
      const ownHash = this.ownWrites.get(path)
      if (ownHash) {
        // Bytes, not text: a note another program saved in another encoding must not throw here.
        // One path that cannot be read is still a change; it must not drop the rest of the batch.
        try {
          const current = await this.readFile(path)
          if (current && hash(current) === ownHash) continue
        } catch {
          // Treat an unreadable note as changed, as a different hash would be.
        }
        this.ownWrites.delete(path)
      }
      changed.push(path)
    }
    if (!this.closed && (entries || changed.length || removed.length)) {
      this.notify({ dir: this.dir, entries, changed, removed })
    }
    if (!this.closed) {
      const change: DiskChange = { paths: [...new Set([...paths, ...removed])], rescan }
      for (const listener of this.listeners) listener(change)
    }
  }

  private pushTimesLater(): void {
    this.timesPending = true
    // The run that ends sends the times, so a rename sends them once, not on every batch.
    if (this.closed || this.running) return
    clearTimeout(this.timesTimer)
    this.timesDue ??= Date.now() + TIMES_MAX_WAIT_MS
    const wait = Math.min(TIMES_QUIET_MS, Math.max(0, this.timesDue - Date.now()))
    this.timesTimer = setTimeout(() => {
      this.timesTimer = undefined
      if (this.closed || !this.timesPending || this.running) return
      this.timesPending = false
      this.timesDue = undefined
      this.notify({
        dir: this.dir,
        entries: [...this.entries.values()],
        changed: [],
        removed: []
      })
    }, wait)
  }

  /** Hears every refresh of the file watcher, mote's own writes included. `notify` leaves those out. */
  subscribe(listener: (change: DiskChange) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  filePath(path: VaultPath): Promise<InVault> {
    return locate(this.dir, path)
  }

  // The entry of a file mote just wrote, with its times from the disk.
  private async fileEntry(path: VaultPath): Promise<VaultEntry> {
    return { path, kind: kind(path), ...timesOf(await lstat(join(this.dir, path))) }
  }

  private async folder(folder: string): Promise<void> {
    await ensureFolder(this.dir, folder)
    let sub = ''
    for (const part of folder ? folder.split('/') : []) {
      sub = sub ? `${sub}/${part}` : part
      if (sub.startsWith('.')) continue
      const path = parseVaultPath(sub)
      if (!this.entries.has(path))
        this.entries.set(path, {
          path,
          kind: 'folder',
          ...timesOf(await lstat(join(this.dir, path)))
        })
    }
  }

  // Fresh times from the disk for every folder in the entries above `paths`. Creating, removing
  // or moving a child changes its folders' mtime, and the watcher reports only the child.
  private async refreshParents(paths: Iterable<VaultPath>): Promise<boolean> {
    let changed = false
    const seen = new Set<VaultPath>()
    for (const path of paths) {
      for (
        let parent = path.slice(0, Math.max(0, path.lastIndexOf('/')));
        parent;
        parent = parent.slice(0, Math.max(0, parent.lastIndexOf('/')))
      ) {
        let clean: VaultPath
        try {
          clean = parseVaultPath(parent)
        } catch {
          break
        }
        if (seen.has(clean)) continue
        seen.add(clean)
        const entry = this.entries.get(clean)
        if (entry?.kind !== 'folder') continue
        const times = await this.folderTimesAt(clean)
        if (!times) continue
        if (times.ctime !== entry.ctime || times.mtime !== entry.mtime) {
          this.entries.set(clean, { ...entry, ...times })
          changed = true
        }
      }
    }
    return changed
  }

  async countInboundLinks(path: VaultPath): Promise<number> {
    await this.loaded
    const clean = parseVaultPath(path)
    const entry = this.entries.get(clean)
    if (!entry) return 0
    if (entry.kind === 'note') return this.index.backlinks(clean).length
    // For many notes, parsing the rest of the vault once beats a text scan per note.
    await this.parsed()
    let total = 0
    const prefix = clean + '/'
    for (const [p, e] of this.entries) {
      if (e.kind === 'note' && p.startsWith(prefix)) total += this.index.backlinks(p).length
    }
    return total
  }

  createNoteInVault(parentFolder?: VaultPath, initialName?: string): Promise<VaultPath> {
    return this.run(async () => {
      let folder = parentFolder ? parseVaultPath(parentFolder) : ''
      if (!folder) {
        if (this.config.newFileLocation === 'folder' && this.config.newFileFolderPath) {
          folder = parseVaultPath(this.config.newFileFolderPath.replace(/^\/+|\/+$/g, ''))
        }
      }
      const base = initialName ? initialName.replace(/\.md$/i, '') : '未命名'
      let candidateName = `${base}.md`
      let candidatePath = parseVaultPath(folder ? `${folder}/${candidateName}` : candidateName)
      let count = 1
      while (this.entries.has(candidatePath)) {
        candidateName = `${base} ${count++}.md`
        candidatePath = parseVaultPath(folder ? `${folder}/${candidateName}` : candidateName)
      }

      await this.folder(folder)
      await createFile(await locate(this.dir, candidatePath))

      this.ownWrites.set(candidatePath, hash(Buffer.alloc(0)))
      this.entries.set(candidatePath, await this.fileEntry(candidatePath))
      await this.refreshParents([candidatePath])
      this.indexFiles()
      this.index.set(candidatePath, '')
      this.notify({
        dir: this.dir,
        entries: [...this.entries.values()],
        changed: [candidatePath],
        removed: []
      })
      return candidatePath
    })
  }

  saveAttachment(notePath: VaultPath, fileName: string, data: Buffer): Promise<SavedAttachment> {
    return this.run(async () => {
      const folder = resolveAttachmentFolder(this.config.attachmentFolderPath, notePath)
      const targetPath = nextAvailableAttachmentPath(folder, fileName, (p) => this.entries.has(p))

      await this.folder(folder)
      await createFile(await locate(this.dir, targetPath), data)

      this.ownWrites.set(targetPath, hash(data))
      this.entries.set(targetPath, await this.fileEntry(targetPath))
      await this.refreshParents([targetPath])
      this.indexFiles()

      this.notify({
        dir: this.dir,
        entries: [...this.entries.values()],
        changed: [targetPath],
        removed: []
      })

      const embedText = formatImageEmbed(
        this.index.getLinkIndex(),
        targetPath,
        notePath,
        this.config
      )

      return { path: targetPath, embedText }
    })
  }

  createFolder(parentFolder?: VaultPath, initialName?: string): Promise<VaultPath> {
    return this.run(async () => {
      const folder = parentFolder ? parseVaultPath(parentFolder) : ''
      const base = initialName ? initialName.trim() : '未命名文件夹'
      let candidateName = base
      let candidatePath = parseVaultPath(folder ? `${folder}/${candidateName}` : candidateName)
      let count = 1
      while (this.entries.has(candidatePath)) {
        candidateName = `${base} ${count++}`
        candidatePath = parseVaultPath(folder ? `${folder}/${candidateName}` : candidateName)
      }

      await this.folder(candidatePath)
      await this.refreshParents([candidatePath])

      this.indexFiles()
      this.notify({
        dir: this.dir,
        entries: [...this.entries.values()],
        changed: [],
        removed: []
      })
      return candidatePath
    })
  }

  /** With `baseHash`, trashes the file only while its bytes still hash to it, and says whether it did. */
  trash(
    path: VaultPath,
    moveToTrash: (full: InVault) => Promise<void>,
    baseHash?: ContentHash,
    preserveFolderTimes = false
  ): Promise<boolean> {
    return this.run(async () => {
      const clean = parseVaultPath(path)
      if (baseHash !== undefined) {
        const bytes = await this.readFile(clean)
        if (!bytes || hash(bytes) !== baseHash) return false
      }
      const parents = preserveFolderTimes ? await this.parentTimes(clean) : []
      try {
        await moveToTrash(await locate(this.dir, clean))
      } finally {
        await this.restoreParents(parents)
      }
      const entry = this.entries.get(clean)
      if (!entry) return true
      const removed: VaultPath[] = []
      if (entry.kind === 'folder') {
        const prefix = clean + '/'
        for (const [p, e] of this.entries) {
          if (p === clean || p.startsWith(prefix)) {
            this.entries.delete(p)
            if (e.kind === 'note') {
              this.index.delete(p)
              this.ownWrites.delete(p)
            }
            removed.push(p)
          }
        }
      } else {
        this.entries.delete(clean)
        this.index.delete(clean)
        this.ownWrites.delete(clean)
        removed.push(clean)
      }
      await this.refreshParents([clean])
      this.indexFiles()
      this.notify({
        dir: this.dir,
        entries: [...this.entries.values()],
        changed: [],
        removed
      })
      return true
    })
  }

  renameOrMove(
    from: VaultPath,
    to: VaultPath,
    updateLinks: boolean,
    journal?: JournalHandler
  ): Promise<void> {
    return this.run(async () => {
      const cleanFrom = parseVaultPath(from)
      const cleanTo = parseVaultPath(to)
      if (cleanFrom === cleanTo) return

      const fromExists = this.entries.has(cleanFrom)
      const toExists = this.entries.has(cleanTo)

      if (toExists && fromExists) {
        throw new Error('目标文件或文件夹已存在')
      }
      if (!toExists && !fromExists) {
        throw new Error('源文件或文件夹不存在')
      }

      const entry = this.entries.get(cleanFrom) ?? this.entries.get(cleanTo)
      const isFolder = entry?.kind === 'folder' || (!entry && !cleanFrom.endsWith('.md'))

      if (journal) {
        await journal.write({
          dir: this.dir,
          from: cleanFrom,
          to: cleanTo,
          kind: isFolder ? 'folder' : 'note',
          updateLinks
        })
      }

      if (fromExists) {
        const fullFrom = await locate(this.dir, cleanFrom)
        const slash = cleanTo.lastIndexOf('/')
        await ensureFolder(this.dir, cleanTo.slice(0, Math.max(slash, 0)))
        const fullTo = await locate(this.dir, cleanTo)
        try {
          await move(fullFrom, fullTo)
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code
          if (code === 'ENOENT') {
            const destStat = await stat(fullTo).catch(() => null)
            if (!destStat) throw error
          } else {
            throw error
          }
        }
      }

      const renames = new Map<VaultPath, VaultPath>()
      if (isFolder) {
        const fromPrefix = cleanFrom + '/'
        for (const [p] of this.entries) {
          if (p === cleanFrom || p.startsWith(fromPrefix)) {
            const suffix = p.slice(cleanFrom.length)
            renames.set(p, parseVaultPath(cleanTo + suffix))
          }
        }
        if (!renames.has(cleanFrom)) {
          renames.set(cleanFrom, cleanTo)
        }
      } else {
        renames.set(cleanFrom, cleanTo)
      }

      for (const [oldP, newP] of renames) {
        const oldEntry = this.entries.get(oldP)
        this.entries.delete(oldP)
        if (oldEntry) {
          // A move keeps the file's birth time and modification time.
          this.entries.set(newP, { ...oldEntry, path: newP })
          if (oldEntry.kind === 'note') {
            this.index.move(oldP, newP)
            const ownHash = this.ownWrites.get(oldP)
            this.ownWrites.delete(oldP)
            if (ownHash) this.ownWrites.set(newP, ownHash)
          }
        }
      }
      this.indexFiles()
      await this.refreshParents([cleanFrom, cleanTo])

      const changedNotes: VaultPath[] = []
      if (updateLinks) {
        const currentFiles = [...this.entries.values()]
          .filter((e) => e.kind !== 'folder')
          .map((e) => e.path)
        const mapping = buildRenameMapping(renames, currentFiles)

        const reverseMap = new Map<VaultPath, VaultPath>()
        for (const [f, t] of renames) {
          reverseMap.set(t, f)
        }

        const candidateNotes = new Set<VaultPath>()
        for (const newP of renames.values()) {
          if (this.entries.get(newP)?.kind === 'note') candidateNotes.add(newP)
        }
        if (renames.size > 1) this.index.parseAll()
        for (const [oldP] of renames) {
          for (const [notePath] of this.index.mayLinkTo(oldP)) candidateNotes.add(notePath)
        }

        const rewrite = async (notePath: VaultPath): Promise<void> => {
          const ent = this.entries.get(notePath)
          if (!ent || ent.kind !== 'note') return
          const oldSourcePath = reverseMap.get(notePath) ?? notePath
          const currentVersion = await this.readNote(notePath)
          if (!currentVersion) return

          // The index has the links parsed already when it holds the same text.
          const indexed = this.index.get(notePath)
          const links =
            indexed?.text === currentVersion.text
              ? indexed.links
              : extractLinks(currentVersion.text)
          const newText = rewriteNoteLinks(
            notePath,
            oldSourcePath,
            currentVersion.text,
            links,
            mapping,
            this.config
          )
          if (newText !== null && newText !== currentVersion.text) {
            const bytes = Buffer.from(newText, 'utf8')
            const nextHash = hash(bytes)
            const file = await openExisting(await this.filePath(notePath), 'readWrite')
            try {
              await overwrite(file, bytes)
              this.ownWrites.set(notePath, nextHash)
              this.index.set(notePath, newText)
              changedNotes.push(notePath)
            } finally {
              await file.close()
            }
          }
        }
        // Each note is its own file, so several can be read and written at once.
        const queue = [...candidateNotes]
        let next = 0
        const worker = async (): Promise<void> => {
          while (next < queue.length) await rewrite(queue[next++])
        }
        await Promise.all(
          Array.from({ length: Math.min(REWRITE_CONCURRENCY, queue.length) }, worker)
        )
      }

      if (journal) {
        await journal.clear()
      }

      this.notify({
        dir: this.dir,
        entries: [...this.entries.values()],
        changed: [...changedNotes, ...renames.values()],
        removed: [...renames.keys()],
        renamed: [...renames].map(([from, to]) => ({ from, to }))
      })
    })
  }

  /** Fresh directory stats, without statting or reading file contents. */
  listFolders(): Promise<(VaultEntry & { kind: 'folder' })[]> {
    return this.run(
      async () =>
        [...(await scanVault(this.dir, true)).values()] as (VaultEntry & { kind: 'folder' })[]
    )
  }

  readFolderTimes(path: VaultPath): Promise<FileTimes | null> {
    return this.run(() => this.folderTimesAt(path))
  }

  private async folderTimesAt(path: VaultPath): Promise<FileTimes | null> {
    try {
      const full = await locate(this.dir, path)
      const stats = await lstat(full)
      return stats.isDirectory() ? timesOf(stats) : null
    } catch (error) {
      if (missing(error)) return null
      throw error
    }
  }

  setFolderTimes(path: VaultPath, times: FileTimes): Promise<FileTimes> {
    return this.run(async () => {
      const parents = await this.parentTimes(path)
      try {
        await this.folder(path)
        const file = await openExisting(await locate(this.dir, path), 'read')
        try {
          const stats = await file.stat()
          if (!stats.isDirectory()) throw new Error('不是文件夹')
          const before = timesOf(stats)
          if (before.ctime !== times.ctime || before.mtime !== times.mtime)
            await setTimes(file, times)
          const actual = timesOf(await file.stat())
          this.entries.set(path, { path, kind: 'folder', ...actual })
          this.pushTimesLater()
          return actual
        } finally {
          await file.close()
        }
      } finally {
        await this.restoreParents(parents)
      }
    })
  }

  removeFolder(path: VaultPath): Promise<boolean> {
    return this.run(async () => {
      const parents = await this.parentTimes(path)
      try {
        const exists = await this.folderTimesAt(path)
        const removed = !exists || (await removeEmptyFolder(await locate(this.dir, path)))
        if (removed) {
          this.entries.delete(path)
          this.notify({
            dir: this.dir,
            entries: [...this.entries.values()],
            changed: [],
            removed: [path]
          })
        }
        return removed
      } finally {
        await this.restoreParents(parents)
      }
    })
  }

  private async parentTimes(path: string): Promise<{ path: VaultPath; times: FileTimes }[]> {
    const result: { path: VaultPath; times: FileTimes }[] = []
    for (
      let parent = path.slice(0, Math.max(0, path.lastIndexOf('/')));
      parent;
      parent = parent.slice(0, Math.max(0, parent.lastIndexOf('/')))
    ) {
      if (parent === '.mote') break
      const clean = parseVaultPath(parent)
      const times = await this.folderTimesAt(clean)
      if (times) result.push({ path: clean, times })
    }
    return result
  }

  private async restoreParents(parents: { path: VaultPath; times: FileTimes }[]): Promise<void> {
    for (const { path, times } of parents) {
      const file = await openExisting(await locate(this.dir, path), 'read')
      try {
        const actual = timesOf(await file.stat())
        if (actual.ctime !== times.ctime || actual.mtime !== times.mtime)
          await setTimes(file, times)
        this.entries.set(path, { path, kind: 'folder', ...timesOf(await file.stat()) })
      } finally {
        await file.close()
      }
    }
  }

  /** Every file of the vault, hashed now. Reads every byte, so a large attachment makes it slow. */
  async listFiles(): Promise<VaultFile[]> {
    const paths = [...(await this.scan()).values()]
      .filter((entry) => entry.kind !== 'folder')
      .map((entry) => entry.path)
    const files: VaultFile[] = []
    let next = 0
    const worker = async (): Promise<void> => {
      while (next < paths.length) {
        const path = paths[next++]
        const file = await this.readWithTimes(path)
        if (file) {
          files.push({ path, hash: hash(file.bytes), size: file.bytes.length, times: file.times })
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(8, paths.length) }, worker))
    return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  }

  /** The file's bytes, or null when no file is there. */
  async readFile(path: VaultPath): Promise<Buffer | null> {
    return (await this.readWithTimes(path))?.bytes ?? null
  }

  /** The file's bytes and its times, read through one open file. Null when no file is there. */
  async readWithTimes(path: VaultPath): Promise<{ bytes: Buffer; times: FileTimes } | null> {
    try {
      const file = await openExisting(await locate(this.dir, path), 'read')
      try {
        const stats = await file.stat()
        return stats.isFile() ? { bytes: await file.readFile(), times: timesOf(stats) } : null
      } finally {
        await file.close()
      }
    } catch (error) {
      if (missing(error) || (error as NodeJS.ErrnoException).code === 'EISDIR') return null
      throw error
    }
  }

  /**
   * Writes any file, note or attachment, from its bytes. A null `baseHash` creates the file and its
   * folders and fails if anything is there. Otherwise the file must still hash to `baseHash`. The
   * renderer hears of it as a change on disk, so an open note reloads or goes to conflict.
   * `times` are set in the same step, so the watcher reads them with the bytes. Bytes the file
   * already has are not written again: only the times change.
   */
  writeFile(
    path: VaultPath,
    bytes: Buffer,
    baseHash: ContentHash | null,
    times?: FileTimes,
    preserveFolderTimes = false
  ): Promise<FileWriteResult> {
    return this.run(async (): Promise<FileWriteResult> => {
      const clean = parseVaultPath(path)
      if (this.closed) throw new Error('笔记库已切换')
      const same = baseHash !== null && hash(bytes) === baseHash
      const parents = preserveFolderTimes ? await this.parentTimes(clean) : []
      try {
        if (baseHash === null) {
          await this.folder(clean.slice(0, Math.max(clean.lastIndexOf('/'), 0)))
          await createFile(await locate(this.dir, clean), bytes, times)
        } else {
          const written = await this.overwriteOver(clean, bytes, baseHash, times)
          if (!written.ok) return written
        }
      } catch (error) {
        if (missing(error)) return { ok: false, disk: null }
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          const now = await this.readFile(clean)
          return { ok: false, disk: now && hash(now) }
        }
        throw error
      } finally {
        await this.restoreParents(parents)
      }
      const note = kind(clean) === 'note'
      if (same) {
        // Only the times changed. The watcher still hears it, and must not take it for an edit.
        if (note) this.ownWrites.set(clean, baseHash)
        return { ok: true }
      }
      const added = !this.entries.has(clean)
      if (added) {
        this.entries.set(clean, await this.fileEntry(clean))
        this.indexFiles()
      }
      // A file created in a folder changes that folder's mtime; an overwrite does not.
      const foldersChanged = baseHash === null && (await this.refreshParents([clean]))
      if (note) {
        this.ownWrites.set(clean, hash(bytes))
        // A note that is not UTF-8 has no text to index.
        try {
          this.index.set(clean, noteVersion(bytes).text)
        } catch {
          this.index.delete(clean)
        }
      }
      this.notify({
        dir: this.dir,
        entries: added || foldersChanged ? [...this.entries.values()] : undefined,
        changed: note ? [clean] : [],
        removed: []
      })
      return { ok: true }
    })
  }

  // Writes over a file in place while its bytes still hash to baseHash. Runs inside the queue.
  private async overwriteOver(
    clean: VaultPath,
    bytes: Buffer,
    baseHash: ContentHash,
    times?: FileTimes
  ): Promise<FileWriteResult> {
    const full = await locate(this.dir, clean)
    const file = await openExisting(full, 'readWrite')
    try {
      const before = await file.stat()
      if (!before.isFile()) return { ok: false, disk: null }
      const disk = hash(await file.readFile())
      const latest = await stat(full)
      if (
        before.ino !== latest.ino ||
        before.mtimeMs !== latest.mtimeMs ||
        before.size !== latest.size
      ) {
        const now = await this.readFile(clean)
        return { ok: false, disk: now && hash(now) }
      }
      if (disk !== baseHash) return { ok: false, disk }
      if (hash(bytes) !== disk) await overwrite(file, bytes)
      if (times) await setTimes(file, times)
      return { ok: true }
    } finally {
      await file.close()
    }
  }

  /**
   * 随手记: adds text as a paragraph at the end of a heading's section in the daily note of `day`,
   * or at the end of the note when the heading is null or not in it. A missing note is made, with
   * its folders, from the headings of the previous daily note. A note that is there is written
   * over only while it still hashes to the bytes just read. Every byte already there stays.
   */
  addToDaily(day: Date, heading: string | null, text: string): Promise<DailyAddResult> {
    return this.run(async (): Promise<DailyAddResult> => {
      if (this.closed) throw new Error('笔记库已切换')
      const path = dailyNotePath(this.config.daily, day)
      if (!path) return { ok: false, error: 'mote 还不会按这个笔记库的日记格式取文件名，没有写入' }
      const changed: DailyAddResult = {
        ok: false,
        error: '今天的日记刚被别的程序改过，没有写入，再记一次'
      }
      const current = await this.readFile(path)
      let raw: string
      if (current) {
        try {
          raw = noteVersion(current).text
        } catch {
          return { ok: false, error: '今天的日记不是 UTF-8 编码，没有写入' }
        }
      } else {
        const notes = [...this.entries.values()].filter((e) => e.kind === 'note').map((e) => e.path)
        const previous = previousDailyNote(notes, this.config.daily, day)
        const before = previous && (await this.readFile(previous))
        let previousText = ''
        try {
          previousText = before ? noteVersion(before).text : ''
        } catch {
          // A previous note that is not UTF-8 gives no headings.
        }
        raw = dailySkeleton(previousText)
      }
      const next = insertIntoSection(raw, heading, text)
      if (next === raw) return { ok: false, error: '没有要记的内容' }
      const bytes = Buffer.from(next, 'utf8')
      try {
        if (current) {
          if (!(await this.overwriteOver(path, bytes, hash(current))).ok) return changed
        } else {
          await this.folder(path.slice(0, Math.max(path.lastIndexOf('/'), 0)))
          await createFile(await locate(this.dir, path), bytes)
        }
      } catch (error) {
        if (missing(error) || (error as NodeJS.ErrnoException).code === 'EEXIST') return changed
        throw error
      }
      const created = !this.entries.has(path)
      if (created) {
        this.entries.set(path, await this.fileEntry(path))
        this.indexFiles()
      }
      const foldersChanged = !current && (await this.refreshParents([path]))
      this.ownWrites.set(path, hash(bytes))
      this.index.set(path, next)
      this.notify({
        dir: this.dir,
        entries: created || foldersChanged ? [...this.entries.values()] : undefined,
        changed: [path],
        removed: []
      })
      return { ok: true, path, created: !current }
    })
  }

  async readNote(path: VaultPath): Promise<NoteVersion | null> {
    if (kind(path) !== 'note') throw new Error('请选择 Markdown 笔记')
    try {
      return await readNoteFile(await this.filePath(path))
    } catch (error) {
      if (missing(error)) return null
      throw error
    }
  }

  createNote(path: VaultPath): Promise<void> {
    return this.run(async () => {
      const note = parseVaultPath(path)
      if (this.closed || kind(note) !== 'note') throw new Error('笔记库已切换或路径无效')
      await ensureFolder(this.dir, note.slice(0, Math.max(note.lastIndexOf('/'), 0)))
      try {
        await createFile(await locate(this.dir, note))
        this.ownWrites.set(note, hash(Buffer.alloc(0)))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
      await this.refresh(new Set([note]), false)
    })
  }

  writeNote(path: VaultPath, text: string, baseHash: ContentHash | null): Promise<WriteResult> {
    return this.run(async () => {
      if (this.closed || kind(path) !== 'note') throw new Error('笔记库已切换或路径无效')
      const bytes = Buffer.from(text, 'utf8')
      const nextHash = hash(bytes)
      try {
        if (baseHash === null) {
          // A note that is not on disk yet, such as today's daily note, is created with the text
          // you typed, after its missing folders. A file already there is a conflict.
          await this.folder(path.slice(0, Math.max(path.lastIndexOf('/'), 0)))
          await createFile(await this.filePath(path), bytes)
          this.ownWrites.set(path, nextHash)
          this.index.set(path, text)
          return { ok: true, hash: nextHash }
        }
        const full = await this.filePath(path)
        const file = await openExisting(full, 'readWrite')
        try {
          const before = await file.stat()
          if (!before.isFile()) return { ok: false, disk: null }
          const disk = noteVersion(await file.readFile())
          const latest = await stat(full)
          if (
            before.ino !== latest.ino ||
            before.dev !== latest.dev ||
            before.mtimeMs !== latest.mtimeMs ||
            before.ctimeMs !== latest.ctimeMs ||
            before.size !== latest.size
          ) {
            return { ok: false, disk: await this.readNote(path) }
          }
          if (disk.hash !== baseHash) return { ok: false, disk }
          if (disk.hash === nextHash) return { ok: true, hash: nextHash }
          await overwrite(file, bytes)
          this.ownWrites.set(path, nextHash)
          this.index.set(path, text)
          return { ok: true, hash: nextHash }
        } finally {
          await file.close()
        }
      } catch (error) {
        if (missing(error)) return { ok: false, disk: null }
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          return { ok: false, disk: await this.readNote(path) }
        }
        throw error
      }
    })
  }
}
