import { createHash } from 'node:crypto'
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ContentHash, FileTimes, VaultChange, VaultEntry, VaultPath } from '../core/ipc.ts'
import { Vault } from './vault.ts'

const p = (path: string): VaultPath => path as VaultPath
const sha = (bytes: Buffer): ContentHash =>
  createHash('sha256').update(bytes).digest('hex') as ContentHash

let base: string
let outside: string
let root: string
let vault: Vault

async function makeVault(dir: string, appJson?: string): Promise<Vault> {
  await mkdir(join(dir, '.obsidian'), { recursive: true })
  await writeFile(join(dir, 'a.md'), 'see [[b]]')
  await writeFile(join(dir, 'b.md'), 'b')
  if (appJson) await writeFile(join(dir, '.obsidian', 'app.json'), appJson)
  await symlink(outside, join(dir, 'link'))
  return Vault.open(dir, () => {})
}

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'mote-vault-')))
  outside = join(base, 'outside')
  root = join(base, 'vault')
  await mkdir(outside)
  await writeFile(join(outside, 'secret.md'), 'secret')
  vault = await makeVault(root)
})

afterEach(async () => {
  vault.close()
  await rm(base, { recursive: true, force: true })
})

type DiskCall = (v: Vault) => Promise<unknown>

// The compiler asks for an entry per public Vault member. A member that reaches the disk at a
// path its caller chooses gets a call aimed at `link`, a folder of the vault that is a symlink
// to a folder outside it.
const throughSymlink: Record<keyof Vault, DiskCall | 'takes no path to the disk'> = {
  dir: 'takes no path to the disk',
  info: 'takes no path to the disk',
  close: 'takes no path to the disk',
  search: 'takes no path to the disk',
  backlinks: 'takes no path to the disk',
  listTags: 'takes no path to the disk',
  notesWithTag: 'takes no path to the disk',
  noteTexts: 'takes no path to the disk',
  countInboundLinks: 'takes no path to the disk',
  subscribe: 'takes no path to the disk',
  listFiles: 'takes no path to the disk',
  listFolders: 'takes no path to the disk',
  readFolderTimes: (v) => v.readFolderTimes(p('link/secret')),
  setFolderTimes: (v) => v.setFolderTimes(p('link/secret'), { ctime: 1000, mtime: 2000 }),
  removeFolder: (v) => v.removeFolder(p('link/secret')),
  filePath: (v) => v.filePath(p('link/secret.md')),
  readFile: (v) => v.readFile(p('link/secret.md')),
  readWithTimes: (v) => v.readWithTimes(p('link/secret.md')),
  writeFile: (v) => v.writeFile(p('link/new.png'), Buffer.from('x'), null),
  readNote: (v) => v.readNote(p('link/secret.md')),
  writeNote: (v) => v.writeNote(p('link/new.md'), 'x', null),
  createNote: (v) => v.createNote(p('link/new.md')),
  createNoteInVault: (v) => v.createNoteInVault(p('link'), 'new'),
  createFolder: (v) => v.createFolder(p('link'), 'new'),
  renameOrMove: (v) => v.renameOrMove(p('b.md'), p('link/b.md'), false),
  trash: (v) => v.trash(p('link/secret.md'), () => Promise.reject(new Error('reached the trash'))),
  saveAttachment: async () => {
    const configured = await makeVault(
      join(base, 'configured'),
      '{"attachmentFolderPath":"link/files"}'
    )
    try {
      return await configured.saveAttachment(p('a.md'), 'new.png', Buffer.from('x'))
    } finally {
      configured.close()
    }
  },
  addToDaily: async () => {
    const dir = join(base, 'daily')
    await mkdir(join(dir, '.obsidian'), { recursive: true })
    await writeFile(join(dir, '.obsidian', 'daily-notes.json'), '{"folder":"link/days"}')
    const configured = await makeVault(dir)
    try {
      return await configured.addToDaily(new Date(), null, 'x')
    } finally {
      configured.close()
    }
  }
}

describe('a folder of the vault that is a symlink to a folder outside it', () => {
  for (const [name, call] of Object.entries(throughSymlink)) {
    if (typeof call === 'string') continue
    it(`${name} refuses to pass through it`, async () => {
      await expect(call(vault)).rejects.toThrow()
      expect(await readdir(outside)).toEqual(['secret.md'])
      expect(await readdir(root)).toContain('b.md')
    })
  }
})

