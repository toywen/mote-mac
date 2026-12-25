import { expect, type Page } from '@playwright/test'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'

export async function checkEntryTimes(window: Page, root: string, path: string): Promise<void> {
  const parts = path.split('/')
  for (let i = 1; i < parts.length; i++) {
    const parent = window.locator(`[role="treeitem"][data-path="${parts.slice(0, i).join('/')}"]`)
    if ((await parent.getAttribute('aria-expanded')) !== 'true') await parent.click()
  }
  await window.locator(`[role="treeitem"][data-path="${path}"]`).focus()
  const fresh = await lstat(join(root, path))
  await expect
    .poll(() =>
      window.evaluate(async (at) => {
        const vault = await window.mote.getVault()
        const entry = vault?.entries.find((e) => e.path === at)
        return entry ? { ctime: entry.ctime, mtime: entry.mtime } : null
      }, path)
    )
    .toEqual({ ctime: Math.round(fresh.birthtimeMs), mtime: Math.round(fresh.mtimeMs) })
  await expect(window.getByRole('region', { name: '文件时间' })).toHaveCount(0)
}
