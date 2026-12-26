import { test, expect, type Locator } from '@playwright/test'
import fc from 'fast-check'
import { cp, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { launch, openVault } from './app'

test('sidebar divider can be dragged, reset on double click, and adjusted with arrow keys', async () => {
  const info = test.info()
  const vault = info.outputPath('resize-vault')
  const settings = info.outputPath('settings')
  await cp('tests/fixtures/vaults/basic', vault, { recursive: true })

  const app = await launch(settings)
  try {
    const window = await app.firstWindow()
    await openVault(app, window, vault)

    const sidebar = window.getByRole('complementary', { name: '侧栏' })
    const resizer = window.getByRole('separator', { name: '调整侧栏宽度' })
    await expect(resizer).toBeVisible()

    const currentWidth = async (): Promise<number> =>
      Math.round((await sidebar.boundingBox())!.width)
    expect(await currentWidth()).toBe(248)

    // Drag right by 80px
    const sepBox = (await resizer.boundingBox())!
    const startX = sepBox.x + sepBox.width / 2
    const startY = sepBox.y + sepBox.height / 2
    await window.mouse.move(startX, startY)
    await window.mouse.down()
    await window.mouse.move(startX + 80, startY)
    await window.mouse.up()
    await expect.poll(currentWidth).toBe(328)

    // Keyboard adjustment (ArrowLeft decreases by 12px)
    await resizer.focus()
    await window.keyboard.press('ArrowLeft')
    await expect.poll(currentWidth).toBe(316)

    // Double click resets to default 248px
    const updatedSepBox = (await resizer.boundingBox())!
    await window.mouse.dblclick(
      updatedSepBox.x + updatedSepBox.width / 2,
      updatedSepBox.y + updatedSepBox.height / 2
    )
    await expect.poll(currentWidth).toBe(248)

    // Drag to 300px, then hide sidebar hides resizer too
    const resetSepBox = (await resizer.boundingBox())!
    await window.mouse.move(resetSepBox.x + resetSepBox.width / 2, startY)
    await window.mouse.down()
    await window.mouse.move(resetSepBox.x + resetSepBox.width / 2 + 52, startY)
    await window.mouse.up()
    await expect.poll(currentWidth).toBe(300)

    await window.getByRole('button', { name: '收起文件树' }).click()
    await expect(resizer).toHaveCount(0)
  } finally {
    await app.close()
  }
})

test('beb370a: at any sidebar width the vault name stays readable and every header button can be clicked', async () => {
  test.slow()
  const info = test.info()
  const app = await launch(info.outputPath('settings'))
  let made = 0
  try {
    const window = await app.firstWindow()
    const start = info.outputPath('start')
    await mkdir(start, { recursive: true })
    await openVault(app, window, start)
    const sidebar = window.getByRole('complementary', { name: '侧栏' })
    const resizer = window.getByRole('separator', { name: '调整侧栏宽度' })
    const name = window.locator('.vault-name-text')
    const width = async (): Promise<number> => Math.round((await sidebar.boundingBox())!.width)
    const buttons = ['搜索', '更改排序方式', '定位当前笔记', '新建笔记', '新建文件夹']
    // What each button that folds away is called in the ⋯ menu. 新建笔记 never folds.
    const inMenu: Record<string, RegExp> = {
      搜索: /^搜索/,
      更改排序方式: /^文件名/,
      定位当前笔记: /^定位当前笔记/,
      新建文件夹: /^新建文件夹/
    }

    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.string({
            unit: fc.constantFrom(...'笔记库知识工作个人日记项目'),
            minLength: 1,
            maxLength: 30
          }),
          fc.string({
            unit: fc.constantFrom(...'abcdefghijXYZ0123456789-_'),
            minLength: 1,
            maxLength: 40
          })
        ),
        fc.integer({ min: 0, max: 24 }),
        async (vault, steps) => {
          const dir = join(info.outputPath('vaults'), String(++made), vault)
          await mkdir(dir, { recursive: true })
          await writeFile(join(dir, '笔记.md'), 'note')
          await app.evaluate(({ dialog }, path) => {
            dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
          }, dir)
          await window.getByRole('button', { name: /^当前笔记库 / }).click()
          await window
            .getByRole('menu', { name: '笔记库菜单' })
            .getByRole('menuitem', { name: /打开本地文件夹/ })
            .click()
          await expect(name).toHaveText(vault)

          // By key, as a person can: down to the narrowest, then up in 12px steps.
          await resizer.focus()
          for (let i = 0; i < 8; i++) await window.keyboard.press('Shift+ArrowLeft')
          for (let i = 0; i < steps; i++) await window.keyboard.press('ArrowRight')
          const target = Math.min(460, 180 + 12 * steps)
          await expect.poll(width).toBe(target)

          // Away from the sidebar its buttons are hidden, and the name shows whole, or cut
          // after at least the width of a few characters.
          await window.mouse.move(900, 400)
          const shown = await name.evaluate((label) => ({
            width: label.clientWidth,
            whole: label.scrollWidth
          }))
          expect(shown.width).toBeGreaterThanOrEqual(Math.min(shown.whole, 40))

          // With the pointer in the sidebar, a click on each button lands on that button, and a
          // click on the name still lands on the vault switcher. A button with no room beside the
          // name is in the ⋯ menu instead.
          await sidebar.hover({ position: { x: 40, y: 300 } })
          const onName = await name.evaluate((label) => {
            const r = label.getBoundingClientRect()
            const at = document.elementFromPoint(
              r.left + Math.min(r.width, 40) / 2,
              r.top + r.height / 2
            )
            return label.closest('button')!.contains(at)
          })
          expect(onName).toBe(true)
          const hits = (button: Locator): Promise<boolean> =>
            button.evaluate((b) => {
              const r = b.getBoundingClientRect()
              const side = b.closest('aside')!.getBoundingClientRect()
              const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
              return b.contains(top) && r.left >= side.left && r.right <= side.right
            })
          const folded: string[] = []
          for (const label of buttons) {
            const button = sidebar.getByRole('button', { name: label, exact: true })
            if (await button.isVisible()) expect(await hits(button), label).toBe(true)
            else folded.push(label)
          }
          if (folded.length > 0) {
            const more = sidebar.getByRole('button', { name: '更多操作', exact: true })
            expect(await hits(more), '更多操作').toBe(true)
            await more.click()
            const menu = window.getByRole('menu', { name: '更多操作' })
            for (const label of folded) {
              expect(inMenu[label], label).toBeDefined()
              await expect(menu.getByText(inMenu[label]).first(), label).toBeVisible()
            }
            await window.keyboard.press('Escape')
            await expect(menu).toHaveCount(0)
          }
        }
      ),
      { numRuns: 12 }
    )
  } finally {
    await app.close()
  }
})