describe('any write aimed through a symlinked folder', () => {
  // Every folder, file and symlink under `dir`, with each file's bytes.
  async function tree(dir: string, prefix = ''): Promise<Record<string, string>> {
    const result: Record<string, string> = {}
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = prefix + entry.name
      const full = join(dir, entry.name)
      if (entry.isDirectory())
        Object.assign(result, { [`${path}/`]: '' }, await tree(full, `${path}/`))
      else if (entry.isSymbolicLink()) result[path] = `-> ${await readlink(full)}`
      else result[path] = (await readFile(full)).toString('hex')
    }
    return result
  }

  // Where the symlinked folder is in the vault, and where in the folder outside it points.
  const layout = fc.record({
    at: fc.constantFrom('', 'f', 'f/g'),
    target: fc.constantFrom('', 'x', 'x/y')
  })
  const linkName = { '': '链接', x: 'link-x', 'x/y': 'link xy' }
  // Where a write lands below the symlink: any depth, on a name that may already be there.
  const aim = fc.record({
    below: fc.array(fc.constantFrom('x', 'y', '新'), { maxLength: 2 }),
    leaf: fc.constantFrom('s.md', 'p.png', 'n.md')
  })
  const write = fc.record({
    op: fc.constantFrom(
      'createNote',
      'createNoteInVault',
      'createFolder',
      'writeNote',
      'writeFile',
      'trash',
      'renameOrMove',
      'saveAttachment',
      'addToDaily'
    ),
    // writeNote, writeFile and trash: pass the hash of the file that is there.
    overBase: fc.boolean(),
    // renameOrMove: what moves to the aim.
    from: fc.constantFrom('a.md', 'f', 'f/b.md', 'f/g/c.png'),
    updateLinks: fc.boolean(),
    // saveAttachment: the note's own folder (`./`) or the aim's folder as the attachment folder.
    sameFolder: fc.boolean()
  })

  it('175110f: changes no byte outside the vault, at any depth', async () => {
    const vaultDir = join(base, 'layout', 'vault')
    const away = join(base, 'layout', 'outside')
    let shared: Vault | undefined
    let pristine: Record<string, string> = {}
    // One vault on disk holds every symlink a layout can name, so a run makes nothing on disk
    // unless the run before it changed something.
    async function build(): Promise<void> {
      shared?.close()
      await rm(join(base, 'layout'), { recursive: true, force: true })
      for (const folder of ['', 'x', 'x/y']) {
        await mkdir(join(away, folder), { recursive: true })
        await writeFile(join(away, folder, 's.md'), `secret in ${folder}`)
        await writeFile(join(away, folder, 'p.png'), 'png')
      }
      await mkdir(join(vaultDir, 'f', 'g'), { recursive: true })
      await writeFile(join(vaultDir, 'a.md'), 'see [[b]]')
      await writeFile(join(vaultDir, 'f', 'b.md'), 'b')
      await writeFile(join(vaultDir, 'f', 'g', 'c.png'), 'png')
      await mkdir(join(vaultDir, '.obsidian'))
      for (const at of ['', 'f', 'f/g'])
        for (const [target, name] of Object.entries(linkName))
          await symlink(join(away, target), join(vaultDir, at, name))
      pristine = await tree(away)
      shared = await Vault.open(vaultDir, () => {})
    }
    await build()
    let changed = false
    try {
      await fc.assert(
        fc.asyncProperty(layout, aim, write, async (layout, aim, write) => {
          if (changed) await build()
          const link = [layout.at, linkName[layout.target]].filter(Boolean).join('/')
          const through = [link, ...aim.below].join('/')
          const target = p(`${through}/${aim.leaf}`)
          const there = pristine[[layout.target, ...aim.below, aim.leaf].filter(Boolean).join('/')]
          const baseHash = write.overBase && there ? sha(Buffer.from(there, 'hex')) : null
          // The attachment folder and the daily note come from the vault's config, which a vault
          // reads as it opens. A [bracketed] daily format names the note at the aim's leaf.
          let opened = shared!
          if (write.op === 'saveAttachment') {
            await writeFile(
              join(vaultDir, '.obsidian', 'app.json'),
              JSON.stringify({ attachmentFolderPath: write.sameFolder ? './' : through })
            )
            opened = await Vault.open(vaultDir, () => {})
          }
          if (write.op === 'addToDaily') {
            await writeFile(
              join(vaultDir, '.obsidian', 'daily-notes.json'),
              JSON.stringify({ folder: through, format: `[${aim.leaf.replace(/\..*$/, '')}]` })
            )
            opened = await Vault.open(vaultDir, () => {})
          }
          const calls: Record<typeof write.op, () => Promise<unknown>> = {
            createNote: () => opened.createNote(target),
            createNoteInVault: () => opened.createNoteInVault(p(through), 'new'),
            createFolder: () => opened.createFolder(p(through), 'new'),
            writeNote: () => opened.writeNote(target, 'x', baseHash),
            writeFile: () => opened.writeFile(target, Buffer.from('x'), baseHash),
            trash: () =>
              opened.trash(target, (full) => rm(full, { recursive: true }), baseHash ?? undefined),
            renameOrMove: () => opened.renameOrMove(p(write.from), target, write.updateLinks),
            saveAttachment: () =>
              opened.saveAttachment(
                write.sameFolder ? target : p('a.md'),
                'new.png',
                Buffer.from('x')
              ),
            addToDaily: () => opened.addToDaily(new Date(), null, 'x')
          }
          const wentThrough = await calls[write.op]().then(
            () => true,
            () => false
          )
          if (opened !== shared) opened.close()
          const after = await tree(away)
          // A write that went through may have changed the vault too, so the next run builds anew.
          changed = wentThrough || JSON.stringify(after) !== JSON.stringify(pristine)
          expect(after).toEqual(pristine)
        })
      )
    } finally {
      shared?.close()
    }
  }, 60_000)
})

