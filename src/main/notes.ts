import { createHash } from 'node:crypto'
import { constants, lstat, type Dirent } from 'node:fs'
import { open, readdir } from 'node:fs/promises'
import { extname, join } from 'node:path'
import {
  parseVaultPath,
  type ContentHash,
  type FileTimes,
  type NoteVersion,
  type VaultEntry,
  type VaultPath
} from '../core/ipc.ts'
import { timesOf } from './vaultFs.ts'

export function missing(error: unknown): boolean {
  return ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')
}

export function hash(bytes: Buffer): ContentHash {
  return createHash('sha256').update(bytes).digest('hex') as ContentHash
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export function noteVersion(bytes: Buffer): NoteVersion {
  return { text: utf8.decode(bytes), hash: hash(bytes) }
}

export function kind(name: string): 'note' | 'file' {
  return extname(name).toLowerCase() === '.md' ? 'note' : 'file'
}

// Null for a file that is gone. Uses the callback lstat: for 10,000 files, the one in fs/promises
// takes twice as long.
function timesAt(path: string): Promise<FileTimes | null> {
  return new Promise((done, fail) =>
    lstat(path, (error, stats) => {
      if (!error) done(timesOf(stats))
      else if (missing(error)) done(null)
      else fail(error)
    })
  )
}

// Entry times, read at once. Links, hidden entries and vanished entries have no times.
function folderTimes(
  dir: string,
  entries: Dirent[],
  foldersOnly = false
): Promise<(FileTimes | null)[]> {
  return Promise.all(
    entries.map((entry) =>
      (entry.isDirectory() || (!foldersOnly && entry.isFile())) && !entry.name.startsWith('.')
        ? timesAt(join(dir, entry.name))
        : null
    )
  )
}

export async function scanVault(
  root: string,
  foldersOnly = false
): Promise<Map<VaultPath, VaultEntry>> {
  const result = new Map<VaultPath, VaultEntry>()
  async function visit(dir: string, prefix: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true }).catch((error: unknown) => {
      if (!prefix || !missing(error)) throw error
      return []
    })
    const times = await folderTimes(dir, entries, foldersOnly)
    for (const [i, entry] of entries.entries()) {
      if (entry.name.startsWith('.')) continue
      const path = parseVaultPath(prefix + entry.name)
      const at = times[i]
      if (entry.isDirectory() && at) {
        result.set(path, { path, kind: 'folder', ...at })
        await visit(join(dir, entry.name), path + '/')
      } else if (at && !foldersOnly) {
        result.set(path, { path, kind: kind(path), ...at })
      }
    }
  }
  await visit(root, '')

  const moteAttachments = join(root, '.mote', 'attachments')
  async function visitAttachments(dir: string, prefix: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    const times = await folderTimes(dir, entries, foldersOnly)
    for (const [i, entry] of entries.entries()) {
      if (entry.name.startsWith('.')) continue
      try {
        const path = parseVaultPath(prefix + entry.name)
        const at = times[i]
        if (entry.isDirectory() && at) {
          result.set(path, { path, kind: 'folder', ...at })
          await visitAttachments(join(dir, entry.name), path + '/')
        } else if (at && !foldersOnly) {
          result.set(path, { path, kind: 'file', ...at })
        }
      } catch {
        // ignore invalid entries
      }
    }
  }
  await visitAttachments(moteAttachments, '.mote/attachments/')

  return result
}

async function readNoteBytes(full: string): Promise<Buffer | null> {
  try {
    const file = await open(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      return await file.readFile()
    } finally {
      await file.close()
    }
  } catch (error) {
    if (missing(error) || (error as NodeJS.ErrnoException).code === 'EISDIR') return null
    throw error
  }
}

export async function readNoteFile(full: string): Promise<NoteVersion | null> {
  const bytes = await readNoteBytes(full)
  return bytes && noteVersion(bytes)
}

// The text of each note, without hashing it. Null for a note that is gone, unreadable or not UTF-8.
export async function readNoteTexts(
  root: string,
  paths: VaultPath[],
  concurrency = 32
): Promise<(string | null)[]> {
  const result: (string | null)[] = new Array(paths.length)
  let next = 0
  async function worker(): Promise<void> {
    while (next < paths.length) {
      const index = next++
      result[index] = await readNoteBytes(join(root, paths[index]))
        .then((bytes) => bytes && utf8.decode(bytes))
        .catch(() => null)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, paths.length) }, worker))
  return result
}
