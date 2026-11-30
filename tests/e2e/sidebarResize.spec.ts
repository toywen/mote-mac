import { test, expect } from '@playwright/test'
import { cp } from 'node:fs/promises'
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
