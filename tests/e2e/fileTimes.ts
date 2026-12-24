import { expect, type Page } from '@playwright/test'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'

export async function checkDisplay(window: Page, root: string, path: string): Promise<void> {
  const parts = path.split('/')
  for (let i = 1; i < parts.length; i++) {
    const parent = window.locator(`[role="treeitem"][data-path="${parts.slice(0, i).join('/')}"]`)
    if ((await parent.getAttribute('aria-expanded')) !== 'true') await parent.click()
  }
  await window.locator(`[role="treeitem"][data-path="${path}"]`).focus()
  const fresh = await lstat(join(root, path))
  const panel = window.getByRole('region', { name: '文件时间' })
  await expect(panel).toHaveAttribute('data-path', path)
  for (const [label, ms] of [
    ['创建时间', Math.round(fresh.birthtimeMs)],
    ['修改时间', Math.round(fresh.mtimeMs)]
  ] as const) {
    const time = panel.getByLabel(label)
    await expect(time).toHaveAttribute('data-ms', String(ms))
    await expect(time).toHaveAttribute('datetime', new Date(ms).toISOString())
    await expect(time).toBeInViewport()
    await expect(time).toHaveText(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}/)
  }
}
