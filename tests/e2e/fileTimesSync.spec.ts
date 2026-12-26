import { test, expect } from '@playwright/test'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { lstat, mkdir, open, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { launch, openVault } from './app'
import { checkEntryTimes } from './fileTimes'
import { setTimes } from '../../src/main/vaultFs'

test.describe.configure({ timeout: 120_000 })

// The sync service lives in its own repository. This test drives a real one, so it needs that
// checkout built next to this one. Without it the test says how to build it and skips.
const serverJs = resolve('../mote-sync/server/dist/index.js')
test('two Mac windows retain server file and folder times without a sidebar time panel', async () => {
  test.skip(
    !existsSync(serverJs),
    `build the sync service first: (cd ../mote-sync && npm install && npm run build)`
  )
  const work = test.info().outputPath('work')
  const data = join(work, 'server')
  const cli = (...args: string[]): Record<string, string> =>
    JSON.parse(
      execFileSync(process.execPath, [serverJs, ...args, '--data', data], { encoding: 'utf8' })
    )
  cli('init')
  const account = cli(
    'account',
    'create',
    '--name',
    'times',
    '--username',
    'times-user',
    '--password',
    'correct horse'
  ).id
  const vaultId = cli('vault', 'create', '--account', account, '--name', 'times').id
  const token = cli('device', 'create', '--account', account, '--name', 'stat-observer').token
  let server: ChildProcess | undefined
  let port = 0
  async function start(): Promise<void> {
    server = spawn(process.execPath, [serverJs, 'serve', '--data', data], {
      env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) },
      stdio: ['ignore', 'ignore', 'pipe']
    })
    await new Promise<void>((done, fail) => {
      let log = ''
      server!.stderr!.on('data', (b: Buffer) => {
        log += b
        const match = /listening on [\d.]+:(\d+)/.exec(log)
        if (match) {
          port = Number(match[1])
          done()
        }
      })
      server!.once('exit', (code) => fail(new Error(`server ${code}`)))
    })
  }
  async function stop(): Promise<void> {
    const child = server
    if (!child || child.exitCode !== null) return
    await new Promise<void>((done) => {
      child.once('exit', () => done())
      child.kill('SIGTERM')
    })
  }
  await start()
  const origin = `http://127.0.0.1:${port}`
  const read = async (): Promise<{
    changes: Record<string, unknown>[]
    folders: Record<string, unknown>[]
    next: number
  }> => {
    const response = await fetch(`${origin}/v1/vaults/${vaultId}/changes?since=0`, {
      headers: { authorization: `Bearer ${token}` }
    })
    expect(response.status).toBe(200)
    return response.json()
  }
  const roots = [join(work, 'A'), join(work, 'B')].map((p) => resolve(p))
  const settings = [join(work, 'settings-A'), join(work, 'settings-B')]
  for (let i = 0; i < 2; i++) {
    await mkdir(roots[i], { recursive: true })
    await mkdir(settings[i], { recursive: true })
    await writeFile(join(settings[i], 'settings.json'), JSON.stringify({ syncServerUrl: origin }))
  }
  const apps: Awaited<ReturnType<typeof launch>>[] = []
  const evidence: unknown[] = []
  try {
    for (let i = 0; i < 2; i++) {
      const app = await launch(settings[i])
      apps.push(app)
      const window = await app.firstWindow()
      await openVault(app, window, roots[i])
      expect(
        await window.evaluate(() =>
          window.mote.syncLogin({ username: 'times-user', password: 'correct horse' })
        )
      ).toMatchObject({ ok: true })
    }
    const [a, b] = await Promise.all(apps.map((app) => app.firstWindow()))
    async function idle(): Promise<void> {
      for (let i = 0; i < 2; i++)
        await expect
          .poll(() => [a, b][i].evaluate((dir) => window.mote.getSyncStatus(dir), roots[i]), {
            timeout: 20_000
          })
          .toMatchObject({ state: 'idle', pending: 0 })
    }
    let folder = 'folder',
      path = 'folder/note.md'
    async function verify(stage: string): Promise<void> {
      for (const at of [folder, path]) {
        const source = await lstat(join(roots[0], at))
        const expected = {
          ctime: Math.round(source.birthtimeMs),
          mtime: Math.round(source.mtimeMs)
        }
        await expect
          .poll(
            async () => {
              const page = await read()
              const stored = [...page.changes, ...(page.folders ?? [])].find(
                (r) => r.path === at && !r.deleted
              )
              const stat = await lstat(join(roots[1], at)).catch(() => null)
              return (
                !!stored &&
                stored.ctime === expected.ctime &&
                stored.mtime === expected.mtime &&
                !!stat &&
                Math.round(stat.birthtimeMs) === stored.ctime &&
                Math.round(stat.mtimeMs) === stored.mtime
              )
            },
            { timeout: 20_000 }
          )
          .toBe(true)
        await checkEntryTimes(b, roots[1], at)
        const stat = await lstat(join(roots[1], at))
        evidence.push({
          stage,
          path: at,
          birth: Math.round(stat.birthtimeMs),
          accessed: stat.atimeMs,
          inodeChange: stat.ctimeMs,
          stat: execFileSync('stat', ['-f', '%B %m %a %c', join(roots[1], at)], {
            encoding: 'utf8'
          }).trim(),
          modified: Math.round(stat.mtimeMs),
          server: await read()
        })
      }
      await idle()
    }
    await a.evaluate(async (dir) => {
      const f = await window.mote.createFolder(dir, undefined, 'folder')
      await window.mote.createNoteInVault(dir, f, 'note')
    }, roots[0])
    await verify('add')
    await a.evaluate(async (dir) => {
      const p = 'folder/note.md' as never
      const note = await window.mote.readNote(dir, p)
      await window.mote.writeNote(dir, p, 'edit\n', note!.hash)
    }, roots[0])
    await verify('edit')
    for (const at of [path, folder]) {
      const handle = await open(join(roots[0], at), at === folder ? 'r' : 'r+')
      try {
        await setTimes(handle, { ctime: 1600000000123, mtime: 1400000000456 })
      } finally {
        await handle.close()
      }
      const stat = await lstat(join(roots[0], at))
      expect([Math.round(stat.birthtimeMs), Math.round(stat.mtimeMs)]).toEqual([
        1600000000123, 1400000000456
      ])
    }
    await verify('modified before birth')
    await a.evaluate(async (dir) => {
      await window.mote.renameOrMove(dir, 'folder' as never, 'renamed' as never, false)
      await window.mote.renameOrMove(
        dir,
        'renamed/note.md' as never,
        'renamed/new.md' as never,
        false
      )
    }, roots[0])
    folder = 'renamed'
    path = 'renamed/new.md'
    await verify('rename')
    await a.evaluate(async (dir) => {
      await window.mote.createNoteInVault(dir, 'renamed' as never, 'remove')
    }, roots[0])
    await expect
      .poll(() =>
        lstat(join(roots[1], 'renamed/remove.md')).then(
          () => true,
          () => false
        )
      )
      .toBe(true)
    await a.evaluate((dir) => window.mote.deleteEntry(dir, 'renamed/remove.md' as never), roots[0])
    await expect
      .poll(() =>
        lstat(join(roots[1], 'renamed/remove.md')).then(
          () => true,
          () => false
        )
      )
      .toBe(false)
    await verify('delete child')
    const seq = (await read()).next
    await stop()
    await start()
    await verify('server restart')
    expect((await read()).next).toBe(seq)
    await test.info().attach('stat-server-entries', {
      body: JSON.stringify(evidence, null, 2),
      contentType: 'application/json'
    })
    await writeFile(
      test.info().outputPath('stat-server-entries.json'),
      JSON.stringify(evidence, null, 2)
    )
    await b.screenshot({ path: test.info().outputPath('device-B-times.png') })
  } finally {
    for (const app of apps) await app.close()
    await stop()
  }
})