describe('folders that do not exist yet', () => {
  it('are made on disk and listed, for a new note and for a new folder', async () => {
    let listed: string[] = []
    vault.close()
    vault = await Vault.open(root, (change) => {
      if (change.entries) listed = change.entries.map((entry) => entry.path)
    })
    expect(await vault.createNoteInVault(p('x/y'), 'n')).toBe('x/y/n.md')
    expect(await vault.createFolder(p('x'), 'z')).toBe('x/z')
    expect((await readdir(join(root, 'x'))).sort()).toEqual(['y', 'z'])
    expect(await readdir(join(root, 'x', 'y'))).toEqual(['n.md'])
    expect(listed).toEqual(expect.arrayContaining(['x', 'x/y', 'x/y/n.md', 'x/z']))
  })

  it('are made for the first save of a note that is not on disk, and an existing file is a conflict', async () => {
    const path = p('Daily/2026/2026-12/2026-12-01.md')
    expect(await vault.writeNote(path, '### 生活\n早起\n', null)).toEqual({
      ok: true,
      hash: sha(Buffer.from('### 生活\n早起\n'))
    })
    expect(await readFile(join(root, path), 'utf8')).toBe('### 生活\n早起\n')
    expect(await vault.writeNote(path, '别的\n', null)).toEqual({
      ok: false,
      disk: { text: '### 生活\n早起\n', hash: sha(Buffer.from('### 生活\n早起\n')) }
    })
    expect(await readFile(join(root, path), 'utf8')).toBe('### 生活\n早起\n')
  })
})

describe('a Markdown link whose path is percent-encoded', () => {
  beforeEach(async () => {
    vault.close()
    await writeFile(join(root, 'my note.md'), 'target')
    await writeFile(join(root, 'c.md'), 'see [x](my%20note.md)')
    vault = await Vault.open(root, () => {})
  })

  it('counts as a backlink', async () => {
    expect((await vault.backlinks(p('my note.md'))).map((hit) => hit.path)).toEqual(['c.md'])
  })

  it('follows the note when it is renamed', async () => {
    await vault.renameOrMove(p('my note.md'), p('new name.md'), true)
    expect((await vault.readNote(p('c.md')))?.text).toBe('see [x](new%20name.md)')
  })
})

describe('a change made outside mote', () => {
  it('is in the index by the time the renderer hears of it', async () => {
    vault.close()
    // macOS starts the watcher a moment after open returns and misses writes before that, so
    // the test writes again until the watcher hears one.
    let retry: ReturnType<typeof setInterval> | undefined
    const seen = new Promise<string[]>((done) => {
      void Vault.open(root, (change) => {
        if (change.changed.includes(p('b.md'))) {
          clearInterval(retry)
          void vault.backlinks(p('a.md')).then((hits) => done(hits.map((hit) => hit.path)))
        }
      }).then((opened) => {
        vault = opened
        const write = (): Promise<void> => writeFile(join(root, 'b.md'), 'now links to [[a]]')
        retry = setInterval(() => void write(), 250)
        return write()
      })
    })
    expect(await seen).toEqual(['b.md'])
  })
})

