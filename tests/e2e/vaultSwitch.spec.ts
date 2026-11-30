import { test, expect } from '@playwright/test'
import fc from 'fast-check'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { launch, openVault } from './app'

test('welcome view creates a new vault and switches between recent vaults', async () => {
  const info = test.info()
  const parentDir = info.outputPath('vault-parent')
  const existingVault = info.outputPath('existing-vault')
  await mkdir(parentDir, { recursive: true })
  await cp('tests/fixtures/vaults/basic', existingVault, { recursive: true })

  const app = await launch(info.outputPath('settings'))
  try {
    const window = await app.firstWindow()

    // 1. First-run welcome view: create a new vault with a custom location
    await app.evaluate(({ dialog }, dir) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
    }, parentDir)

    await window.getByRole('button', { name: '新建笔记库' }).click()
    const createDialog = window.getByRole('dialog', { name: '新建笔记库' })
    await expect(createDialog).toBeVisible()

    await createDialog.getByRole('button', { name: '更改位置...' }).click()
    const nameInput = createDialog.getByPlaceholder('例如：个人知识库、工作笔记')
    await nameInput.fill('测试笔记库')
    await createDialog.getByRole('button', { name: '创建并打开' }).click()

    await expect(createDialog).toHaveCount(0)
    await expect(window.getByRole('treeitem', { name: '开始使用', exact: true })).toBeVisible()
    await expect(window.getByRole('textbox', { name: '编辑器' })).toHaveAttribute(
      'data-note-path',
      '开始使用.md'
    )
    const seeded = await readFile(join(parentDir, '测试笔记库', '开始使用.md'), 'utf8')
    expect(seeded).toContain('# 开始使用')

    // 2. Open a second vault via native folder dialog
    await app.evaluate(({ dialog }, dir) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
    }, existingVault)
    await window.getByRole('button', { name: '当前笔记库 测试笔记库，点击切换' }).click()
    const popover = window.getByRole('menu', { name: '笔记库菜单' })
    await expect(popover).toBeVisible()
    await popover.getByRole('menuitem', { name: /打开本地文件夹/ }).click()

    await expect(window.getByRole('treeitem', { name: '欢迎', exact: true })).toBeVisible()
    await expect(
      window.getByRole('button', { name: '当前笔记库 existing-vault，点击切换' })
    ).toBeVisible()

    // 3. Switch back via sidebar vault switcher popover
    await window.getByRole('button', { name: '当前笔记库 existing-vault，点击切换' }).click()
    await expect(popover).toBeVisible()
    await popover.getByRole('menuitem', { name: /测试笔记库/ }).click()
    await expect(window.getByRole('treeitem', { name: '开始使用', exact: true })).toBeVisible()

    // 4. Switch via Cmd+Shift+O quick vault switcher modal
    await window.keyboard.press('Meta+Shift+O')
    const switcher = window.getByRole('dialog', { name: '切换笔记库' })
    await expect(switcher).toBeVisible()
    await switcher.getByRole('combobox', { name: '搜索笔记库' }).fill('existing')
    await window.keyboard.press('Enter')
    await expect(switcher).toHaveCount(0)
    await expect(window.getByRole('treeitem', { name: '欢迎', exact: true })).toBeVisible()

    // 5. Return to welcome screen and see recent vaults list
    await window.getByRole('button', { name: '当前笔记库 existing-vault，点击切换' }).click()
    await popover.getByRole('menuitem', { name: '返回启动页' }).click()
    const recentSection = window.getByRole('region', { name: '最近打开的笔记库' })
    await expect(recentSection).toBeVisible()
    await expect(recentSection.getByText('existing-vault', { exact: true })).toBeVisible()
    await expect(recentSection.getByText('测试笔记库', { exact: true })).toBeVisible()

    // 6. Removing a missing vault from recent list works cleanly
    await rm(join(parentDir, '测试笔记库'), { recursive: true, force: true })
    await recentSection
      .getByRole('button', { name: /existing-vault/ })
      .first()
      .click()
    await expect(window.getByRole('treeitem', { name: '欢迎', exact: true })).toBeVisible()
    await window.getByRole('button', { name: '当前笔记库 existing-vault，点击切换' }).click()
    await expect(popover.getByText('已失效')).toBeVisible()
    await popover.getByRole('button', { name: '移除 测试笔记库' }).click()
    await expect(popover.getByText('测试笔记库')).toHaveCount(0)
  } finally {
    await app.close()
  }
})

