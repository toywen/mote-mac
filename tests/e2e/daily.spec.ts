import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { launch, openVault } from './app'

// A vault set up like life-os: daily notes in Daily/YYYY/YYYY-MM/YYYY-MM-DD.md.
const pad = (n: number): string => String(n).padStart(2, '0')
const key = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const dailyPath = (d: Date): string =>
  `Daily/${d.getFullYear()}/${d.getFullYear()}-${pad(d.getMonth() + 1)}/${key(d)}.md`
const now = new Date()
const today = dailyPath(now)
const yesterday = dailyPath(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))

async function files(dir: string, under = ''): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(join(dir, under), { withFileTypes: true })) {
    const path = under ? `${under}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(`${path}/`, ...(await files(dir, path)))
    else out.push(path)
  }
  return out.sort()
}

async function start(
  daily: boolean
): Promise<{ app: ElectronApplication; window: Page; vault: string }> {
  const info = test.info()
  const vault = info.outputPath('vault')
  await mkdir(join(vault, '.obsidian'), { recursive: true })
  await writeFile(
    join(vault, '.obsidian', 'daily-notes.json'),
    JSON.stringify({ folder: 'Daily', format: 'YYYY/YYYY-MM/YYYY-MM-DD' })
  )
  await writeFile(join(vault, '读书.md'), '# 读书\n\n慢慢读。\n')
  if (daily) {
    await mkdir(join(vault, yesterday, '..'), { recursive: true })
    await writeFile(join(vault, yesterday), '### 生活\n\n昨天散步。\n\n### 工作\n\n### 小结\n')
  }
  const app = await launch(info.outputPath('settings'))
  const window = await app.firstWindow()
  await openVault(app, window, vault)
  await expect(window.getByRole('treeitem', { name: '读书', exact: true })).toBeVisible()
  return { app, window, vault }
}

test("a vault with daily notes opens on today's, and writes nothing until you type", async () => {
  const { app, window, vault } = await start(true)
  try {
    const before = await files(vault)
    const tabs = window.getByRole('tablist', { name: '标签页' }).getByRole('tab')
    const todayTab = tabs.first()
    await expect(todayTab).toHaveAttribute('aria-label', `今天的日记 ${key(now)}`)
    await expect(todayTab).toHaveAttribute('aria-selected', 'true')
    await expect(todayTab).toContainText('今天')
    await expect(todayTab.getByRole('button')).toHaveCount(0)

    // The note shows yesterday's headings, the editor has focus, and nothing is on disk yet.
    const editor = window.getByRole('textbox', { name: '编辑器' })
    await expect(editor).toHaveAttribute('data-note-path', today)
    await expect(editor).toBeFocused()
    await expect(window.getByText('写下第一个字后新建')).toBeVisible()
    await expect(editor.locator('.cm-line')).toHaveText(['生活', '', '工作', '', '小结', ''])
    expect(await files(vault)).toEqual(before)

    // The first characters create the note, its month folder included, in place.
    await window.keyboard.insertText('早起')
    await expect
      .poll(() => readFile(join(vault, today), 'utf8').catch(() => null))
      .toBe('### 生活\n早起\n### 工作\n\n### 小结\n')
    await expect(window.getByText('写下第一个字后新建')).toHaveCount(0)

    // The pinned tab does not close, and it brings you back after another note.
    await window.keyboard.press('Meta+w')
    await expect(tabs).toHaveCount(1)
    await window.getByRole('treeitem', { name: '读书', exact: true }).click()
    await expect(editor).toHaveAttribute('data-note-path', '读书.md')
    await expect(tabs).toHaveCount(2)
    await todayTab.click()
    await expect(editor).toHaveAttribute('data-note-path', today)
    await expect(editor).toBeFocused()
    await window.keyboard.insertText('，散步')
    await expect
      .poll(() => readFile(join(vault, today), 'utf8'))
      .toBe('### 生活\n早起，散步\n### 工作\n\n### 小结\n')

    // 全部关闭 keeps the pinned tab.
    await tabs.nth(1).click({ button: 'right' })
    await window.getByRole('menuitem', { name: '全部关闭' }).click()
    await expect(tabs).toHaveCount(1)
    await expect(todayTab).toHaveAttribute('aria-label', `今天的日记 ${key(now)}`)
  } finally {
    await app.close()
  }
})

test("opening without typing leaves the vault as it was, and the menu opens today's note", async () => {
  const { app, window, vault } = await start(true)
  const before = await files(vault)
  const bytes = await readFile(join(vault, yesterday))
  try {
    await expect(window.getByRole('textbox', { name: '编辑器' })).toHaveAttribute(
      'data-note-path',
      today
    )
    await window.getByRole('treeitem', { name: '读书', exact: true }).click()
    await app.evaluate(({ Menu, BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      Menu.getApplicationMenu()?.getMenuItemById('open-today')?.click(undefined, win)
    })
    await expect(window.getByRole('textbox', { name: '编辑器' })).toHaveAttribute(
      'data-note-path',
      today
    )
  } finally {
    await app.close()
  }
  expect(await files(vault)).toEqual(before)
  expect(await readFile(join(vault, yesterday))).toEqual(bytes)
  await expect(stat(join(vault, today))).rejects.toThrow()
})

test('a vault without daily notes opens as before, with no pinned tab', async () => {
  const { app, window } = await start(false)
  try {
    await expect(window.getByText('选择一篇笔记')).toBeVisible()
    await expect(window.getByRole('tablist', { name: '标签页' }).getByRole('tab')).toHaveCount(0)
  } finally {
    await app.close()
  }
})