describe('file times', () => {
  // On macOS, moving the modification time back before the birth time moves the birth time too.
  const past = Date.parse('2020-01-02T03:04:05.006Z')
  const timesOf = (entries: VaultEntry[] | undefined, path: string): unknown =>
    entries?.find((entry) => entry.path === path)

  it('are read from the file system for every file, attachments included, and folders', async () => {
    await mkdir(join(root, 'sub'))
    await writeFile(join(root, 'sub', 'c.md'), 'c')
    await mkdir(join(root, '.mote', 'attachments'), { recursive: true })
    await writeFile(join(root, '.mote', 'attachments', 'x.png'), 'png')
    await utimes(join(root, 'a.md'), past / 1000, past / 1000)
    vault.close()
    vault = await Vault.open(root, () => {})
    const { entries } = vault.info()
    expect(timesOf(entries, 'a.md')).toEqual({
      path: 'a.md',
      kind: 'note',
      ctime: past,
      mtime: past
    })
    for (const path of ['b.md', 'sub/c.md', '.mote/attachments/x.png']) {
      const stats = await lstat(join(root, path))
      expect(timesOf(entries, path)).toMatchObject({
        ctime: Math.round(stats.birthtimeMs),
        mtime: Math.round(stats.mtimeMs)
      })
    }
    const sub = await lstat(join(root, 'sub'))
    expect(timesOf(entries, 'sub')).toEqual({
      path: 'sub',
      kind: 'folder',
      ctime: Math.round(sub.birthtimeMs),
      mtime: Math.round(sub.mtimeMs)
    })

    const created = await vault.createNoteInVault(p('sub'), 'new')
    const stats = await lstat(join(root, created))
    expect(timesOf(vault.info().entries, created)).toMatchObject({
      ctime: Math.round(stats.birthtimeMs),
      mtime: Math.round(stats.mtimeMs)
    })
  })

  it('reach the renderer after another program writes a note and after mote saves it', async () => {
    await utimes(join(root, 'b.md'), past / 1000, past / 1000)
    vault.close()
    const changes: VaultChange[] = []
    const waiters: (() => void)[] = []
    const next = (test: (change: VaultChange) => boolean): Promise<VaultChange> =>
      new Promise((done) => {
        const check = (): boolean => {
          const found = changes.find(test)
          if (found) done(found)
          return Boolean(found)
        }
        if (!check()) waiters.push(() => void check())
      })
    vault = await Vault.open(root, (change) => {
      changes.push(change)
      waiters.forEach((wake) => wake())
    })
    expect(timesOf(vault.info().entries, 'b.md')).toMatchObject({ ctime: past, mtime: past })

    // macOS starts the watcher a moment after open returns, so the write repeats until heard.
    let written = writeFile(join(root, 'b.md'), 'external')
    const retry = setInterval(() => {
      written = writeFile(join(root, 'b.md'), 'external')
    }, 250)
    await next((change) => change.changed.includes(p('b.md')))
    clearInterval(retry)
    await written
    // The times follow once the watcher is quiet.
    const external = await next((change) => {
      const entry = timesOf(change.entries, 'b.md') as { mtime: number } | undefined
      return Boolean(entry && entry.mtime > past)
    })
    expect(timesOf(external.entries, 'b.md')).toMatchObject({ ctime: past })

    expect(await vault.writeNote(p('b.md'), 'saved', sha(Buffer.from('external')))).toEqual({
      ok: true,
      hash: sha(Buffer.from('saved'))
    })
    const mtime = Math.round((await lstat(join(root, 'b.md'))).mtimeMs)
    const saved = await next(
      (change) => (timesOf(change.entries, 'b.md') as { mtime: number })?.mtime === mtime
    )
    expect(timesOf(saved.entries, 'b.md')).toEqual({
      path: 'b.md',
      kind: 'note',
      ctime: past,
      mtime
    })
    expect(mtime).toBeGreaterThan((timesOf(external.entries, 'b.md') as { mtime: number }).mtime)
    expect(saved.changed).not.toContain('b.md')
  })

  it('reach the renderer while another program keeps writing', async () => {
    await utimes(join(root, 'b.md'), past / 1000, past / 1000)
    vault.close()
    let pushed: (entries: VaultEntry[]) => void = () => {}
    const heard = new Promise<VaultEntry[]>((done) => (pushed = done))
    vault = await Vault.open(root, (change) => {
      const entry = timesOf(change.entries, 'b.md') as { mtime: number } | undefined
      if (change.entries && entry && entry.mtime > past) pushed(change.entries)
    })
    // The watcher is never quiet for long, so the times go out after the max wait.
    let n = 0
    const writer = setInterval(() => void writeFile(join(root, 'b.md'), `write ${n++}`), 100)
    try {
      expect(timesOf(await heard, 'b.md')).toMatchObject({ ctime: past })
    } finally {
      clearInterval(writer)
    }
  }, 15_000)
})

