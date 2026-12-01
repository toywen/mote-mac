import type { AiTagSummary, Hit, VaultPath } from './ipc.ts'
import { extractNoteMeta, type NoteMeta } from './markdown.ts'
import type { LinkRef } from './model.ts'
import {
  buildLinkIndex,
  fileNameKey,
  linkpathNames,
  resolveLink,
  type LinkIndex
} from './resolve.ts'
import { preview } from './hits.ts'
import { bySearchOrder } from './search.ts'
import { sourceText } from './text.ts'

export type IndexedNote = {
  readonly text: string
  readonly links: LinkRef[]
  readonly tags: string[]
}

type Entry = IndexedNote & { meta: NoteMeta | null; names: string[] }

export class NoteIndex {
  private readonly notes = new Map<VaultPath, Entry>()
  private links: LinkIndex = buildLinkIndex([])
  // Link name, as linkpathNames gives it, to the parsed notes with a link through that name.
  private readonly linkers = new Map<string, Set<VaultPath>>()
  // Notes not parsed yet, so missing from linkers. parseSome works through them.
  private readonly unparsed = new Set<VaultPath>()
  // Note paths in bySearchOrder, made on first use.
  private order: VaultPath[] | null = null
  private readonly onUnparsed: () => void

  // onUnparsed hears that a note waits to be parsed, so the owner can call parseSome later.
  constructor(onUnparsed: () => void = () => {}) {
    this.onUnparsed = onUnparsed
  }

  setFiles(files: Iterable<VaultPath>): void {
    this.links = buildLinkIndex(files)
  }

  getLinkIndex(): LinkIndex {
    return this.links
  }

  set(path: VaultPath, raw: string): void {
    this.put(path, sourceText(raw).text, null)
  }

  // Moves a note to a new path. Its links stay parsed, since they do not depend on the path.
  move(from: VaultPath, to: VaultPath): void {
    const entry = this.notes.get(from)
    if (!entry) return
    this.delete(from)
    this.put(to, entry.text, entry.meta)
  }

  delete(path: VaultPath): void {
    if (!this.notes.has(path)) return
    this.forget(path)
    this.notes.delete(path)
    if (this.order) this.order.splice(this.order.indexOf(path), 1)
  }

  get(path: VaultPath): IndexedNote | undefined {
    return this.notes.get(path)
  }

  // Every note, in bySearchOrder.
  entries(): [VaultPath, IndexedNote][] {
    this.order ??= [...this.notes.keys()].sort(bySearchOrder)
    return this.order.map((path) => [path, this.notes.get(path) as Entry])
  }

  // Parses unparsed notes for about `ms` milliseconds. Says whether any are left.
  parseSome(ms: number): boolean {
    const end = performance.now() + ms
    for (const path of this.unparsed) {
      this.parse(path, this.notes.get(path) as Entry)
      if (performance.now() >= end) break
    }
    return this.unparsed.size > 0
  }

  parsedAll(): boolean {
    return this.unparsed.size === 0
  }

  parseAll(): void {
    for (const path of this.unparsed) this.parse(path, this.notes.get(path) as Entry)
  }

  // Notes with a link that may resolve to this path. Parsed notes come from linkers. An unparsed
  // note is a candidate when its text could hold such a link; a percent sign may encode any part
  // of the name.
  *mayLinkTo(path: VaultPath): IterableIterator<[VaultPath, IndexedNote]> {
    const candidates = [...(this.linkers.get(fileNameKey(path)) ?? [])]
    if (this.unparsed.size) {
      const name = path
        .slice(path.lastIndexOf('/') + 1)
        .replace(/\.md$/i, '')
        .toLowerCase()
      for (const source of this.unparsed) {
        const text = (this.notes.get(source) as Entry).text
        if (source === path || text.includes('%') || text.toLowerCase().includes(name))
          candidates.push(source)
      }
    }
    for (const source of candidates) {
      const entry = this.notes.get(source)
      if (entry) yield [source, entry]
    }
  }

  backlinks(target: VaultPath): Hit[] {
    const hits: Hit[] = []
    for (const [path, note] of this.mayLinkTo(target)) {
      for (const link of note.links) {
        if (resolveLink(this.links, link.target, path) !== target) continue
        const { from, to } = link.range
        hits.push({ path, from, to, preview: preview(note.text, from, to) })
      }
    }
    return hits
  }

  // Unique tags across the vault with the number of notes carrying each, most used first.
  listTags(): AiTagSummary[] {
    const counts = new Map<string, { tag: string; count: number }>()
    for (const [, note] of this.notes) {
      for (const tag of note.tags) {
        const key = tag.toLowerCase()
        const entry = counts.get(key)
        if (entry) entry.count += 1
        else counts.set(key, { tag, count: 1 })
      }
    }
    return [...counts.values()].sort(
      (a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-CN')
    )
  }

  // Notes carrying `tag` or a nested subtag (`#tag/...`), matched case-insensitively.
  notesWithTag(tag: string): VaultPath[] {
    const needle = tag.trim().toLowerCase()
    const prefix = `${needle}/`
    const matched: VaultPath[] = []
    for (const [path, note] of this.notes) {
      if (
        note.tags.some((t) => {
          const lower = t.toLowerCase()
          return lower === needle || lower.startsWith(prefix)
        })
      ) {
        matched.push(path)
      }
    }
    return matched.sort((a, b) => a.localeCompare(b, 'zh-CN'))
  }

  private put(path: VaultPath, text: string, meta: NoteMeta | null): void {
    const known = this.notes.has(path)
    this.forget(path)
    // The getters parse on first use. An entry replaced since then parses for its reader only.
    const parse = (): NoteMeta =>
      this.notes.get(path) === entry
        ? this.parse(path, entry)
        : (entry.meta ??= extractNoteMeta(text))
    const entry: Entry = {
      text,
      meta: null,
      names: [],
      get links() {
        return parse().links
      },
      get tags() {
        return parse().tags
      }
    }
    this.notes.set(path, entry)
    if (this.order && !known) this.order.splice(searchSlot(this.order, path), 0, path)
    if (meta) {
      entry.meta = meta
      this.register(path, entry)
    } else {
      this.unparsed.add(path)
      this.onUnparsed()
    }
  }

  private parse(path: VaultPath, entry: Entry): NoteMeta {
    if (!entry.meta) {
      entry.meta = extractNoteMeta(entry.text)
      this.register(path, entry)
    }
    return entry.meta
  }

  private register(path: VaultPath, entry: Entry): void {
    this.unparsed.delete(path)
    const names = new Set<string>()
    for (const link of (entry.meta as NoteMeta).links)
      for (const name of linkpathNames(link.target, path)) names.add(name)
    entry.names = [...names]
    for (const name of names) {
      const set = this.linkers.get(name)
      if (set) set.add(path)
      else this.linkers.set(name, new Set([path]))
    }
  }

  private forget(path: VaultPath): void {
    this.unparsed.delete(path)
    const entry = this.notes.get(path)
    if (!entry) return
    for (const name of entry.names) {
      const set = this.linkers.get(name)
      set?.delete(path)
      if (set?.size === 0) this.linkers.delete(name)
    }
    entry.names = []
  }
}

// Where path goes in a list kept in bySearchOrder.
function searchSlot(order: VaultPath[], path: VaultPath): number {
  let low = 0
  let high = order.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (bySearchOrder(order[mid], path) < 0) low = mid + 1
    else high = mid
  }
  return low
}
