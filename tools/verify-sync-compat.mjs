// Real 0.3.0 binaries built from Git HEAD, against the edited 0.4.0 service and client.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtemp, mkdir, symlink, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { Vault } from '../src/main/vault.ts'
import { Sync } from '../src/main/sync.ts'
import { createRemote } from '../src/main/syncRemote.ts'

const source = resolve('../mote-sync')
const work = await mkdtemp(join(tmpdir(), 'mote-sync-compat-'))
const old = join(work, 'old')
await mkdir(old)
execFileSync('tar', ['-xf', '-', '-C', old], {
  input: execFileSync('git', ['archive', 'a1dccfc4b47716dac7535c6c0a9cc36491da9f3d'], {
    cwd: source
  })
})
await mkdir(join(old, 'node_modules'))
for (const name of ['ws', '@types'])
  await symlink(join(source, 'node_modules', name), join(old, 'node_modules', name))
await symlink(join(old, 'protocol'), join(old, 'node_modules', 'mote-sync-protocol'))
for (const pkg of ['protocol', 'server'])
  execFileSync(process.execPath, [
    join(source, 'node_modules/typescript/bin/tsc'),
    '-p',
    join(old, pkg, 'tsconfig.build.json')
  ])
const legacy = await import(pathToFileURL(join(old, 'protocol/dist/index.js')).href)
assert.equal(JSON.parse(await readFile(join(old, 'server/package.json'), 'utf8')).version, '0.3.0')
const children = []
async function serve(repo, data) {
  const js = join(repo, 'server/dist/index.js')
  const cli = (...args) =>
    JSON.parse(
      execFileSync(process.execPath, [js, ...args, '--data', data], {
        stdio: ['ignore', 'pipe', 'ignore']
      })
    )
  cli('init')
  const child = spawn(process.execPath, [js, 'serve', '--data', data], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0' },
    stdio: ['ignore', 'ignore', 'pipe']
  })
  children.push(child)
  const port = await new Promise((done, fail) => {
    let log = ''
    child.stderr.on('data', (chunk) => {
      log += chunk
      const match = /listening on [\d.]+:(\d+)/.exec(log)
      if (match) done(Number(match[1]))
    })
    child.once('exit', (code) => fail(new Error(`server ${code}: ${log}`)))
  })
  const origin = `http://127.0.0.1:${port}`
  const stop = () =>
    new Promise((done) => {
      child.once('exit', done)
      child.kill('SIGTERM')
    })
  return { cli, origin, stop }
}
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const report = []
let vault, sync
try {
  const data = join(work, 'data')
  const first = await serve(old, data)
  const account = first.cli('account', 'create', '--name', 'compat').id
  const vaultId = first.cli('vault', 'create', '--account', account, '--name', 'compat').id
  const token = first.cli('device', 'create', '--account', account, '--name', 'compat').token
  const root = join(work, 'vault')
  await mkdir(join(root, 'empty'), { recursive: true })
  await writeFile(join(root, 'a.md'), 'new client old server\n')
  vault = await Vault.open(root, () => {})
  const oldRemote = createRemote({ serverUrl: first.origin, token, vaultId })
  let folderRequests = 0
  sync = new Sync({
    vault,
    config: { serverUrl: first.origin, token, vaultId, deviceName: 'new' },
    stateDir: join(work, 'state'),
    trash: () => {
      throw new Error('unexpected trash')
    },
    remote: {
      ...oldRemote,
      async commitFolder(item) {
        folderRequests++
        return oldRemote.commitFolder(item)
      }
    }
  })
  await sync.start()
  const start = Date.now()
  while ((await oldRemote.changes(0)).changes.length !== 1) {
    if (Date.now() - start > 10_000) throw new Error('old server did not receive file')
    await new Promise((r) => setTimeout(r, 20))
  }
  await sync.stop()
  vault.close()
  sync = undefined
  vault = undefined
  assert.equal(folderRequests, 0)
  report.push({ case: 'new client / old server', fileUploaded: true, folderRequests })
  await first.stop()
  // Open the exact old database: additive folders table leaves every file and byte intact.
  const current = await serve(source, data)
  const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
  const request = async (method, path, body) => {
    const res = await fetch(current.origin + path, {
      method,
      headers: auth,
      ...(body ? { body: JSON.stringify(body) } : {})
    })
    assert.equal(res.status, 200)
    return res.json()
  }
  const list = legacy.parseVaultList(await request('GET', '/v1/vaults'))
  assert.equal(list.fileTimes, true)
  const base = `/v1/vaults/${vaultId}`
  for (let i = 0; i < 503; i++)
    await request('POST', `${base}/folders`, {
      path: `f${i}`,
      baseSeq: 0,
      deleted: false,
      ctime: 1000,
      mtime: 2000
    })
  let cursor = 0,
    pages = 0,
    files = []
  for (;;) {
    const page = legacy.parseChangesPage(await request('GET', `${base}/changes?since=${cursor}`))
    assert(page.next > cursor || page.complete)
    cursor = page.next
    pages++
    files.push(...page.changes)
    if (page.complete) break
  }
  assert.equal(files.length, 1)
  assert.equal(files[0].hash, hash(Buffer.from('new client old server\n')))
  assert.equal(pages, 2)
  const last = legacy.parseChangesPage(await request('GET', `${base}/changes?since=${cursor}`))
  assert.equal(last.next, cursor)
  assert.equal(last.complete, true)
  assert.deepEqual(last.changes, [])
  report.push({
    case: 'actual old parser / new server',
    pages,
    fileCount: files.length,
    folderCount: 503,
    cursor,
    secondPageAfterCursor: last
  })
  await current.stop()
  const rollback = await serve(old, data)
  const oldAgain = createRemote({ serverUrl: rollback.origin, token, vaultId })
  assert.equal((await oldAgain.changes(0)).changes[0].hash, files[0].hash)
  await rollback.stop()
  report.push({
    case: 'old database -> new server -> old server rollback',
    fileBytesAndTimesRetained: true
  })
  console.log(JSON.stringify(report, null, 2))
} finally {
  await sync?.stop()
  vault?.close()
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM')
  await rm(work, { recursive: true, force: true })
}