describe('what the sync module uses', () => {
  const sha = (text: string): ContentHash =>
    createHash('sha256').update(text).digest('hex') as ContentHash
  const at = async (path: string): Promise<FileTimes> => {
    const stats = await lstat(join(root, path))
    return { ctime: Math.round(stats.birthtimeMs), mtime: Math.round(stats.mtimeMs) }
  }
  const OLD: FileTimes = {
    ctime: Date.UTC(2020, 0, 1, 0, 0, 0, 1),
    mtime: Date.UTC(2021, 0, 1, 0, 0, 0, 2)
  }

  it('lists every file with its hash, size and times, attachments included', async () => {
    await mkdir(join(root, '.mote', 'attachments'), { recursive: true })
    await writeFile(join(root, '.mote', 'attachments', 'x.png'), 'png')
    const files = await vault.listFiles()
    expect(files.map(({ path, hash, size }) => ({ path, hash, size }))).toEqual([
      { path: '.mote/attachments/x.png', hash: sha('png'), size: 3 },
      { path: 'a.md', hash: sha('see [[b]]'), size: 9 },
      { path: 'b.md', hash: sha('b'), size: 1 }
    ])
    for (const file of files) expect(file.times).toEqual(await at(file.path))
  })

  it('gives a written file its times: the 创建时间 only moves earlier and 修改时间 remains independent', async () => {
    expect(await vault.writeFile(p('new.md'), Buffer.from('n'), null, OLD)).toEqual({ ok: true })
    expect(await vault.readWithTimes(p('new.md'))).toEqual({ bytes: Buffer.from('n'), times: OLD })
    const later = { ctime: OLD.ctime + 1000, mtime: OLD.mtime + 1000 }
    expect(await vault.writeFile(p('new.md'), Buffer.from('n2'), sha('n'), later)).toEqual({
      ok: true
    })
    expect(await at('new.md')).toEqual({ ctime: OLD.ctime, mtime: later.mtime })
    const backwards = { ctime: OLD.mtime, mtime: OLD.ctime }
    expect(await vault.writeFile(p('b.md'), Buffer.from('B'), sha('b'), backwards)).toEqual({
      ok: true
    })
    expect(await at('b.md')).toEqual({ ctime: OLD.mtime, mtime: OLD.ctime })
  })

  it('sets only the times over the same bytes, and the renderer hears of no change', async () => {
    const notified: VaultPath[] = []
    vault.close()
    vault = await Vault.open(root, (change) => notified.push(...change.changed))
    const hear = (): Promise<void> =>
      new Promise((done) => {
        const stop = vault.subscribe((change) => {
          if (change.paths.includes(p('t.md'))) {
            stop()
            done()
          }
        })
      })
    // A file mote wrote itself, so no event from before this vault opened can name it.
    const made = hear()
    expect(await vault.writeFile(p('t.md'), Buffer.from('t'), null)).toEqual({ ok: true })
    await made
    notified.length = 0
    const touched = hear()
    expect(await vault.writeFile(p('t.md'), Buffer.from('t'), sha('t'), OLD)).toEqual({ ok: true })
    expect(await vault.readWithTimes(p('t.md'))).toEqual({ bytes: Buffer.from('t'), times: OLD })
    await touched
    expect(notified).toEqual([])
    expect(await vault.writeFile(p('t.md'), Buffer.from('t'), sha('other'), OLD)).toEqual({
      ok: false,
      disk: sha('t')
    })
  })

  it('writes bytes only over the base it was given', async () => {
    expect(await vault.writeFile(p('b.md'), Buffer.from('new'), sha('other'))).toEqual({
      ok: false,
      disk: sha('b')
    })
    expect(await vault.writeFile(p('b.md'), Buffer.from('new'), sha('b'))).toEqual({ ok: true })
    expect((await vault.readNote(p('b.md')))?.text).toBe('new')
    expect(await vault.writeFile(p('b.md'), Buffer.from('again'), null)).toEqual({
      ok: false,
      disk: sha('new')
    })
    expect(await vault.writeFile(p('n/new.md'), Buffer.from('n'), null)).toEqual({ ok: true })
    expect(vault.info().entries.map((entry) => entry.path)).toEqual(
      expect.arrayContaining(['n', 'n/new.md'])
    )
  })

  it('trashes a file only while it still has the base hash', async () => {
    const trashed: string[] = []
    const toTrash = async (full: string): Promise<void> => {
      trashed.push(full)
      await rm(full)
    }
    expect(await vault.trash(p('b.md'), toTrash, sha('other'))).toBe(false)
    expect(trashed).toEqual([])
    expect(await vault.trash(p('b.md'), toTrash, sha('b'))).toBe(true)
    expect(trashed).toEqual([join(root, 'b.md')])
  })

  it('tells a subscriber about mote saving a note, which notify leaves out', async () => {
    const notified: VaultPath[] = []
    vault.close()
    vault = await Vault.open(root, (change) => notified.push(...change.changed))
    const heard = new Promise<VaultPath[]>((done) => {
      const stop = vault.subscribe((change) => {
        if (change.paths.includes(p('b.md'))) {
          stop()
          done(change.paths)
        }
      })
    })
    expect(await vault.writeNote(p('b.md'), 'saved', sha('b'))).toEqual({
      ok: true,
      hash: sha('saved')
    })
    expect(await heard).toContain('b.md')
    expect(notified).not.toContain('b.md')
  })
})