test('quick vault switcher opens another vault in a new window with Cmd+Enter', async () => {
  const info = test.info()
  const vault1 = info.outputPath('vault1')
  const vault2 = info.outputPath('vault2')
  await cp('tests/fixtures/vaults/basic', vault1, { recursive: true })
  await cp('tests/fixtures/vaults/preview', vault2, { recursive: true })

  const app = await launch(info.outputPath('settings'))
  try {
    const window1 = await app.firstWindow()
    await openVault(app, window1, vault1)
    await expect(window1.getByRole('treeitem', { name: '欢迎', exact: true })).toBeVisible()

    // Open vault2 in current window first so both appear in recent vaults
    await app.evaluate(({ dialog }, dir) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
    }, vault2)
    await window1.getByRole('button', { name: '当前笔记库 vault1，点击切换' }).click()
    await window1
      .getByRole('menu', { name: '笔记库菜单' })
      .getByRole('menuitem', { name: /打开本地文件夹/ })
      .click()
    await expect(window1.getByRole('treeitem', { name: '表格', exact: true })).toBeVisible()

    // Use Cmd+Shift+O and Cmd+Enter to open vault1 in a second window
    await window1.keyboard.press('Meta+Shift+O')
    const switcher = window1.getByRole('dialog', { name: '切换笔记库' })
    await switcher.getByRole('combobox', { name: '搜索笔记库' }).fill('vault1')
    const [window2] = await Promise.all([
      app.waitForEvent('window'),
      window1.keyboard.press('Meta+Enter')
    ])

    await expect(window2.getByRole('treeitem', { name: '欢迎', exact: true })).toBeVisible()
    await expect(window1.getByRole('treeitem', { name: '表格', exact: true })).toBeVisible()
  } finally {
    await app.close()
  }
})

test('71780ce: in a window of any height, with any number of recent vaults, every vault menu item can be clicked', async () => {
  const info = test.info()
  const settings = info.outputPath('settings')
  const start = info.outputPath('start')
  await mkdir(start, { recursive: true })
  const app = await launch(settings)
  try {
    const window = await app.firstWindow()
    await openVault(app, window, start)
    const trigger = window.getByRole('button', { name: /^当前笔记库 / })
    const menu = window.getByRole('menu', { name: '笔记库菜单' })
    const file = join(settings, 'settings.json')
    // Main writes the settings once the vault opens; the test writes after it.
    await expect
      .poll(() =>
        readFile(file, 'utf8')
          .then((text) => JSON.parse(text).lastVault)
          .catch(() => null)
      )
      .toBe(start)

    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 14 }),
        fc.integer({ min: 200, max: 900 }),
        async (others, height) => {
          // A failed run may leave the menu open.
          await window.keyboard.press('Escape')
          await expect(menu).toHaveCount(0)
          // The menu reads the recent list from settings.json each time it opens.
          const saved = JSON.parse(await readFile(file, 'utf8'))
          const recent = Array.from({ length: others }, (_, i) => ({
            dir: join(info.outputPath('recent'), `笔记库${i}`),
            name: `笔记库${i}`,
            lastOpenedAt: i
          }))
          await writeFile(
            file,
            JSON.stringify({
              ...saved,
              recentVaults: [{ dir: start, name: 'start', lastOpenedAt: 99 }, ...recent]
            })
          )
          await app.evaluate(({ BrowserWindow }, height) => {
            BrowserWindow.getAllWindows()[0].setContentSize(1200, height)
          }, height)
          await expect
            .poll(async () => {
              const [, got] = await app.evaluate(({ BrowserWindow }) =>
                BrowserWindow.getAllWindows()[0].getContentSize()
              )
              return (await window.evaluate(() => innerHeight)) === got
            })
            .toBe(true)

          await trigger.click()
          await expect(menu.getByRole('menuitem', { name: /笔记库\d|start/ })).toHaveCount(
            others + 1
          )
          // Every item scrolls into the window, and a click at its middle lands on it.
          const items = await menu.getByRole('menuitem').all()
          for (const item of items) {
            const hit = await item.evaluate((el) => {
              el.scrollIntoView({ block: 'nearest' })
              const r = el.getBoundingClientRect()
              const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
              return r.top >= 0 && r.bottom <= innerHeight && el.contains(top)
            })
            expect(hit, await item.textContent()).toBe(true)
          }
        }
      ),
      { numRuns: 15 }
    )
  } finally {
    await app.close()
  }
})
