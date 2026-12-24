import { test, expect } from '@playwright/test'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { launch, openVault } from './app'

test('preferences preview and persist the theme and body font', async () => {
  const vault = test.info().outputPath('vault')
  const settings = test.info().outputPath('settings')
  await mkdir(vault, { recursive: true })
  const app = await launch(settings)
  try {
    const window = await app.firstWindow()
    await openVault(app, window, vault)
    await window.getByRole('button', { name: '偏好设置' }).click()
    const dialog = window.getByRole('dialog')
    await expect(dialog).toHaveAccessibleName('外观设置')
    for (const [name, theme] of [
      ['深色', 'dark'],
      ['浅色', 'light'],
      ['跟随系统', 'system']
    ]) {
      const radio = dialog.getByRole('radio', { name })
      await radio.click()
      await expect(radio).toBeChecked()
      if (theme !== 'system')
        await expect(window.locator('html')).toHaveAttribute('data-theme', theme)
    }
    await dialog.getByRole('radio', { name: '宋体' }).click()
    await expect(window.locator('html')).toHaveAttribute('data-font', 'song')
    await expect(dialog.getByLabel('笔记预览').locator('p')).toHaveCSS('font-size', '17px')
    await dialog.getByRole('radio', { name: '宋体' }).press('ArrowRight')
    await expect(window.locator('html')).toHaveAttribute('data-font', 'hei')
    await dialog.getByRole('button', { name: '同步', exact: true }).click()
    await expect(dialog.getByLabel('用户名')).toHaveValue('')
    await dialog.getByRole('button', { name: '忘记密码' }).click()
    await expect(dialog.getByLabel('找回码')).toBeVisible()
    await dialog.getByRole('button', { name: '返回登录' }).click()
    await dialog.getByRole('button', { name: '助手', exact: true }).click()
    await expect(dialog.getByLabel('我的 API key')).toBeVisible()
    await window.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await window.keyboard.press('Meta+,')
    await expect(dialog).toHaveAccessibleName('外观设置')
    expect(JSON.parse(await readFile(join(settings, 'settings.json'), 'utf8'))).toMatchObject({
      theme: 'system',
      font: 'hei'
    })
  } finally {
    await app.close()
  }
})
