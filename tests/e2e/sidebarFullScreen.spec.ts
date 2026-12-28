import { test, expect } from '@playwright/test'
import { cp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { launch, openVault } from './app'

// Runs in the focus project, after the parallel tests: macOS drops the full-screen transition
// when another app takes focus, and a window another test opens would take it.
// The full-screen transition retries for up to a minute (see setFullScreen below).
test.describe.configure({ timeout: 120_000 })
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
      // Test windows run transparent and off-screen; put this one back on a display for the
      // full-screen Space, then park it again once the window is back.
      const offscreen = process.env['MOTE_E2E_OFFSCREEN'] !== '0'
      if (on && offscreen)
        await app.evaluate(({ BrowserWindow, screen }) => {
          const win = BrowserWindow.getAllWindows()[0]
          const { x, y } = screen.getPrimaryDisplay().workArea
          win.setOpacity(1)
          win.setPosition(x, y)
        })
      // macOS drops the Space switch when another app takes focus mid-transition, and a bare
      // repeat is ignored: refocus (steal, blur, focus) before each request. Up to 60 s.
      const deadline = Date.now() + 60_000
      for (;;) {
        if (on)
          await app.evaluate(({ app, BrowserWindow }) => {
            app.focus({ steal: true })
            const win = BrowserWindow.getAllWindows()[0]
            win.blur()
            win.focus()
          })
        await app.evaluate(
          ({ BrowserWindow }, on) => BrowserWindow.getAllWindows()[0].setFullScreen(on),
          on
        )
        try {
          await expect
            .poll(
              () =>
                window.evaluate(() => document.documentElement.classList.contains('full-screen')),
              { timeout: 1_000 }
            )
            .toBe(on)
          if (!on && offscreen)
            await app.evaluate(({ BrowserWindow }) => {
              const win = BrowserWindow.getAllWindows()[0]
              win.setOpacity(0)
              win.setPosition(-10000, -10000)
            })
          return
        } catch (error) {
          if (Date.now() >= deadline) throw error
        }
      }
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
