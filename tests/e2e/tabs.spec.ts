import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import fc from 'fast-check'
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { launch, openVault } from './app'

const fixture = 'tests/fixtures/vaults/preview'

async function start(): Promise<{ app: ElectronApplication; window: Page; vault: string }> {
  const info = test.info()
  const vault = info.outputPath('vault')
  await cp(fixture, vault, { recursive: true })
  const app = await launch(info.outputPath('settings'))
  const window = await app.firstWindow()
  await openVault(app, window, vault)
  await expect(window.getByRole('treeitem', { name: '图表', exact: true })).toBeVisible()
  return { app, window, vault }
}

test('multi-tab open, switch, dirty save, shortcut close and cycle', async () => {
  const { app, window, vault } = await start()
  const errors: string[] = []
  window.on('pageerror', (error) => errors.push(error.message))
  window.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })

  try {
    const tabBar = window.getByRole('tablist', { name: '标签页' })
    await expect(tabBar).toBeVisible()

    // 1. Open first note: '图表'
    await window.getByRole('treeitem', { name: '图表', exact: true }).click()
    const editor = window.getByRole('textbox', { name: '编辑器' })
    await expect(editor).toHaveAttribute('data-note-path', '图表.md')

    const tabs = tabBar.getByRole('tab')
    await expect(tabs).toHaveCount(1)
    await expect(tabs.first()).toContainText('图表')
    await expect(tabs.first()).toHaveAttribute('aria-selected', 'true')

    // 2. Open second note: '表格'
    await window.getByRole('treeitem', { name: '表格', exact: true }).click()
    await expect(editor).toHaveAttribute('data-note-path', '表格.md')
    await expect(tabs).toHaveCount(2)
    await expect(tabs.nth(0)).toContainText('图表')
    await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'false')
    await expect(tabs.nth(1)).toContainText('表格')
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')

    // 3. Switch back to first tab by clicking tab
    await tabs.nth(0).click()
    await expect(editor).toHaveAttribute('data-note-path', '图表.md')
    await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true')
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'false')

    // 4. Edit first note
    await editor.click()
    await window.keyboard.press('Meta+ArrowDown')
    await window.keyboard.insertText('新添加的一行内容')

    // 5. Switch to tab 2: should auto flush/save note 1 edits to disk
    await tabs.nth(1).click()
    await expect(editor).toHaveAttribute('data-note-path', '表格.md')
    const savedText = await readFile(join(vault, '图表.md'), 'utf8')
    expect(savedText).toContain('新添加的一行内容')

    // 6. Test tab cycling shortcuts (Ctrl+Tab)
    await window.keyboard.press('Control+Tab')
    await expect(editor).toHaveAttribute('data-note-path', '图表.md')

    // 7. Test closing active tab with Cmd+W
    await window.keyboard.press('Meta+w')
    await expect(tabs).toHaveCount(1)
    await expect(tabs.first()).toContainText('表格')
    await expect(editor).toHaveAttribute('data-note-path', '表格.md')

    // 8. The + button opens an empty panel, after saving the dirty note, and keeps the tabs.
    await editor.click()
    await window.keyboard.press('Meta+ArrowDown')
    await window.keyboard.insertText('加在表格后面的内容')
    await window.locator('.tab-add').click()
    await expect(window.locator('.empty')).toContainText('选择一篇笔记')
    await expect(tabBar.getByRole('tab')).toHaveCount(1)
    expect(await readFile(join(vault, '表格.md'), 'utf8')).toContain('加在表格后面的内容')

    // 9. Clicking a tab brings its note back.
    await tabs.first().click()
    await expect(editor).toHaveAttribute('data-note-path', '表格.md')

    // 10. Test closing tab with close button
    const closeBtn = tabs.first().getByRole('button', { name: /关闭/ })
    await closeBtn.click()
    await expect(tabBar.getByRole('tab')).toHaveCount(0)
    await expect(window.locator('.empty')).toContainText('选择一篇笔记')

    expect(errors).toEqual([])
  } finally {
    await app.close()
  }
})

// Notes whose names give tabs of every width.
const tabNotes = [
  'a',
  '短',
  '中等长度的笔记',
  'A rather long English note title',
  '一个特别特别长的中文笔记标题用来撑满整个标签页',
  'x'.repeat(48),
  '图表'
]

// A point in the header strip: where it is, what is under it, and its window drag region.
type HeaderPoint = { x: number; y: number; under: string; kind: string; region: string }

