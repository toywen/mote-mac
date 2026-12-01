import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { launch, openVault } from './app'

const pad = (n: number): string => String(n).padStart(2, '0')
const dayName = (day: Date): string =>
  `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`
const today = new Date()
const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
const todayLabel = `${today.getMonth() + 1}月${today.getDate()}日`

// A vault whose daily notes go in 日记 as YYYY-MM-DD.md, with yesterday's note in it.
async function dailyVault(dir: string, files: Record<string, string> = {}): Promise<string> {
  await mkdir(join(dir, '.obsidian'), { recursive: true })
  await mkdir(join(dir, '日记'), { recursive: true })
  await writeFile(
    join(dir, '.obsidian', 'daily-notes.json'),
    JSON.stringify({ folder: '日记', format: 'YYYY-MM-DD' })
  )
  await writeFile(
    join(dir, '日记', `${dayName(yesterday)}.md`),
    '### 生活\n\n散步\n\n### 工作\n\n开会\n'
  )
  for (const [path, text] of Object.entries(files)) await writeFile(join(dir, path), text)
  return join(dir, '日记', `${dayName(today)}.md`)
}

// Clicks 文件 › 随手记 as the menu does.
async function clickMenu(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ Menu }) => {
    Menu.getApplicationMenu()?.getMenuItemById('quick-capture')?.click()
  })
}

// The first click makes the panel's window.
async function openPanel(app: ElectronApplication): Promise<Page> {
  const [panel] = await Promise.all([app.waitForEvent('window'), clickMenu(app)])
  expect(panel.url()).toContain('capture.html')
  return panel
}