describe('a note whose bytes are not UTF-8', () => {
  // Every path a subscriber hears of, and every path the renderer is told changed, from now on.
  async function listen(): Promise<{ heard: Set<string>; told: Set<string> }> {
    const heard = new Set<string>()
    const told = new Set<string>()
    vault.close()
    vault = await Vault.open(root, (change) => change.changed.forEach((path) => told.add(path)))
    vault.subscribe((change) => change.paths.forEach((path) => heard.add(path)))
    return { heard, told }
  }

  // Waits for every path to be in `set`, up to a second: 20 times the watcher's usual delay.
  async function reaches(set: Set<string>, paths: string[], who: string): Promise<void> {
    const end = Date.now() + 1000
    while (!paths.every((path) => set.has(path))) {
      const missing = paths.filter((path) => !set.has(path))
      if (Date.now() > end) throw new Error(`${who} never heard of ${missing.join(', ')}`)
      await new Promise((done) => setTimeout(done, 5))
    }
  }

  // What a note may hold: any bytes, UTF-8 text, or text in a single-byte encoding like Latin-1.
  const noteBytes = fc.oneof(
    fc.uint8Array({ minLength: 1, maxLength: 12 }).map((bytes) => Buffer.from(bytes)),
    fc.string({ unit: 'grapheme', minLength: 1 }).map((text) => Buffer.from(text, 'utf8')),
    fc
      .string({ unit: fc.constantFrom(...'cafénaïveÀÿ '), minLength: 1 })
      .map((text) => Buffer.from(text, 'latin1'))
  )

  it('d7405e3: whatever bytes mote writes to a note, a subscriber hears the write', async () => {
    const { heard } = await listen()
    let run = 0
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.record({ bytes: noteBytes, over: fc.boolean() }), {
          minLength: 1,
          maxLength: 4
        }),
        async (writes) => {
          run++
          const paths = writes.map((_, i) => p(`a${run}-${i}.md`))
          await Promise.all(
            writes.map(async ({ bytes, over }, i) => {
              const old = over ? Buffer.from('old\n') : null
              if (old) expect(await vault.writeFile(paths[i], old, null)).toEqual({ ok: true })
              expect(await vault.writeFile(paths[i], bytes, old && sha(old))).toEqual({ ok: true })
              heard.delete(paths[i])
            })
          )
          await reaches(heard, paths, 'the subscriber')
        }
      ),
      { numRuns: 20 }
    )
  }, 60_000)

  it('5ab5f43: after mote saves a note, any change another program makes to it reaches the renderer and a subscriber', async () => {
    const { heard, told } = await listen()
    let run = 0
    const note = fc
      .record({ text: fc.string(), bytes: noteBytes })
      .filter(({ text, bytes }) => !bytes.equals(Buffer.from(text)))
    await fc.assert(
      fc.asyncProperty(fc.array(note, { minLength: 1, maxLength: 3 }), async (notes) => {
        run++
        const paths = notes.map((_, i) => p(`b${run}-${i}.md`))
        await Promise.all(
          notes.map(async ({ text }, i) => {
            expect(await vault.writeNote(paths[i], text, null)).toMatchObject({ ok: true })
            heard.delete(paths[i])
          })
        )
        await reaches(heard, paths, 'the subscriber')
        for (const path of paths) {
          heard.delete(path)
          told.delete(path)
        }
        await Promise.all(notes.map(({ bytes }, i) => writeFile(join(root, paths[i]), bytes)))
        await reaches(told, paths, 'the renderer')
        await reaches(heard, paths, 'the subscriber')
      }),
      { numRuns: 12 }
    )
  }, 60_000)
})

