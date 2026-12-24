import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { ContentHash, Seq, Times, FolderChange } from 'mote-sync-protocol'

/**
 * One file as this device last synced it: the bytes it had (null once deleted), the vault seq
 * that change got, and the times the sync service keeps for it. `hash` is the sync base for a merge.
 */
export type FileState = { hash: ContentHash | null; seq: Seq } & Times

/** Version 3 adds folders and replays the shared feed without discarding file times. */
const VERSION = 3

/**
 * The sync state table of one vault. `seq` is the cursor for `GET changes?since=`: every change
 * up to it is applied here. A table for another server counts as no table.
 */
export type SyncState = {
  version: typeof VERSION
  serverUrl: string
  seq: Seq
  files: Record<string, FileState>
  folders: Record<string, FolderChange>
  folderTimes?: true
}

export function emptyState(serverUrl: string): SyncState {
  return { version: VERSION, serverUrl, seq: 0 as Seq, files: {}, folders: {} }
}

export function stateFile(stateDir: string, vaultId: string): string {
  return join(stateDir, `${vaultId}.json`)
}

/** Reads the table. A missing, unreadable or foreign one gives an empty table: a first sync. */
export async function loadState(file: string, serverUrl: string): Promise<SyncState> {
  let value: unknown
  try {
    value = JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return emptyState(serverUrl)
  }
  const state = value as (Partial<Omit<SyncState, 'version'>> & { version?: number }) | null
  if (
    !state ||
    state.serverUrl !== serverUrl ||
    !Number.isSafeInteger(state.seq) ||
    typeof state.files !== 'object' ||
    state.files === null
  ) {
    return emptyState(serverUrl)
  }
  if (state.version === VERSION) {
    return {
      version: VERSION,
      serverUrl,
      seq: state.seq as Seq,
      files: state.files,
      folders: state.folders ?? {},
      ...(state.folderTimes ? { folderTimes: true as const } : {})
    }
  }
  // A table from before times keeps its files but pulls every change again, so each file learns
  // the times the service keeps.
  const files: Record<string, FileState> = {}
  for (const [path, file] of Object.entries(state.files)) {
    files[path] =
      state.version === 2 ? file : { hash: file.hash, seq: file.seq, ctime: null, mtime: null }
  }
  return { version: VERSION, serverUrl, seq: 0 as Seq, files, folders: {} }
}

/** Writes a temporary file and renames it over the table, so a crash leaves the old table or the new one. */
export async function saveState(file: string, state: SyncState): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  await writeFile(tmp, JSON.stringify(state))
  await rename(tmp, file)
}
