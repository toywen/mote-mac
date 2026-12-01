import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, readdir } from 'node:fs/promises'
import { extname, join } from 'node:path'
import {
  parseVaultPath,
  type ContentHash,
  type NoteVersion,
  type VaultEntry,
  type VaultPath
} from '../core/ipc.ts'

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

export async function scanVault(root: string): Promise<Map<VaultPath, VaultEntry>> {
  const result = new Map<VaultPath, VaultEntry>()
  async function visit(dir: string, prefix: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true }).catch((error: unknown) => {
      if (!prefix || !missing(error)) throw error
      return []
    })
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const path = parseVaultPath(prefix + entry.name)
      if (entry.isDirectory()) {
        result.set(path, { path, kind: 'folder' })
        await visit(join(dir, entry.name), path + '/')
      } else if (entry.isFile()) {
        result.set(path, { path, kind: kind(path) })
      }
    }
  }
  await visit(root, '')

  const moteAttachments = join(root, '.mote', 'attachments')
  async function visitAttachments(dir: string, prefix: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      try {
        const path = parseVaultPath(prefix + entry.name)
        if (entry.isDirectory()) {
          result.set(path, { path, kind: 'folder' })
          await visitAttachments(join(dir, entry.name), path + '/')
        } else if (entry.isFile()) {
          result.set(path, { path, kind: 'file' })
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