describe('a vault that has just opened', () => {
  // Notes link to the hub and carry a word only they hold. Some are saved by mote at once.
  // Filler notes, read after them, keep the vault reading its notes while the saves land.
  const vaultShape = fc.record({
    filler: fc.constantFrom(0, 50, 300),
    notes: fc.array(fc.record({ links: fc.boolean(), crlf: fc.boolean() }), {
      minLength: 1,
      maxLength: 12
    }),
    saved: fc.array(fc.nat(), { maxLength: 6 }),
    relinks: fc.boolean()
  })

  it('answers with every note on disk, and keeps what mote saves before the notes are read', async () => {
    let run = 0
    await fc.assert(
      fc.asyncProperty(vaultShape, async ({ filler, notes, saved, relinks }) => {
        run++
        const dir = join(base, `fresh-${run}`)
        await mkdir(dir)
        await writeFile(join(dir, 'hub.md'), 'hub')
        const paths = notes.map((_, i) => p(`n${i}.md`))
        const texts = notes.map(({ links, crlf }, i) => {
          const text = `old${run}x${i} ${links ? '[[hub]]' : ''}\nend`
          return crlf ? text.replace('\n', '\r\n') : text
        })
        await Promise.all(paths.map((path, i) => writeFile(join(dir, path), texts[i])))
        for (let i = 0; i < filler; i++) await writeFile(join(dir, `z${i}.md`), 'filler')

        const opened = await Vault.open(dir, () => {})
        try {
          const picked = [...new Set(saved.map((n) => n % paths.length))]
          const latest = [...texts]
          const links = notes.map((note) => note.links)
          const writes = picked.map((i) => {
            latest[i] = `new${run}x${i} ${relinks ? '[[hub]]' : ''}`
            links[i] = relinks
            return opened.writeNote(paths[i], latest[i], sha(Buffer.from(texts[i])))
          })
          const early = opened.search(`old${run}x`, 100)
          const earlyLinks = opened.backlinks(p('hub.md'))
          for (const result of await Promise.all(writes)) expect(result.ok).toBe(true)

          const unsaved = paths.filter((_, i) => !picked.includes(i))
          expect((await early).groups.map((g) => g.path)).toEqual(expect.arrayContaining(unsaved))
          expect((await earlyLinks).length).toBeGreaterThanOrEqual(
            notes.filter((note, i) => note.links && !picked.includes(i)).length
          )
          const found = (await opened.search(`old${run}x`, 100)).groups.map((g) => g.path)
          expect(found.sort()).toEqual([...unsaved].sort())
          const now = (await opened.search(`new${run}x`, 100)).groups.map((g) => g.path)
          expect(now.sort()).toEqual(picked.map((i) => paths[i]).sort())
          const linking = (await opened.backlinks(p('hub.md'))).map((hit) => hit.path)
          expect(linking.sort()).toEqual(paths.filter((_, i) => links[i]).sort())
        } finally {
          opened.close()
        }
      }),
      { numRuns: 25 }
    )
  }, 60_000)
})
