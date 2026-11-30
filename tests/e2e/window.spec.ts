import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import fc from 'fast-check'
import { cp, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { launch, openVault } from './app'

test('a search hit is selected in reading mode', async () => {
  const info = test.info()
  const vault = info.outputPath('vault')
  await cp('tests/fixtures/vaults/basic', vault, { recursive: true })
  const app = await launch(info.outputPath('settings'))
  try {
    const window = await app.firstWindow()
    await openVault(app, window, vault)
    await window.getByRole('treeitem', { name: '带BOM', exact: true }).click()
    const editor = window.getByRole('textbox', { name: '编辑器' })
    await expect(editor).toHaveAttribute('data-note-path', '带BOM.md')
    await window.keyboard.press('Meta+E')
    await expect(editor).toHaveAttribute('contenteditable', 'false')

    await window.keyboard.press('Meta+Shift+F')
    await window.keyboard.type('验证笔记库')
    await window.locator('button.hit').click()
    await expect(editor).toHaveAttribute('data-note-path', '欢迎.md')
    await expect.poll(() => window.evaluate(() => getSelection()?.toString())).toBe('验证笔记库')
    // The selection shows, and reading mode still takes no typing.
    await window.keyboard.type('字')
    await expect(editor).toContainText('这是 mote 的验证笔记库。')
    await expect(editor).not.toContainText('字。')
  } finally {
    await app.close()
  }
})

test('the window does not navigate away from mote, and vault images come with inert headers', async () => {
  const info = test.info()
  const vault = info.outputPath('vault')
  await cp('tests/fixtures/vaults/basic', vault, { recursive: true })
  await writeFile(
    join(vault, '附件/脚本.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg"><script>document.title = "ran"</script></svg>'
  )
  const app = await launch(info.outputPath('settings'))
  try {
    const window = await app.firstWindow()
    await openVault(app, window, vault)
    await expect(window.getByRole('tree', { name: '文件树' })).toBeVisible()
    const home = window.url()
    const svg =
      'mote-file://vault/' + encodeURIComponent('附件') + '/' + encodeURIComponent('脚本.svg')

    const headers = await app.evaluate(async ({ net }, url) => {
      const response = await net.fetch(url)
      return {
        status: response.status,
        type: response.headers.get('content-type'),
        csp: response.headers.get('content-security-policy'),
        sniff: response.headers.get('x-content-type-options')
      }
    }, svg)
    expect(headers).toEqual({
      status: 200,
      type: 'image/svg+xml',
      csp: "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      sniff: 'nosniff'
    })

    // Asked from the main process: Playwright keeps waiting for a navigation that mote cancelled.
    for (const url of [svg, 'https://example.com/', 'file:///etc/hosts']) {
      const after = await app.evaluate(async ({ BrowserWindow }, to) => {
        const contents = BrowserWindow.getAllWindows()[0].webContents
        // The page stops loading once the navigation is cancelled, or once the new page loads.
        const stopped = new Promise((done) => contents.once('did-stop-loading', done))
        await contents.executeJavaScript(`location.href = ${JSON.stringify(to)}; 0`)
        await stopped
        return {
          url: contents.getURL(),
          tree: await contents.executeJavaScript(`!!document.querySelector('[role="tree"]')`)
        }
      }, url)
      expect(after, url).toEqual({ url: home, tree: true })
    }
  } finally {
    await app.close()
  }
})

// Opens the basic vault with a script-bearing SVG in it, in a fresh window.
async function start(): Promise<{ app: ElectronApplication; window: Page; vault: string }> {
  const info = test.info()
  const vault = info.outputPath('vault')
  await cp('tests/fixtures/vaults/basic', vault, { recursive: true })
  await writeFile(
    join(vault, '附件/脚本.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg"><script>document.title = "ran"</script></svg>'
  )
  const app = await launch(info.outputPath('settings'))
  const window = await app.firstWindow()
  await openVault(app, window, vault)
  await expect(window.getByRole('tree', { name: '文件树' })).toBeVisible()
  return { app, window, vault }
}

// A path of up to three segments, each percent-encoded, CJK included.
const urlPath = fc
  .array(fc.string({ unit: fc.constantFrom(...'abxyz09-_.笔记'), minLength: 1, maxLength: 6 }), {
    maxLength: 3
  })
  .map((segments) => segments.map(encodeURIComponent).join('/'))

test('753ba14-navigate, bbc644b: no navigation the page starts takes the window off mote', async () => {
  // A passing run takes about 5 s. Shrinking a counterexample reloads mote many times.
  test.slow()
  // A page on this machine, so a navigation that gets through loads without the network.
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end('<title>其他页面</title><p>其他页面</p>')
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const port = (server.address() as AddressInfo).port
  const { app, window, vault } = await start()
  const home = window.url().split('#')[0]
  // Runs code in the page through main. Once the window has been away from mote, Playwright's
  // own page calls can wait for a navigation that never finishes.
  const inPage = (code: string): Promise<unknown> =>
    app.evaluate(
      ({ BrowserWindow }, code) =>
        BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(code),
      code
    )
  // Puts mote back if a navigation took the window away, and waits for its file tree.
  const goHome = async (): Promise<void> => {
    await app.evaluate(async ({ BrowserWindow }, home) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents
      if (contents.getURL().split('#')[0] !== home) await contents.loadURL(home)
    }, home)
    await expect.poll(() => inPage(`!!document.querySelector('[role="tree"]')`)).toBe(true)
  }
  try {
    const vaultFile = (path: string): string =>
      'mote-file://vault/' + path.split('/').map(encodeURIComponent).join('/')
    const where = fc.oneof(
      fc
        .constantFrom(
          join(vault, '欢迎.md'),
          join(vault, '附件/脚本.svg'),
          join(vault, '附件'),
          join(vault, '不存在.md'),
          '/etc/hosts'
        )
        .map((path) => ({ kind: 'file', url: pathToFileURL(path).href })),
      fc
        .tuple(fc.constantFrom('http', 'https'), fc.constantFrom('127.0.0.1', 'localhost'), urlPath)
        .map(([scheme, host, path]) => ({
          kind: scheme,
          url: `${scheme}://${host}:${port}/${path}`
        })),
      fc
        .tuple(fc.constantFrom('text/html', 'image/svg+xml', 'text/plain'), fc.string())
        .map(([type, body]) => ({ kind: 'data', url: `data:${type},${encodeURIComponent(body)}` })),
      // An about: address loads without a request, so main's will-navigate never sees it.
      {
        weight: 2,
        arbitrary: fc
          .constantFrom(
            'about:blank',
            'about:blank#x',
            'about:blank?x',
            'ABOUT:BLANK',
            'about:srcdoc'
          )
          .map((url) => ({ kind: 'about', url }))
      },
      fc
        .constantFrom('附件/图片.png', '附件/脚本.svg', '欢迎.md')
        .map((path) => ({ kind: 'mote-file', url: vaultFile(path) })),
      fc.string().map((body) => ({ kind: 'blob', url: body })),
      fc.constant({ kind: 'javascript', url: 'javascript:"<p>其他页面</p>"' }),
      fc
        .tuple(fc.constantFrom('?', '#'), urlPath)
        .map(([mark, rest]) => ({ kind: 'mote', url: `${home}${mark}${rest}` }))
    )
    // How the page starts it, and for a drop, where it lands in thousandths of the window.
    const how = fc.record({
      via: fc.constantFrom('assign', 'replace', 'href', 'link', 'self', 'drop'),
      x: fc.integer({ min: 0, max: 999 }),
      y: fc.integer({ min: 0, max: 999 })
    })

    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.tuple(where, how), { minLength: 1, maxLength: 4 }),
        async (cases) => {
          for (const [to, how] of cases) {
            await goHome()
            // A blob URL is made by the page from the generated text.
            const url =
              to.kind === 'blob'
                ? ((await inPage(
                    `URL.createObjectURL(new Blob([${JSON.stringify(to.url)}], { type: 'text/html' }))`
                  )) as string)
                : to.url
            const files = to.kind === 'file' ? [fileURLToPath(url)] : []
            const go = JSON.stringify(url)
            const code = {
              assign: `location.assign(${go})`,
              replace: `location.replace(${go})`,
              href: `location.href = ${go}`,
              link: `{ const a = document.createElement('a'); a.href = ${go}; document.body.append(a); a.click(); a.remove() }`,
              self: `window.open(${go}, '_self')`,
              drop: ''
            }[how.via]
            // Asked from the main process, which sees each navigation start and the page stop
            // loading, whether the navigation was cancelled or a new page loaded.
            const after = await app.evaluate(
              async ({ BrowserWindow }, { code, how, url, files }) => {
                const win = BrowserWindow.getAllWindows()[0]
                const contents = win.webContents
                let started = false
                let stop = (): void => {}
                const stopped = new Promise<void>((done) => (stop = done))
                const onStart = (event: {
                  isMainFrame: boolean
                  isSameDocument: boolean
                }): void => {
                  if (event.isMainFrame && !event.isSameDocument) started = true
                }
                contents.on('did-start-navigation', onStart)
                contents.on('did-stop-loading', stop)
                try {
                  if (how.via === 'drop') {
                    const [width, height] = win.getContentSize()
                    const at = { x: (how.x / 1000) * width, y: (how.y / 1000) * height }
                    const data = {
                      items: [{ mimeType: 'text/uri-list', data: url }],
                      files,
                      dragOperationsMask: 1 | 2 | 16
                    }
                    contents.debugger.attach('1.3')
                    try {
                      for (const type of ['dragEnter', 'dragOver', 'drop'])
                        await contents.debugger.sendCommand('Input.dispatchDragEvent', {
                          type,
                          ...at,
                          data
                        })
                    } finally {
                      contents.debugger.detach()
                    }
                  } else {
                    await contents.executeJavaScript(`${code}; 0`)
                  }
                  if (started) await stopped
                } finally {
                  contents.off('did-start-navigation', onStart)
                  contents.off('did-stop-loading', stop)
                }
                const page = await contents.executeJavaScript(
                  `({ mote: typeof window.mote, tree: !!document.querySelector('[role="tree"]') })`
                )
                return { url: contents.getURL().split('#')[0], ...page }
              },
              { code, how, url, files }
            )
            expect(after, `${how.via} ${url}`).toEqual({ url: home, mote: 'object', tree: true })
          }
        }
      ),
      { numRuns: 25 }
    )
  } finally {
    // A page from elsewhere never answers main's close request, so mote would not quit.
    await app.evaluate(({ BrowserWindow }, home) => {
      const win = BrowserWindow.getAllWindows()[0]
      if (win.webContents.getURL().split('#')[0] !== home) win.destroy()
    }, home)
    await app.close()
    server.close()
  }
})

