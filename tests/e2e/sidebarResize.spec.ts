import { test, expect } from '@playwright/test'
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
          // click on the name still lands on the vault switcher.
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
          for (const label of buttons) {
            const button = sidebar.getByRole('button', { name: label, exact: true })
            const hit = await button.evaluate((b) => {
              const r = b.getBoundingClientRect()
              const side = b.closest('aside')!.getBoundingClientRect()
              const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
              return b.contains(top) && r.left >= side.left && r.right <= side.right
            })
            expect(hit, label).toBe(true)
          }
        }
      ),
      { numRuns: 12 }
    )
  } finally {
    await app.close()
  }
})

test('in full screen the vault row takes the empty strip kept for the window buttons', async () => {
  const info = test.info()
  const vault = info.outputPath('vault')
  await cp('tests/fixtures/vaults/basic', vault, { recursive: true })
  const app = await launch(info.outputPath('settings'))
  try {
    const window = await app.firstWindow()
    await openVault(app, window, vault)
    const row = window.locator('.vault-header')
    const tabs = window.locator('.editor .pane-header')
    const top = async (): Promise<number> => Math.round((await row.boundingBox())!.y)
    const setFullScreen = (on: boolean): Promise<void> =>
      app.evaluate(
        ({ BrowserWindow }, on) => BrowserWindow.getAllWindows()[0].setFullScreen(on),
        on
      )

    expect(await top()).toBe(44)

    await setFullScreen(true)
    await expect.poll(top).toBe(0)
    const rowBox = (await row.boundingBox())!
    const tabsBox = (await tabs.boundingBox())!
    expect(Math.round(rowBox.height)).toBe(Math.round(tabsBox.height))
    await window.screenshot({ path: info.outputPath('full-screen.png') })

    await setFullScreen(false)
    await expect.poll(top).toBe(44)
  } finally {
    await app.close()
  }
})