const panelShown = (app: ElectronApplication): Promise<boolean> =>
  app.evaluate(
    ({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((win) => win.webContents.getURL().includes('capture.html'))
        ?.isVisible() ?? false
  )

const read = (file: string): Promise<string> => readFile(file, 'utf8').catch(() => '')

test('随手记 adds a paragraph under a heading of today’s daily note, and Tab picks the heading', async () => {
  const info = test.info()
  const vault = info.outputPath('vault')
  const note = await dailyVault(vault)
  const app = await launch(info.outputPath('settings'))
  try {
    const window = await app.firstWindow()
    await openVault(app, window, vault)
    await expect(window.getByRole('treeitem', { name: '日记', exact: true })).toBeVisible()

    const panel = await openPanel(app)
    const box = panel.getByRole('textbox', { name: '随手记' })
    await expect(box).toBeFocused()
    await expect.poll(() => panelShown(app)).toBe(true)
    // Today's note is not there yet: the headings are those it will be made with.
    const chips = panel.getByRole('group', { name: '记到哪一节' })
    await expect(chips.getByRole('button', { name: '生活' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    await expect(panel.getByText(`→ ${todayLabel} · 生活`)).toBeVisible()
    await panel.screenshot({ path: info.outputPath('panel.png') })

    await box.fill('想到一件事')
    await box.press('Enter')
    await expect.poll(() => read(note)).toBe('### 生活\n\n想到一件事\n\n### 工作\n')
    await expect(panel.getByRole('status')).toHaveText(`已记到 ${todayLabel} · 生活`)
    await expect(box).toHaveValue('')
    await expect.poll(() => panelShown(app)).toBe(false)

    // Enter that picks the characters of an input method saves nothing, and Esc that cancels
    // them keeps the panel.
    await clickMenu(app)
    await expect.poll(() => panelShown(app)).toBe(true)
    await box.fill('还在打字')
    for (const key of ['Enter', 'Escape'])
      for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
        await box.evaluate(
          (el, init) => el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init })),
          { key, ...init }
        )
      }
    // Main handles the panel's messages in order, so this answer comes after any hide.
    await panel.evaluate(() => window.mote.captureTarget())
    expect(await panelShown(app)).toBe(true)
    // Esc hides the panel and keeps the text for next time.
    await box.press('Escape')
    await expect.poll(() => panelShown(app)).toBe(false)
    await clickMenu(app)
    await expect.poll(() => panelShown(app)).toBe(true)
    await expect(box).toHaveValue('还在打字')
    expect(await read(note)).toBe('### 生活\n\n想到一件事\n\n### 工作\n')

    // Tab moves to the next heading, Shift+Enter breaks the line.
    await box.fill('第二件事')
    await box.press('Tab')
    await expect(chips.getByRole('button', { name: '工作' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    await box.press('Shift+Enter')
    await box.pressSequentially('下一行')
    await box.press('Enter')
    await expect
      .poll(() => read(note))
      .toBe('### 生活\n\n想到一件事\n\n### 工作\n\n第二件事\n下一行\n')
  } finally {
    await app.close()
  }
})

test('随手记 with Cmd+Enter brings the vault’s window forward, which reloads the clean note', async () => {
  const info = test.info()
  const vault = info.outputPath('vault')
  const note = await dailyVault(vault)
  await writeFile(note, '### 生活\n\n早上跑步\n')
  const app = await launch(info.outputPath('settings'))
  try {
    const window = await app.firstWindow()
    await openVault(app, window, vault)
    await window.getByRole('treeitem', { name: '日记', exact: true }).click()
    await window.getByRole('treeitem', { name: dayName(today), exact: true }).click()
    const editor = window.getByRole('textbox', { name: '编辑器' })
    await expect(editor).toHaveAttribute('data-note-path', `日记/${dayName(today)}.md`)
    await window.evaluate(() => {
      const seen: string[] = []
      ;(window as unknown as { actions: string[] }).actions = seen
      window.mote.onMenuAction((action) => seen.push(action))
    })

    const panel = await openPanel(app)
    const box = panel.getByRole('textbox', { name: '随手记' })
    await expect.poll(() => panelShown(app)).toBe(true)
    await box.fill('想到一件事')
    await box.press('Meta+Enter')

    await expect.poll(() => read(note)).toBe('### 生活\n\n早上跑步\n\n想到一件事\n')
    await expect.poll(() => panelShown(app)).toBe(false)
    await expect
      .poll(() =>
        app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow()?.webContents.getURL())
      )
      .toContain('index.html')
    await expect
      .poll(() => window.evaluate(() => (window as unknown as { actions: string[] }).actions))
      .toContain('open-today')
    // The note was clean, so the window reloads it from disk.
    await expect(editor).toContainText('想到一件事')
  } finally {
    await app.close()
  }
})

test('mote still quits when its last window closes, after the 随手记 panel was open', async () => {
  const info = test.info()
  const vault = info.outputPath('vault')
  await dailyVault(vault)
  const app = await launch(info.outputPath('settings'))
  const exited = new Promise<void>((done) => app.process().once('exit', () => done()))
  try {
    const window = await app.firstWindow()
    await openVault(app, window, vault)
    await openPanel(app)
    await expect.poll(() => panelShown(app)).toBe(true)
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()
        .find((win) => win.webContents.getURL().includes('index.html'))
        ?.close()
    })
    await exited
  } finally {
    await app.close().catch(() => {})
  }
})

test('随手记 into today’s note while the window shows it pending: the note is made, and the window shows it', async () => {
  const info = test.info()
  const vault = info.outputPath('vault')
  const note = await dailyVault(vault)
  const app = await launch(info.outputPath('settings'))
  try {
    const window = await app.firstWindow()
    await openVault(app, window, vault)
    // The vault keeps daily notes, so the window opens on today's, pending: nothing on disk yet.
    const editor = window.getByRole('textbox', { name: '编辑器' })
    await expect(editor).toHaveAttribute('data-note-path', `日记/${dayName(today)}.md`)
    await expect(window.getByText('写下第一个字后新建')).toBeVisible()
    expect(await read(note)).toBe('')

    const panel = await openPanel(app)
    const box = panel.getByRole('textbox', { name: '随手记' })
    await expect.poll(() => panelShown(app)).toBe(true)
    await box.fill('把阳台的花搬进屋')
    await box.press('Enter')

    await expect.poll(() => read(note)).toBe('### 生活\n\n把阳台的花搬进屋\n\n### 工作\n')
    await expect(editor).toContainText('把阳台的花搬进屋')
    await expect(window.getByText('写下第一个字后新建')).toHaveCount(0)
  } finally {
    await app.close()
  }
})