test('753ba14-open: window.open hands the system http, https and mailto addresses, and nothing else', async () => {
  const { app, window } = await start()
  try {
    // shell.openExternal only records, so no address ever leaves the test.
    await app.evaluate(({ shell }) => {
      const opened: string[] = []
      Object.assign(globalThis, { opened })
      shell.openExternal = async (url) => void opened.push(url)
    })
    const word = fc.string({ unit: fc.constantFrom(...'abxyz09-_'), minLength: 1, maxLength: 8 })
    const address = fc.oneof(
      fc
        .tuple(
          fc.constantFrom('http', 'https'),
          fc.constantFrom('example.com', 'localhost'),
          urlPath
        )
        .map(([scheme, host, path]) => ({ scheme, rest: `//${host}/${path}` })),
      fc
        .tuple(word, word)
        .map(([user, host]) => ({ scheme: 'mailto', rest: `${user}@${host}.com` })),
      fc.tuple(fc.constantFrom('file'), urlPath).map(([scheme, path]) => ({
        scheme,
        rest: `///tmp/${path}`
      })),
      fc.tuple(fc.constantFrom('data'), word).map(([scheme, body]) => ({
        scheme,
        rest: `text/html,${body}`
      })),
      fc
        .tuple(
          fc.constantFrom(
            'about',
            'javascript',
            'mote-file',
            'blob',
            'ftp',
            'smb',
            'tel',
            'vnc',
            'ssh',
            'obsidian',
            'x-mote-test'
          ),
          word
        )
        .map(([scheme, rest]) => ({
          scheme,
          rest: scheme === 'javascript' ? 'void(0)' : `//${rest}/${rest}`
        }))
    )

    await fc.assert(
      fc.asyncProperty(
        address,
        fc.boolean(),
        fc.constantFrom('open', 'link'),
        async ({ scheme, rest }, shout, via) => {
          const url = `${shout ? scheme.toUpperCase() : scheme}:${rest}`
          const go = JSON.stringify(url)
          const code =
            via === 'open'
              ? `window.open(${go})`
              : `{ const a = document.createElement('a'); a.href = ${go}; a.target = '_blank'; document.body.append(a); a.click(); a.remove() }`
          // The window open handler runs before window.open returns to the page.
          const opened = await app.evaluate(async ({ BrowserWindow }, code) => {
            const { opened } = globalThis as unknown as { opened: string[] }
            opened.length = 0
            await BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(`${code}; 0`)
            return [...opened]
          }, code)
          expect(opened).toEqual(
            ['http', 'https', 'mailto'].includes(scheme) ? [new URL(url).href] : []
          )
        }
      ),
      { numRuns: 150 }
    )
    expect(await window.evaluate(() => typeof window.mote)).toBe('object')
  } finally {
    await app.close()
  }
})
