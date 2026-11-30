import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import fc from 'fast-check'
import { cp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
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