test('35ab24e: the blank header around the tabs drags the window, and tabs and buttons do not', async () => {
  // A passing run takes about 15 s. Shrinking a counterexample rearranges the window many
  // more times.
  test.slow()
  const info = test.info()
  const vault = info.outputPath('vault')
  await mkdir(vault, { recursive: true })
  await Promise.all(tabNotes.map((name) => writeFile(join(vault, `${name}.md`), `# ${name}\n`)))
  const app = await launch(info.outputPath('settings'))
  try {
    const window = await app.firstWindow()
    await openVault(app, window, vault)
    const tabs = window.getByRole('tablist', { name: '标签页' }).getByRole('tab')
    const toggle = window.getByRole('button', { name: /^(收起|展开)文件树$/ })

    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 640, max: 1600 }),
        fc.shuffledSubarray(tabNotes),
        fc.boolean(),
        fc.array(fc.tuple(fc.integer({ min: 0, max: 999 }), fc.integer({ min: 0, max: 999 })), {
          minLength: 1,
          maxLength: 24
        }),
        async (width, open, sidebar, points) => {
          await app.evaluate(({ BrowserWindow }, width) => {
            BrowserWindow.getAllWindows()[0].setSize(width, 800)
          }, width)
          await expect.poll(() => window.evaluate(() => innerWidth)).toBe(width)
          if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click()
          if ((await tabs.count()) > 0) {
            await tabs.first().click({ button: 'right' })
            await window.getByRole('menuitem', { name: '全部关闭' }).click()
            await expect(tabs).toHaveCount(0)
          }
          for (const name of open) await window.getByRole('treeitem', { name, exact: true }).click()
          await expect(tabs).toHaveCount(open.length)
          if (!sidebar) await toggle.click()
          await expect(toggle).toHaveAttribute('aria-expanded', String(sidebar))
          // The sidebar slides for 200 ms and lets clicks through while it goes. Measure the
          // header it settles in.
          await expect
            .poll(() =>
              window.evaluate(
                () => document.getAnimations().filter((a) => a instanceof CSSTransition).length
              )
            )
            .toBe(0)

          // Points spread over the whole strip, in thousandths of its width and height.
          const seen = await window.evaluate((points): HeaderPoint[] => {
            const header = document.querySelector('main .pane-header')!.getBoundingClientRect()
            return points.map(([fx, fy]) => {
              const x = Math.floor((fx / 1000) * innerWidth)
              const y = Math.floor(header.top + (fy / 1000) * header.height)
              const el = document.elementFromPoint(x, y)!
              const kind = el.closest('button, [role="tab"], [role="separator"]')
                ? 'control'
                : el.closest('.tab-scroll')
                  ? 'shelf'
                  : el.closest('.pane-header')
                    ? 'blank'
                    : 'other'
              const under = `${el.tagName.toLowerCase()}.${[...el.classList].join('.')}`
              return { x, y, under, kind, region: getComputedStyle(el).webkitAppRegion }
            })
          }, points)
          // The tab shelf between two tabs is neither blank header nor a control, so it may be
          // either.
          const wrong = seen.filter(
            (p) =>
              (p.kind === 'blank' && p.region !== 'drag') ||
              (p.kind === 'control' && p.region !== 'no-drag') ||
              p.kind === 'other'
          )
          expect(wrong).toEqual([])
        }
      ),
      { numRuns: 15 }
    )
  } finally {
    await app.close()
  }
})

test('tab context menu provides close other, close to right, close all and file actions', async () => {
  const { app, window } = await start()
  try {
    const tabBar = window.getByRole('tablist', { name: '标签页' })

    // Open three notes
    await window.getByRole('treeitem', { name: '图表', exact: true }).click()
    await window.getByRole('treeitem', { name: '表格', exact: true }).click()
    await window.getByRole('treeitem', { name: '任务', exact: true }).click()

    const tabs = tabBar.getByRole('tab')
    await expect(tabs).toHaveCount(3)

    // 1. Right click on first tab '图表'
    await tabs.nth(0).click({ button: 'right' })
    const menu = window.getByRole('menu', { name: '标签页操作菜单' })
    await expect(menu).toBeVisible()

    await expect(menu.getByRole('menuitem', { name: /关闭标签页/ })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: /关闭其他标签页/ })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: /关闭右侧标签页/ })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: /全部关闭/ })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: /复制相对路径/ })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: /在访达中显示/ })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: /在文件树中定位/ })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: /在新窗口打开/ })).toBeVisible()

    // 2. Click '关闭右侧标签页'
    await menu.getByRole('menuitem', { name: /关闭右侧标签页/ }).click()
    await expect(menu).not.toBeVisible()
    await expect(tabs).toHaveCount(1)
    await expect(tabs.first()).toContainText('图表')

    // Open another note '表格' again
    await window.getByRole('treeitem', { name: '表格', exact: true }).click()
    await expect(tabs).toHaveCount(2)

    // 3. Right click on '表格', click '关闭其他标签页'
    await tabs.nth(1).click({ button: 'right' })
    await window
      .getByRole('menu', { name: '标签页操作菜单' })
      .getByRole('menuitem', { name: /关闭其他标签页/ })
      .click()
    await expect(tabs).toHaveCount(1)
    await expect(tabs.first()).toContainText('表格')

    // 4. Right click on '表格', click '全部关闭'
    await tabs.first().click({ button: 'right' })
    await window
      .getByRole('menu', { name: '标签页操作菜单' })
      .getByRole('menuitem', { name: /全部关闭/ })
      .click()
    await expect(tabs).toHaveCount(0)
    await expect(window.locator('.empty')).toContainText('选择一篇笔记')
  } finally {
    await app.close()
  }
})
