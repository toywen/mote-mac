import { cp, mkdir, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import fc from 'fast-check'
import { launch, openVault } from './app'

// A click anywhere outside an open menu closes it. The clicks go to raw coordinates, because a
// locator click waits for its target to be hit, and here the question is what the point hits.
async function outsidePoints(window: Page): Promise<Record<string, { x: number; y: number }>> {
  const center = async (locator: Locator): Promise<{ x: number; y: number }> => {
    const box = (await locator.boundingBox())!
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  }
  const editor = (await window.locator('.editor-content').boundingBox())!
  const sidebar = (await window.getByRole('navigation', { name: '笔记库' }).boundingBox())!
  return {
    'editor text': await center(window.locator('.cm-line').first()),
    'editor blank': { x: editor.x + editor.width - 40, y: editor.y + editor.height - 40 },
    'tab bar': await center(window.locator('.tab-bar')),
    'sidebar blank': { x: sidebar.x + 40, y: sidebar.y + sidebar.height - 20 }
  }
}

// Closes a menu the test left open, without the paths under test.
async function close(menu: Locator): Promise<void> {
  if ((await menu.count()) === 0) return
  await menu.page().locator('.context-menu-backdrop').dispatchEvent('click')
  await expect(menu).toHaveCount(0)
}

test('a click outside or Escape closes every menu and dialog', async () => {
  const info = test.info()
  const vault = info.outputPath('dismiss-vault')
  await cp('tests/fixtures/vaults/basic', vault, { recursive: true })
  const app = await launch(info.outputPath('settings'))
  try {
    const window = await app.firstWindow()
    await openVault(app, window, vault)
    await window.getByRole('treeitem', { name: '带BOM', exact: true }).click()
    await expect(window.getByRole('textbox', { name: '编辑器' })).toHaveAttribute(
      'data-note-path',
      '带BOM.md'
    )
    const points = await outsidePoints(window)

    const menus: { name: string; open: () => Promise<void> }[] = [
      {
        name: '排序选项',
        open: () => window.getByRole('button', { name: '更改排序方式' }).click()
      },
      {
        name: '操作菜单',
        open: () =>
          window.getByRole('treeitem', { name: '带BOM', exact: true }).click({ button: 'right' })
      },
      {
        name: '笔记内容菜单',
        open: () =>
          window.locator('.editor-content').click({ button: 'right', position: { x: 120, y: 120 } })
      }
    ]

    const stuck: string[] = []
    for (const { name, open } of menus) {
      const menu = window.getByRole('menu', { name })
      for (const [where, point] of Object.entries(points)) {
        await open()
        await expect(menu).toBeVisible()
        const box = (await menu.boundingBox())!
        const inside =
          point.x >= box.x &&
          point.x <= box.x + box.width &&
          point.y >= box.y &&
          point.y <= box.y + box.height
        if (!inside) {
          await window.mouse.click(point.x, point.y)
          if ((await menu.count()) > 0) {
            stuck.push(`${name} stays open after a click on ${where}`)
          }
        }
        await close(menu)
      }
      await open()
      await expect(menu).toBeVisible()
      await window.keyboard.press('Escape')
      if ((await menu.count()) > 0) stuck.push(`${name} stays open after Escape`)
      await close(menu)
    }
    // The two dialogs with a dimmed backdrop close on a press outside as well.
    const dialogs: { name: string; open: () => Promise<void> }[] = [
      { name: '快速打开', open: () => window.keyboard.press('Meta+o') },
      {
        name: '同步设置',
        open: () => window.getByRole('button', { name: /打开同步设置/ }).click()
      }
    ]
    for (const { name, open } of dialogs) {
      const dialog = window.getByRole('dialog', { name })
      for (const [where, point] of Object.entries(points)) {
        await open()
        await expect(dialog).toBeVisible()
        const box = (await dialog.boundingBox())!
        const inside =
          point.x >= box.x &&
          point.x <= box.x + box.width &&
          point.y >= box.y &&
          point.y <= box.y + box.height
        if (!inside) {
          await window.mouse.click(point.x, point.y)
          if ((await dialog.count()) > 0) {
            stuck.push(`${name} stays open after a click on ${where}`)
          }
        }
        await window.keyboard.press('Escape')
        await expect(dialog, `${name} closes on Escape`).toHaveCount(0)
      }
    }
    expect(stuck).toEqual([])
  } finally {
    await app.close()
  }
})

// A stand-in for DeepSeek's chat API that answers every question at once, so the assistant has
// a conversation in its history.
async function fakeDeepSeek(): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '答' } }] })}\n\n`)
      res.end('data: [DONE]\n\n')
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
}

test('95bfad9, 63e5f8f: every menu closes on a click or right-click anywhere outside it, and on Escape', async () => {
  // A passing run takes about 15 s. Shrinking a counterexample opens many more menus.
  test.slow()
  const info = test.info()
  const vault = info.outputPath('vault')
  const settings = info.outputPath('settings')
  await cp('tests/fixtures/vaults/basic', vault, { recursive: true })
  const fake = await fakeDeepSeek()
  await mkdir(settings, { recursive: true })
  await writeFile(join(settings, 'settings.json'), JSON.stringify({ aiBaseUrl: fake.url }))
  const app = await launch(settings, { DEEPSEEK_API_KEY: 'sk-test' })
  try {
    const window = await app.firstWindow()
    // With a bug back, a click can leave the window where a step never becomes possible. Fail it
    // in seconds, so fast-check can go on shrinking.
    window.setDefaultTimeout(5000)
    await openVault(app, window, vault)
    const note = window.getByRole('treeitem', { name: '带BOM', exact: true })
    const sidebar = window.getByRole('button', { name: /^(收起|展开)文件树$/ })
    const assistant = window.getByRole('complementary', { name: '助手' })
    await note.click()
    await window.getByRole('button', { name: '打开助手' }).click()
    await assistant.getByRole('textbox', { name: '问助手' }).fill('问')
    await assistant.getByRole('textbox', { name: '问助手' }).press('Enter')
    await expect(assistant.locator('.assistant-answer')).toContainText('答')

    // Every menu MenuLayer renders, and how a person opens it.
    const menus: { name: string; open: () => Promise<void> }[] = [
      {
        name: '排序选项',
        open: () => window.getByRole('button', { name: '更改排序方式' }).click()
      },
      { name: '操作菜单', open: () => note.click({ button: 'right' }) },
      {
        name: '操作菜单',
        open: async () => {
          const blank = window.getByRole('navigation', { name: '笔记库' })
          const { height } = (await blank.boundingBox())!
          await blank.click({ button: 'right', position: { x: 40, y: height - 20 } })
        }
      },
      {
        name: '笔记内容菜单',
        open: () =>
          window.locator('.editor-content').click({ button: 'right', position: { x: 120, y: 120 } })
      },
      {
        name: '标签页操作菜单',
        open: () => window.getByRole('tab', { name: /带BOM/ }).click({ button: 'right' })
      },
      {
        name: '笔记库菜单',
        open: () => window.getByRole('button', { name: /^当前笔记库 / }).click()
      },
      {
        name: '对话历史',
        open: () => assistant.getByRole('button', { name: '对话历史' }).click()
      }
    ]

    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: menus.length - 1 }),
        fc.oneof(
          fc.record({ press: fc.constant('Escape') }),
          fc.record({
            button: fc.constantFrom('left', 'right'),
            x: fc.integer({ min: 0, max: 999 }),
            y: fc.integer({ min: 0, max: 999 })
          })
        ),
        async (which, dismiss) => {
          // A click that reached the page under a menu may have opened a dialog, hidden a pane or
          // closed the tab.
          if (await window.getByRole('dialog').count()) await window.keyboard.press('Escape')
          if ((await sidebar.getAttribute('aria-expanded')) === 'false') await sidebar.click()
          const open = window.getByRole('button', { name: '打开助手' })
          if (await open.count()) await open.click()
          await note.click()

          const menu = window.getByRole('menu', { name: menus[which].name })
          await menus[which].open()
          await expect(menu).toBeVisible()
          try {
            if ('press' in dismiss) {
              await window.keyboard.press(dismiss.press)
            } else {
              const box = (await menu.boundingBox())!
              const [x, y] = await window.evaluate(
                ({ x, y }) => [
                  Math.floor((x / 1000) * innerWidth),
                  Math.floor((y / 1000) * innerHeight)
                ],
                dismiss
              )
              fc.pre(x < box.x || x >= box.x + box.width || y < box.y || y >= box.y + box.height)
              // The window takes a press in a drag region before the page sees it, so the backdrop
              // sets no-drag. The region at a point is the topmost box there that sets one.
              const region = await window.evaluate(
                ([x, y]) =>
                  document
                    .elementsFromPoint(x, y)
                    .map((el) => getComputedStyle(el).webkitAppRegion)
                    .find((region) => region === 'drag' || region === 'no-drag') ?? 'none',
                [x, y]
              )
              expect(region, `the window would drag at ${x},${y}`).not.toBe('drag')
              await window.mouse.click(x, y, { button: dismiss.button })
            }
            await expect(menu).toHaveCount(0, { timeout: 1000 })
          } finally {
            await close(menu)
          }
        }
      ),
      { numRuns: 60 }
    )
  } finally {
    await app.close()
    fake.server.close()
  }
})
