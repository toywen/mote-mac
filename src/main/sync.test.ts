import { createHash } from 'node:crypto'
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  asVaultPath,
  nextTimes,
  type Change,
  type CommitItem,
  type ContentHash,
  type Seq,
  type ServerMessage
} from 'mote-sync-protocol'
import fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { VaultPath } from '../core/ipc.ts'
import {
  conflictPath,
  deletionNeedsConfirm,
  improves,
  Sync,
  timesToSet,
  type SyncVault
} from './sync.ts'
import { RemoteError, type Remote, type SocketEvents } from './syncRemote.ts'
import { loadState, saveState, stateFile, type SyncState } from './syncState.ts'
import { Vault } from './vault.ts'

const sha = (bytes: Buffer | string): ContentHash =>
  createHash('sha256').update(bytes).digest('hex') as ContentHash
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))

/** The sync service's commit, change and blob rules in memory, for any number of devices. */
class FakeServer {
  online = true
  vaultName = 'v'
  readonly renameCalls: string[] = []
  /** False stands in for a service from before times: it takes them in commits and keeps none. */
  keepsTimes = true
  private seq = 0
  readonly files = new Map<string, Change>()
  readonly blobs = new Map<string, Buffer>()
  readonly commits: { device: string; item: CommitItem }[] = []
  /** Every commit request, refused ones included. */
  readonly attempts: { device: string; item: CommitItem }[] = []
  private readonly sockets = new Map<SocketEvents, string>()

  setOnline(online: boolean): void {
    this.online = online
    if (!online) for (const events of [...this.sockets.keys()]) this.drop(events)
  }

  private drop(events: SocketEvents): void {
    this.sockets.delete(events)
    events.onClose()
  }

  remote(device: string): Remote {
    const up = (): void => {
      if (!this.online) throw new RemoteError(null, 'offline')
    }
    return {
      listVaults: async () => {
        up()
        return {
          vaults: [{ id: 'v', name: this.vaultName, seq: this.seq }],
          fileTimes: this.keepsTimes
        } as never
      },
      renameVaultIfDefault: async (name) => {
        up()
        this.renameCalls.push(name)
        if (this.vaultName === 'vault') this.vaultName = name
        return { id: 'v', name: this.vaultName, seq: this.seq } as never
      },
      changes: async (since) => {
        up()
        const changes = [...this.files.values()]
          .filter((c) => c.seq > since)
          .sort((a, b) => a.seq - b.seq)
        return { changes, next: this.seq as Seq, complete: true }
      },
      commit: async (item) => {
        up()
        this.attempts.push({ device, item })
        const current = this.files.get(item.path)
        const currentSeq = current?.seq ?? 0
        if (item.baseSeq !== currentSeq) {
          return { ok: false, conflict: { hash: current?.hash ?? null, seq: currentSeq as Seq } }
        }
        this.commits.push({ device, item })
        const seq = ++this.seq as Seq
        const live = current && !current.deleted ? current : null
        this.files.set(
          item.path,
          item.deleted
            ? { path: item.path, seq, deleted: true, hash: null, size: 0 }
            : {
                path: item.path,
                seq,
                deleted: false,
                hash: item.hash,
                size: this.blobs.get(item.hash)!.length,
                ...(this.keepsTimes ? nextTimes(live, item) : { ctime: null, mtime: null })
              }
        )
        const message: ServerMessage = { type: 'change', vault: 'v' as never, seq }
        for (const [events, owner] of this.sockets)
          if (owner !== device) setImmediate(() => events.onMessage(message))
        return { ok: true, seq }
      },
      head: async (hash) => {
        up()
        return this.blobs.has(hash)
      },
      putBlob: async (hash, bytes) => {
        up()
        this.blobs.set(hash, bytes)
      },
      getBlob: async (hash) => {
        up()
        return this.blobs.get(hash) ?? null
      },
      openSocket: async (events) => {
        up()
        this.sockets.set(events, device)
        return { close: () => this.sockets.delete(events) }
      }
    }
  }
}

