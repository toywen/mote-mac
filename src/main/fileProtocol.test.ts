import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fileUrl } from '../core/fileUrl.ts'
import type { VaultPath } from '../core/ipc.ts'
import { serveFile } from './fileProtocol.ts'
import { Vault } from './vault.ts'

let base: string
let root: string
let outside: string
let vault: Vault

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'mote-file-')))
  root = join(base, 'vault')
  outside = join(base, 'outside')
  await mkdir(root)
  await mkdir(outside)
  await writeFile(join(outside, 'secret.png'), 'secret')
  vault = await Vault.open(root, () => {})
})

afterEach(async () => {
  vault.close()
  await rm(base, { recursive: true, force: true })
})

// Whether a page with these headers runs no script: the policy blocks script or sandboxes the
// page without allow-scripts, and the browser does not guess another type than the one sent.
function inert(headers: Headers): boolean {
  const policy = new Map(
    (headers.get('content-security-policy') ?? '')
      .split(';')
      .map((directive) => directive.trim().split(/\s+/))
      .filter(([name]) => name)
      .map(([name, ...values]) => [name.toLowerCase(), values])
  )
  const script = policy.get('script-src') ?? policy.get('default-src')
  const sandbox = policy.get('sandbox')
  const noScript =
    script?.join(' ') === "'none'" || (sandbox !== undefined && !sandbox.includes('allow-scripts'))
  return noScript && headers.get('x-content-type-options') === 'nosniff'
}

const imageExt = fc
  .constantFrom('png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp', 'avif')
  .chain((ext) => fc.constantFrom(ext, ext.toUpperCase()))
const image = fc.record({
  stem: fc.string({ unit: fc.constantFrom(...'图片ab 1%#?'), minLength: 1, maxLength: 6 }),
  ext: imageExt,
  bytes: fc.oneof(
    fc.uint8Array({ maxLength: 64 }).map((bytes) => Buffer.from(bytes)),
    fc
      .string()
      .map((s) =>
        Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><script>${s}</script></svg>`)
      )
  )
})

// What a page asks for. `served` is the image itself, whole or a byte range of it. Every other
// kind must be refused: another method, an address that is no vault image, a file that is not an
// image, nothing there, a folder, a symlink, a range past the end, no vault open.
const ask = fc.oneof(
  fc.record({
    kind: fc.constant('served'),
    range: fc.option(fc.tuple(fc.nat(), fc.nat(), fc.boolean()), { nil: undefined })
  }),
  fc.record({
    kind: fc.constant('method'),
    method: fc.constantFrom('POST', 'PUT', 'DELETE', 'HEAD', 'PATCH')
  }),
  fc.record({
    kind: fc.constant('address'),
    address: fc.constantFrom(
      'https',
      'other host',
      'query',
      'fragment',
      'bad escape',
      'dot folder',
      'up and out',
      'empty segment'
    )
  }),
  fc.record({
    kind: fc.constant('not an image'),
    ext: fc.constantFrom('md', 'txt', 'exe', 'json', '')
  }),
  fc.record({
    kind: fc.constantFrom('missing', 'folder', 'symlink', 'symlinked folder', 'no vault')
  }),
  fc.record({
    kind: fc.constant('range past the end'),
    past: fc.nat(),
    how: fc.constantFrom('start', 'end', 'reversed')
  })
)

describe('mote-file responses', () => {
  it('753ba14-headers: a served image carries headers that keep it inert, and a refusal carries no bytes', async () => {
    let run = 0
    await fc.assert(
      fc.asyncProperty(image, ask, async (file, ask) => {
        const dir = `r${++run}`
        await mkdir(join(root, dir))
        const path = `${dir}/${file.stem}.${file.ext}`
        await writeFile(join(root, path), file.bytes)
        const url = fileUrl(path as VaultPath)
        const size = file.bytes.length
        let request = new Request(url)
        let vaults: Vault | Vault[] | undefined = vault
        let expected: Buffer | undefined
        switch (ask.kind) {
          case 'served': {
            expected = file.bytes
            if (ask.range && size > 0) {
              const [a, b, open] = ask.range
              const start = a % size
              const end = open ? size - 1 : start + (b % (size - start))
              const header = open ? `bytes=${start}-` : `bytes=${start}-${end}`
              request = new Request(url, { headers: { range: header } })
              expected = file.bytes.subarray(start, end + 1)
            }
            break
          }
          case 'method':
            request = new Request(url, { method: ask.method })
            break
          case 'address': {
            const name = encodeURIComponent(`${file.stem}.${file.ext}`)
            request = new Request(
              {
                https: `https://example.com/${dir}/${name}`,
                'other host': `mote-file://other/${dir}/${name}`,
                query: `${url}?v=1`,
                fragment: `${url}#x`,
                'bad escape': `mote-file://vault/${dir}/%E0%A4%A.png`,
                'dot folder': `mote-file://vault/.obsidian/${name}`,
                'up and out': `mote-file://vault/../outside/secret.png`,
                'empty segment': `mote-file://vault/${dir}//${name}`
              }[ask.address]
            )
            break
          }
          case 'not an image': {
            const other = ask.ext ? `${dir}/${file.stem}.${ask.ext}` : `${dir}/${file.stem}`
            await writeFile(join(root, other), file.bytes)
            request = new Request(fileUrl(other as VaultPath))
            break
          }
          case 'missing':
            request = new Request(fileUrl(`${dir}/missing.${file.ext}` as VaultPath))
            break
          case 'folder':
            await mkdir(join(root, dir, `sub.${file.ext}`))
            request = new Request(fileUrl(`${dir}/sub.${file.ext}` as VaultPath))
            break
          case 'symlink':
            await symlink(join(outside, 'secret.png'), join(root, dir, `l.${file.ext}`))
            request = new Request(fileUrl(`${dir}/l.${file.ext}` as VaultPath))
            break
          case 'symlinked folder':
            await symlink(outside, join(root, dir, 'out'))
            request = new Request(fileUrl(`${dir}/out/secret.png` as VaultPath))
            break
          case 'no vault':
            vaults = run % 2 ? undefined : []
            break
          case 'range past the end': {
            const header = {
              start: `bytes=${size + ask.past}-`,
              end: `bytes=0-${size + ask.past}`,
              reversed: `bytes=${ask.past + 1}-${ask.past}`
            }[ask.how]
            request = new Request(url, { headers: { range: header } })
            break
          }
        }
        const response = await serveFile(vaults, request)
        const body = Buffer.from(await response.arrayBuffer())
        expect(response.headers.get('x-content-type-options')).toBe('nosniff')
        if (expected) {
          expect(response.status).toBe(expected === file.bytes ? 200 : 206)
          expect(response.headers.get('content-type')).toMatch(/^image\//)
          expect(inert(response.headers)).toBe(true)
          expect(body).toEqual(expected)
        } else {
          expect(response.status).toBeGreaterThanOrEqual(400)
          expect(body.length).toBe(0)
        }
      })
    )
  })
})