test('the sidebar toggle stands on the sidebar edge, and full screen moves nothing in the sidebar', async () => {
  const info = test.info()
  const vault = info.outputPath('vault')
  await cp('tests/fixtures/vaults/basic', vault, { recursive: true })
  // A tree long enough to scroll under the vault row.
  for (let i = 0; i < 60; i++) await writeFile(join(vault, `长列表${i}.md`), 'note')
  const app = await launch(info.outputPath('settings'))
  try {
    const window = await app.firstWindow()
    await openVault(app, window, vault)
    const toggle = window.getByRole('button', { name: /^(收起|展开)文件树$/ })
    const resizer = window.getByRole('separator', { name: '调整侧栏宽度' })
    await expect(toggle).toBeVisible()
    const setFullScreen = async (on: boolean): Promise<void> => {
      await app.evaluate(
        ({ BrowserWindow }, on) => BrowserWindow.getAllWindows()[0].setFullScreen(on),
        on
      )
      // Entering full screen animates a new Space, which can take a few seconds on a busy runner.
      await expect
        .poll(
          () => window.evaluate(() => document.documentElement.classList.contains('full-screen')),
          { timeout: 20_000 }
        )
        .toBe(on)
    }
    // Where things stand once the sidebar has stopped sliding.
    const layout = async (): Promise<{
      toggle: { left: number; right: number; x: number; y: number }
      lastButton: { label: string | null; x: number } | null
      row: number | null
      tabs: number
    }> => {
      await expect
        .poll(() =>
          window.evaluate(
            () => document.getAnimations().filter((a) => a instanceof CSSTransition).length
          )
        )
        .toBe(0)
      return window.evaluate(() => {
        const t = document.querySelector('.sidebar-toggle')!.getBoundingClientRect()
        const shown = [...document.querySelectorAll<HTMLElement>('.vault-actions button')].filter(
          (b) => b.offsetParent
        )
        const last = shown.at(-1)
        const b = last?.getBoundingClientRect()
        return {
          toggle: {
            left: Math.round(t.left),
            right: Math.round(t.right),
            x: Math.round(t.left + t.width / 2),
            y: Math.round(t.top + t.height / 2)
          },
          lastButton: b
            ? { label: last!.getAttribute('aria-label'), x: Math.round(b.left + b.width / 2) }
            : null,
          row: Math.round(
            document.querySelector('.vault-header')?.getBoundingClientRect().top ?? -1
          ),
          tabs: Math.round(document.querySelector('.editor .tab-bar')!.getBoundingClientRect().left)
        }
      })
    }

    // The toggle is level with the window buttons, over the last vault button, under which the
    // vault row starts after the 44px strip.
    const open = await layout()
    expect(open.row).toBe(44)
    expect(open.toggle.y).toBe(22)
    expect(open.lastButton).toEqual({ label: '新建文件夹', x: open.toggle.x })

    await setFullScreen(true)
    expect(await layout()).toEqual(open)

    // Closed, the toggle takes the place of the hidden window buttons, and the tabs follow it.
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    const closedFull = await layout()
    expect(closedFull.toggle.left).toBe(14)
    expect(closedFull.tabs).toBe(closedFull.toggle.right + 8)

    // In a window the window buttons end at 67px.
    await setFullScreen(false)
    const closed = await layout()
    expect(closed.toggle.left).toBe(76)
    expect(closed.tabs).toBe(closed.toggle.right + 8)

    // At the narrowest the toggle still stands over the last button, now the ⋯ menu.
    await toggle.click()
    await resizer.focus()
    for (let i = 0; i < 8; i++) await window.keyboard.press('Shift+ArrowLeft')
    const narrow = await layout()
    expect(narrow.lastButton).toEqual({ label: '更多操作', x: narrow.toggle.x })

    // The line under the vault row shows once the tree scrolls under it.
    const line = (): Promise<string> =>
      window.locator('.vault-header').evaluate((row) => getComputedStyle(row).borderBottomColor)
    expect(await line()).toBe('rgba(0, 0, 0, 0)')
    await window.locator('.tree-scroll').evaluate((tree) => tree.scrollTo(0, 200))
    await expect.poll(line).not.toBe('rgba(0, 0, 0, 0)')
  } finally {
    await app.close()
  }
})