let base: string
let server: FakeServer
const devices: { vault: Vault; sync: Sync }[] = []

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'mote-sync-test-')))
  server = new FakeServer()
})

afterEach(async () => {
  for (const { vault, sync } of devices.splice(0)) {
    await sync.stop()
    vault.close()
  }
  await rm(base, { recursive: true, force: true })
})

async function device(
  name: string,
  files: Record<string, string> = {}
): Promise<{ dir: string; vault: Vault; sync: Sync }> {
  const dir = join(base, name)
  await mkdir(dir, { recursive: true })
  for (const [path, text] of Object.entries(files)) await writeFile(join(dir, path), text)
  const vault = await Vault.open(dir, () => {})
  const sync = new Sync({
    vault,
    config: {
      serverUrl: 'http://fake',
      token: name,
      vaultId: 'v',
      deviceName: name,
      vaultName: name
    },
    stateDir: join(base, `${name}-state`),
    trash: (full) => rm(full),
    remote: server.remote(name),
    debounceMs: 30,
    now: () => new Date(2026, 10, 23, 9, 5).getTime()
  })
  devices.push({ vault, sync })
  await sync.start()
  return { dir, vault, sync }
}

async function until(
  what: string,
  test: () => boolean | Promise<boolean>,
  ms = 8000,
  every = 10
): Promise<void> {
  const end = Date.now() + ms
  while (!(await test())) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`)
    await sleep(every)
  }
}

/** Idle and nothing pending for 300 ms, ten times the test's upload delay. */
async function settled(...syncs: Sync[]): Promise<void> {
  let since = Date.now()
  await until('idle', () => {
    if (!syncs.every((s) => s.status().state === 'idle' && s.status().pending === 0))
      since = Date.now()
    return Date.now() - since > 300
  })
}

const text = (dir: string, path: string): Promise<string | null> =>
  readFile(join(dir, path), 'utf8').catch(() => null)

type Times = { ctime: number; mtime: number }

/** The file's 创建时间 and 修改时间 as mote reads them. */
async function timesAt(dir: string, path: string): Promise<Times> {
  const stats = await lstat(join(dir, path))
  return { ctime: Math.round(stats.birthtimeMs), mtime: Math.round(stats.mtimeMs) }
}

/** Gives a file older times, the way a file written long ago has them. */
async function age(dir: string, path: string, times: Times): Promise<void> {
  await utimes(join(dir, path), new Date(times.ctime), new Date(times.ctime))
  await utimes(join(dir, path), new Date(times.mtime), new Date(times.mtime))
}

const OLD: Times = {
  ctime: Date.UTC(2020, 0, 2, 3, 4, 5, 678),
  mtime: Date.UTC(2021, 5, 6, 7, 8, 9, 123)
}

async function save(vault: Vault, path: string, change: (text: string) => string): Promise<void> {
  const before = (await vault.readNote(path as VaultPath))!
  expect(await vault.writeNote(path as VaultPath, change(before.text), before.hash)).toMatchObject({
    ok: true
  })
}

describe('the state table', () => {
  const state: SyncState = {
    version: 3,
    folders: {},
    serverUrl: 'https://s',
    seq: 7 as Seq,
    files: {
      'a.md': { hash: sha('a'), seq: 7 as Seq, ctime: 1000, mtime: 2000 },
      'gone.md': { hash: null, seq: 3 as Seq, ctime: null, mtime: null }
    }
  }

  it('reads back what was written, and a crash mid-write leaves the old table', async () => {
    const file = stateFile(join(base, 'state'), 'v')
    await saveState(file, state)
    await writeFile(`${file}.tmp`, '{"serverUrl":"https://s","seq":9,"fi')
    expect(await loadState(file, 'https://s')).toEqual(state)
    expect((await readdir(join(base, 'state'))).sort()).toEqual(['v.json', 'v.json.tmp'])
    await saveState(file, { ...state, seq: 8 as Seq })
    expect((await loadState(file, 'https://s')).seq).toBe(8)
    expect(await readdir(join(base, 'state'))).toEqual(['v.json'])
  })

  it('starts over when the table is unreadable or belongs to another server', async () => {
    const file = stateFile(join(base, 'state'), 'v')
    const empty = (url: string): SyncState => ({
      version: 3,
      folders: {},
      serverUrl: url,
      seq: 0 as Seq,
      files: {}
    })
    expect(await loadState(file, 'https://s')).toEqual(empty('https://s'))
    await saveState(file, state)
    expect(await loadState(file, 'https://other')).toEqual(empty('https://other'))
    await writeFile(file, 'not json')
    expect(await loadState(file, 'https://s')).toEqual(empty('https://s'))
  })

  it('lets a restarted device go on without uploading again', async () => {
    const a = await device('a', { 'x.md': 'x\n' })
    await settled(a.sync)
    await a.sync.stop()
    const table = await loadState(stateFile(join(base, 'a-state'), 'v'), 'http://fake')
    expect(table.files['x.md']).toMatchObject({ hash: sha('x\n'), seq: 1 })
    const commits = server.commits.length
    await a.sync.start()
    await settled(a.sync)
    expect(server.commits.length).toBe(commits)
  })
})

describe('vault name reconciliation', () => {
  it('names the default server vault once and keeps an established name', async () => {
    server.vaultName = 'vault'
    const first = await device('life-os')
    await settled(first.sync)
    expect(server.vaultName).toBe('life-os')
    expect(server.renameCalls).toEqual(['life-os'])

    const second = await device('notes')
    await settled(second.sync)
    expect(server.vaultName).toBe('life-os')
    expect(server.renameCalls).toEqual(['life-os'])
  })
})

describe('conflict file names', () => {
  const at = new Date(2026, 10, 23, 9, 5)
  it('put device and minute in the name, next to the file', () => {
    expect(conflictPath('日记/今天.md', 'MacBook', at)).toBe(
      '日记/今天 (冲突 MacBook 202611230905).md'
    )
    expect(conflictPath('a.md', 'Mac', at, 2)).toBe('a (冲突 Mac 202611230905)-2.md')
    expect(conflictPath('.mote/attachments/图.png', 'a/b', at)).toBe(
      '.mote/attachments/图 (冲突 a-b 202611230905).png'
    )
    expect(conflictPath('README', ' ', at)).toBe('README (冲突 设备 202611230905)')
  })
})

describe('deletion protection', () => {
  it('needs more than 20 files and more than half of them', () => {
    expect(deletionNeedsConfirm(21, 40)).toBe(true)
    expect(deletionNeedsConfirm(20, 20)).toBe(false)
    expect(deletionNeedsConfirm(21, 42)).toBe(false)
    expect(deletionNeedsConfirm(25, 25)).toBe(true)
  })

  it('stops sync when the vault is emptied, and commits the deletions once confirmed', async () => {
    const files = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`n${i}.md`, `${i}\n`]))
    const a = await device('a', files)
    await settled(a.sync)
    for (const name of Object.keys(files)) await rm(join(a.dir, name))
    await until('blocked', () => a.sync.status().state === 'blocked')
    await sleep(200)
    expect(server.commits.filter((c) => c.item.deleted)).toEqual([])
    a.sync.confirmDeletions()
    await settled(a.sync)
    expect(server.commits.filter((c) => c.item.deleted)).toHaveLength(25)
  })

  it('lets a few deletions through without asking', async () => {
    const a = await device('a', { 'a.md': 'a', 'b.md': 'b' })
    await settled(a.sync)
    await rm(join(a.dir, 'a.md'))
    await until('deleted', () => server.files.get('a.md')?.deleted === true)
    expect(a.sync.status().state).not.toBe('blocked')
  })
})

describe('own writes', () => {
  it('are not uploaded again by the device that downloaded them', async () => {
    const a = await device('a', { 'x.md': 'one\n' })
    await settled(a.sync)
    const b = await device('b')
    await until('b has x', async () => (await text(b.dir, 'x.md')) === 'one\n')
    await save(a.vault, 'x.md', () => 'two\n')
    await until('b has two', async () => (await text(b.dir, 'x.md')) === 'two\n')
    await settled(a.sync, b.sync)
    expect(server.attempts.filter((c) => c.device === 'b')).toEqual([])
  })
})

describe('merging', () => {
  /** Both devices hold `files`, go offline, change things, and come back one after the other. */
  async function offline(
    files: Record<string, string>,
    changeA: (dir: string, vault: Vault) => Promise<void>,
    changeB: (dir: string, vault: Vault) => Promise<void>
  ): Promise<{ a: string; b: string }> {
    const a = await device('a', files)
    await settled(a.sync)
    const b = await device('b')
    await settled(a.sync, b.sync)
    server.setOnline(false)
    await until(
      'offline',
      () => a.sync.status().state === 'offline' && b.sync.status().state === 'offline'
    )
    await changeA(a.dir, a.vault)
    await changeB(b.dir, b.vault)
    await sleep(100)
    server.setOnline(true)
    await until(
      'online',
      () => a.sync.status().state !== 'offline' && b.sync.status().state !== 'offline',
      10_000
    )
    await settled(a.sync, b.sync)
    return { a: a.dir, b: b.dir }
  }

  it('merges changes to different lines, keeping the line breaks', async () => {
    const { a, b } = await offline(
      { 'n.md': 'one\r\ntwo\r\nthree\r\n' },
      (_, vault) => save(vault, 'n.md', (t) => t.replace('one', 'ONE')),
      (_, vault) => save(vault, 'n.md', (t) => t.replace('three', 'THREE'))
    )
    expect(await text(a, 'n.md')).toBe('ONE\r\ntwo\r\nTHREE\r\n')
    expect(await text(b, 'n.md')).toBe('ONE\r\ntwo\r\nTHREE\r\n')
  })

  it('keeps both versions of the same line', async () => {
    const { a, b } = await offline(
      { 'n.md': 'one\ntwo\n' },
      (_, vault) => save(vault, 'n.md', (t) => t.replace('two', 'A')),
      (_, vault) => save(vault, 'n.md', (t) => t.replace('two', 'B'))
    )
    const merged = await text(a, 'n.md')
    expect(merged).toBe(await text(b, 'n.md'))
    expect(['one\nA\nB\n', 'one\nB\nA\n']).toContain(merged)
  })

  it('makes a conflict file for a note that is not UTF-8', async () => {
    const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a])
    const { a, b } = await offline(
      { 'n.md': 'plain\n' },
      (dir) => writeFile(join(dir, 'n.md'), latin1),
      (dir) => writeFile(join(dir, 'n.md'), 'from b\n')
    )
    for (const dir of [a, b]) {
      const names = (await readdir(dir)).filter((name) => name !== 'n.md')
      expect(names).toHaveLength(1)
      expect(names[0]).toMatch(/^n \(冲突 [ab] 202611230905\)\.md$/)
    }
    expect(await readFile(join(a, 'n.md'))).toEqual(await readFile(join(b, 'n.md')))
  })

  it('makes a conflict file on a first sync when both have the path with other bytes', async () => {
    const a = await device('a', { 'n.md': 'from a\n' })
    await settled(a.sync)
    const b = await device('b', { 'n.md': 'from b\n' })
    await settled(a.sync, b.sync)
    for (const dir of [join(base, 'a'), join(base, 'b')]) {
      expect(await text(dir, 'n.md')).toBe('from a\n')
      expect(await text(dir, 'n (冲突 b 202611230905).md')).toBe('from b\n')
    }
  })

  it('gives a merge the 修改时间 of the merge and keeps the earliest 创建时间', async () => {
    let born = 0
    let edited = 0
    const { a, b } = await offline(
      { 'n.md': 'one\ntwo\nthree\n' },
      async (dir, vault) => {
        born = (await timesAt(dir, 'n.md')).ctime
        await save(vault, 'n.md', (t) => t.replace('one', 'ONE'))
      },
      async (_, vault) => {
        await save(vault, 'n.md', (t) => t.replace('three', 'THREE'))
        edited = Date.now()
      }
    )
    expect(await text(a, 'n.md')).toBe('ONE\ntwo\nTHREE\n')
    const times = await timesAt(a, 'n.md')
    expect(await timesAt(b, 'n.md')).toEqual(times)
    expect(times.ctime).toBe(born)
    expect(times.mtime).toBeGreaterThan(edited)
  })

  it('lets the later commit of an attachment win and keeps the change over a deletion', async () => {
    const { a, b } = await offline(
      { 'p.png': 'old', 'keep.md': 'keep\n' },
      async (dir, vault) => {
        await writeFile(join(dir, 'p.png'), 'from a')
        await vault.trash('keep.md' as VaultPath, (full) => rm(full))
      },
      async (dir, vault) => {
        await writeFile(join(dir, 'p.png'), 'from b')
        await save(vault, 'keep.md', (t) => t + 'more\n')
      }
    )
    expect(await text(a, 'p.png')).toBe(await text(b, 'p.png'))
    expect(await text(a, 'keep.md')).toBe('keep\nmore\n')
    expect(await text(b, 'keep.md')).toBe('keep\nmore\n')
  })
})

describe('file times', () => {
  /** Writes a file into a device's folder before its sync starts. */
  async function before(name: string, path: string, bytes: Buffer, times: Times): Promise<void> {
    await mkdir(join(base, name), { recursive: true })
    await writeFile(join(base, name, path), bytes)
    await age(join(base, name), path, times)
  }

  it('gives the copy on another device the times of the device that wrote it, and an edit its new 修改时间', async () => {
    await before('a', 'n.md', Buffer.from('old note\n'), OLD)
    const a = await device('a')
    await settled(a.sync)
    const b = await device('b')
    await until('b has n', async () => (await text(b.dir, 'n.md')) === 'old note\n')
    await settled(a.sync, b.sync)
    expect(await timesAt(b.dir, 'n.md')).toEqual(OLD)
    expect(await timesAt(a.dir, 'n.md')).toEqual(OLD)

    await save(a.vault, 'n.md', (t) => t + 'more\n')
    const edited = await timesAt(a.dir, 'n.md')
    await until('b has the edit', async () => (await text(b.dir, 'n.md')) === 'old note\nmore\n')
    await settled(a.sync, b.sync)
    expect(edited.ctime).toBe(OLD.ctime)
    expect(await timesAt(b.dir, 'n.md')).toEqual(edited)
  })

  it('backfills times the service lacks to the earliest of each, and a rerun commits nothing', async () => {
    // A client from before times committed the note: the service has its bytes and no times.
    const bytes = Buffer.from('synced before times\n')
    const old = server.remote('old client')
    await old.putBlob(sha(bytes), bytes)
    const item = { path: asVaultPath('n.md'), baseSeq: 0 as Seq, deleted: false as const }
    await old.commit({ ...item, hash: sha(bytes), ctime: null, mtime: null })
    // a wrote the note long ago. b's copy came later, and b reaches the service first.
    const later = { ctime: OLD.ctime + 86_400_000, mtime: OLD.mtime + 86_400_000 }
    await before('a', 'n.md', bytes, OLD)
    await before('b', 'n.md', bytes, later)
    const b = await device('b')
    await settled(b.sync)
    expect(server.files.get('n.md')).toMatchObject(later)
    const a = await device('a')
    await settled(a.sync, b.sync)
    expect(server.files.get('n.md')).toMatchObject({ hash: sha(bytes), ...OLD })
    expect(await timesAt(a.dir, 'n.md')).toEqual(OLD)
    expect(await timesAt(b.dir, 'n.md')).toEqual(OLD)

    const attempts = server.attempts.length
    for (const sync of [a.sync, b.sync]) await sync.stop()
    for (const sync of [a.sync, b.sync]) await sync.start()
    await settled(a.sync, b.sync)
    expect(server.attempts.length).toBe(attempts)
    for (const dir of [a.dir, b.dir]) expect(await readFile(join(dir, 'n.md'))).toEqual(bytes)
  })

  it('learns the times after a table from before times, and commits nothing for files that have them', async () => {
    const a = await device('a', { 'n.md': 'x\n' })
    await settled(a.sync)
    const b = await device('b')
    await until('b has n', async () => (await text(b.dir, 'n.md')) === 'x\n')
    await settled(a.sync, b.sync)
    await b.sync.stop()
    // As an older mote left it: a table without times, and a copy born at its download.
    const file = stateFile(join(base, 'b-state'), 'v')
    const table = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
    const files = table.files as Record<string, { hash: string; seq: number }>
    await writeFile(
      file,
      JSON.stringify({
        serverUrl: table.serverUrl,
        seq: table.seq,
        files: Object.fromEntries(
          Object.entries(files).map(([path, f]) => [path, { hash: f.hash, seq: f.seq }])
        )
      })
    )
    await rm(join(b.dir, 'n.md'))
    await sleep(20)
    await writeFile(join(b.dir, 'n.md'), 'x\n')
    expect(await timesAt(b.dir, 'n.md')).not.toEqual(await timesAt(a.dir, 'n.md'))

    const attempts = server.attempts.length
    await b.sync.start()
    await settled(a.sync, b.sync)
    expect(server.attempts.length).toBe(attempts)
    expect(await timesAt(b.dir, 'n.md')).toEqual(await timesAt(a.dir, 'n.md'))
  })

  it('commits no times on their own to a service from before times', async () => {
    server.keepsTimes = false
    const a = await device('a', { 'n.md': 'x\n' })
    await settled(a.sync)
    const b = await device('b')
    await until('b has n', async () => (await text(b.dir, 'n.md')) === 'x\n')
    await settled(a.sync, b.sync)
    for (const sync of [a.sync, b.sync]) await sync.stop()
    for (const sync of [a.sync, b.sync]) await sync.start()
    await settled(a.sync, b.sync)
    expect(server.attempts.map((attempt) => attempt.device)).toEqual(['a'])
    expect(server.files.get('n.md')).toMatchObject({ ctime: null, mtime: null })
  })
})

describe('the times rules', () => {
  const file = { hash: sha('x'), seq: 1 as Seq }

  it('give the service a time only when it lacks one or this one is earlier', () => {
    expect(improves({ ...file, ctime: null, mtime: null }, { ctime: 5, mtime: 6 })).toBe(true)
    expect(improves({ ...file, ctime: 5, mtime: 6 }, { ctime: 5, mtime: 6 })).toBe(false)
    expect(improves({ ...file, ctime: 5, mtime: 6 }, { ctime: 9, mtime: 9 })).toBe(false)
    expect(improves({ ...file, ctime: 5, mtime: 6 }, { ctime: 4, mtime: 9 })).toBe(true)
    expect(improves({ ...file, ctime: null, mtime: 6 }, { ctime: 0, mtime: 9 })).toBe(false)
  })

  it('set only what the file does not show yet', () => {
    expect(timesToSet({ ctime: null, mtime: null }, { ctime: 9, mtime: 3 })).toBeNull()
    expect(timesToSet({ ctime: 5, mtime: 6 }, { ctime: 5, mtime: 6 })).toBeNull()
    expect(timesToSet({ ctime: 5, mtime: 6 }, { ctime: 9, mtime: 9 })).toEqual({
      ctime: 5,
      mtime: 6
    })
    // A 创建时间 never moves later.
    expect(timesToSet({ ctime: 9, mtime: 10 }, { ctime: 5, mtime: 6 })).toEqual({
      ctime: 5,
      mtime: 10
    })
    // APFS can preserve a 修改时间 before the 创建时间 through its birth-time API.
    expect(timesToSet({ ctime: 8, mtime: 2 }, { ctime: 8, mtime: 8 })).toEqual({
      ctime: 8,
      mtime: 2
    })
  })

  it('bring every device to the earliest 创建时间 in two rounds, and then commit nothing', () => {
    const ms = fc.integer({ min: 1, max: 1000 })
    const times = fc.record({ ctime: ms, mtime: ms })
    fc.assert(
      fc.property(fc.array(times, { minLength: 1, maxLength: 5 }), (start) => {
        const devices = start.map((d) => ({ ...d }))
        const earliest = Math.min(...devices.map((d) => d.ctime))
        let server = { ...file, ctime: null as number | null, mtime: null as number | null }
        let commits = 0
        // Each device settles in turn, as a pull would: commit what improves, then show the service's.
        const pass = (): void => {
          for (const [i, local] of devices.entries()) {
            if (improves(server, local)) {
              server = { ...server, ...nextTimes(server, { hash: server.hash, ...local }) }
              commits++
            }
            const set = timesToSet(server, local)
            if (set)
              devices[i] = {
                ctime: Math.min(local.ctime, set.ctime),
                mtime: set.mtime
              }
          }
        }
        pass()
        pass()
        expect(server.ctime).toBe(earliest)
        expect(devices.every((d) => d.ctime === earliest)).toBe(true)
        const before = commits
        pass()
        expect(commits).toBe(before)
      })
    )
  })
})

describe('a merge that gives back the local bytes', () => {
  // A note of a few lines, with either line break, with or without a BOM. So few lines make two
  // versions often the same text in other bytes, or one side's change a part of the other's.
  const note = fc
    .record({
      lines: fc.array(fc.constantFrom('a', 'b', '中文'), { maxLength: 3 }),
      newline: fc.boolean(),
      crlf: fc.boolean(),
      bom: fc.boolean()
    })
    .map(({ lines, newline, crlf, bom }) => {
      const eol = crlf ? '\r\n' : '\n'
      return Buffer.from((bom ? '\uFEFF' : '') + lines.join(eol) + (newline ? eol : ''))
    })

  it('6470412: sync writes a note to the vault only when its bytes change', async () => {
    const path = asVaultPath('n.md')
    let run = 0
    await fc.assert(
      fc.asyncProperty(note, note, note, async (synced, local, remote) => {
        // Another device committed `synced`, which this device last synced, and then `remote`.
        const server = new FakeServer()
        const other = server.remote('other')
        for (const [baseSeq, bytes] of [synced, remote].entries()) {
          await other.putBlob(sha(bytes), bytes)
          await other.commit({
            path,
            baseSeq: baseSeq as Seq,
            deleted: false,
            hash: sha(bytes),
            ctime: null,
            mtime: null
          })
        }
        const stateDir = join(base, `state-${++run}`)
        await saveState(stateFile(stateDir, 'v'), {
          version: 3,
          folders: {},
          serverUrl: 'http://fake',
          seq: 1 as Seq,
          files: { [path]: { hash: sha(synced), seq: 1 as Seq, ctime: null, mtime: null } }
        })
        // This device's vault holds `local`, and keeps every path written to it.
        const files = new Map<string, Buffer>([[path, local]])
        const written: string[] = []
        const times = { ctime: 1000, mtime: 2000 }
        const vault: SyncVault = {
          listFiles: async () =>
            [...files].map(([at, bytes]) => ({
              path: at as VaultPath,
              hash: sha(bytes) as never,
              size: bytes.length,
              times
            })),
          readFile: async (at) => files.get(at) ?? null,
          readWithTimes: async (at) => {
            const bytes = files.get(at)
            return bytes ? { bytes, times } : null
          },
          writeFile: async (at, bytes, baseHash) => {
            const now = files.get(at)
            const disk = now ? sha(now) : null
            if ((disk as string | null) !== baseHash) return { ok: false, disk: disk as never }
            files.set(at, bytes)
            written.push(at)
            return { ok: true }
          },
          trash: async () => false,
          subscribe: () => () => {}
        }
        const sync = new Sync({
          vault,
          config: { serverUrl: 'http://fake', token: 'a', vaultId: 'v', deviceName: 'a' },
          stateDir,
          trash: async () => {},
          remote: server.remote('a'),
          debounceMs: 30
        })
        await sync.start()
        await until(
          'the service has the note',
          () => server.files.get(path)?.hash === sha(files.get(path)!),
          2000,
          1
        )
        await sync.stop()
        expect(written.includes(path)).toBe(!files.get(path)!.equals(local))
      })
    )
  })
})
